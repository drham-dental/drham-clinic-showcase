// 직원 명부 (ToDo 4.8, P7·P15).
//
// - 기본 정보·연락처: 원장·데스크. 민감 정보(성별·생년월일·주소·이력·퇴직 사유): 원장만(데스크는 DB 권한 자체가 없음, P7).
//   원장이 민감 정보를 열면 접속 기록에 남는다.
// - 등록하면 무작위 초기 PIN과 QR 카드 토큰을 한 번만 보여 준다(DB에는 해시만). 카드 다시 인쇄 = 재발급(Q18).
// - 퇴사: 상태·마지막 근무일, 계정 비활성(PIN 즉시 사용 불가, P15), 카드 무효, 세션 종료, 미래 신청 취소, 퇴직 정산 미리 보기.
// - 출퇴근 사진 동의·거부·철회 기록(동의서 판, 보관 기간, 원본 위치).
// - 등록·수정·퇴사가 커밋된 뒤 직원 명부 파일(staff-roster.json, services/staffRoster.ts)을 다시 맞춘다. 실패해도 요청은 성공.
import { reconcileLedger } from '../services/reconcile.ts';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { addDays, citations, computeLeave, DEFAULT_TREATMENT, KIND_LABEL, settlementDueDate } from '@dental/engine';
import { DEFAULT_PIN_KIND, hashSecret, passwordProblems, randomPin, randomToken } from '@dental/security';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { inTx, parseDateRange, type Trx } from '../db/index.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { leaveView, loadLeaveInput, readStaffRow } from '../services/leave.ts';
import { queueDesiredPublish } from '../services/leaveSync.ts';
import { queueStaffRosterPublish } from '../services/staffRoster.ts';
import { JOB_TITLES } from '../jobs.ts';
import { isoDate, parse, uuid, z } from '../validate.ts';
import { lockStaff, parseDay, todayOf } from './common.ts';
import { reverseUseEntries } from './leave.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest();
const jobTitle = z.enum(JOB_TITLES);

const minutesWeek = z.array(z.number().int().min(0).max(1440)).length(7);
const TermInput = z.object({
  start: isoDate,
  employmentType: z.enum(['regular', 'part_time', 'fixed_term']),
  dailyMinutes: minutesWeek.refine((a) => a.some((m) => m > 0), '근무하는 요일이 하나 이상 있어야 합니다.'),
  dailyBreakMinutes: z.array(z.number().int().min(0).max(600)).length(7).nullable().optional(),
  contractEnd: isoDate.nullable().optional(),
  contractIssued: z.boolean().optional(),
});
const PrivateInput = z.object({
  gender: z.enum(['female', 'male', 'other']).nullable().optional(),
  birthDate: isoDate.nullable().optional(),
  address: z.string().trim().max(200).nullable().optional(),
  career: z.string().trim().max(1000).nullable().optional(),
});

/** 카드 토큰: QR에는 개인정보 없이 무작위 토큰만. DB에는 SHA-256만 */
async function issueCard(trx: Trx, staffId: string, issuedBy: string, replacesId: string | null = null): Promise<string> {
  const token = randomToken(24);
  await trx
    .insertInto('attendance.card')
    .values({ staff_id: staffId, medium: 'qr', token_hash: sha256(token), issued_by: issuedBy, replaces_id: replacesId })
    .execute();
  return token;
}

/**
 * 원장이 아닌 역할(데스크 공용 계정·직원·중간관리자)에게 /api/staff·/api/staff/:id(다른 직원)로 주는 칸 전부(3-e·10-e, 2026-11-26).
 * 입사일·근로조건·연차 없음·겹침 제외·일당/시급 표시·보상반차 대상·중간관리자 표시·마지막 근무일은 주지 않는다.
 */
export const NON_OWNER_STAFF_FIELDS = ['id', 'name', 'job_title', 'phone', 'status'] as const;

export function registerStaffRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, clock } = deps;

  app.get('/api/staff', async (req) => {
    const a = requireAuth(req);
    // leave=1: 연차 화면용 목록(연차 없음 직원 빼기). 기본값은 예전 그대로(메신저·출퇴근 등은 계속 모든 직원을 받는다)
    const q = parse(z.object({ status: z.enum(['active', 'retired', 'all']).default('active'), leave: z.enum(['1']).optional() }), req.query);
    const today = todayOf(deps).toString();
    return inTx(db, dbContext(req), async (trx) => {
      // 원장이 아니면(데스크 공용 계정·직원·중간관리자) 이 다섯 칸만(3-e·10-e, 2026-11-26). 칸은 서버가 고르고,
      // DB 도 데스크에게는 core.staff 의 일부 칸만, 직원에게는 본인 행만 준다(0052). 중간관리자 대상 목록은 /api/leave/proxy/staff.
      if (a.role !== 'owner') {
        let basic = trx.selectFrom('core.staff').select(NON_OWNER_STAFF_FIELDS).orderBy('name');
        if (q.status !== 'all') basic = basic.where('status', '=', q.status);
        return { staff: await basic.execute() };
      }
      let query = trx
        .selectFrom('core.staff as s')
        .leftJoin('core.work_term as w', (j) => j.onRef('w.staff_id', '=', 's.id').on(sql<boolean>`w.period @> ${today}::date AND w.deleted_at IS NULL`))
        .select([
          's.id',
          's.name',
          's.job_title',
          's.hire_date',
          's.phone',
          's.status',
          's.last_work_date',
          's.leave_exempt',
          's.daily_attendance',
          's.leave_overlap_exempt',
          's.hourly_hours_sum',
          's.compensatory_half_day_eligible',
          's.can_request_leave_for_others',
          'w.employment_type',
          'w.weekly_minutes',
        ])
        .orderBy('s.name');
      if (q.status !== 'all') query = query.where('s.status', '=', q.status);
      // 퇴사 3년 뒤 원장 승인으로 자료를 지운 직원(Q29 ③)은 퇴사자 목록에서 뺀다(이름도 '삭제된 직원'뿐)
      if (q.status === 'retired') {
        query = query.where((eb) => eb.not(eb.exists(eb.selectFrom('ops.staff_retention_case as rc').select('rc.staff_id').whereRef('rc.staff_id', '=', 's.id').where('rc.status', '=', 'erased'))));
      }
      if (q.leave) query = query.where('s.leave_exempt', '=', false);
      const rows = await query.execute();
      // 원장: 잠금·초기 PIN·사진 동의 상태
      const accounts = await trx.selectFrom('core.account').select(['staff_id', 'role', 'locked_at', 'locked_until', 'pin_is_initial', 'login_id']).where('disabled_at', 'is', null).execute();
      const consents = await trx.selectFrom('core.privacy_consent').select(['staff_id', 'decision']).where('purpose', '=', 'attendance_photo').where('withdrawn_on', 'is', null).execute();
      return {
        staff: rows.map((r) => {
          const accs = accounts.filter((x) => x.staff_id === r.id);
          return {
            ...r,
            locked: accs.some((x) => x.locked_at || (x.locked_until && new Date(x.locked_until) > clock())),
            pinIsInitial: accs.some((x) => x.role === 'staff' && x.pin_is_initial),
            deskLoginId: accs.find((x) => x.role === 'desk')?.login_id ?? null,
            photoConsent: consents.find((c) => c.staff_id === r.id)?.decision ?? 'none',
          };
        }),
      };
    });
  });

  /**
   * 보상반차 대상 한 번에 저장. 재직 직원 중 넘어온 id만 켜고 나머지는 끈다.
   * 실제로 바뀐 직원마다 접속 기록을 남긴다(직원 상세 토글과 같은 이벤트).
   */
  app.put('/api/staff/compensatory-eligibility', async (req) => {
    requireAuth(req, ['owner']);
    const body = parse(z.object({ staffIds: z.array(uuid).max(500) }), req.body);
    const wanted = new Set(body.staffIds);
    return inTx(db, dbContext(req), async (trx) => {
      const active = await trx.selectFrom('core.staff').select(['id', 'compensatory_half_day_eligible']).where('status', '=', 'active').execute();
      const known = new Set(active.map((s) => s.id));
      for (const id of wanted) {
        if (!known.has(id)) throw badRequest('재직 중인 직원만 보상반차 대상으로 고를 수 있습니다.');
      }
      let changed = 0;
      for (const s of active) {
        const next = wanted.has(s.id);
        if (next === s.compensatory_half_day_eligible) continue;
        await trx.updateTable('core.staff').set({ compensatory_half_day_eligible: next, updated_at: clock() }).where('id', '=', s.id).execute();
        await logAccess(trx, 'compensatory_half_day_eligible_changed', `core.staff:${s.id}`, { compensatory_half_day_eligible: next });
        changed += 1;
      }
      return { ok: true, changed };
    });
  });

  /** 직원 상세. 민감 정보는 원장만(열람 기록), 직원은 본인 것 */
  app.get('/api/staff/:id', async (req) => {
    const a = requireAuth(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    // 직원: 본인 것만. 데스크 공용 계정: 다른 직원은 /api/staff 와 같은 다섯 칸만(3-e·10-e) — 근로조건 이력은 주지 않는다.
    // 데스크 계정에 연결된 본인 행은 정의자 함수로(readStaffRow, 0052 9).
    if (a.role === 'staff' && a.staffId !== id) throw notFound('직원');
    const deskOther = a.role === 'desk' && a.staffId !== id;
    return inTx(db, dbContext(req), async (trx) => {
      if (deskOther) {
        const basic = await trx.selectFrom('core.staff').select(NON_OWNER_STAFF_FIELDS).where('id', '=', id).executeTakeFirst();
        if (!basic) throw notFound('직원');
        return { staff: basic, terms: [] };
      }
      const s = await readStaffRow(trx, id);
      if (!s) throw notFound('직원');
      const terms = await trx
        .selectFrom('core.work_term')
        .select(['id', 'period', 'employment_type', 'daily_minutes', 'daily_break_minutes', 'weekly_minutes', 'contract_end', 'contract_issued'])
        .where('staff_id', '=', id)
        .where('deleted_at', 'is', null)
        .orderBy('period')
        .execute();
      const out: Record<string, unknown> = {
        staff: s,
        terms: terms.map((t) => ({ ...t, ...parseDateRange(t.period) })),
      };
      if (a.role === 'owner' || (a.role === 'staff' && a.staffId === id)) {
        out.private = (await trx.selectFrom('core.staff_private').selectAll().where('staff_id', '=', id).executeTakeFirst()) ?? null;
        if (a.role === 'owner') await logAccess(trx, 'view_sensitive', `staff:${id}`);
      }
      if (a.role === 'owner') {
        out.consents = await trx
          .selectFrom('core.privacy_consent')
          .select(['id', 'decision', 'consent_version', 'consented_on', 'retention_days', 'document_location', 'attachment_ref', 'withdrawn_on'])
          .where('staff_id', '=', id)
          .orderBy('recorded_at', 'desc')
          .execute();
        out.cards = await trx.selectFrom('attendance.card').select(['id', 'medium', 'issued_at', 'issued_by', 'revoked_at', 'revoke_reason', 'replaces_id']).where('staff_id', '=', id).orderBy('issued_at', 'desc').execute();
      }
      return out;
    });
  });

  /** 직원 등록: 기본·민감 정보, 첫 근로조건, 직원 계정(무작위 PIN), QR 카드. PIN·카드 토큰은 이 응답에서 한 번만 */
  app.post('/api/staff', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(40),
        jobTitle,
        hireDate: isoDate,
        phone: z.string().trim().max(20).nullable().optional(),
        private: PrivateInput.optional(),
        term: TermInput.omit({ start: true }),
      }),
      req.body,
    );
    const pin = randomPin();
    const pinHash = await hashSecret(pin);
    const created = await inTx(db, dbContext(req), async (trx) => {
      const s = await trx
        .insertInto('core.staff')
        .values({ name: body.name, job_title: body.jobTitle, hire_date: body.hireDate, phone: body.phone ?? null })
        .returning(['id', 'name'])
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('core.staff_private')
        .values({
          staff_id: s.id,
          gender: body.private?.gender ?? null,
          birth_date: body.private?.birthDate ?? null,
          address: body.private?.address ?? null,
          career: body.private?.career ?? null,
        })
        .execute();
      await insertTerm(trx, s.id, { ...body.term, start: body.hireDate });
      await trx.insertInto('core.account').values({ staff_id: s.id, role: 'staff', pin_hash: pinHash, pin_is_initial: true }).execute();
      const cardToken = await issueCard(trx, s.id, a.accountId);
      return {
        staff: s,
        initialPin: pin,
        cardToken,
        note: '초기 PIN과 QR 카드는 지금 한 번만 보입니다. 카드를 인쇄하고 PIN을 직원에게 전달하세요(첫 로그인 뒤 바꾸도록 안내).',
      };
    });
    // 커밋 뒤. 기다리지 않고, 실패해도 응답은 그대로
    void queueStaffRosterPublish(deps, app.log);
    return created;
  });

  async function insertTerm(trx: Trx, staffId: string, t: z.infer<typeof TermInput>): Promise<void> {
    if (t.employmentType === 'fixed_term' && !t.contractEnd) throw badRequest('기간제는 계약 종료일이 필요합니다.');
    await trx
      .insertInto('core.work_term')
      .values({
        staff_id: staffId,
        period: sql<string>`daterange(${t.start}::date, NULL, '[)')`,
        employment_type: t.employmentType,
        daily_minutes: t.dailyMinutes,
        daily_break_minutes: t.dailyBreakMinutes ?? null,
        contract_end: t.contractEnd ?? null,
        contract_issued: t.contractIssued ?? false,
      })
      .execute();
  }

  app.patch('/api/staff/:id', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(40).optional(),
        jobTitle: jobTitle.optional(),
        phone: z.string().trim().max(20).nullable().optional(),
        private: PrivateInput.optional(),
        leaveExempt: z.boolean().optional(),
        dailyAttendance: z.boolean().optional(),
        leaveOverlapExempt: z.boolean().optional(),
        hourlyHoursSum: z.boolean().optional(),
        canRequestLeaveForOthers: z.boolean().optional(),
        compensatoryHalfDayEligible: z.boolean().optional(),
      }),
      req.body,
    );
    const updated = await inTx(db, dbContext(req), async (trx) => {
      const set: Record<string, unknown> = { updated_at: clock() };
      if (body.leaveExempt !== undefined) {
        // 연차 없음(일당 페이닥터 등, 2026-10-28 원장님). 바꿀 때마다 접속 기록에 남긴다
        set.leave_exempt = body.leaveExempt;
        await logAccess(trx, 'leave_exempt_changed', `core.staff:${id}`, { leave_exempt: body.leaveExempt });
      }
      if (body.dailyAttendance !== undefined) {
        // 출근일수 관리(일당): 달력 표시 + 카드 출근으로 월 출근일 집계(2026-10-29 원장님)
        set.daily_attendance = body.dailyAttendance;
        await logAccess(trx, 'daily_attendance_changed', `core.staff:${id}`, { daily_attendance: body.dailyAttendance });
      }
      if (body.leaveOverlapExempt !== undefined) {
        // 연차 겹침 알림 제외(예: 기공사, 2026-10-29 원장님)
        set.leave_overlap_exempt = body.leaveOverlapExempt;
        await logAccess(trx, 'leave_overlap_exempt_changed', `core.staff:${id}`, { leave_overlap_exempt: body.leaveOverlapExempt });
      }
      if (body.hourlyHoursSum !== undefined) {
        // 근로시간 합산(시급): 출퇴근 기록으로 월 근무시간 합산·급여일 보고(2026-10-29 16:26 원장님)
        set.hourly_hours_sum = body.hourlyHoursSum;
        await logAccess(trx, 'hourly_hours_sum_changed', `core.staff:${id}`, { hourly_hours_sum: body.hourlyHoursSum });
      }
      if (body.canRequestLeaveForOthers !== undefined) {
        // 다른 직원 연차 대리 신청(직원 개인). 바꿀 때마다 접속 기록에 남긴다
        set.can_request_leave_for_others = body.canRequestLeaveForOthers;
        await logAccess(trx, 'can_request_leave_for_others_changed', `core.staff:${id}`, { can_request_leave_for_others: body.canRequestLeaveForOthers });
      }
      if (body.compensatoryHalfDayEligible !== undefined) {
        set.compensatory_half_day_eligible = body.compensatoryHalfDayEligible;
        await logAccess(trx, 'compensatory_half_day_eligible_changed', `core.staff:${id}`, {
          compensatory_half_day_eligible: body.compensatoryHalfDayEligible,
        });
      }
      if (body.name !== undefined) set.name = body.name;
      if (body.jobTitle !== undefined) set.job_title = body.jobTitle;
      if (body.phone !== undefined) set.phone = body.phone;
      const r = await trx.updateTable('core.staff').set(set).where('id', '=', id).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw notFound('직원');
      if (body.private) {
        const p = body.private;
        const values = {
          ...(p.gender !== undefined ? { gender: p.gender } : {}),
          ...(p.birthDate !== undefined ? { birth_date: p.birthDate } : {}),
          ...(p.address !== undefined ? { address: p.address } : {}),
          ...(p.career !== undefined ? { career: p.career } : {}),
        };
        if (Object.keys(values).length) {
          await trx.insertInto('core.staff_private').values({ staff_id: id, ...values }).onConflict((oc) => oc.column('staff_id').doUpdateSet(values)).execute();
        }
      }
      return { ok: true };
    });
    // 커밋 뒤. 이름·직종이 그대로면 파일은 다시 쓰지 않는다
    void queueStaffRosterPublish(deps, app.log);
    return updated;
  });

  /** 근로조건 변경: 새 조건 시작일 전날로 지금 조건을 끝내고 새 조건을 더한다(이력 보존) */
  app.post('/api/staff/:id/terms', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(TermInput, req.body);
    return inTx(db, dbContext(req), async (trx) => {
      await lockStaff(trx, id);
      const cur = await trx
        .selectFrom('core.work_term')
        .select(['id', 'period'])
        .where('staff_id', '=', id)
        .where('deleted_at', 'is', null)
        .where(sql<boolean>`period @> ${body.start}::date`)
        .executeTakeFirst();
      if (!cur) throw conflict('no_current_term', '그 날짜에 적용 중인 근로조건이 없습니다(입사일 이후 날짜인지 확인).');
      if (parseDateRange(cur.period).start === body.start) throw conflict('same_start', '같은 날 시작하는 근로조건이 이미 있습니다.');
      await trx
        .updateTable('core.work_term')
        .set({ period: sql<string>`daterange(lower(period), ${body.start}::date, '[)')` })
        .where('id', '=', cur.id)
        .execute();
      await insertTerm(trx, id, body);
      // 소급 변경이면 이미 기록된 발생·사용이 달라진다 → 통장 대조(정정 기록, PR-3)
      const reconciled = await reconcileLedger(trx, id, todayOf(deps), { reason: '근로조건 변경', createdBy: a.accountId });
      return { ok: true, reconciled };
    });
  });

  /**
   * 근로조건 이력 삭제(2026-10-28 원장님). 근로기준법 제42조(3년 보존) 때문에 행은 남기고 삭제 표시만 한다.
   * 지운 기간은 바로 앞 이력이 이어받는다. 첫(입사) 이력은 지울 수 없다. 연차·근무시간은 남은 이력으로 다시 계산된다.
   */
  app.post('/api/staff/:id/terms/:termId/delete', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id, termId } = parse(z.object({ id: uuid, termId: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      await lockStaff(trx, id);
      const staff = await trx.selectFrom('core.staff').select('status').where('id', '=', id).executeTakeFirst();
      if (!staff) throw notFound('직원');
      if (staff.status !== 'active') throw conflict('retired_history', '퇴사한 직원의 기록은 지우지 않습니다.');
      const live = await trx
        .selectFrom('core.work_term')
        .select(['id', 'period', 'employment_type', 'weekly_minutes'])
        .where('staff_id', '=', id)
        .where('deleted_at', 'is', null)
        .orderBy(sql`lower(period)`)
        .execute();
      const i = live.findIndex((t) => t.id === termId);
      if (i < 0) throw notFound('근로조건 이력');
      if (i === 0) throw conflict('first_term', '입사 때 근로조건(첫 이력)은 지울 수 없습니다. 내용이 틀렸다면 새 근로조건으로 바꿔 주세요.');
      const t = live[i]!;
      const prev = live[i - 1]!;
      const r = parseDateRange(t.period);
      await trx.updateTable('core.work_term').set({ deleted_at: clock(), deleted_by: a.accountId }).where('id', '=', t.id).execute();
      await trx
        .updateTable('core.work_term')
        .set({ period: sql<string>`daterange(lower(period), upper(${t.period}::daterange), '[)')` })
        .where('id', '=', prev.id)
        .execute();
      await logAccess(trx, 'work_term_deleted', `core.work_term:${t.id}`, {
        staff_id: id,
        start: r.start,
        end: r.end,
        employment_type: t.employment_type,
        weekly_minutes: t.weekly_minutes,
        extended_term: prev.id,
      });
      const reconciled = await reconcileLedger(trx, id, todayOf(deps), { reason: '근로조건 이력 삭제', createdBy: a.accountId });
      return { ok: true, reconciled };
    });
  });

  /** 퇴사자 기록. 연차 신청·정산은 지우지 않고 다시 계산해 보여 준다. 재직 중이면 거절 */
  /**
   * 출근율 예외(결근·무급휴직·업무상 재해 휴업 등) 입력·목록(원장만, 리뷰 수정 1차 PR-3).
   * 지난 날짜 소급 입력이면 이미 기록된 월 개근 발생·1년 발생이 달라진다 → 같은 요청에서 통장 대조(정정 기록).
   * 처리(결근/출근 간주/소정근로일 제외)는 비우면 종류별 기본값(엔진 DEFAULT_TREATMENT). 메모에 병명 등 건강 정보는 적지 않는다.
   */
  app.get('/api/staff/:id/exceptions', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => ({
      exceptions: (
        await trx.selectFrom('leave.attendance_exception').select(['id', 'period', 'kind', 'treatment', 'note']).where('staff_id', '=', id).orderBy(sql`lower(period)`).execute()
      ).map((e) => ({ ...e, ...parseDateRange(e.period) })),
    }));
  });

  app.post('/api/staff/:id/exceptions', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(
      z.object({
        start: isoDate,
        end: isoDate,
        kind: z.enum(['absence', 'unpaid_leave', 'industrial_accident', 'maternity_leave', 'parental_leave', 'childcare_reduction', 'pregnancy_reduction']),
        treatment: z.enum(['absent', 'deemed', 'excluded']).optional(),
        note: z.string().trim().max(200).optional(),
      }),
      req.body,
    );
    if (body.end < body.start) throw badRequest('끝 날짜가 시작 날짜보다 빠릅니다.');
    return inTx(db, dbContext(req), async (trx) => {
      await lockStaff(trx, id);
      const row = await trx
        .insertInto('leave.attendance_exception')
        .values({
          staff_id: id,
          period: sql<string>`daterange(${body.start}::date, ${body.end}::date, '[]')`,
          kind: body.kind,
          treatment: body.treatment ?? DEFAULT_TREATMENT[body.kind],
          note: body.note || null,
          created_by: a.accountId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const reconciled = await reconcileLedger(trx, id, todayOf(deps), { reason: `출근율 예외 입력(${body.start}~${body.end})`, createdBy: a.accountId });
      return { exception: { id: row.id }, reconciled };
    });
  });

  app.get('/api/staff/:id/alumni', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      const s = await trx
        .selectFrom('core.staff')
        .select(['id', 'name', 'job_title', 'hire_date', 'status', 'last_work_date'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!s) throw notFound('직원');
      if (s.status !== 'retired' || !s.last_work_date) throw conflict('not_retired', '퇴사 처리된 직원만 볼 수 있습니다.');
      const leave = await trx
        .selectFrom('leave.request')
        .select(['id', sql<string>`leave_date::text`.as('leave_date'), 'unit', 'minutes', 'status'])
        .where('staff_id', '=', id)
        .orderBy('leave_date', 'desc')
        .execute();
      const retireDay = addDays(parseDay(s.last_work_date), 1);
      const result = computeLeave(await loadLeaveInput(trx, id, { includePending: false }), retireDay);
      return {
        staff: {
          id: s.id,
          name: s.name,
          jobTitle: s.job_title,
          hireDate: s.hire_date,
          lastWorkDate: s.last_work_date,
          retirementDate: retireDay.toString(),
        },
        leave: leave.map((r) => ({ id: r.id, leaveDate: r.leave_date, unit: r.unit, minutes: r.minutes, status: r.status })),
        settlement: {
          settlementMinutes: result.payable.settlementMinutes,
          expiredPayableMinutes: result.payable.expiredMinutes,
          paymentDueDate: settlementDueDate(retireDay).toString(),
        },
      };
    });
  });

  /** 퇴사 처리 + 퇴직 정산 미리 보기 */
  app.post('/api/staff/:id/retire', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ lastWorkDate: isoDate, reason: z.string().trim().max(200).optional() }), req.body);
    const last = parseDay(body.lastWorkDate);
    const now = clock();
    const retired = await inTx(db, dbContext(req), async (trx) => {
      await lockStaff(trx, id);
      const s = await trx.selectFrom('core.staff').select(['id', 'name', 'status', 'hire_date']).where('id', '=', id).executeTakeFirst();
      if (!s) throw notFound('직원');
      if (s.status === 'retired') throw conflict('already_retired', '이미 퇴사 처리된 직원입니다.');
      if (body.lastWorkDate < s.hire_date) throw badRequest('마지막 근무일이 입사일보다 빠릅니다.');
      // 퇴사 처리는 계정을 바로 막으므로, 마지막 근무일 당일이나 그 뒤에 한다(미리 처리하면 남은 근무일에 출퇴근·로그인이 막힘)
      if (body.lastWorkDate > todayOf(deps).toString()) {
        throw conflict('future_last_day', '퇴사 처리는 마지막 근무일 당일이나 그 뒤에 해 주세요. 미리 처리하면 남은 근무일에 출퇴근·로그인이 막힙니다.');
      }
      await trx.updateTable('core.staff').set({ status: 'retired', last_work_date: body.lastWorkDate, updated_at: now }).where('id', '=', id).execute();
      if (body.reason) {
        await trx
          .insertInto('core.staff_private')
          .values({ staff_id: id, retirement_reason: body.reason })
          .onConflict((oc) => oc.column('staff_id').doUpdateSet({ retirement_reason: body.reason }))
          .execute();
      }
      // 마지막 근무일 다음 날로 근로조건을 끝낸다
      const day = addDays(last, 1).toString();
      await trx
        .updateTable('core.work_term')
        .set({ period: sql<string>`daterange(lower(period), ${day}::date, '[)')` })
        .where('staff_id', '=', id)
        .where('deleted_at', 'is', null)
        .where(sql<boolean>`period @> ${body.lastWorkDate}::date AND (upper_inf(period) OR upper(period) > ${day}::date)`)
        .execute();
      // 마지막 근무일 뒤의 신청은 취소(승인 건은 통장 정정)
      const future = await trx
        .selectFrom('leave.request')
        .select(['id', 'status'])
        .where('staff_id', '=', id)
        .where('leave_date', '>', body.lastWorkDate)
        .where('status', 'in', ['pending', 'approved', 'reschedule_requested'])
        .execute();
      for (const r of future) {
        await trx.updateTable('leave.request').set({ status: 'cancelled_by_owner', decided_by: a.accountId, decided_at: now }).where('id', '=', r.id).execute();
        if (r.status === 'approved') await reverseUseEntries(trx, r.id, id, todayOf(deps).toString(), a.accountId);
      }
      const accounts = await trx.updateTable('core.account').set({ disabled_at: now }).where('staff_id', '=', id).where('disabled_at', 'is', null).returning('id').execute();
      if (accounts.length) {
        await trx.updateTable('core.session').set({ revoked_at: now }).where('account_id', 'in', accounts.map((x) => x.id)).where('revoked_at', 'is', null).execute();
      }
      const cards = await trx.updateTable('attendance.card').set({ revoked_at: now, revoke_reason: '퇴사' }).where('staff_id', '=', id).where('revoked_at', 'is', null).executeTakeFirst();

      // 퇴사일(지난 날짜 소급 포함) 뒤로 생긴 발생·사용을 통장에서 정정(PR-3)
      await reconcileLedger(trx, id, todayOf(deps), { reason: '퇴사일 입력', createdBy: a.accountId });
      // 퇴직 정산(엔진): 퇴직일 = 마지막 근무일 다음 날
      const retireDay = addDays(last, 1);
      const result = computeLeave(await loadLeaveInput(trx, id, { includePending: false }), retireDay);
      // 지급 기한(Q14 결정 완료 2026-10-21): 퇴직일로부터 14일 이내. 당사자 합의로 연장 가능 — 기한이 다가오면 원장 홈에 알림
      const dueDate = settlementDueDate(retireDay);
      return {
        accountsDisabled: accounts.length,
        cardsRevoked: Number(cards.numUpdatedRows),
        requestsCancelled: future.length,
        settlement: {
          retirementDate: retireDay,
          settlementMinutes: result.payable.settlementMinutes,
          expiredPayableMinutes: result.payable.expiredMinutes,
          leave: leaveView(result),
          entries: result.events
            .filter((e) => e.kind === 'settle_payable' || e.kind === 'expire_payable')
            .map((e) => ({ date: e.date, kind: e.kind, label: KIND_LABEL[e.kind], minutes: e.minutes, explanation: e.explanation })),
          paymentDueDate: dueDate,
          paymentDueNote: `퇴직일(${retireDay.toString()})로부터 14일 이내, ${dueDate.toString()}까지 지급합니다. 특별한 사정이 있으면 직원과 합의해 기일을 연장할 수 있습니다. 기한 7일 전부터 원장 홈에 알림이 뜹니다.`,
          legalCitations: citations(['ART36', 'RETIREMENT_PAY_9'], retireDay),
          reviewReasons: [],
        },
      };
    });
    queueDesiredPublish(deps, app.log);
    void queueStaffRosterPublish(deps, app.log);
    return retired;
  });

  /** PIN 초기화: 새 무작위 PIN(한 번만 보임), 잠금도 풀림 */
  app.post('/api/staff/:id/pin-reset', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const pin = randomPin();
    const hash = await hashSecret(pin);
    await inTx(db, dbContext(req), async (trx) => {
      const r = await trx
        .updateTable('core.account')
        .set({ pin_hash: hash, pin_kind: DEFAULT_PIN_KIND, pin_is_initial: true, failed_attempts: 0, locked_at: null })
        .where('staff_id', '=', id)
        .where('role', '=', 'staff')
        .where('disabled_at', 'is', null)
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw notFound('사용 중인 직원 계정');
      await logAccess(trx, 'account_unlocked', `staff:${id}`, { pin_reset: true });
    });
    return { initialPin: pin, note: '새 PIN은 지금 한 번만 보입니다.' };
  });

  /** 잠금 해제(원장만, P5) */
  app.post('/api/staff/:id/unlock', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      const r = await trx
        .updateTable('core.account')
        .set({ failed_attempts: 0, locked_at: null, locked_until: null })
        .where('staff_id', '=', id)
        .where('disabled_at', 'is', null)
        .executeTakeFirst();
      await logAccess(trx, 'account_unlocked', `staff:${id}`);
      return { unlocked: Number(r.numUpdatedRows) };
    });
  });

  /**
   * 카드 재발급(Q18 결정): 분실·파손이면 새 QR(새 토큰)을 만들고 기존 카드는 즉시 무효.
   * 이력: 기존 카드에 무효 시각·사유, 새 카드에 '어느 카드를 대신하는지'(replaces_id)와 발급자. 새 토큰은 한 번만 보임
   */
  app.post('/api/staff/:id/card', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ reason: z.enum(['분실', '파손', '기타']), note: z.string().trim().max(100).optional() }), req.body);
    const reason = body.note ? `${body.reason}: ${body.note}` : body.reason;
    return inTx(db, dbContext(req), async (trx) => {
      const s = await trx.selectFrom('core.staff').select(['status']).where('id', '=', id).executeTakeFirst();
      if (!s) throw notFound('직원');
      if (s.status !== 'active') throw conflict('retired', '퇴사한 직원에게는 카드를 발급하지 않습니다.');
      const old = await trx
        .updateTable('attendance.card')
        .set({ revoked_at: clock(), revoke_reason: reason })
        .where('staff_id', '=', id)
        .where('medium', '=', 'qr')
        .where('revoked_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      return {
        cardToken: await issueCard(trx, id, a.accountId, old?.id ?? null),
        replacedCardId: old?.id ?? null,
        note: '이전 카드는 지금부터 쓸 수 없습니다. 새 카드를 인쇄하세요(다시 인쇄하려면 다시 재발급).',
      };
    });
  });

  /** 데스크 계정 만들기(원장이 정한 첫 비밀번호 → 데스크가 첫 로그인 때 바꿈) */
  app.post('/api/staff/:id/desk-account', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ loginId: z.string().trim().regex(/^[a-z][a-z0-9_.-]{2,31}$/), password: z.string().min(1).max(256) }), req.body);
    const problems = passwordProblems(body.password, { loginId: body.loginId });
    if (problems.length) throw badRequest(`비밀번호를 바꿔 주세요: ${problems.join(' ')}`, { problems });
    const hash = await hashSecret(body.password);
    return inTx(db, dbContext(req), async (trx) => {
      await trx.insertInto('core.account').values({ staff_id: id, role: 'desk', login_id: body.loginId, password_hash: hash, must_change_password: true }).execute();
      return { ok: true };
    });
  });

  /** 출퇴근 사진 동의·거부 기록. 새 결정은 이전 결정을 끝내고(그날로) 새로 기록한다 */
  app.post('/api/staff/:id/consents', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(
      z.object({
        decision: z.enum(['consented', 'refused']),
        consentVersion: z.string().trim().min(1).max(40),
        decidedOn: isoDate,
        retentionDays: z.number().int().min(1).max(30).default(30),
        documentLocation: z.string().trim().max(100).nullable().optional(),
        attachmentRef: z.string().trim().max(200).nullable().optional(),
      }),
      req.body,
    );
    if (body.decision === 'consented' && !body.documentLocation) throw badRequest('동의서 원본 보관 위치를 적어 주세요.');
    return inTx(db, dbContext(req), async (trx) => {
      await trx
        .updateTable('core.privacy_consent')
        .set({ withdrawn_on: body.decidedOn, withdrawn_recorded_by: a.accountId, withdrawn_recorded_at: clock() })
        .where('staff_id', '=', id)
        .where('purpose', '=', 'attendance_photo')
        .where('withdrawn_on', 'is', null)
        .execute();
      return {
        consent: await trx
          .insertInto('core.privacy_consent')
          .values({
            staff_id: id,
            purpose: 'attendance_photo',
            decision: body.decision,
            consent_version: body.consentVersion,
            consented_on: body.decidedOn,
            retention_days: body.retentionDays,
            document_location: body.documentLocation ?? null,
            attachment_ref: body.attachmentRef ?? null,
            recorded_by: a.accountId,
          })
          .returning(['id', 'decision'])
          .executeTakeFirstOrThrow(),
      };
    });
  });

  /** 동의 철회: 기존 사진은 즉시 파기 대상(DB 트리거) */
  app.post('/api/staff/:id/consents/withdraw', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ withdrawnOn: isoDate }), req.body);
    return inTx(db, dbContext(req), async (trx) => {
      const r = await trx
        .updateTable('core.privacy_consent')
        .set({ withdrawn_on: body.withdrawnOn, withdrawn_recorded_by: a.accountId, withdrawn_recorded_at: clock() })
        .where('staff_id', '=', id)
        .where('purpose', '=', 'attendance_photo')
        .where('decision', '=', 'consented')
        .where('withdrawn_on', 'is', null)
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw notFound('유효한 사진 동의');
      return { ok: true, note: '이 직원의 기존 출퇴근 사진은 다음 파기 작업 때 지워집니다. 이후 출퇴근은 PIN + 원장 확인으로 처리됩니다.' };
    });
  });

}
