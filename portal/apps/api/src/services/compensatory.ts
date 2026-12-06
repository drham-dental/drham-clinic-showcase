// 보상반차 자격·목록. 연차 잔여(leave.ledger)는 읽지도 쓰지도 않는다.
import {
  COMP_REASON,
  COMP_WEEK_LOCK_MESSAGE,
  COMPENSATORY_EXPORT_LABEL,
  COMPENSATORY_UI_LABEL,
  addDays,
  checkCompensatoryEligibility,
  compensatoryAutoCancelMessage,
  compensatoryConvertedMessage,
  compensatoryLeaveNotice,
  compensatoryMutationLocked,
  computeLeave,
  d,
  isBefore,
  weekMonday,
  type CompAutoCancelReason,
  type CompLeaveNoticeKind,
  type CompWeekFacts,
  type PlainDate,
} from '@dental/engine';
import { sql } from 'kysely';
import type { Trx } from '../db/index.ts';
import { ApiError, forbidden } from '../errors.ts';
import type { AuthInfo } from '../auth.ts';
import { isLeaveManager } from '../leave-roles.ts';
import { ledgerRow, loadLeaveInput } from './leave.ts';

export { COMP_WEEK_LOCK_MESSAGE, COMPENSATORY_EXPORT_LABEL, COMPENSATORY_UI_LABEL };

/** Owner may always cancel or move. Everyone else is limited to dates on or after next Monday (Asia/Seoul). */
export function assertCompensatoryWeekOpen(role: string, currentDay: string, nextDay: string | null, today: string): void {
  if (role === 'owner') return;
  if (compensatoryMutationLocked(currentDay, nextDay, today)) throw forbidden(COMP_WEEK_LOCK_MESSAGE);
}

const HORIZON_DAYS = 400;

/**
 * 보상반차·휴진 입력 권한: 원장, 또는 중간관리자(개인 직원 로그인 + 플래그, 어느 기기든 — 2026-12-01, leave-roles.ts).
 * 데스크 공용 계정은 넣지 못한다(2026-11-26 Q1). 예전에는 데스크를 무조건 허용해 DB(staff_may_proxy_leave)가 거부하면 500 이 났다(리뷰 1-11).
 */
export async function mayEnterCompensatory(trx: Trx, auth: AuthInfo): Promise<boolean> {
  if (auth.role === 'owner') return true;
  return isLeaveManager(trx, auth);
}

export async function requireEnter(trx: Trx, auth: AuthInfo): Promise<void> {
  if (!(await mayEnterCompensatory(trx, auth))) throw forbidden('보상반차는 원장님과 중간관리자(원장님이 지정한 직원의 개인 로그인)만 넣거나 고칠 수 있습니다.');
}

export async function loadCompFacts(trx: Trx, staffId: string, day: string, exceptId?: string): Promise<CompWeekFacts & { active: boolean }> {
  const monday = weekMonday(d(day));
  const from = monday.toString();
  const to = addDays(monday, 4).toString();
  // 자격·재직·그 주 승인 연차 날짜만 정의자 함수로(0052). 중간관리자는 동료 core.staff·leave.request 행을 직접 못 본다
  const facts = (await sql<{ j: { eligible: boolean; status: string; approved_leave: string[] } | null }>`SELECT leave.comp_week_facts(${staffId}::uuid, ${from}::date, ${to}::date) AS j`.execute(trx)).rows[0]?.j ?? null;
  // 쉬는 날 한 곳(core.closed_day, 0053): 공휴일(두 표 어느 쪽이든)·치과 휴진·제62조 대체일. 연차 계산과 같은 원천
  const off = await trx.selectFrom('core.closed_day').select(['day', 'kind']).where('day', '>=', from).where('day', '<=', to).execute();
  const holidays = off.filter((x) => x.kind === 'public_holiday');
  const closures = off.filter((x) => x.kind === 'clinic_closed' || x.kind === 'art62_substitution');
  let others = trx
    .selectFrom('leave.compensatory_half_day')
    .select('day')
    .where('staff_id', '=', staffId)
    .where('status', '=', 'active')
    .where('day', '>=', from)
    .where('day', '<=', to);
  if (exceptId) others = others.where('id', '<>', exceptId);
  const otherRows = await others.execute();
  return {
    eligible: facts?.eligible === true && facts.status === 'active',
    active: facts?.status === 'active',
    date: day,
    holidays: holidays.map((h) => String(h.day).slice(0, 10)),
    closures: closures.map((c) => String(c.day).slice(0, 10)),
    approvedLeave: (facts?.approved_leave ?? []).map((x) => String(x).slice(0, 10)),
    otherCompensatory: otherRows.map((o) => o.day),
  };
}

/** 자격 없으면 409. 연차 잔여는 여기서 건드리지 않는다. */
export function assertEligible(facts: CompWeekFacts): void {
  const check = checkCompensatoryEligibility(facts);
  if (!check.ok) {
    throw new ApiError(409, 'not_eligible', `넣을 수 없습니다: ${check.reasons.join(' ')}`, { reasons: check.reasons });
  }
}

export const PAST_COMP_DATE_MESSAGE = '지난 날짜의 보상반차는 날짜를 바꿀 수 없어요.';

/**
 * 오늘(서울)보다 앞인 보상반차는 날짜를 못 바꾼다.
 * 지난 날짜를 다른 날로 옮기는 것, 다른 날을 지난 날짜로 옮기는 것 둘 다.
 */
export function compensatoryDateChangeBlocked(currentDay: string, nextDay: string, today: string): boolean {
  if (currentDay < today) return true;
  return nextDay < today && nextDay !== currentDay;
}

export function assertDayWindow(day: string, today: string): void {
  const date = d(day);
  const now = d(today);
  if (isBefore(date, addDays(now, -HORIZON_DAYS)) || isBefore(addDays(now, HORIZON_DAYS), date)) {
    throw new ApiError(400, 'invalid_input', '너무 먼 날짜입니다(400일 이내).');
  }
}

export interface CompRow {
  id: string;
  staffId: string;
  name: string;
  day: string;
  uiLabel: typeof COMPENSATORY_UI_LABEL;
  exportLabel: typeof COMPENSATORY_EXPORT_LABEL;
}

export async function listCompensatory(trx: Trx, from: string, to: string, staffId?: string): Promise<CompRow[]> {
  let q = trx
    .selectFrom('leave.compensatory_half_day as c')
    // 이름만(core.staff_names). 중간관리자는 동료 core.staff 행을 못 본다(0052)
    .innerJoin('core.staff_names as s', 's.id', 'c.staff_id')
    .select(['c.id', 'c.staff_id', 's.name', 'c.day'])
    .where('c.status', '=', 'active')
    .where('c.day', '>=', from)
    .where('c.day', '<=', to)
    .orderBy('c.day')
    .orderBy('s.name');
  if (staffId) q = q.where('c.staff_id', '=', staffId);
  const rows = await q.execute();
  return rows.map((r) => ({
    id: r.id,
    staffId: r.staff_id,
    name: r.name ?? '',
    day: r.day,
    uiLabel: COMPENSATORY_UI_LABEL,
    exportLabel: COMPENSATORY_EXPORT_LABEL,
  }));
}

export type CompNoticeReason = CompAutoCancelReason | 'converted';

export interface CompNotice {
  id: string;
  message: string;
  day: string;
  reason: CompNoticeReason;
}

/** 이 계정이 아직 확인하지 않은 자동 취소 알림 */
export async function listCompNotices(trx: Trx, accountId: string): Promise<CompNotice[]> {
  const rows = await trx
    .selectFrom('leave.compensatory_notice as n')
    .select(['n.id', 'n.staff_name', 'n.day', 'n.reason'])
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom('leave.compensatory_notice_ack as a').select('a.notice_id').whereRef('a.notice_id', '=', 'n.id').where('a.account_id', '=', accountId))),
    )
    .orderBy('n.created_at', 'desc')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    day: r.day,
    reason: r.reason as CompNoticeReason,
    message:
      r.reason === 'converted'
        ? compensatoryConvertedMessage(r.staff_name, r.day)
        : compensatoryAutoCancelMessage(r.staff_name, r.day, r.reason as CompAutoCancelReason),
  }));
}

/** 신청 전에 띄울 안내. 그 주 활성 보상반차가 없으면 null */
export async function compensatoryWeekPreview(
  trx: Trx,
  staffId: string,
  leaveDate: string,
  today: string,
): Promise<{ kind: CompLeaveNoticeKind | null; message: string | null; compensatoryDay: string | null }> {
  const monday = weekMonday(d(leaveDate));
  const from = monday.toString();
  const to = addDays(monday, 4).toString();
  const row = await trx
    .selectFrom('leave.compensatory_half_day')
    .select('day')
    .where('staff_id', '=', staffId)
    .where('status', '=', 'active')
    .where('day', '>=', from)
    .where('day', '<=', to)
    .executeTakeFirst();
  if (!row) return { kind: null, message: null, compensatoryDay: null };
  const day = String(row.day).slice(0, 10);
  const notice = compensatoryLeaveNotice(day, leaveDate, today);
  if (!notice) return { kind: null, message: null, compensatoryDay: day };
  return { kind: notice.kind, message: notice.message, compensatoryDay: day };
}

/** 승인 트리거가 만든 오전반차 신청을 통장에 넣는다. 같은 키는 한 번만. */
export async function recordConvertedHalfDayUses(trx: Trx, staffId: string, today: PlainDate, accountId: string | null): Promise<number> {
  const converted = await trx
    .selectFrom('leave.compensatory_half_day')
    .select('converted_request_id')
    .where('staff_id', '=', staffId)
    .where('cancel_reason', '=', 'converted')
    .where('converted_request_id', 'is not', null)
    .execute();
  const ids = new Set(converted.map((r) => r.converted_request_id).filter((id): id is string => !!id));
  if (ids.size === 0) return 0;
  const existing = await trx.selectFrom('leave.ledger').select('request_id').where('request_id', 'in', [...ids]).where('kind', '=', 'use').execute();
  for (const row of existing) if (row.request_id) ids.delete(row.request_id);
  if (ids.size === 0) return 0;
  const input = await loadLeaveInput(trx, staffId);
  const result = computeLeave(input, today);
  const events = [...result.events, ...result.scheduledUses].filter((e) => e.kind === 'use' && e.usage && ids.has(e.usage.id));
  if (events.length === 0) return 0;
  const rows = await trx
    .insertInto('leave.ledger')
    .values(events.map((e) => ledgerRow(e, staffId, { requestId: e.usage!.id, createdBy: accountId })))
    .onConflict((oc) => oc.column('entry_key').doNothing())
    .returning('id')
    .execute();
  return rows.length;
}

export { COMP_REASON };
