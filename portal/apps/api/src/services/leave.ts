// DB → 계산 엔진 입력 (ToDo 4.5). 엔진은 순수 함수라 DB를 모르고, 여기서 한 직원의 자료를 모아 넘긴다.
// 조회는 요청한 사람의 역할(트랜잭션) 안에서 하므로 DB 권한·행 수준 보안이 그대로 적용된다.
import {
  computeLeave,
  d,
  daysText,
  isBefore,
  DEFAULT_SETTINGS,
  hoursText,
  KIND_LABEL,
  makeCalendar,
  type AttendanceException,
  type EngineSettings,
  type LeaveInput,
  type LeaveResult,
  type LeaveUsage,
  type PlainDate,
  type Weekday,
  type WorkTerm,
  citations,
} from '@dental/engine';
import { sql, type Selectable } from 'kysely';
import { parseDateRange, type Trx } from '../db/index.ts';
import type { DB } from '../db/schema.ts';
import { notFound } from '../errors.ts';
import { introStartDate } from './intro-start.ts';

export function toWorkTerm(row: { period: string; employment_type: string; daily_minutes: number[]; daily_break_minutes: number[] | null }): WorkTerm {
  const { start, end } = parseDateRange(row.period);
  const dailyMinutes: Partial<Record<Weekday, number>> = {};
  const dailyBreakMinutes: Partial<Record<Weekday, number>> = {};
  row.daily_minutes.forEach((m, i) => {
    if (m > 0) dailyMinutes[(i + 1) as Weekday] = m;
  });
  row.daily_break_minutes?.forEach((m, i) => {
    if ((row.daily_minutes[i] ?? 0) > 0) dailyBreakMinutes[(i + 1) as Weekday] = m;
  });
  return {
    start: d(start),
    end: end ? d(end) : null,
    employmentType: row.employment_type as WorkTerm['employmentType'],
    dailyMinutes,
    ...(row.daily_break_minutes ? { dailyBreakMinutes } : {}),
  };
}

export async function loadSettings(trx: Trx): Promise<EngineSettings> {
  const rows = await trx.selectFrom('core.setting').select(['key', 'value']).execute();
  const v = new Map(rows.map((r) => [r.key, r.value as unknown]));
  return {
    normalWeeklyMinutes: Number(v.get('normal_weekly_minutes') ?? DEFAULT_SETTINGS.normalWeeklyMinutes),
    normalDailyMinutes: Number(v.get('normal_daily_minutes') ?? DEFAULT_SETTINGS.normalDailyMinutes),
    weekStartsOn: Number(v.get('week_starts_on') ?? 1) as EngineSettings['weekStartsOn'],
    parttimeLeaveEnabled: v.get('parttime_leave_enabled') === true,
    parttimeMonthlyRounding: v.get('parttime_monthly_rounding') === 'cumulative' ? 'cumulative' : 'per_grant',
  };
}

/** 연차 소정근로일에서 빼는 쉬는 날 종류(core.closed_day, 0053). 제62조 대체일은 그날 연차를 쓰므로 근로일 그대로 */
export const LEAVE_CLOSED_KINDS = ['public_holiday', 'clinic_closed'] as const;

/**
 * 연차 소정근로일. 쉬는 날 한 곳(core.closed_day = calendar_day + kr_public_holiday, 0053)의 공휴일·치과 휴진을 뺀다.
 * 보상반차·진료일수도 같은 뷰를 읽는다(리뷰 수정 1차 PR-3 — 예전에는 공식 공휴일 표를 연차만 따로 보지 않았다).
 * 휴일이 바뀌면 통장 대조(services/reconcile.ts)가 이미 기록된 차감·발생을 정정한다.
 */
export async function loadCalendar(trx: Trx) {
  const days = await trx.selectFrom('core.closed_day').select(['day', 'kind']).where('kind', 'in', [...LEAVE_CLOSED_KINDS]).execute();
  return makeCalendar(days.map((x) => String(x.day).slice(0, 10)));
}

export interface LoadOptions {
  /** 대기 신청을 엔진에 '대기'로 넘길지(가용 잔액 계산) */
  includePending?: boolean;
  /** 이 신청들은 승인된 것으로 가정(일괄 승인 계산용) */
  assumeApproved?: Set<string>;
  /** 이 신청은 빼고 계산(취소 계산용) */
  exclude?: Set<string>;
}

interface LeaveRows {
  staff: { id: string; name: string; hire_date: string; last_work_date: string | null; leave_exempt: boolean; registered_on: string | null };
  terms: { period: string; employment_type: string; daily_minutes: number[]; daily_break_minutes: number[] | null }[];
  exceptions: { period: string; kind: string; treatment: string }[];
  requests: { id: string; leave_date: string; unit: string; status: string; deduct_on: string | null; advance: boolean; agreement_no: string | null }[];
  opening: { entry_key: string; effective_date: string; minutes: number; expires_on: string | null }[];
  promoted: string[];
}

type StaffRow = Selectable<DB['core.staff']>;

/**
 * 직원 한 줄 전체. 데스크 공용 계정(r_desk)은 core.staff 의 일부 칸(이름·직종·연락처·상태 등)만 읽을 수 있으므로(0052 9, 3-e·10-e)
 * 계정에 연결된 본인 행만 정의자 함수 core.own_staff_row() 로 읽는다. 데스크에게 다른 직원은 '없음'(undefined).
 * 원장·직원은 행 수준 보안 그대로(직원은 본인만).
 */
export async function readStaffRow(trx: Trx, staffId: string): Promise<StaffRow | undefined> {
  const who = await sql<{ desk: boolean }>`SELECT current_user = 'r_desk' AS desk`.execute(trx);
  if (who.rows[0]?.desk) {
    const r = await sql<StaffRow>`SELECT * FROM core.own_staff_row() WHERE id = ${staffId}::uuid`.execute(trx);
    return r.rows[0];
  }
  return trx.selectFrom('core.staff').selectAll().where('id', '=', staffId).executeTakeFirst();
}

/** 앱에 등록된 날(서울 날짜) */
export function registeredOn(createdAt: Date | string): string {
  const t = new Date(createdAt).getTime() + 9 * 3600_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** 요청한 사람의 역할(행 수준 보안) 그대로 읽는다 — 원장, 본인(데스크 계정 본인은 core.own_staff_row) */
async function rowsByRls(trx: Trx, staffId: string): Promise<LeaveRows> {
  const row = await readStaffRow(trx, staffId);
  if (!row) throw notFound('직원');
  const staff = { id: row.id, name: row.name, hire_date: row.hire_date, last_work_date: row.last_work_date, leave_exempt: row.leave_exempt, registered_on: registeredOn(row.created_at) };
  // 한 트랜잭션은 DB 연결 하나라 질의를 차례로 보낸다
  const terms = await trx.selectFrom('core.work_term').select(['period', 'employment_type', 'daily_minutes', 'daily_break_minutes']).where('staff_id', '=', staffId).where('deleted_at', 'is', null).execute();
  const exceptions = await trx.selectFrom('leave.attendance_exception').select(['period', 'kind', 'treatment']).where('staff_id', '=', staffId).execute();
  const requests = await trx
    .selectFrom('leave.request as r')
    .leftJoin('leave.art62_agreement as g', 'g.id', 'r.agreement_id')
    .select(['r.id', 'r.leave_date', 'r.unit', 'r.status', 'r.deduct_on', 'r.advance', 'g.agreement_no'])
    .where('r.staff_id', '=', staffId)
    .where('r.status', 'in', ['pending', 'approved'])
    .execute();
  const opening = await trx
    .selectFrom('leave.ledger')
    .select(['entry_key', 'effective_date', 'minutes', 'expires_on'])
    .where('staff_id', '=', staffId)
    .where('kind', '=', 'opening')
    .execute();
  // 제61조 사용 촉진을 2단계(시기 지정 통보)까지 마친 발생 건 → 소멸해도 수당 대상 아님
  const promoted = await trx.selectFrom('leave.use_promotion').select('grant_entry_key').where('staff_id', '=', staffId).where('step', '=', 2).execute();
  return {
    staff: { ...staff, hire_date: String(staff.hire_date), last_work_date: staff.last_work_date ? String(staff.last_work_date) : null },
    terms,
    exceptions,
    requests: requests.map((r) => ({ ...r, deduct_on: r.deduct_on ? String(r.deduct_on) : null, agreement_no: r.agreement_no ?? null })),
    opening: opening.map((o) => ({ ...o, effective_date: String(o.effective_date), expires_on: o.expires_on ? String(o.expires_on) : null })),
    promoted: promoted.map((p) => p.grant_entry_key),
  };
}

/**
 * 중간관리자가 다른 직원의 신청 가능 여부를 볼 때: 정의자 함수 leave.proxy_leave_input(0052)이 계산에 필요한 칸만 준다
 * (전화번호·사유·결근 메모 없음). 직원 역할은 동료 행을 직접 읽지 못한다.
 */
async function rowsByProxyFunction(trx: Trx, staffId: string): Promise<LeaveRows> {
  const r = await sql<{ j: LeaveRows }>`SELECT leave.proxy_leave_input(${staffId}::uuid) AS j`.execute(trx);
  const j = r.rows[0]?.j;
  if (!j) throw notFound('직원');
  return j;
}

/**
 * 한 직원의 엔진 입력을 모은다. 볼 권한이 없으면 '직원을 찾을 수 없음'.
 * opts.via = 'proxy' 이면 중간관리자용 정의자 함수로 읽는다(그 함수가 권한을 다시 확인한다).
 */
export async function loadLeaveInput(trx: Trx, staffId: string, opts: LoadOptions & { via?: 'rls' | 'proxy' } = {}): Promise<LeaveInput & { staffName: string }> {
  const rows = opts.via === 'proxy' ? await rowsByProxyFunction(trx, staffId) : await rowsByRls(trx, staffId);
  const { staff, terms, exceptions, requests, opening, promoted } = rows;
  const settings = await loadSettings(trx);
  const calendar = await loadCalendar(trx);
  const usages: LeaveUsage[] = [];
  const pending: LeaveUsage[] = [];
  for (const r of requests) {
    if (opts.exclude?.has(r.id)) continue;
    const u: LeaveUsage = { id: r.id, date: d(r.leave_date), unit: r.unit as LeaveUsage['unit'], ...(r.agreement_no ? { agreementId: r.agreement_no } : {}),
      ...(r.deduct_on ? { deductOn: d(r.deduct_on) } : {}),
      ...(r.advance ? { advance: true } : {}),
    };
    if (r.status === 'approved' || opts.assumeApproved?.has(r.id)) usages.push(u);
    else if (opts.includePending !== false) pending.push(u);
  }
  const ex: AttendanceException[] = exceptions.map((e) => {
    const { start, end } = parseDateRange(e.period);
    return { start: d(start), end: d(end!), kind: e.kind as AttendanceException['kind'], treatment: e.treatment as AttendanceException['treatment'] };
  });
  const introStart = introStartDate(String(staff.hire_date).slice(0, 10), staff.registered_on);
  const openings = opening.map((o) => ({ id: o.entry_key, date: d(o.effective_date), minutes: o.minutes, expiresOn: d(o.expires_on!) }));
  return {
    staffName: staff.name,
    employee: { id: staff.id, hireDate: d(staff.hire_date), lastWorkDate: staff.last_work_date ? d(staff.last_work_date) : null },
    terms: terms.map(toWorkTerm),
    calendar,
    exceptions: ex,
    usages,
    pending,
    opening: openings,
    promotedGrantKeys: promoted,
    ...(staff.leave_exempt ? { leaveExempt: true } : {}),
    ...(openings.length > 0
      ? { ledgerStartDate: openings.map((o) => o.date).reduce((a, b) => (a.since(b).sign <= 0 ? a : b)) }
      : introStart
        ? { ledgerStartDate: d(introStart) } // 도입 전 연차는 모두 소진(기초 잔액 0) — 2026-10-28 원장님
        : {}),
    settings,
  };
}

export async function computeFor(trx: Trx, staffId: string, today: PlainDate, opts: LoadOptions = {}): Promise<{ input: LeaveInput; result: LeaveResult; staffName: string }> {
  const input = await loadLeaveInput(trx, staffId, opts);
  return { input, result: computeLeave(input, today), staffName: input.staffName };
}

/** 엔진의 통장 기록 → leave.ledger 행 */
export function ledgerRow(e: LeaveResult['events'][number], staffId: string, extra: { requestId?: string | null; agreementId?: string | null; createdBy?: string | null } = {}) {
  return {
    staff_id: staffId,
    entry_key: e.key,
    kind: e.kind,
    effective_date: e.date.toString(),
    minutes: e.minutes,
    expires_on: e.expiresOn?.toString() ?? null,
    period: e.period ? `[${e.period.start},${e.period.end}]` : null,
    allocations: e.allocations ? JSON.stringify(e.allocations) : null,
    legal_refs: e.legalRefs,
    explanation: e.explanation,
    needs_review: e.needsReview,
    review_reasons: e.reviewReasons,
    request_id: extra.requestId ?? null,
    agreement_id: extra.agreementId ?? null,
    created_by: extra.createdBy ?? null,
  };
}

/** 화면에 보낼 연차 요약. 분과 함께 '9일(72시간)' 같은 표시 문구를 붙인다 */
export function leaveView(r: LeaveResult) {
  if (r.leaveStatus === 'no_leave') {
    return { leaveStatus: r.leaveStatus, asOf: r.asOf, message: '연차가 없는 직원입니다(원장님 설정: 연차 없음). 출퇴근만 집계합니다.' };
  }
  if (r.leaveStatus === 'parttime_disabled') {
    return {
      leaveStatus: r.leaveStatus,
      asOf: r.asOf,
      message: '파트타임(단시간 근로자)는 1차 버전에서 연차를 표시하지 않습니다. 출퇴근·주간 근무시간만 집계합니다.',
    };
  }
  const day = r.dayBasis?.minutes ?? null;
  const text = (m: number) => (day ? daysText(m, day).text : hoursText(m));
  const amount = (m: number) => ({ minutes: m, text: text(m) });
  // 잔액 표시용(계산 규칙은 그대로): 지금 살아 있는 발생분 합계(T)와 그중 쓴 양(U = T − 남은 연차, 앞당겨 쓴 것 포함)
  const live = r.grants.filter((g) => isBefore(r.asOf, g.expiresOn));
  const grantedMinutes = live.reduce((t, g) => t + g.minutes, 0);
  const summary = {
    granted: amount(grantedMinutes),
    used: amount(grantedMinutes - r.remainingMinutes),
    /** 1년 미만(월 개근 발생 중): '지금까지 생긴 T일 중'으로 표시 */
    accruingSoFar: live.length === 0 || live.some((g) => g.kind === 'grant_monthly'),
  };
  return {
    summary,
    leaveStatus: r.leaveStatus,
    asOf: r.asOf,
    dayMinutes: day,
    dayUniform: r.dayBasis?.uniform ?? null,
    balance: amount(r.balanceMinutes),
    remaining: amount(r.remainingMinutes),
    pending: amount(r.pendingMinutes),
    available: amount(r.availableMinutes),
    approvedFuture: amount(r.approvedFutureMinutes),
    upcomingExpiries: r.upcomingExpiries.map((x) => ({ ...x, text: text(x.remainingMinutes) })),
    nextAccrual: r.nextAccrual ? { ...r.nextAccrual, text: text(r.nextAccrual.minutes), estimate: true } : null,
    payable: r.payable,
    needsReview: r.needsReview,
    reviewReasons: r.reviewReasons,
    issues: r.issues,
    events: [...r.events, ...r.scheduledUses].map((e) => ({
      key: e.key,
      date: e.date,
      kind: e.kind,
      label: KIND_LABEL[e.kind],
      minutes: e.minutes,
      text: text(e.minutes),
      expiresOn: e.expiresOn ?? null,
      // 지난 연차 연도 날짜를 이번 연차 연도에서 뺀 사용분(이미 쓴 연차 넣기): 차감된 연차 연도 시작일
      deductOn: e.usage?.deductOn ?? null,
      explanation: e.explanation,
      legalRefs: e.legalRefs,
      // 화면에 보일 조문 문구(그날 시행 중인 표기, 예: '근로기준법 제60조 제2항')
      legalCitations: citations(e.legalRefs, e.date),
      needsReview: e.needsReview,
      reviewReasons: e.reviewReasons,
      scheduled: r.scheduledUses.includes(e),
    })),
    nonGrants: r.nonGrants,
  };
}
