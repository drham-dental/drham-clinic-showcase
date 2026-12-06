// 연차 통장 (ToDo 2.7 사용 차감과 자투리 시간, 2.8 소멸과 수당 대상 표시, Concept §4.1).
//
// 발생(+) → 사용(−) → 소멸·정산(마감)을 날짜순으로 쌓고, 잔액은 그 합계다.
// 사용은 '먼저 소멸하는 발생 건부터' 빠진다(근로자에게 유리).
import { validateExceptions } from './attendance.ts';
import { generateGrants, type AccrualContext } from './accrual.ts';
import { addDays, cmp, isAfter, isBefore, korean, type PlainDate } from './dates.ts';
import { DEFAULT_SETTINGS, PROVISIONAL, reviewReason, type EngineSettings } from './policy.ts';
import { hoursText } from './proration.ts';
import { dayBasis, scheduledMinutesOn, termOn, validateTerms, weeklyMinutes } from './schedule.ts';
import type {
  EngineIssue,
  GrantKind,
  GrantSnapshot,
  LeaveInput,
  LeaveResult,
  LeaveUsage,
  LedgerEvent,
  LedgerKind,
} from './types.ts';

const UNIT_LABEL = { full: '종일', half_am: '오전 반차', half_pm: '오후 반차' } as const;

/** 같은 날짜 안의 처리 순서: 소멸 → 발생 → 사용 → 퇴직 정산 */
const PHASE: Record<LedgerKind, number> = {
  expire_payable: 0,
  expire_promoted: 0,
  opening: 1,
  grant_monthly: 1,
  grant_annual: 1,
  grant_bonus: 1,
  grant_low_attendance: 1,
  grant_prorated: 1,
  use: 2,
  settle_payable: 3,
};

export function compareEvents(a: LedgerEvent, b: LedgerEvent): number {
  return cmp(a.date, b.date) || PHASE[a.kind] - PHASE[b.kind] || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

interface Normalized {
  ctx: AccrualContext;
  input: LeaveInput;
}

function normalize(input: LeaveInput): Normalized {
  const settings: EngineSettings = { ...DEFAULT_SETTINGS, ...input.settings };
  return {
    input,
    ctx: {
      employee: input.employee,
      terms: validateTerms(input.terms),
      calendar: input.calendar,
      exceptions: validateExceptions(input.exceptions ?? []),
      settings,
    },
  };
}

/** 사용 1건의 차감 분: 종일 = 그날 소정근로시간, 반차 = 그 절반 (결정 ④, Q4). */
export function usageMinutes(
  ctx: AccrualContext,
  usage: LeaveUsage,
): { minutes: number; reviewReasons: string[]; scheduled: number } {
  const term = termOn(ctx.terms, usage.date);
  let scheduled = scheduledMinutesOn(ctx.terms, ctx.calendar, usage.date);
  // 토요일: 근무표에 없어도 병원이 여는 토요일이 있어 연차를 쓸 수 있다(2026-10-28 원장님). 1일 기준만큼 뺀다.
  // 일요일·공휴일·약정 휴무일은 그대로 막는다.
  if (scheduled === 0 && term && usage.date.dayOfWeek === 6 && !ctx.calendar.nonWorkingDays.has(usage.date.toString())) {
    scheduled = Math.round(dayBasis(term).minutes);
  }
  const reasons: string[] = [];
  if (term && !dayBasis(term).uniform && PROVISIONAL.dayDeduction === 'scheduled-that-day') {
    reasons.push(reviewReason('Q4', `그날 소정근로시간 ${hoursText(scheduled)} 기준 차감`));
  }
  if (usage.unit === 'full') return { minutes: scheduled, reviewReasons: reasons, scheduled };
  if (scheduled % 2 !== 0) reasons.push(reviewReason('Q15', `${scheduled}분의 절반을 내림`));
  return { minutes: Math.floor(scheduled / 2), reviewReasons: reasons, scheduled };
}

interface GrantState extends GrantSnapshot {
  event: LedgerEvent;
}

/**
 * 직원 1명의 연차 통장을 기준일(asOf) 시점으로 계산한다.
 * 같은 입력과 asOf면 항상 같은 결과(순수 함수). asOf 이전 기록은 asOf가 늘어나도 바뀌지 않는다.
 */
export function computeLeave(input: LeaveInput, asOf: PlainDate): LeaveResult {
  const { ctx } = normalize(input);
  const { employee } = ctx;
  if (input.leaveExempt) return { ...disabledResult(ctx, asOf), leaveStatus: 'no_leave' };
  if (isPartTimeLeaveDisabled(ctx, asOf)) return disabledResult(ctx, asOf);
  const promoted = new Set(input.promotedGrantKeys ?? []);
  const issues: EngineIssue[] = [];
  const reviewReasons: string[] = [];

  // 1) 발생
  const accrual = generateGrants(ctx, asOf);
  const start = input.ledgerStartDate ?? null;
  const afterStart = (date: PlainDate) => start === null || !isBefore(date, start);
  const grantEvents: LedgerEvent[] = accrual.grants.filter((g) => afterStart(g.date));
  for (const o of input.opening ?? []) {
    if (isAfter(o.date, asOf)) continue;
    grantEvents.push({
      key: `${employee.id}|opening|${o.id}`,
      employeeId: employee.id,
      date: o.date,
      kind: 'opening',
      minutes: o.minutes,
      expiresOn: o.expiresOn,
      legalRefs: [],
      explanation: `도입 시 기초 잔액 ${hoursText(o.minutes)} (직원 확인 서명 기준)`,
      needsReview: false,
      reviewReasons: [],
    });
  }

  // 2) 사용(승인분 + 대기분). 대기분은 통장에 넣지 않고 가용 잔액 계산에만 쓴다.
  type UseItem = { usage: LeaveUsage; minutes: number; pending: boolean; reasons: string[] };
  const useItems: UseItem[] = [];
  const seenDates = new Map<string, string>();
  const addUses = (list: readonly LeaveUsage[], pending: boolean) => {
    for (const u of list) {
      if (!afterStart(u.deductOn ?? u.date)) continue; // 도입 전 사용은 기초 잔액에 이미 반영됨
      const um = usageMinutes(ctx, u);
      if (employee.lastWorkDate && isAfter(u.date, employee.lastWorkDate)) {
        issues.push({ code: 'usage_after_last_work_day', usageId: u.id, message: `${korean(u.date)}은 마지막 근무일 이후입니다.` });
        continue;
      }
      if (um.scheduled === 0) {
        issues.push({
          code: 'usage_on_non_working_day',
          usageId: u.id,
          message: `${korean(u.date)}은 소정근로일이 아니어서 연차를 쓸 수 없습니다.`,
        });
        continue;
      }
      const dup = seenDates.get(u.date.toString());
      if (dup !== undefined) {
        issues.push({ code: 'duplicate_usage_date', usageId: u.id, message: `${korean(u.date)}에 이미 다른 신청(${dup})이 있습니다.` });
        continue;
      }
      seenDates.set(u.date.toString(), u.id);
      useItems.push({ usage: u, minutes: um.minutes, pending, reasons: um.reviewReasons });
    }
  };
  addUses(input.usages ?? [], false);
  addUses(input.pending ?? [], true);

  // 3) 날짜순으로 처리
  const grants: GrantState[] = [];
  const events: LedgerEvent[] = [];
  const scheduledUses: LedgerEvent[] = [];
  let pendingMinutes = 0;
  /** 앞당겨 쓴 연차 중 아직 메우지 못한 분 → 다음 발생분에서 먼저 뺀다 */
  let advanceDebt = 0;
  const settleDate = employee.lastWorkDate ? addDays(employee.lastWorkDate, 1) : null;

  type Step = { date: PlainDate; phase: number; run: () => void };
  const steps: Step[] = [];

  for (const g of grantEvents) {
    steps.push({
      date: g.date,
      phase: 1,
      run: () => {
        grants.push({
          key: g.key,
          kind: g.kind as GrantKind,
          date: g.date,
          expiresOn: g.expiresOn!,
          minutes: g.minutes,
          remainingMinutes: g.minutes,
          promoted: promoted.has(g.key),
          event: g,
        });
        events.push(g);
        if (advanceDebt > 0) {
          const st = grants.at(-1)!;
          const take = Math.min(advanceDebt, st.remainingMinutes);
          st.remainingMinutes -= take;
          advanceDebt -= take;
        }
      },
    });
    const expireDate = addDays(g.expiresOn!, 1);
    if (!isAfter(expireDate, asOf)) {
      steps.push({
        date: expireDate,
        phase: 0,
        run: () => {
          const st = grants.find((x) => x.key === g.key);
          if (!st || st.remainingMinutes <= 0) return;
          const kind: LedgerKind = st.promoted ? 'expire_promoted' : 'expire_payable';
          events.push({
            key: `${g.key}|expire`,
            employeeId: employee.id,
            date: expireDate,
            kind,
            minutes: -st.remainingMinutes,
            allocations: [{ grantKey: g.key, minutes: st.remainingMinutes }],
            legalRefs: ['ART60_EXPIRY', 'ART61'],
            explanation:
              `${korean(g.expiresOn!)}까지 쓰지 않은 ${hoursText(st.remainingMinutes)} 소멸 → ` +
              (st.promoted ? '사용 촉진을 마쳐 수당 대상 아님' : '사용 촉진 기록이 없어 미사용 수당 대상'),
            needsReview: false,
            reviewReasons: [],
          });
          st.remainingMinutes = 0;
        },
      });
    }
  }

  for (const item of useItems) {
    steps.push({
      date: item.usage.deductOn ?? item.usage.date,
      phase: 2,
      run: () => {
        const u = item.usage;
        const on = u.deductOn ?? u.date;
        const usable = grants
          .filter((g) => g.remainingMinutes > 0 && !isBefore(g.expiresOn, on))
          .sort((a, b) => cmp(a.expiresOn, b.expiresOn) || cmp(a.date, b.date) || (a.key < b.key ? -1 : 1));
        let need = item.minutes;
        const allocations: { grantKey: string; minutes: number }[] = [];
        for (const g of usable) {
          if (need === 0) break;
          const take = Math.min(need, g.remainingMinutes);
          g.remainingMinutes -= take;
          need -= take;
          allocations.push({ grantKey: g.key, minutes: take });
        }
        if (need > 0 && u.advance) {
          if (!item.pending) advanceDebt += need;
        } else if (need > 0) {
          issues.push({
            code: 'usage_exceeds_balance',
            usageId: u.id,
            message: `${korean(u.date)} ${UNIT_LABEL[u.unit]}(${hoursText(item.minutes)})에 쓸 수 있는 연차가 ${hoursText(need)} 모자랍니다.`,
            shortfallMinutes: need,
          });
        }
        if (item.pending) {
          pendingMinutes += item.minutes;
          return;
        }
        const ev: LedgerEvent = {
          key: `${employee.id}|use|${u.id}`,
          employeeId: employee.id,
          date: u.date,
          kind: 'use',
          minutes: -item.minutes,
          allocations,
          usage: u,
          legalRefs: u.agreementId ? ['ART62'] : [],
          explanation:
            `${korean(u.date)} ${UNIT_LABEL[u.unit]} 사용 ${hoursText(item.minutes)}` +
            (u.agreementId ? ` (제62조 합의서 ${u.agreementId}에 따른 휴무일 대체)` : '') +
            (u.deductOn ? ` (${korean(u.deductOn)} 시작 연차 연도에서 차감)` : '') +
            (u.advance ? ' (앞당겨 쓴 연차: 다음 발생분에서 먼저 뺌)' : ''),
          needsReview: item.reasons.length > 0,
          reviewReasons: item.reasons,
        };
        if (isAfter(u.date, asOf)) scheduledUses.push(ev);
        else events.push(ev);
      },
    });
  }

  if (settleDate && !isAfter(settleDate, asOf)) {
    steps.push({
      date: settleDate,
      phase: 3,
      run: () => {
        for (const g of grants) {
          if (g.remainingMinutes <= 0) continue;
          events.push({
            key: `${g.key}|settle`,
            employeeId: employee.id,
            date: settleDate,
            kind: 'settle_payable',
            minutes: -g.remainingMinutes,
            allocations: [{ grantKey: g.key, minutes: g.remainingMinutes }],
            legalRefs: ['ART36'],
            explanation: `마지막 근무일 ${korean(employee.lastWorkDate!)} 현재 남은 ${hoursText(g.remainingMinutes)} → 퇴직 시 미사용 수당 대상`,
            needsReview: false,
            reviewReasons: [],
          });
          g.remainingMinutes = 0;
        }
      },
    });
  }

  steps.sort((a, b) => cmp(a.date, b.date) || a.phase - b.phase);
  for (const s of steps) s.run();
  events.sort(compareEvents);
  scheduledUses.sort(compareEvents);

  // 4) 합계
  const balanceMinutes = events.reduce((sum, e) => sum + e.minutes, 0);
  const approvedFutureMinutes = negate(scheduledUses.reduce((sum, e) => sum + e.minutes, 0));
  const remainingMinutes = balanceMinutes - approvedFutureMinutes;

  for (const e of [...events, ...scheduledUses]) reviewReasons.push(...e.reviewReasons);
  for (const n of accrual.nonGrants) reviewReasons.push(...n.reviewReasons);

  const term = termOn(ctx.terms, asOf) ?? ctx.terms.at(-1) ?? null;
  const basis = term ? dayBasis(term) : null;
  if (basis && !basis.uniform) reviewReasons.push(reviewReason('Q4', '화면의 1일 환산은 평균값'));

  const uniqueReasons = [...new Set(reviewReasons)];
  return {
    employeeId: employee.id,
    asOf,
    leaveStatus: 'active',
    events,
    scheduledUses,
    nonGrants: accrual.nonGrants,
    grants: grants.map(({ event: _event, ...rest }) => rest),
    balanceMinutes,
    approvedFutureMinutes,
    remainingMinutes,
    pendingMinutes,
    availableMinutes: remainingMinutes - pendingMinutes,
    upcomingExpiries: grants
      .filter((g) => g.remainingMinutes > 0 && !isBefore(g.expiresOn, asOf))
      .sort((a, b) => cmp(a.expiresOn, b.expiresOn))
      .map((g) => ({ grantKey: g.key, expiresOn: g.expiresOn, remainingMinutes: g.remainingMinutes })),
    nextAccrual: estimateNextAccrual(ctx, asOf),
    payable: {
      expiredMinutes: negate(sumKind(events, 'expire_payable')),
      settlementMinutes: negate(sumKind(events, 'settle_payable')),
    },
    dayBasis: basis,
    needsReview: uniqueReasons.length > 0,
    reviewReasons: uniqueReasons,
    issues,
  };
}

/** −0이 화면에 '-0'으로 나오지 않게 */
function negate(x: number): number {
  return x === 0 ? 0 : -x;
}

/** 기준일 근로조건이 단시간(주 소정근로시간 < 통상 근로자)이고 알바 연차 설정이 꺼져 있는가. */
export function isPartTimeLeaveDisabled(ctx: AccrualContext, asOf: PlainDate): boolean {
  if (ctx.settings.parttimeLeaveEnabled) return false;
  const term = termOn(ctx.terms, asOf) ?? ctx.terms.at(-1)!;
  return weeklyMinutes(term) < ctx.settings.normalWeeklyMinutes;
}

/** 알바 연차가 꺼져 있을 때: 통장·잔액·알림 대상이 모두 비어 있는 결과. */
function disabledResult(ctx: AccrualContext, asOf: PlainDate): LeaveResult {
  const term = termOn(ctx.terms, asOf) ?? ctx.terms.at(-1)!;
  return {
    employeeId: ctx.employee.id,
    asOf,
    leaveStatus: 'parttime_disabled',
    events: [],
    scheduledUses: [],
    nonGrants: [],
    grants: [],
    balanceMinutes: 0,
    approvedFutureMinutes: 0,
    remainingMinutes: 0,
    pendingMinutes: 0,
    availableMinutes: 0,
    upcomingExpiries: [],
    nextAccrual: null,
    payable: { expiredMinutes: 0, settlementMinutes: 0 },
    dayBasis: dayBasis(term),
    needsReview: false,
    reviewReasons: [],
    issues: [],
  };
}

function sumKind(events: LedgerEvent[], kind: LedgerKind): number {
  return events.filter((e) => e.kind === kind).reduce((s, e) => s + e.minutes, 0);
}

/** 다음 발생 예정. 앞으로 예외(결근 등)가 없다고 가정한 추정값. */
function estimateNextAccrual(ctx: AccrualContext, asOf: PlainDate): LeaveResult['nextAccrual'] {
  const horizon = addDays(asOf, 400);
  const future = generateGrants(ctx, horizon).grants.filter((g) => isAfter(g.date, asOf));
  const first = future[0] ? future.reduce((a, b) => (isBefore(b.date, a.date) ? b : a)) : null;
  if (!first) return null;
  const sameDay = future.filter((g) => cmp(g.date, first.date) === 0);
  return {
    date: first.date,
    minutes: sameDay.reduce((s, g) => s + g.minutes, 0),
    kind: first.kind as GrantKind,
  };
}

export interface RequestCheck {
  ok: boolean;
  /** 이번 신청의 차감 합계(분) */
  minutes: number;
  /** 신청 후 신청 가능 잔여(분) */
  availableAfterMinutes: number;
  /** 거부 사유(화면 문구) */
  reasons: string[];
}

/**
 * 잔여를 볼 기준일. 오늘과 신청의 차감일(없으면 신청일) 중 가장 늦은 날.
 * 신청일이 입사 기념일 이후면 그 새 연차 연도의 발생분까지 계산에 들어간다.
 */
export function balanceAsOf(today: PlainDate, usages: readonly { date: PlainDate; deductOn?: PlainDate | null }[]): PlainDate {
  let horizon = today;
  for (const u of usages) {
    const on = u.deductOn ?? u.date;
    if (isAfter(on, horizon)) horizon = on;
  }
  return horizon;
}

/**
 * 신청 전 검사 (Concept §4.8(나) 7번, T14).
 * 이미 승인된 사용·대기 중인 신청을 모두 반영한 뒤에도, 신청 날짜가 속한 시점에 쓸 수 있는 연차가 있어야 한다.
 * 입사 기념일로 연차가 넘어간 날짜는 그 연도의 발생분(1년 미만 월 연차 소멸 뒤의 15일+가산)으로 잔여를 본다.
 * 신청일보다 나중에 생기는 연차를 미리 쓰는 신청은 막는다(Q11).
 */
export function checkRequest(input: LeaveInput, today: PlainDate, request: readonly LeaveUsage[]): RequestCheck {
  const asOf = balanceAsOf(today, request);
  const before = computeLeave(input, asOf);
  if (before.leaveStatus === 'no_leave') {
    return { ok: false, minutes: 0, availableAfterMinutes: 0, reasons: ['연차가 없는 직원입니다(연차 없음으로 설정됨).'] };
  }
  if (before.leaveStatus === 'parttime_disabled') {
    return {
      ok: false,
      minutes: 0,
      availableAfterMinutes: 0,
      reasons: ['파트타임(단시간 근로자) 연차는 1차 버전에서 사용하지 않습니다(설정 parttime_leave_enabled).'],
    };
  }
  const after = computeLeave({ ...input, pending: [...(input.pending ?? []), ...request] }, asOf);
  const requestIds = new Set(request.map((r) => r.id));
  const newIssues = after.issues.filter(
    (i) => requestIds.has(i.usageId) || !before.issues.some((b) => b.usageId === i.usageId && b.code === i.code),
  );
  const minutes = after.pendingMinutes - before.pendingMinutes;
  return {
    ok: newIssues.length === 0,
    minutes,
    availableAfterMinutes: after.availableMinutes,
    reasons: newIssues.map((i) => i.message),
  };
}
