// 연차 신청·승인 (ToDo 4.5, Concept §4.8, 테스트 S1~S7).
//
// - 잔여/대기/신청 가능은 계산 엔진이 매번 계산한다(통장 + 신청). 신청 가능 = 잔여 − 대기.
// - 신청 전 검사: 대기분까지 반영해도 그날 쓸 연차가 있어야 접수(S2). 같은 직원의 신청은 한 번에 하나씩 처리.
// - 본인 신청·대리 신청 모두 오늘부터(2026-11-02 원장님: 당일 오후 반차 등). 지난 날짜는 거부(C11, S6). '거절'은 없고 승인 또는 시기변경 요청(사유 필수, S4).
// - 일괄 승인은 한 트랜잭션: 하나라도 문제가 있으면 아무것도 바꾸지 않는다(S3). 승인과 함께 통장에 '사용' 기록.
// - 승인된 신청은 원장만 취소(S5). 통장의 사용 기록은 지우지 않고 정정 기록을 더한다.
// - 권한표 B(리뷰 수정 1차 PR-2, 2026-11-26): 직원은 본인 확정 전·오늘 이후 건만 취소, 중간관리자는 본인이 넣은 대리 건만 같은 조건,
//   원장은 전부(사유는 묻지 않음 — 2026-11-27 원장님 "원장이 취소하는 경우 사유 묻지말아줘", 적으면 접속 기록에 남김). 확정·미래 건은 직원이 '취소 요청'만 남긴다(상태 그대로, 원장 대기함에 보임).
//   중간관리자 = 개인 직원 로그인 + 플래그 + 허용 자리(leave-roles.ts). 데스크 공용 계정은 대리·다른 직원 조회 불가.
//   취소·승인은 같은 순서로 잠근다: 직원 잠금(lockStaff, 직원 id 순) → 신청 행 FOR UPDATE → 상태를 조건에 넣어 UPDATE.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { addDays, balanceAsOf, checkRequest, computeLeave, daysText, EngineInputError, hoursText, isBefore, type LeaveUnit, type LeaveUsage, type PlainDate } from '@dental/engine';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { isLeaveManager, requireOwnerOrManager } from '../leave-roles.ts';
import { inTx, type Trx } from '../db/index.ts';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { compensatoryWeekPreview, recordConvertedHalfDayUses } from '../services/compensatory.ts';
import { leaveYearStart } from '../services/intro-start.ts';
import { ledgerRow, leaveView, loadLeaveInput, readStaffRow, registeredOn } from '../services/leave.ts';
import { leaveSummary, reconcileLedger } from '../services/reconcile.ts';
import { dentwebStatusLabel, leaveSyncNotFailed, loadWindowMarks, queueDesiredPublish, readLeaveStatus } from '../services/leaveSync.ts';
import { isoDate, parse, uuid, z } from '../validate.ts';
import { lockStaff, parseDay, todayOf } from './common.ts';

const UNIT = z.enum(['full', 'half_am', 'half_pm']);
/** 취소할 수 있는(아직 살아 있는) 신청 상태 */
const ACTIVE_STATUSES = ['pending', 'approved', 'reschedule_requested'];
export const UNIT_LABEL: Record<LeaveUnit, string> = { full: '종일', half_am: '오전 반차', half_pm: '오후 반차' };
export const STATUS_LABEL: Record<string, string> = {
  pending: '승인 대기',
  approved: '승인',
  reschedule_requested: '시기변경 요청',
  cancelled_by_staff: '직원 취소',
  cancelled_by_owner: '원장 취소',
};
export const CHANNEL_LABEL: Record<string, string> = { self: '본인', desk_proxy: '대리', art62_bulk: '휴무일 일괄' };

/** 승인 화면용. 대리 신청이면 '○○ 대리 신청', 아니면 null */
export function proxyRequestLabel(channel: string, requesterName: string | null | undefined): string | null {
  if (channel !== 'desk_proxy') return null;
  const name = requesterName?.trim();
  return name ? `${name} 대리 신청` : '대리 신청';
}

/** 승인된 신청의 통장 '사용' 기록을 정정(되돌림)한다 */
export async function reverseUseEntries(trx: Trx, requestId: string, staffId: string, today: string, accountId: string | null): Promise<number> {
  const uses = await trx
    .selectFrom('leave.ledger as l')
    .select(['l.id', 'l.entry_key', 'l.minutes'])
    .where('l.request_id', '=', requestId)
    .where('l.kind', '=', 'use')
    .where(({ not, exists, selectFrom }) => not(exists(selectFrom('leave.ledger as c').select('c.id').whereRef('c.reverses_id', '=', 'l.id'))))
    .execute();
  for (const u of uses) {
    await trx
      .insertInto('leave.ledger')
      .values({
        staff_id: staffId,
        entry_key: `${u.entry_key}|cancel`,
        kind: 'correction',
        effective_date: today,
        minutes: -u.minutes,
        reverses_id: u.id,
        request_id: requestId,
        explanation: '원장이 승인된 연차를 취소해 사용 기록을 되돌림',
        created_by: accountId,
      })
      .execute();
  }
  return uses.length;
}

/** 같은 날 쉬는 사람(신청 중 포함)이 이 인원 이상이면 '안내'. 설정 leave_overlap_notice_threshold, 기본 2 */
export const DEFAULT_OVERLAP_NOTICE = 2;
export async function overlapNoticeThreshold(trx: Trx): Promise<number> {
  const r = await trx.selectFrom('core.setting').select('value').where('key', '=', 'leave_overlap_notice_threshold').executeTakeFirst();
  const n = Number(r?.value);
  return Number.isInteger(n) && n >= 2 ? n : DEFAULT_OVERLAP_NOTICE;
}

export function registerLeaveRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, clock } = deps;
  const publishDentweb = () => queueDesiredPublish(deps, app.log);

  /**
   * 메신저 원장 자리 요약이 읽는 승인 대기 건수.
   * 같은 출처·세션 쿠키. 200 본문은 {"count":N} 만. 누르면 갈 화면은 /calendar?show=pending (이 응답에는 넣지 않는다).
   */
  app.get('/portal/api/leave/pending-count', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    requireAuth(req, ['owner']);
    const row = await inTx(db, dbContext(req), (trx) =>
      trx.selectFrom('leave.request').select(sql<number>`count(*)::int`.as('count')).where('status', '=', 'pending').executeTakeFirstOrThrow(),
    );
    return { count: row.count };
  });

  /** 내 연차(직원·데스크 본인) */
  app.get('/api/leave/me', async (req) => {
    const a = requireAuth(req, ['staff', 'desk']);
    if (!a.staffId) throw forbidden();
    return inTx(db, dbContext(req), async (trx) => staffLeave(trx, a.staffId!));
  });

  /** 직원 1명의 연차(원장·데스크). 직원 계정은 본인만(DB가 다른 직원 행을 보여 주지 않음, P8) */
  // 알바 법정 비례 연차(근로기준법 제18조 ③·별표2, 주 15시간 미만은 없음) — 원장님만 보는 미리 계산(2026-10-24 원장님 결정 5).
  // 설정(parttime_leave_enabled)이 꺼져 있으면 직원·데스크 화면과 신청에는 쓰지 않는다. 여기서는 설정을 켠 것처럼 계산만 하고
  // 통장(leave.ledger)에는 아무것도 쓰지 않는다. 정규직은 계산을 바꾸지 않으므로 applies: false.
  app.get('/api/leave/staff/:staffId/parttime-preview', async (req) => {
    requireAuth(req, ['owner']);
    const { staffId } = parse(z.object({ staffId: uuid }), req.params);
    const today = todayOf(deps);
    return inTx(db, dbContext(req), async (trx) => {
      const input = await loadLeaveInput(trx, staffId);
      const enabled = input.settings?.parttimeLeaveEnabled === true;
      if (computeLeave(input, today).leaveStatus !== 'parttime_disabled') return { applies: false, enabled };
      const r = computeLeave({ ...input, settings: { ...input.settings!, parttimeLeaveEnabled: true } }, today);
      return { applies: true, enabled, hiddenFromStaff: true, leave: leaveView(r) };
    });
  });

  app.get('/api/leave/staff/:staffId', async (req) => {
    const a = requireAuth(req);
    const { staffId } = parse(z.object({ staffId: uuid }), req.params);
    // 다른 직원의 연차 상세는 원장만. 데스크 공용 계정·중간관리자도 본인 것만(2026-11-26 Q1, 권한표 B)
    if (a.role !== 'owner' && staffId !== a.staffId) throw forbidden('다른 직원의 연차는 볼 수 없습니다.');
    return inTx(db, dbContext(req), async (trx) => staffLeave(trx, staffId, a.role === 'owner'));
  });

  async function staffLeave(trx: Trx, staffId: string, owner = false) {
    const today = todayOf(deps);
    // 잔여·사용의 단일 원천(PR-3): 통장 합계와 계산이 같은지(ledger.matches)도 함께
    const { input, view, staffName, ledger } = await leaveSummary(trx, staffId, today);
    // 앱에 등록된 날(서울 날짜) — 잔여 연차 설명 화면의 표시 시작점 기준(2026-10-28 원장님)
    // 데스크 계정 본인은 core.staff 의 등록 시각 칸을 직접 못 읽는다(0052 9) → readStaffRow
    const row = await readStaffRow(trx, staffId);
    const reg = row ? { registered_on: registeredOn(row.created_at) } : undefined;
    const requests = await trx
      .selectFrom('leave.request')
      .select(['id', 'leave_date', 'unit', 'minutes', 'status', 'channel', 'requested_at', 'reschedule_reason', 'decided_at', 'memo', 'deduct_on', 'cancel_requested_at',
        sql<string | null>`leave.requester_name(requested_by)`.as('requester_name')])
      .where('staff_id', '=', staffId)
      .orderBy('leave_date', 'desc')
      // 개수 제한 없음(2026-10-29 원장님: 연차 사용 내역은 해마다 모두 남겨 '지난 연차 보기'에서 자료로 쓴다)
      .execute();
    // 원장 연차상세: 그 직원의 활성 보상반차(지난·미래, 기한 없음) — 건마다 원장 [취소](2026-12-01). 연차 잔여와는 무관하다.
    // 직원·데스크 본인 연차상세에는 주지 않는다(취소·취소 요청 대상이 아님)
    const compensatory = owner
      ? (await trx
          .selectFrom('leave.compensatory_half_day')
          .select(['id', sql<string>`day::text`.as('day')])
          .where('staff_id', '=', staffId)
          .where('status', '=', 'active')
          .orderBy('day', 'desc')
          .execute())
      : undefined;
    return {
      ...(compensatory ? { compensatory } : {}),
      staffId,
      name: staffName,
      // 잔여 연차 설명 화면: 등록 당시 연차 연도 시작(1년 미만이면 입사일)부터 쌓아 보여 준다(2026-10-28 원장님)
      hireDate: input.employee.hireDate.toString(),
      registeredOn: reg?.registered_on ?? null,
      leave: view,
      ledger,
      requests: requests.map(({ requester_name, ...r }) => {
        const day = String(r.leave_date).slice(0, 10);
        const future = day >= today.toString();
        return {
          ...r,
          unitLabel: UNIT_LABEL[r.unit as LeaveUnit],
          statusLabel: STATUS_LABEL[r.status],
          channelLabel: CHANNEL_LABEL[r.channel],
          // 다른 사람이 넣은 건(desk_proxy 는 늘 본인 아닌 사람 — 중간관리자·원장): '대리 신청(신청자 이름)'
          proxyLabel: r.channel === 'desk_proxy' ? `대리 신청(${requester_name ?? '원장'})` : null,
          // 확정 전(대기·시기변경 요청)이고 오늘 이후면 본인이 바로 취소(권한표 B). 승인 건은 원장만(S5)
          cancellableBySelf: (r.status === 'pending' || r.status === 'reschedule_requested') && future,
          // 확정·미래 건은 '취소 요청'만(상태 그대로, 원장이 처리)
          cancelRequestable: r.status === 'approved' && future && !r.cancel_requested_at,
        };
      }),
    };
  }

  /**
   * 그 주 보상반차 안내. 저장하지 않는다.
   * used = 이미 쓴 보상반차라 승인되면 오전반차로 차감. future = 아직 안 쓴 보상반차는 승인되면 취소.
   */
  app.get('/api/leave/compensatory-week', async (req) => {
    const a = requireAuth(req, ['staff', 'desk', 'owner']);
    const q = parse(z.object({ date: isoDate, staffId: uuid.optional() }), req.query);
    return inTx(db, dbContext(req), async (trx) => {
      const staffId = q.staffId ?? a.staffId;
      if (!staffId) throw badRequest('어느 직원인지 골라 주세요.');
      if (a.role !== 'owner' && staffId !== a.staffId) await requireOwnerOrManager(trx, req, '다른 직원의 연차는 볼 수 없습니다.');
      return compensatoryWeekPreview(trx, staffId, q.date, todayOf(deps).toString());
    });
  });

  /**
   * 연차 신청. 직원·데스크: 본인(오늘부터). 대리(desk_proxy, 대기): 원장, 또는 중간관리자(개인 직원 로그인 + 플래그 + 허용 자리).
   * 데스크 공용 계정은 대리 불가(2026-11-26 Q1). 중간관리자에게는 대상 직원의 연차 내용 대신 '접수됨'만 돌려준다.
   */
  app.post('/api/leave/requests', async (req) => {
    const a = requireAuth(req, ['staff', 'desk', 'owner']);
    const body = parse(z.object({ staffId: uuid.optional(), date: isoDate, unit: UNIT, memo: z.string().trim().max(200).optional() }), req.body);
    const today = todayOf(deps);
    const date = parseDay(body.date);
    const forOther = !!body.staffId && body.staffId !== a.staffId;
    const staffId = forOther ? body.staffId : a.staffId;
    if (!staffId) throw badRequest('어느 직원의 연차인지 골라 주세요.');
    const created = await inTx(db, dbContext(req), async (trx) => {
      // 권한은 DB에서 읽는다. 화면을 숨기는 것만으로 막지 않는다.
      const as = forOther ? await requireOwnerOrManager(trx, req, '다른 직원의 연차는 원장님과 중간관리자(원장님이 지정한 직원의 개인 로그인)만 신청할 수 있습니다.') : null;
      if (as === 'manager') {
        const status = (await sql<{ status: string | null }>`SELECT core.staff_employment_status(${staffId}::uuid) AS status`.execute(trx)).rows[0]?.status ?? null;
        if (!status) throw notFound('직원');
        if (status !== 'active') throw badRequest('퇴사한 직원은 신청 대상이 아닙니다.');
      }
      if (isBefore(date, today)) throw badRequest('지난 날짜는 신청할 수 없습니다.');
      if (isBefore(addDays(today, 400), date)) throw badRequest('너무 먼 날짜입니다(400일 이내).');
      await lockStaff(trx, staffId);
      const via = as === 'manager' ? 'proxy' : 'rls';
      const input = await loadLeaveInput(trx, staffId, { via });
      const id = randomUUID();
      const usage = { id, date, unit: body.unit };
      const check = checkRequest(input, today, [usage]);
      if (!check.ok) {
        throw new ApiError(409, 'request_rejected', `신청할 수 없습니다: ${check.reasons.join(' ')}`, { reasons: check.reasons });
      }
      const row = await trx
        .insertInto('leave.request')
        .values({
          id,
          staff_id: staffId,
          leave_date: body.date,
          unit: body.unit,
          minutes: check.minutes,
          channel: forOther ? 'desk_proxy' : 'self',
          requested_by: a.accountId,
          requested_device: req.device!.id,
          memo: body.memo || null,
        })
        .returning(['id', 'status', 'channel', 'minutes'])
        .executeTakeFirstOrThrow();
      if (forOther) {
        // 감사 기록: 누가(계정·기기는 접속 기록이 문맥에서 채움), 대상 직원, 날짜, 단위
        await logAccess(trx, 'leave_proxy_requested', `leave.request:${id}`, { staff_id: staffId, date: body.date, unit: body.unit, by: as });
      }
      const request = { ...row, statusLabel: STATUS_LABEL[row.status], channelLabel: CHANNEL_LABEL[row.channel] };
      // 중간관리자: 대상 직원의 잔여·내역은 돌려주지 않는다(권한표 B)
      if (as === 'manager') return { request };
      const after = computeLeave(await loadLeaveInput(trx, staffId), today);
      return { request, leave: leaveView(after) };
    });
    return created;
  });

  /**
   * 중간관리자 화면(/calendar/manage)·보상반차 넣기: 대상 고르기 목록 — 재직 직원의 이름·직종·주 소정근로시간·연차 없음·보상반차 대상만
   * (0052 leave.proxy_targets, 연락처·이력 없음)
   */
  app.get('/api/leave/proxy/staff', async (req) => {
    requireAuth(req, ['staff', 'owner']);
    return inTx(db, dbContext(req), async (trx) => {
      await requireOwnerOrManager(trx, req, '중간관리자만 쓸 수 있습니다.');
      // 대상 고르기에 필요한 것만(3-e·10-e): 이름·직종·대리 연차 대상(leave_target)·보상반차 대상. 주 소정근로시간·연차 없음 값 자체는 주지 않는다
      const rows = await sql<{ id: string; name: string; job_title: string; leave_target: boolean; compensatory_half_day_eligible: boolean }>`SELECT * FROM leave.proxy_targets()`.execute(trx);
      return { staff: rows.rows };
    });
  });

  /**
   * 중간관리자 화면: 다른 직원의 '신청 가능 여부·부족분'만. 잔여·내역·사유는 돌려주지 않는다(권한표 B).
   * dates 는 쉼표로 나눈 날짜(최대 31개), unit 은 종일·반차.
   */
  app.get('/api/leave/proxy/availability', async (req) => {
    requireAuth(req, ['staff', 'owner']);
    const q = parse(
      z.object({ staffId: uuid, dates: z.string().regex(/^\d{4}-\d{2}-\d{2}(,\d{4}-\d{2}-\d{2}){0,30}$/), unit: UNIT }),
      req.query,
    );
    const today = todayOf(deps);
    const days = [...new Set(q.dates.split(','))].map((x) => parse(isoDate, x));
    return inTx(db, dbContext(req), async (trx) => {
      const as = await requireOwnerOrManager(trx, req, '중간관리자만 쓸 수 있습니다.');
      if (as === 'manager' && q.staffId === req.auth!.staffId) throw badRequest('본인 연차는 연차달력에서 신청하세요.');
      const input = await loadLeaveInput(trx, q.staffId, { via: as === 'manager' ? 'proxy' : 'rls' });
      const usages = days.map((day) => ({ id: randomUUID(), date: parseDay(day), unit: q.unit }));
      const past = days.filter((day) => isBefore(parseDay(day), today));
      if (past.length) return { ok: false, reasons: ['지난 날짜는 신청할 수 없습니다.'], shortfall: null };
      const check = checkRequest(input, today, usages);
      // 부족분: 신청과 같은 기준일(그 날짜가 속한 연차 연도 발생분까지)로 계산한 '모자람'만
      const after = computeLeave({ ...input, pending: [...(input.pending ?? []), ...usages] }, balanceAsOf(today, usages));
      const short = after.issues.filter((i) => i.code === 'usage_exceeds_balance' && usages.some((u) => u.id === i.usageId));
      const shortMinutes = short.reduce((t, i) => t + (i.shortfallMinutes ?? 0), 0);
      const dayMinutes = after.dayBasis?.minutes ?? null;
      return {
        ok: check.ok,
        reasons: check.reasons,
        shortfall: shortMinutes > 0 ? { minutes: shortMinutes, text: dayMinutes ? daysText(shortMinutes, dayMinutes).text : hoursText(shortMinutes) } : null,
      };
    });
  });

  /** 중간관리자 화면: 내가 넣은 대리 신청 중 확정 전·오늘 이후(취소할 수 있는 것). 사유·잔여 없음 */
  app.get('/api/leave/proxy/requests', async (req) => {
    const a = requireAuth(req, ['staff']);
    const today = todayOf(deps).toString();
    return inTx(db, dbContext(req), async (trx) => {
      if (!(await isLeaveManager(trx, a))) throw forbidden('중간관리자만 쓸 수 있습니다.');
      const rows = await trx
        .selectFrom('leave.request as r')
        .innerJoin('core.staff_names as s', 's.id', 'r.staff_id')
        .select(['r.id', 'r.staff_id', 's.name', sql<string>`r.leave_date::text`.as('leave_date'), 'r.unit', 'r.status', 'r.requested_at'])
        .where('r.requested_by', '=', a.accountId)
        .where('r.channel', '=', 'desk_proxy')
        .where('r.status', 'in', ['pending', 'reschedule_requested'])
        .where('r.leave_date', '>=', today)
        .orderBy('r.leave_date')
        .execute();
      return {
        requests: rows.map((r) => ({ ...r, unitLabel: UNIT_LABEL[r.unit as LeaveUnit], statusLabel: STATUS_LABEL[r.status] })),
      };
    });
  });

  /**
   * 이미 쓴 연차 넣기(원장 전용, 2026-10-28 원장님): 이번 연차 연도 시작일(도입 기준일, 1년 미만이면 입사일)~어제의
   * 사용분을 승인된 사용으로 바로 기록한다. 잔여 부족·중복 날짜·휴일 등은 checkRequest 규칙 그대로. 접속 기록에 남긴다.
   * 잘못 넣었으면 기존 원장 취소(/cancel)로 되돌린다(통장 정정).
   */
  app.post('/api/leave/past-entries', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(
      z.object({ staffId: uuid, date: isoDate, unit: UNIT, memo: z.string().trim().max(200).optional(), advance: z.boolean().optional() }),
      req.body,
    );
    const today = todayOf(deps);
    const date = parseDay(body.date);
    if (!isBefore(date, today)) throw badRequest('이미 쓴 연차는 어제 날짜까지 넣을 수 있습니다. 오늘·앞날은 연차 신청을 쓰세요.');
    return inTx(db, dbContext(req), async (trx) => {
      await lockStaff(trx, body.staffId);
      const input = await loadLeaveInput(trx, body.staffId);
      const from = input.ledgerStartDate ?? input.employee.hireDate;
      // 지난 연차 연도(이번 연차 연도 시작 전 1년 안, 입사일 이후) 날짜는 실제 날짜 그대로 두고 이번 연차 연도 잔액에서 뺀다
      // (2026-10-28 원장님: 종이 연차표와 같게). 그보다 앞 날짜는 받지 않는다.
      let deductOn: PlainDate | undefined;
      if (isBefore(date, from)) {
        const earliest = isBefore(addDays(from, -365), input.employee.hireDate) ? input.employee.hireDate : addDays(from, -365);
        if (isBefore(date, earliest)) throw badRequest(`${earliest.toString()} 이후 날짜만 넣을 수 있습니다(이번 연차 연도 시작 ${from.toString()}).`);
        deductOn = from;
      }
      const id = randomUUID();
      const usage: LeaveUsage = { id, date, unit: body.unit, ...(deductOn ? { deductOn } : {}), ...(body.advance ? { advance: true } : {}) };
      const check = checkRequest(input, today, [usage]);
      if (!check.ok) throw new ApiError(409, 'request_rejected', `넣을 수 없습니다: ${check.reasons.join(' ')}`, { reasons: check.reasons });
      const now = clock();
      await trx
        .insertInto('leave.request')
        .values({
          id,
          staff_id: body.staffId,
          leave_date: body.date,
          unit: body.unit,
          minutes: check.minutes,
          channel: 'desk_proxy',
          requested_by: a.accountId,
          requested_device: req.device!.id,
          memo: body.memo ? `이미 쓴 연차 넣기 · ${body.memo}` : '이미 쓴 연차 넣기',
          deduct_on: deductOn ? deductOn.toString() : null,
          advance: !!body.advance,
        })
        .execute();
      await trx.updateTable('leave.request').set({ status: 'approved', decided_by: a.accountId, decided_at: now }).where('id', '=', id).execute();
      const result = computeLeave(await loadLeaveInput(trx, body.staffId), today);
      const rows = result.events.filter((e) => e.kind === 'use' && e.usage?.id === id).map((e) => ledgerRow(e, body.staffId, { requestId: id, createdBy: a.accountId }));
      if (rows.length) await trx.insertInto('leave.ledger').values(rows).onConflict((oc) => oc.column('entry_key').doNothing()).execute();
      await recordConvertedHalfDayUses(trx, body.staffId, today, a.accountId);
      // 통장 대조(PR-3): 앞날 사용(scheduledUses)까지 통장에 맞춘다 — 예전에는 오늘까지의 기록만 넣어 앞날 원장 입력이 통장에 빠졌다
      await reconcileLedger(trx, body.staffId, today, { reason: '원장 연차 입력', createdBy: a.accountId });
      await logAccess(trx, 'leave_past_entry', `leave.request:${id}`, {
        staff_id: body.staffId,
        date: body.date,
        unit: body.unit,
        ...(deductOn ? { deduct_on: deductOn.toString() } : {}),
        ...(body.advance ? { advance: true } : {}),
      });
      return { request: { id, status: 'approved', minutes: check.minutes }, leave: leaveView(result) };
    });
  });

  /**
   * 원장 연차 넣기·바꾸기(2026-11-04 원장님: "내가 당일 수정도 가능하게 해줘"): 오늘부터의 연차를 바로 승인된 사용으로 기록한다.
   * replaceId가 있으면 같은 트랜잭션에서 그 건(같은 직원, 오늘 이후)을 원장 취소(통장 정정)하고 새로 넣는다. 접속 기록에 남긴다.
   * 지난 날짜는 이미 쓴 연차 넣기(/past-entries)로만.
   */
  app.post('/api/leave/owner-entries', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(
      z.object({ staffId: uuid, date: isoDate, unit: UNIT, memo: z.string().trim().max(200).optional(), replaceId: uuid.optional(), reason: z.string().trim().max(300).optional() }),
      req.body,
    );
    const today = todayOf(deps);
    const date = parseDay(body.date);
    const pastDate = isBefore(date, today);
    // 지난 날짜로 넣기는 '이미 쓴 연차 넣기'로. 단 지난 연차를 바꾸는 것(replaceId)은 여기서 한 번에(권한표 B '확정·지난: 취소·변경 ○').
    // 원장 변경은 사유를 묻지 않는다(2026-11-27 원장님). 적으면 접속 기록에 남긴다.
    if (pastDate && !body.replaceId) throw badRequest('지난 날짜는 이미 쓴 연차 넣기를 쓰세요.');
    if (isBefore(addDays(today, 400), date)) throw badRequest('너무 먼 날짜입니다(400일 이내).');
    const entered = await inTx(db, dbContext(req), async (trx) => {
      await lockStaff(trx, body.staffId);
      const now = clock();
      // 바꾸기: 옛 건의 날짜와 차감 기준(deduct_on)을 기억해 새 건이 같은 연차 연도면 같은 기준으로 차감한다(아래)
      let replaced: { day: string; deductOn: string | null } | null = null;
      if (body.replaceId) {
        const old = await trx
          .selectFrom('leave.request')
          .select(['id', 'staff_id', 'status', 'unit', sql<string>`leave_date::text`.as('day'), sql<string | null>`deduct_on::text`.as('deduct_on')])
          .where('id', '=', body.replaceId)
          .forUpdate()
          .executeTakeFirst();
        if (!old || old.staff_id !== body.staffId) throw notFound('신청');
        if (!['pending', 'approved', 'reschedule_requested'].includes(old.status)) throw conflict('not_active', '이미 취소된 연차입니다. 새로 고친 뒤 다시 하세요.');
        const oldPast = isBefore(parseDay(old.day), today);
        replaced = { day: old.day, deductOn: old.deduct_on };
        const u = await trx.updateTable('leave.request').set({ status: 'cancelled_by_owner', decided_by: a.accountId, decided_at: now }).where('id', '=', old.id).where('status', 'in', ACTIVE_STATUSES).executeTakeFirst();
        if (Number(u.numUpdatedRows) === 0) throw conflict('not_active', '이미 취소된 연차입니다. 새로 고친 뒤 다시 하세요.');
        if (old.status === 'approved') await reverseUseEntries(trx, old.id, body.staffId, today.toString(), a.accountId);
        if (old.status === 'approved' || oldPast) {
          await logAccess(trx, 'leave_owner_cancelled', `leave.request:${old.id}`, {
            staff_id: body.staffId, date: old.day, unit: old.unit, was: old.status, past: oldPast, reason: body.reason ?? '', replaced_by_date: body.date, replaced_by_unit: body.unit,
          });
        }
      }
      const input = await loadLeaveInput(trx, body.staffId);
      const id = randomUUID();
      // 어느 연차 연도 잔액에서 뺄지(2026-11-27 수정 — 지난 연차 연도 건을 같은 연도 안 다른 날로 바꿨는데 이번 연도 잔여가 줄던 오차):
      // 1) 바꾸기이고 새 날짜가 옛 날짜와 같은 연차 연도(입사 기념일 기준)면 옛 건의 차감 기준을 그대로 쓴다
      //    → 옛 건이 지난 연도로 잡혀 있었으면 새 건도 지난 연도, 이번 연도로 잡혀 있었으면(이미 쓴 연차 넣기) 새 건도 이번 연도. 잔여 변화 없음.
      // 2) 다른 연차 연도로 옮기면 새 날짜의 연도 규칙: 통장이 있는 기간이면 그 날짜로(엔진이 그 연도에서 차감),
      //    통장 시작 전이면 '이미 쓴 연차 넣기'와 같은 규칙(이번 연차 연도 시작 전 1년 안이면 이번 연도 잔액에서, 그보다 앞은 거부).
      let deductOn: PlainDate | undefined;
      const hire = input.employee.hireDate.toString();
      const sameLeaveYear = !!replaced && leaveYearStart(hire, body.date) === leaveYearStart(hire, replaced.day);
      if (sameLeaveYear) {
        if (replaced!.deductOn) deductOn = parseDay(replaced!.deductOn);
      } else if (pastDate) {
        const from = input.ledgerStartDate ?? input.employee.hireDate;
        if (isBefore(date, from)) {
          const earliest = isBefore(addDays(from, -365), input.employee.hireDate) ? input.employee.hireDate : addDays(from, -365);
          if (isBefore(date, earliest)) throw badRequest(`${earliest.toString()} 이후 날짜만 넣을 수 있습니다(이번 연차 연도 시작 ${from.toString()}).`);
          deductOn = from;
        }
      }
      const check = checkRequest(input, today, [{ id, date, unit: body.unit, ...(deductOn ? { deductOn } : {}) }]);
      if (!check.ok) throw new ApiError(409, 'request_rejected', `넣을 수 없습니다: ${check.reasons.join(' ')}`, { reasons: check.reasons });
      let minutes = check.minutes;
      // 통장 시작 전(앱 도입 전) 날짜로 옮긴 건은 잔여에 들어가지 않아 계산상 0분 — 그날 쓴 시간(종일·반차)만 기록한다.
      // 그날이 근무일인지 등은 같은 날을 통장 시작일에 차감한다고 보고 엔진으로 확인한다(잔여 부족은 이 건과 무관해 보지 않음).
      const ledgerStart = input.ledgerStartDate;
      if (minutes === 0 && !deductOn && ledgerStart && isBefore(date, ledgerStart)) {
        const probe = checkRequest(input, today, [{ id, date, unit: body.unit, deductOn: ledgerStart }]);
        if (probe.minutes <= 0) throw new ApiError(409, 'request_rejected', `넣을 수 없습니다: ${probe.reasons.join(' ') || '그날은 쉬는 날입니다.'}`, { reasons: probe.reasons });
        minutes = probe.minutes;
      }
      await trx
        .insertInto('leave.request')
        .values({
          id,
          staff_id: body.staffId,
          leave_date: body.date,
          unit: body.unit,
          minutes,
          channel: 'desk_proxy',
          requested_by: a.accountId,
          requested_device: req.device!.id,
          // 지난 날짜는 '이미 쓴 연차 넣기'와 같은 표시(직원상세 지난 목록·취소 기록이 같은 길을 쓴다)
          memo: pastDate ? (body.memo ? `이미 쓴 연차 넣기 · ${body.memo}` : '이미 쓴 연차 넣기') : body.memo || null,
          deduct_on: deductOn ? deductOn.toString() : null,
        })
        .execute();
      await trx.updateTable('leave.request').set({ status: 'approved', decided_by: a.accountId, decided_at: now }).where('id', '=', id).execute();
      const result = computeLeave(await loadLeaveInput(trx, body.staffId), today);
      const rows = result.events.filter((e) => e.kind === 'use' && e.usage?.id === id).map((e) => ledgerRow(e, body.staffId, { requestId: id, createdBy: a.accountId }));
      if (rows.length) await trx.insertInto('leave.ledger').values(rows).onConflict((oc) => oc.column('entry_key').doNothing()).execute();
      await recordConvertedHalfDayUses(trx, body.staffId, today, a.accountId);
      // 통장 대조(PR-3): 앞날 사용(scheduledUses)까지 통장에 맞춘다 — 예전에는 오늘까지의 기록만 넣어 앞날 원장 입력이 통장에 빠졌다
      await reconcileLedger(trx, body.staffId, today, { reason: '원장 연차 입력', createdBy: a.accountId });
      await logAccess(trx, body.replaceId ? 'leave_owner_entry_changed' : 'leave_owner_entry', `leave.request:${id}`, {
        staff_id: body.staffId,
        date: body.date,
        unit: body.unit,
        ...(body.replaceId ? { replaces: body.replaceId } : {}),
      });
      return { request: { id, status: 'approved', minutes }, leave: leaveView(result) };
    });
    publishDentweb();
    return entered;
  });

  /**
   * 취소(권한표 B).
   * - 본인(직원·데스크): 확정 전(대기·시기변경 요청) + 오늘 이후만. 확정 건은 '취소 요청'(아래), 지난 건은 원장만.
   * - 중간관리자: 본인이 넣은 대리 건(requested_by = 본인 계정) + 확정 전 + 오늘 이후만.
   * - 원장: 전부. 사유는 묻지 않는다(2026-11-27 원장님 "원장이 취소하는 경우 사유 묻지말아줘"). 확정 건·지난 건 취소는 접속 기록
   *   (사유는 적었으면 그 값, 없으면 빈 값). 승인 건이면 통장에 정정 기록.
   * 이미 취소된 건은 덮어쓰지 않는다(상태 조건 UPDATE). 잠금 순서는 승인과 같다: 직원 잠금 → 행 FOR UPDATE.
   */
  app.post('/api/leave/requests/:id/cancel', async (req) => {
    const a = requireAuth(req, ['staff', 'desk', 'owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ reason: z.string().trim().max(300).optional() }), req.body ?? {});
    const today = todayOf(deps).toString();
    const cancelled = await inTx(db, dbContext(req), async (trx) => {
      // DB 트리거(직원은 오늘 이후만)도 앱과 같은 시계를 쓴다
      await sql`SELECT set_config('app.as_of', ${clock().toISOString()}, true)`.execute(trx);
      const peek = await trx.selectFrom('leave.request').select('staff_id').where('id', '=', id).executeTakeFirst();
      // 원장이 아니면 DB 가 남의 신청을 보여 주지 않는다 → 있는지 알려 주지 않고 403
      if (!peek) throw a.role === 'owner' ? notFound('신청') : forbidden('본인 신청이나 본인이 넣은 대리 신청만 취소할 수 있습니다.');
      await lockStaff(trx, peek.staff_id);
      const r = await trx
        .selectFrom('leave.request')
        .select(['id', 'staff_id', 'status', 'memo', 'channel', 'requested_by', 'unit', sql<string>`leave_date::text`.as('day')])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!r) throw notFound('신청');
      if (!ACTIVE_STATUSES.includes(r.status)) throw conflict('not_active', '이미 취소된 연차입니다. 새로 고친 뒤 다시 확인하세요.');
      const past = r.day < today;
      const unconfirmed = r.status === 'pending' || r.status === 'reschedule_requested';
      if (a.role !== 'owner') {
        const own = r.staff_id === a.staffId;
        const proxyMine = !own && r.channel === 'desk_proxy' && r.requested_by === a.accountId && (await isLeaveManager(trx, a));
        if (!own && !proxyMine) throw forbidden('본인 신청이나 본인이 넣은 대리 신청만 취소할 수 있습니다.');
        if (!unconfirmed) throw conflict('approved_owner_only', '확정된 연차는 원장님만 취소할 수 있습니다. 연차상세에서 \'취소 요청\'을 남기세요.');
        if (past) throw conflict('past_owner_only', '지난 날짜의 신청은 원장님만 정리할 수 있습니다.');
        const u = await trx
          .updateTable('leave.request')
          .set({ status: 'cancelled_by_staff' })
          .where('id', '=', id)
          .where('status', 'in', ['pending', 'reschedule_requested'])
          .executeTakeFirst();
        if (Number(u.numUpdatedRows) === 0) throw conflict('not_active', '이미 처리된 신청입니다. 새로 고친 뒤 다시 확인하세요.');
        if (proxyMine) {
          await logAccess(trx, 'leave_proxy_cancelled', `leave.request:${id}`, { staff_id: r.staff_id, date: r.day, unit: r.unit });
        }
        return { ok: true, status: 'cancelled_by_staff' };
      }
      // 확정 건·지난 건 취소는 접속 기록에 남긴다(사유는 선택)
      const logged = r.status === 'approved' || past;
      const u = await trx
        .updateTable('leave.request')
        .set({ status: 'cancelled_by_owner', decided_by: a.accountId, decided_at: clock() })
        .where('id', '=', id)
        .where('status', 'in', ACTIVE_STATUSES)
        .executeTakeFirst();
      if (Number(u.numUpdatedRows) === 0) throw conflict('not_active', '이미 취소된 연차입니다. 새로 고친 뒤 다시 확인하세요.');
      const reversed = r.status === 'approved' ? await reverseUseEntries(trx, id, r.staff_id, today, a.accountId) : 0;
      // 확정 건(특히 지난 건) 취소는 소멸·정산 기록에도 영향 → 통장 대조(PR-3)
      if (r.status === 'approved') await reconcileLedger(trx, r.staff_id, parseDay(today), { reason: '확정 연차 취소', createdBy: a.accountId });
      if (r.memo?.startsWith('이미 쓴 연차 넣기')) await logAccess(trx, 'leave_past_entry_cancelled', `leave.request:${id}`, { staff_id: r.staff_id });
      if (logged) {
        await logAccess(trx, 'leave_owner_cancelled', `leave.request:${id}`, {
          staff_id: r.staff_id,
          date: r.day,
          unit: r.unit,
          was: r.status,
          past,
          reason: body.reason ?? '',
        });
      }
      return { ok: true, status: 'cancelled_by_owner', ledgerCorrections: reversed };
    });
    publishDentweb();
    return cancelled;
  });

  /** 확정·미래 연차 '취소 요청'(본인). 상태는 그대로 두고 원장 승인 대기함에 보인다. 원장이 취소하면 위 원장 취소 경로 */
  app.post('/api/leave/requests/:id/cancel-request', async (req) => {
    const a = requireAuth(req, ['staff', 'desk']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      await sql`SELECT set_config('app.as_of', ${clock().toISOString()}, true)`.execute(trx);
      const r = await sql<{ ok: boolean }>`SELECT leave.request_cancel_by_staff(${id}::uuid) AS ok`.execute(trx);
      const changed = r.rows[0]?.ok === true;
      if (changed) await logAccess(trx, 'leave_cancel_requested', `leave.request:${id}`, { staff_id: a.staffId });
      return { ok: true, alreadyRequested: !changed };
    });
  });

  /** 원장: 취소 요청을 받아들이지 않고 확정 그대로 둔다(요청 표시만 지움) */
  app.post('/api/leave/requests/:id/cancel-request/dismiss', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      const r = await trx
        .updateTable('leave.request')
        .set({ cancel_requested_at: null, cancel_requested_by: null })
        .where('id', '=', id)
        .where('cancel_requested_at', 'is not', null)
        .returning(['staff_id'])
        .executeTakeFirst();
      if (!r) throw notFound('취소 요청');
      await logAccess(trx, 'leave_cancel_request_dismissed', `leave.request:${id}`, { staff_id: r.staff_id });
      return { ok: true };
    });
  });

  /** 신청 목록(원장·데스크: 전체 또는 직원별, 직원: 본인) */
  app.get('/api/leave/requests', async (req) => {
    const a = requireAuth(req);
    const q = parse(z.object({ status: z.string().optional(), staffId: uuid.optional(), from: isoDate.optional(), to: isoDate.optional() }), req.query);
    return inTx(db, dbContext(req), async (trx) => {
      let query = trx
        .selectFrom('leave.request as r')
        .innerJoin('core.staff_names as s', 's.id', 'r.staff_id')
        .select([
          'r.id',
          'r.staff_id',
          's.name',
          'r.leave_date',
          'r.unit',
          'r.minutes',
          'r.status',
          'r.channel',
          'r.requested_at',
          'r.reschedule_reason',
          'r.decided_at',
          'r.memo',
          sql<string | null>`leave.requester_name(r.requested_by)`.as('requester_name'),
        ])
        .orderBy('r.leave_date', 'desc')
        .limit(500);
      if (a.role === 'staff') query = query.where('r.staff_id', '=', a.staffId!);
      else if (q.staffId) query = query.where('r.staff_id', '=', q.staffId);
      if (q.status) query = query.where('r.status', 'in', q.status.split(','));
      if (q.from) query = query.where('r.leave_date', '>=', q.from);
      if (q.to) query = query.where('r.leave_date', '<=', q.to);
      const rows = await query.execute();
      return {
        requests: rows.map((r) => ({ ...r, proxyLabel: proxyRequestLabel(r.channel, r.requester_name) })),
      };
    });
  });

  /** 원장 승인 대기함. 오래 기다린 순, 신청 뒤 남는 신청 가능 연차와 함께 */
  // 승인 대기: 원장만(2026-11-26 정리: 직원·데스크 화면의 '승인 대기만 보기' 제거, DB 도 데스크에게 다른 직원 신청을 보여 주지 않음).
  // 직원이 남긴 '취소 요청'(확정·미래 건)과 '날짜 지난 미확정 N건'도 함께 돌려준다.
  app.get('/api/leave/inbox', async (req) => {
    requireAuth(req, ['owner']);
    const now = clock();
    const today = todayOf(deps);
    return inTx(db, dbContext(req), async (trx) => {
      const rows = await trx
        .selectFrom('leave.request as r')
        .innerJoin('core.staff_names as s', 's.id', 'r.staff_id')
        .select([
          'r.id',
          'r.staff_id',
          's.name',
          'r.leave_date',
          'r.unit',
          'r.minutes',
          'r.channel',
          'r.requested_at',
          'r.memo',
          sql<string | null>`leave.requester_name(r.requested_by)`.as('requester_name'),
        ])
        .where('r.status', '=', 'pending')
        .orderBy('r.requested_at')
        .execute();
      // 직원 한 명의 자료 문제(근로조건 누락 등)로 대기함 전체가 막히지 않게, 그 직원만 '계산 불가'로 표시
      const avail = new Map<string, ReturnType<typeof leaveView> | { error: string }>();
      for (const staffId of new Set(rows.map((r) => r.staff_id))) {
        try {
          avail.set(staffId, (await leaveSummary(trx, staffId, today)).view);
        } catch (e) {
          if (!(e instanceof EngineInputError)) throw e;
          avail.set(staffId, { error: `계산할 수 없음: ${e.message}` });
        }
      }
      const cancelRequests = await trx
        .selectFrom('leave.request as r')
        .innerJoin('core.staff_names as s', 's.id', 'r.staff_id')
        .select(['r.id', 'r.staff_id', 's.name', sql<string>`r.leave_date::text`.as('leave_date'), 'r.unit', 'r.cancel_requested_at'])
        .where('r.status', '=', 'approved')
        .where('r.cancel_requested_at', 'is not', null)
        .orderBy('r.cancel_requested_at')
        .execute();
      const stale = await trx
        .selectFrom('leave.request')
        .select(sql<number>`count(*)::int`.as('n'))
        .where('status', 'in', ['pending', 'reschedule_requested'])
        .where('leave_date', '<', today.toString())
        .executeTakeFirstOrThrow();
      return {
        // 날짜가 지났는데 아직 확정·취소되지 않은 신청 수(원장 화면 한 줄 안내)
        stalePendingCount: stale.n,
        cancelRequests: cancelRequests.map((r) => ({ ...r, unitLabel: UNIT_LABEL[r.unit as LeaveUnit] })),
        pending: rows.map((r) => {
          const waitingDays = Math.floor((now.getTime() - new Date(r.requested_at).getTime()) / 86_400_000);
          return {
            ...r,
            unitLabel: UNIT_LABEL[r.unit as LeaveUnit],
            channelLabel: CHANNEL_LABEL[r.channel],
            proxyLabel: proxyRequestLabel(r.channel, r.requester_name),
            waitingDays,
            overdue: waitingDays >= 3, // S7
            staffLeave: avail.get(r.staff_id),
          };
        }),
      };
    });
  });

  /** 일괄 승인(S3): 한 트랜잭션. 하나라도 문제가 있으면 아무것도 바꾸지 않는다 */
  app.post('/api/leave/approve', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(z.object({ ids: z.array(uuid).min(1).max(200) }), req.body);
    const ids = new Set(body.ids);
    const today = todayOf(deps);
    const approved = await inTx(db, dbContext(req), async (trx) => {
      // 잠금 순서는 취소와 같다: 직원 잠금(직원 id 순) → 신청 행 FOR UPDATE. 취소가 먼저 끝났으면 여기서 'pending 아님'으로 거부된다
      const owners = await trx.selectFrom('leave.request').select('staff_id').distinct().where('id', 'in', [...ids]).execute();
      for (const staffId of owners.map((o) => o.staff_id).sort()) await lockStaff(trx, staffId);
      const rows = await trx
        .selectFrom('leave.request')
        .select(['id', 'staff_id', 'status', sql<string>`leave_date::text`.as('leave_date'), sql<string | null>`deduct_on::text`.as('deduct_on')])
        .where('id', 'in', [...ids])
        .forUpdate()
        .execute();
      if (rows.length !== ids.size) throw notFound('신청');
      const notPending = rows.filter((r) => r.status !== 'pending');
      if (notPending.length) throw conflict('not_pending', '승인 대기 상태가 아닌 신청이 섞여 있습니다. 목록을 새로 고친 뒤 다시 하세요.', { ids: notPending.map((r) => r.id) });
      const problems: { requestId: string; message: string }[] = [];
      const ledgerRows: ReturnType<typeof ledgerRow>[] = [];
      const byStaff = Map.groupBy(rows, (r) => r.staff_id);
      for (const [staffId, list] of byStaff) {
        const mine = new Set(list.map((r) => r.id));
        const input = await loadLeaveInput(trx, staffId, { assumeApproved: mine });
        // 신청 접수와 같이, 승인하는 날짜가 속한 연차 연도의 발생분까지 보고 잔여를 확인한다.
        const asOf = balanceAsOf(
          today,
          list.map((r) => ({ date: parseDay(r.leave_date), ...(r.deduct_on ? { deductOn: parseDay(r.deduct_on) } : {}) })),
        );
        const result = computeLeave(input, asOf);
        if (result.leaveStatus === 'no_leave') {
          for (const id of mine) problems.push({ requestId: id, message: '연차가 없는 직원이라 승인할 수 없습니다.' });
          continue;
        }
        if (result.leaveStatus === 'parttime_disabled') {
          for (const id of mine) problems.push({ requestId: id, message: '파트타임 연차가 꺼져 있어(parttime_leave_enabled) 승인할 수 없습니다.' });
          continue;
        }
        for (const i of result.issues) if (mine.has(i.usageId)) problems.push({ requestId: i.usageId, message: i.message });
        for (const e of [...result.events, ...result.scheduledUses]) {
          if (e.kind === 'use' && e.usage && mine.has(e.usage.id)) ledgerRows.push(ledgerRow(e, staffId, { requestId: e.usage.id, createdBy: a.accountId }));
        }
      }
      if (problems.length) throw conflict('cannot_approve', '승인할 수 없는 신청이 있어 아무것도 승인하지 않았습니다.', { problems });
      const now = clock();
      const upd = await trx
        .updateTable('leave.request')
        .set({ status: 'approved', decided_by: a.accountId, decided_at: now })
        .where('id', 'in', [...ids])
        .where('status', '=', 'pending')
        .executeTakeFirst();
      if (Number(upd.numUpdatedRows) !== ids.size) throw conflict('not_pending', '승인 대기 상태가 아닌 신청이 섞여 있습니다. 목록을 새로 고친 뒤 다시 하세요.');
      if (ledgerRows.length) {
        await trx.insertInto('leave.ledger').values(ledgerRows).onConflict((oc) => oc.column('entry_key').doNothing()).execute();
      }
      let converted = 0;
      for (const staffId of byStaff.keys()) {
        converted += await recordConvertedHalfDayUses(trx, staffId, today, a.accountId);
        await reconcileLedger(trx, staffId, today, { reason: '승인', createdBy: a.accountId });
      }
      return { approved: ids.size, ledgerEntries: ledgerRows.length + converted };
    });
    publishDentweb();
    return approved;
  });

  /** 시기변경 요청(제60조 제5항 단서). 사유 필수(S4). '거절'은 없다 */
  app.post('/api/leave/requests/:id/reschedule', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ reason: z.string().trim().min(1, '사유').max(300) }), req.body);
    const rescheduled = await inTx(db, dbContext(req), async (trx) => {
      // 시기변경 요청은 승인 대기(pending) 건에만(확정·취소·이미 요청한 건은 409)
      const r = await trx
        .updateTable('leave.request')
        .set({ status: 'reschedule_requested', reschedule_reason: body.reason, decided_by: a.accountId, decided_at: clock() })
        .where('id', '=', id)
        .where('status', '=', 'pending')
        .returning(['id', 'status', 'reschedule_reason'])
        .executeTakeFirst();
      if (!r) {
        const exists = await trx.selectFrom('leave.request').select('status').where('id', '=', id).executeTakeFirst();
        if (!exists) throw notFound('신청');
        throw conflict('not_pending', '승인 대기 중인 신청에만 시기변경을 요청할 수 있습니다.');
      }
      return { request: r };
    });
    publishDentweb();
    return rescheduled;
  });

  /**
   * 중계가 남긴 status.json. 원장만. 파일이 없거나 형식이 아니면 빈 목록(화면은 아무 표시도 하지 않음).
   * 이름은 파일에서 읽지 않고, 지금 DB로 다시 계산한 표시와 id로만 맞춘다.
   * sync는 실패 여부·건수·항목(id·날짜·동작)·다음 시도만. 없거나 옛 형식이면 실패 아님.
   */
  app.get('/api/leave/dentweb-status', async (req) => {
    requireAuth(req, ['owner']);
    const status = await readLeaveStatus(deps.config.dentwebLeaveSyncDir);
    const sync = status?.sync ?? leaveSyncNotFailed();
    const report = {
      failed: sync.failed,
      failed_count: sync.failed_count,
      failed_items: sync.failed_items.map((item) => ({ id: item.id, date: item.date, action: item.action })),
      next_retry_at: sync.next_retry_at,
    };
    if (!status) return { items: [], sync: report };
    const today = todayOf(deps).toString();
    const marks = await inTx(db, dbContext(req), (trx) => loadWindowMarks(trx, { start: today, end: null }));
    const byId = new Map(status.items.map((item) => [item.id, item]));
    const items = [];
    for (const mark of marks) {
      const row = byId.get(mark.id);
      if (!row) continue;
      const label = dentwebStatusLabel(row.state);
      if (!label) continue;
      items.push({ id: mark.id, date: mark.date, kind: mark.kind, name: mark.staff_name, state: row.state, label });
    }
    return { items, sync: report };
  });

  /**
   * 연차 달력(동료 이름 + 날짜 + 종일/반차 + 확정/대기만, 결정 D).
   * staffId 와 mine(본인 칩 판별 — 이름이 같은 직원이 있어도 틀리지 않게, PR-2)을 더한다.
   * 본인 건 가운데 다른 사람이 넣은 것은 proxyLabel '대리 신청(신청자 이름)'. 다른 직원 건에는 신청자 정보를 주지 않는다.
   */
  app.get('/api/leave/calendar', async (req) => {
    const a = requireAuth(req);
    const q = parse(z.object({ from: isoDate, to: isoDate }), req.query);
    const self = a.staffId;
    return inTx(db, dbContext(req), async (trx) => {
      const leave = await trx
        .selectFrom('leave.calendar')
        .select(['leave_date', 'name', 'unit', 'status', 'overlap_exempt', 'staff_id', 'channel', sql<string | null>`leave.requester_name(requested_by)`.as('requester')])
        .where('leave_date', '>=', q.from)
        .where('leave_date', '<=', q.to)
        .orderBy('leave_date')
        .execute();
      const comp = await trx
        .selectFrom('leave.compensatory_calendar')
        .select(['leave_date', 'name', 'staff_id'])
        .where('leave_date', '>=', q.from)
        .where('leave_date', '<=', q.to)
        .orderBy('leave_date')
        .execute();
      // 원장 달력: 칩·그날 목록에서 바로 취소·변경하려면 신청 id 가 필요하다(직원·데스크에는 주지 않는다).
      // 한 직원·한 날짜에 진행 중 신청은 하나뿐(request_one_active_per_day)이라 직원+날짜로 맞춘다.
      const ownerIds = new Map<string, string>();
      if (a.role === 'owner') {
        const ids = await trx
          .selectFrom('leave.request')
          .select(['id', 'staff_id', sql<string>`leave_date::text`.as('day')])
          .where('leave_date', '>=', q.from)
          .where('leave_date', '<=', q.to)
          .where('status', 'in', ['pending', 'approved'])
          .execute();
        for (const r of ids) ownerIds.set(`${r.staff_id}|${r.day}`, r.id);
      }
      // 원장 달력: 보상반차 칩·그날 목록에서 바로 취소(2026-12-01). 활성 보상반차는 한 직원·한 주에 하나라 직원+날짜로 맞춘다.
      // 뷰(leave.compensatory_calendar)는 그대로 두고 원장일 때만 표에서 id 를 읽는다
      const ownerCompIds = new Map<string, string>();
      if (a.role === 'owner') {
        const ids = await trx
          .selectFrom('leave.compensatory_half_day')
          .select(['id', 'staff_id', sql<string>`day::text`.as('day')])
          .where('day', '>=', q.from)
          .where('day', '<=', q.to)
          .where('status', '=', 'active')
          .execute();
        for (const r of ids) ownerCompIds.set(`${r.staff_id}|${r.day}`, r.id);
      }
      return {
        days: [
          ...leave.map(({ channel, requester, ...r }) => {
            const mine = !!self && r.staff_id === self;
            const requestId = ownerIds.get(`${r.staff_id}|${String(r.leave_date).slice(0, 10)}`);
            return {
              ...r,
              staffId: r.staff_id,
              mine,
              ...(requestId ? { requestId } : {}),
              ...(mine && channel === 'desk_proxy' ? { proxyLabel: `대리 신청(${requester ?? '원장'})` } : {}),
            };
          }),
          ...comp.map((c) => {
            const compId = ownerCompIds.get(`${c.staff_id}|${String(c.leave_date).slice(0, 10)}`);
            return {
              leave_date: c.leave_date,
              name: c.name,
              unit: 'comp_am' as const,
              status: 'approved',
              overlap_exempt: false,
              staff_id: c.staff_id,
              staffId: c.staff_id,
              mine: !!self && c.staff_id === self,
              ...(compId ? { compId } : {}),
            };
          }),
        ],
        // 같은 날 이 인원 이상이면 안내(막지 않음). 2026-10-24 원장님
        noticeThreshold: await overlapNoticeThreshold(trx),
      };
    });
  });

}
