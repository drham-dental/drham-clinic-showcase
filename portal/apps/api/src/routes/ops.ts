// 원장 홈 경고와 운영 API (ToDo 4.12, S7, P9·P10).
// 운영 기록(백업·복원 시험·지표·에러·접속 기록)은 원장만. 데스크는 '백업 경고 문구'만 받는다.
// '지금 백업'·'지금 복원 시험'은 명령 대기열에 넣기만 하고 실제 실행은 서버(호스트)의 작업이 한다(ops/command-runner.sh).
// 관리자 대시보드(ToDo 6장): 서버 상태 카드·경고 규칙은 services/health.ts, 핵심 지표·로그·백업/복원 기록은 여기.
import { leaveSummary } from '../services/reconcile.ts';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { addDays, d, settlementAlertDays, settlementDueDate } from '@dental/engine';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { inTx, type Trx } from '../db/index.ts';
import { weekReport } from '../services/attendance.ts';
import { listOwnerNotices } from '../services/clinicDays.ts';
import { dailyMonths, isLastDayOfMonth } from '../services/dailyAttendance.ts';
import { hourlyMonths, hoursText } from '../services/hourlyWork.ts';
import { groupLogs, healthItems, healthWarnings, maskPii, type LogEntry, type Snapshot } from '../services/health.ts';
import { writeTriggerFile } from '../services/hostTrigger.ts';
import { notFound } from '../errors.ts';
import { isoDate, parse, uuid, z } from '../validate.ts';
import { todayOf } from './common.ts';

/** 가장 최근 호스트 감시 기록 */
async function latestHealth(trx: Trx): Promise<Snapshot | null> {
  return (await trx.selectFrom('ops.health_snapshot').select(['at', 'metrics']).orderBy('id', 'desc').limit(1).executeTakeFirst()) as Snapshot | undefined ?? null;
}

/** 퇴직 정산 지급 기한 임박(Q14 결정: 퇴직일로부터 14일 이내, 7일 전부터). 퇴직일 = 마지막 근무일 다음 날 */
async function settlementDueList(trx: Trx, today: string) {
  const retired = await trx
    .selectFrom('core.staff')
    .select(['id', 'name', 'last_work_date'])
    .where('status', '=', 'retired')
    .where('last_work_date', '>=', addDays(d(today), -14).toString())
    .execute();
  return retired
    .map((r) => {
      const retireDay = addDays(d(r.last_work_date!), 1);
      return { staffId: r.id, name: r.name, retirementDate: retireDay.toString(), dueDate: settlementDueDate(retireDay).toString(), daysLeft: settlementAlertDays(retireDay, d(today)) };
    })
    .filter((r): r is typeof r & { daysLeft: number } => r.daysLeft !== null)
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

export function registerOpsRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, clock } = deps;

  app.get('/api/owner/home', async (req) => {
    requireAuth(req, ['owner']);
    const now = clock();
    const today = todayOf(deps).toString();
    return inTx(db, dbContext(req), async (trx) => {
      const threeDaysAgo = new Date(now.getTime() - 3 * 86_400_000);
      const pending = await trx
        .selectFrom('leave.request as r')
        .innerJoin('core.staff_names as s', 's.id', 'r.staff_id')
        .select(['r.id', 's.name', 'r.leave_date', 'r.requested_at'])
        .where('r.status', '=', 'pending')
        .orderBy('r.requested_at')
        .execute();
      const accounts = await trx
        .selectFrom('core.account as a')
        .leftJoin('core.staff_names as s', 's.id', 'a.staff_id')
        .select(['a.id', 'a.role', 'a.login_id', 'a.staff_id', 's.name', 'a.locked_at', 'a.locked_until', 'a.pin_is_initial'])
        .where('a.disabled_at', 'is', null)
        .execute();
      const settings = Object.fromEntries(
        (await trx.selectFrom('core.setting').select(['key', 'value']).where('key', 'in', ['attendance_photo_enabled', 'data_kind']).execute()).map((r) => [r.key, r.value]),
      );
      const photoOn = settings.attendance_photo_enabled === true;
      const noConsent = photoOn
        ? await trx
            .selectFrom('core.staff as s')
            .select(['s.id', 's.name'])
            .where('s.status', '=', 'active')
            .where(({ not, exists, selectFrom }) =>
              not(exists(selectFrom('core.privacy_consent as c').select('c.id').whereRef('c.staff_id', '=', 's.id').where('c.purpose', '=', 'attendance_photo').where('c.withdrawn_on', 'is', null))),
            )
            .execute()
        : [];
      const counts = await sql<{ corrections: number; reviews: number; ledger_review: number; art62_no_agreement: number }>`
        SELECT (SELECT count(*) FROM attendance.correction WHERE status = 'pending')::int AS corrections,
               (SELECT count(*) FROM attendance.punch_review WHERE confirmed_at IS NULL)::int AS reviews,
               (SELECT count(*) FROM leave.ledger WHERE needs_review)::int AS ledger_review,
               (SELECT count(*) FROM core.calendar_day WHERE kind = 'art62_substitution' AND agreement_id IS NULL)::int AS art62_no_agreement`.execute(trx);
      const backupRow = (await sql<{ ok: boolean; message: string }>`SELECT * FROM ops.backup_warning()`.execute(trx)).rows[0]!;
      // DB 문구의 '원장님께 알려 주세요'는 데스크용이라 원장 화면에서는 뺀다
      const backup = { ...backupRow, message: backupRow.message.replace(/\s*원장님께 알려 주세요\.$/, '') };
      // 마지막 성공 백업 시각(NAS, 클라우드 없음 — 2026-10-21 확정)과 24시간 경고, NAS 연결 상태(원장 필수 요청 2026-10-21)
      const backupStatus = (await sql<{ target: string; last_success: Date | null; last_run: Date | null; last_ok: boolean | null; stale: boolean }>`
        SELECT * FROM ops.backup_status()`.execute(trx)).rows;
      const nasConnected = (await sql<{ c: boolean | null }>`SELECT ops.nas_connected() AS c`.execute(trx)).rows[0]!.c;
      // 정전 뒤 기동 점검(UPS 없음, ADR 005): ops/boot-check.sh가 남긴 마지막 결과
      const boot = await trx
        .selectFrom('ops.health_snapshot')
        .select(['at', sql<{ ok: boolean; problems: string }>`metrics -> 'boot_check'`.as('check')])
        .where(sql<boolean>`metrics ? 'boot_check'`)
        .orderBy('id', 'desc')
        .limit(1)
        .executeTakeFirst();
      const restore = await trx.selectFrom('ops.restore_test').select(['at', 'ok', 'source']).orderBy('at', 'desc').limit(1).executeTakeFirst();
      const accrual = await trx.selectFrom('leave.accrual_run').select(['run_for', 'finished_at', 'ok', 'inserted_count', 'message']).orderBy('id', 'desc').limit(1).executeTakeFirst();
      const c = counts.rows[0]!;
      const locked = accounts.filter((a) => a.locked_at || (a.locked_until && new Date(a.locked_until) > now));
      const initialPins = accounts.filter((a) => a.role === 'staff' && a.pin_is_initial);
      const overdue = pending.filter((p) => new Date(p.requested_at) <= threeDaysAgo);

      const warnings: { level: 'red' | 'yellow'; code: string; message: string; count?: number }[] = [];
      if (!backup.ok) warnings.push({ level: 'red', code: 'backup', message: backup.message });
      if (boot && boot.check.ok === false) {
        warnings.push({ level: 'red', code: 'boot_check', message: `서버가 다시 켜진 뒤 DB 점검에서 이상을 찾았습니다(${boot.check.problems}). 장애 복구 절차서를 보세요.` });
      }
      if (restore && !restore.ok) warnings.push({ level: 'red', code: 'restore_test', message: '최근 복원 시험이 실패했습니다.' });
      // 월 1회 복원 시험(매월 1일 자동). 35일 넘게 기록이 없으면 알림
      if (!restore || now.getTime() - new Date(restore.at).getTime() > 35 * 86_400_000) {
        warnings.push({ level: 'yellow', code: 'restore_test_due', message: '최근 35일 안에 복원 시험 기록이 없습니다(월 1회 점검).' });
      }
      if (!accrual || accrual.ok === false || (accrual.run_for < today)) {
        warnings.push({ level: 'red', code: 'accrual', message: '오늘 연차 자동 발생 작업이 정상 기록되지 않았습니다(서버 기동·작업 기록 확인).' });
      }
      if (overdue.length) warnings.push({ level: 'yellow', code: 'pending_overdue', message: `3일 넘게 처리하지 않은 연차 신청이 ${overdue.length}건 있습니다.`, count: overdue.length });
      if (locked.length) warnings.push({ level: 'yellow', code: 'locked', message: `잠긴 계정이 ${locked.length}개 있습니다.`, count: locked.length });
      if (c.corrections) warnings.push({ level: 'yellow', code: 'corrections', message: `확인할 출퇴근 보정이 ${c.corrections}건 있습니다.`, count: c.corrections });
      if (c.reviews) warnings.push({ level: 'yellow', code: 'punch_reviews', message: `사진 없는 출퇴근 확인이 ${c.reviews}건 있습니다.`, count: c.reviews });
      if (noConsent.length) warnings.push({ level: 'yellow', code: 'photo_consent', message: `출퇴근 사진 동의·거부가 기록되지 않은 직원이 ${noConsent.length}명 있습니다.`, count: noConsent.length });
      if (initialPins.length) warnings.push({ level: 'yellow', code: 'initial_pin', message: `초기 PIN을 그대로 쓰는 직원이 ${initialPins.length}명 있습니다.`, count: initialPins.length });
      if (c.art62_no_agreement) warnings.push({ level: 'yellow', code: 'art62_no_agreement', message: `합의서 없이 처리한 제62조 휴무일이 ${c.art62_no_agreement}일 있습니다.`, count: c.art62_no_agreement });
      // 연차 통장(정정 포함) 합계와 계산한 남은 연차가 다른 직원(PR-3). 대조가 돌면 0이어야 한다
      const mismatched: string[] = [];
      for (const st of await trx.selectFrom('core.staff').select(['id', 'name']).where('status', '=', 'active').execute()) {
        try {
          const sum = await leaveSummary(trx, st.id, d(today));
          if (sum.ledger && !sum.ledger.matches) mismatched.push(st.name);
        } catch {
          // 자료 문제(근로조건 누락 등)는 다른 경고가 맡는다
        }
      }
      if (mismatched.length) {
        warnings.push({ level: 'yellow', code: 'ledger_mismatch', message: `연차 통장과 계산한 남은 연차가 맞지 않는 직원이 ${mismatched.length}명 있습니다(${mismatched.slice(0, 3).join(', ')}). 내일 새벽 대조에서 정정되며, 계속되면 확인이 필요합니다.`, count: mismatched.length });
      }
      if (c.ledger_review) warnings.push({ level: 'yellow', code: 'ledger_review', message: `원장 확인이 필요한 연차 기록이 ${c.ledger_review}건 있습니다.`, count: c.ledger_review });
      // 호스트 감시 기록의 경고(6.7: 디스크·SMART·인증서·시간 동기화·NAS 용량·감시 멈춤·컨테이너)
      warnings.push(...healthWarnings(await latestHealth(trx), now));
      // 출근일수 관리(일당) 이번 달 집계. 말일(급여일)에는 맨 위 알림으로(2026-10-29 원장님)
      const dailyAttendance = await dailyMonths(trx, today.slice(0, 7));
      const payday = isLastDayOfMonth(today);
      if (payday) {
        for (const d of dailyAttendance) {
          warnings.push({
            level: 'yellow',
            code: 'daily_attendance_payday',
            message: `오늘 급여일: ${d.name} 님 이번 달 출근 ${d.attended}일(카드 ${d.card}일 · 데스크 입력 ${d.desk}일).`,
            count: d.attended,
          });
        }
      }
      // 근로시간 합산(시급) 이번 달 근무시간. 말일(급여일)에는 맨 위 알림, 보정 필요한 날은 늘 알림(2026-10-29 16:26 원장님)
      const hourlyWork = await hourlyMonths(trx, today.slice(0, 7), today);
      for (const hw of hourlyWork) {
        if (payday) {
          warnings.push({
            level: 'yellow',
            code: 'hourly_work_payday',
            message: `오늘 급여일: ${hw.name} 선생님 이번 달 근무 ${hoursText(hw.totalMinutes)}(${hw.workedDays}일).${hw.needsFix.length ? ` 퇴근 기록 없는 날 ${hw.needsFix.length}일은 0분으로 계산 — 보정 뒤 다시 확인하세요.` : ''}`,
            count: hw.totalMinutes,
          });
        }
        if (hw.needsFix.length) {
          warnings.push({
            level: 'yellow',
            code: 'hourly_work_missing',
            message: `${hw.name} 선생님 출퇴근 기록 보정 필요 ${hw.needsFix.length}일(${hw.needsFix.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`).join(', ')}). 합계에서 빠져 있습니다.`,
            count: hw.needsFix.length,
          });
        }
      }
      const settlementDue = await settlementDueList(trx, today);
      for (const r of settlementDue) {
        warnings.push({
          level: 'yellow',
          code: 'settlement_due',
          message: `${r.name} 님 퇴직 정산 지급 기한이 ${r.daysLeft === 0 ? '오늘' : `${r.daysLeft}일 남음`}(${r.dueDate}까지, 퇴직일로부터 14일). 합의로 연장했다면 그 날짜를 따르세요.`,
        });
      }
      return {
        dataKind: settings.data_kind,
        warnings,
        pending: { count: pending.length, overdue },
        locked: locked.map((a) => ({ accountId: a.id, staffId: a.staff_id, role: a.role, name: a.name ?? a.login_id, until: a.locked_until })),
        initialPins: initialPins.map((a) => ({ staffId: a.staff_id, name: a.name })),
        photoConsentMissing: noConsent,
        backup: { ...backup, nasConnected, targets: backupStatus },
        bootCheck: boot ?? null,
        restoreTest: restore ?? null,
        accrual: accrual ?? null,
        settlementDue,
        dailyAttendance: { month: today.slice(0, 7), payday, staff: dailyAttendance },
        hourlyWork: { month: today.slice(0, 7), payday, staff: hourlyWork },
      };
    });
  });

  /** 원장 알림(공휴일 해가 처음 들어옴, 진료일 20일 이하). 확인하면 이 계정에서만 사라진다. */
  app.get('/api/owner/notices', async (req) => {
    const a = requireAuth(req, ['owner']);
    return inTx(db, dbContext(req), async (trx) => ({ notices: await listOwnerNotices(trx, a.accountId) }));
  });

  app.post('/api/owner/notices/:id/ack', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      const notice = await trx.selectFrom('core.owner_notice').select('id').where('id', '=', id).executeTakeFirst();
      if (!notice) throw notFound('알림');
      await trx
        .insertInto('core.owner_notice_ack')
        .values({ notice_id: id, account_id: a.accountId })
        .onConflict((oc) => oc.columns(['notice_id', 'account_id']).doNothing())
        .execute();
      return { ok: true };
    });
  });

  /** 데스크·원장: 백업 경고 문구만(데스크는 운영 기록 자체를 볼 수 없음) */
  app.get('/api/ops/backup-warning', async (req) => {
    requireAuth(req, ['owner', 'desk']);
    return inTx(db, dbContext(req), async (trx) => (await sql<{ ok: boolean; message: string }>`SELECT * FROM ops.backup_warning()`.execute(trx)).rows[0]!);
  });

  app.get('/api/ops/status', async (req) => {
    requireAuth(req, ['owner']);
    const now = clock();
    const today = todayOf(deps);
    return inTx(db, dbContext(req), async (trx) => {
      const health = await latestHealth(trx);
      const month = today.with({ day: 1 }).toString();
      return {
        health,
        healthItems: healthItems(health, now),
        healthWarnings: healthWarnings(health, now),
        indicators: await indicators(trx, today.toString(), now),
        monthlyCheck: (await trx.selectFrom('ops.monthly_check').select(['month', 'checked_at', 'note']).where('month', '=', month).executeTakeFirst()) ?? { month, checked_at: null, note: null },
        settlementDue: await settlementDueList(trx, today.toString()),
        backups: await trx
          .selectFrom('ops.backup_run')
          .select(['id', 'started_at', 'finished_at', 'kind', 'target', 'ok', 'byte_size', 'message', sql<boolean>`checksum IS NOT NULL`.as('checksum_ok'), sql<number | null>`extract(epoch FROM finished_at - started_at)::int`.as('duration_seconds')])
          .orderBy('id', 'desc')
          .limit(30)
          .execute(),
        backupScope: await trx.selectFrom('ops.backup_scope').selectAll().orderBy('kind').orderBy('name').execute(),
        backupStatus: (await sql`SELECT * FROM ops.backup_status()`.execute(trx)).rows,
        nasConnected: (await sql<{ c: boolean | null }>`SELECT ops.nas_connected() AS c`.execute(trx)).rows[0]!.c,
        restoreTests: await trx.selectFrom('ops.restore_test').select(['id', 'at', 'source', 'ok', 'duration_seconds', 'details']).orderBy('at', 'desc').limit(12).execute(),
        errors: await trx.selectFrom('ops.error_log').select(['at', 'level', 'code', 'message', 'staff_hash']).orderBy('id', 'desc').limit(50).execute(),
        commands: await trx.selectFrom('ops.command_queue').select(['id', 'command', 'requested_at', 'picked_at', 'finished_at', 'ok', 'message']).orderBy('id', 'desc').limit(20).execute(),
        accrualRuns: await trx.selectFrom('leave.accrual_run').select(['run_for', 'started_at', 'finished_at', 'ok', 'inserted_count', 'message']).orderBy('id', 'desc').limit(10).execute(),
        accessLogChain: (await sql<{ ok: boolean; checked: string; broken_id: string | null; reason: string | null }>`SELECT * FROM ops.verify_access_log_chain()`.execute(trx)).rows[0],
      };
    });
  });

  /** 최근 로그(6.4): 에러·경고(ops.error_log) + 로그인·내보내기(접속 기록). 개인정보 가림, 같은 것은 묶음 */
  app.get('/api/ops/logs', async (req) => {
    requireAuth(req, ['owner']);
    const q = parse(z.object({ type: z.enum(['all', 'error', 'warn', 'login', 'export']).default('all') }), req.query);
    return inTx(db, dbContext(req), async (trx) => {
      const entries: LogEntry[] = [];
      if (q.type === 'all' || q.type === 'error' || q.type === 'warn') {
        let e = trx.selectFrom('ops.error_log').select(['at', 'level', 'code', 'message']).orderBy('id', 'desc').limit(100);
        if (q.type !== 'all') e = e.where('level', '=', q.type);
        for (const r of await e.execute()) entries.push({ at: new Date(r.at).toISOString(), kind: r.level as 'error' | 'warn', code: r.code, message: maskPii(r.message) });
      }
      if (q.type === 'all' || q.type === 'login' || q.type === 'export') {
        const events = q.type === 'export' ? ['export'] : q.type === 'login' ? LOGIN_EVENTS : [...LOGIN_EVENTS, 'export'];
        const rows = await trx
          .selectFrom('ops.access_log as l')
          .leftJoin('core.device as dv', 'dv.id', 'l.device_id')
          .leftJoin('core.account as ac', 'ac.id', 'l.account_id')
          .select(['l.at', 'l.event', 'l.target', 'dv.name as device', 'ac.role'])
          .where('l.event', 'in', events)
          .orderBy('l.id', 'desc')
          .limit(100)
          .execute();
        for (const r of rows) {
          // 이름·아이디는 남기지 않고 역할·기기만(개인정보 가림)
          const who = [r.role ? ROLE_LABEL[r.role] ?? r.role : null, r.device].filter(Boolean).join(' · ');
          const what = r.event === 'export' ? `내보내기(${maskPii(r.target ?? '')})` : EVENT_LABEL[r.event] ?? r.event;
          entries.push({ at: new Date(r.at).toISOString(), kind: r.event === 'export' ? 'export' : 'login', code: r.event, message: who ? `${what} — ${who}` : what });
        }
      }
      entries.sort((a, b) => (a.at < b.at ? 1 : -1));
      const recent = entries.slice(0, 100);
      return { total: recent.length, groups: groupLogs(recent) };
    });
  });

  /** 분기 복원 리허설 수동 기록(6.5) — DB 함수가 날짜·시간·결과를 검사 */
  app.post('/api/ops/rehearsal', async (req) => {
    requireAuth(req, ['owner']);
    const body = parse(z.object({ date: isoDate, durationMinutes: z.number().int().min(1).max(1440), ok: z.boolean(), note: z.string().trim().max(300).optional() }), req.body);
    return inTx(db, dbContext(req), async (trx) => ({
      id: (await sql<{ id: string }>`SELECT ops.record_rehearsal(${body.date}::date, ${body.durationMinutes}, ${body.ok}, ${body.note ?? null}) AS id`.execute(trx)).rows[0]!.id,
    }));
  });

  /** 원장 월간 점검 체크(6.3, 9.4 정기 점검표): 이번 달 한 번 */
  app.post('/api/ops/monthly-check', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(z.object({ note: z.string().trim().max(300).optional() }), req.body ?? {});
    const month = todayOf(deps).with({ day: 1 }).toString();
    return inTx(db, dbContext(req), async (trx) => {
      const done = await trx.selectFrom('ops.monthly_check').select('checked_at').where('month', '=', month).executeTakeFirst();
      if (done) return { month, checked_at: done.checked_at, already: true };
      const r = await trx.insertInto('ops.monthly_check').values({ month, checked_by: a.accountId, note: body.note ?? null }).returning(['month', 'checked_at']).executeTakeFirstOrThrow();
      await logAccess(trx, 'monthly_review_checked', month);
      return { ...r, already: false };
    });
  });

  app.get('/api/ops/access-log', async (req) => {
    requireAuth(req, ['owner']);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), event: z.string().max(40).optional() }), req.query);
    return inTx(db, dbContext(req), async (trx) => {
      let query = trx
        .selectFrom('ops.access_log as l')
        .leftJoin('core.device as d', 'd.id', 'l.device_id')
        .select(['l.id', 'l.at', 'l.account_id', 'd.name as device', 'l.event', 'l.target', 'l.detail'])
        .orderBy('l.id', 'desc')
        .limit(q.limit);
      if (q.event) query = query.where('l.event', '=', q.event);
      return { entries: await query.execute() };
    });
  });

  /** '지금 백업'·'지금 복원 시험': 대기열에 넣고, 호스트 실행기를 바로 깨운다(허용 목록 밖 명령은 DB가 거부, O5) */
  app.post('/api/ops/commands', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(z.object({ command: z.enum(['backup_now', 'restore_test_now']) }), req.body);
    const command = await inTx(db, dbContext(req), async (trx) =>
      trx.insertInto('ops.command_queue').values({ command: body.command, requested_by: a.accountId }).returning(['id', 'command', 'requested_at']).executeTakeFirstOrThrow(),
    );
    const signaled = await writeTriggerFile(deps.config.commandTriggerDir, 'q');
    if (!signaled && deps.config.mode === 'production') req.log.warn('명령 알림 파일을 쓰지 못했습니다. 다음 부팅에 대기열을 비웁니다.');
    return {
      command,
      note: '요청을 넣었습니다. 서버가 곧 실행하고, 결과가 이 화면에 표시됩니다.',
    };
  });

  /** 원장이 서버 상태 화면을 열면 감시를 한 번 돌린다. 화면은 이 요청 하나만 하고, 그 뒤 주기적으로 묻지 않는다. */
  app.post('/api/ops/health-refresh', async (req) => {
    requireAuth(req, ['owner']);
    const latestAgentId = () =>
      inTx(db, dbContext(req), async (trx) => {
        const row = (await sql<{ id: string }>`SELECT id::text AS id FROM ops.health_snapshot WHERE metrics ->> 'agent' = 'ops-agent' ORDER BY id DESC LIMIT 1`.execute(trx)).rows[0];
        return row?.id ?? null;
      });
    const started = await writeTriggerFile(deps.config.opsAgentTriggerDir, 'force');
    if (!started || deps.config.opsAgentRefreshWaitMs <= 0) return { started };
    const before = await latestAgentId();
    const deadline = Date.now() + deps.config.opsAgentRefreshWaitMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const nowId = await latestAgentId();
      if (nowId && nowId !== before) return { started: true };
    }
    return { started: true, pending: true };
  });
}

const LOGIN_EVENTS = ['login', 'login_failed', 'account_locked'];
const EVENT_LABEL: Record<string, string> = { login: '로그인', login_failed: '로그인 실패', account_locked: '계정 잠김' };
const ROLE_LABEL: Record<string, string> = { owner: '원장', desk: '데스크', staff: '직원' };

/** 핵심 지표(6.3) */
async function indicators(trx: Trx, today: string, now: Date) {
  const staff = await trx.selectFrom('core.staff').select(['id']).where('status', '=', 'active').execute();
  const pending = await trx.selectFrom('leave.request').select(['requested_at']).where('status', '=', 'pending').orderBy('requested_at').execute();
  const todayLeave = await trx.selectFrom('leave.request').select(sql<number>`count(*)::int`.as('n')).where('status', '=', 'approved').where('leave_date', '=', today).executeTakeFirstOrThrow();
  const working = await trx
    .selectFrom('attendance.daily_record')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('work_date', '=', today)
    .where('clock_in', 'is not', null)
    .where('clock_out', 'is', null)
    .executeTakeFirstOrThrow();
  // 이번 주(월요일~어제) 소정근로일인데 출퇴근도 연차도 없는 칸
  let missing = 0;
  for (const s of staff) {
    const w = await weekReport(trx, s.id, d(today));
    missing += w.days.filter((x) => x.date.toString() < today && (x.scheduledMinutes ?? 0) > 0 && !x.clockIn && !x.clockOut && !x.leave).length;
  }
  const accounts = await trx.selectFrom('core.account').select(['locked_at', 'locked_until']).where('disabled_at', 'is', null).execute();
  const loginFailures = await trx
    .selectFrom('ops.access_log')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('event', '=', 'login_failed')
    .where('at', '>', new Date(now.getTime() - 86_400_000))
    .executeTakeFirstOrThrow();
  const month = d(today).with({ day: 1 }).toString();
  const check = await trx.selectFrom('ops.monthly_check').select('checked_at').where('month', '=', month).executeTakeFirst();
  return {
    activeStaff: staff.length,
    pendingCount: pending.length,
    oldestPendingDays: pending[0] ? Math.floor((now.getTime() - new Date(pending[0].requested_at).getTime()) / 86_400_000) : null,
    todayLeave: todayLeave.n,
    workingNow: working.n,
    missingThisWeek: missing,
    lockedAccounts: accounts.filter((a) => a.locked_at || (a.locked_until && new Date(a.locked_until) > now)).length,
    loginFailures24h: loginFailures.n,
    monthlyCheckDone: !!check,
  };
}
