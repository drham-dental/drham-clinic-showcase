// 잔여 연차 설명 화면의 표시 시작일(2026-10-28 원장님 결정).
// - 앱에 등록될 때 입사 1년이 지났으면: 등록일이 속한 연차 연도의 시작일(입사 기념일)부터.
// - 입사 1년 미만으로 등록됐으면: 입사일부터.
// 시작일은 고정이라 해가 바뀌어도 그 뒤 기록은 계속 쌓여 보인다. 계산 규칙은 엔진 그대로, 여기서는 보여 줄 범위만 정한다.
function anniversary(hireDate: string, year: number): string {
  const [, m, d] = hireDate.split('-');
  // 2월 29일 입사: 평년에는 3월 1일을 기념일로 본다
  const iso = `${year}-${m}-${d}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return t.toISOString().slice(0, 10) === iso ? iso : `${year}-03-01`;
}

export interface DisplayStart {
  start: string;
  /** true: 입사 1년이 지나 등록된 직원(옛 연도는 숨김) */
  trimmed: boolean;
}

export function displayStart(hireDate: string, registeredOn: string | null | undefined): DisplayStart {
  const reg = registeredOn ?? hireDate;
  let y = Number(reg.slice(0, 4));
  if (anniversary(hireDate, y) > reg) y -= 1;
  if (y - Number(hireDate.slice(0, 4)) < 1) return { start: hireDate, trimmed: false };
  return { start: anniversary(hireDate, y), trimmed: true };
}

/** 표시 시작일 이후 기록만 보이되, 시작일 전 날짜라도 이번 연차 연도에서 차감된 사용분(deductOn ≥ 시작일)은 남긴다
 * (2026-10-29 원장님: 기념일 전 날짜로 넣은 연차가 설명 화면에서 빠져 보이던 문제). */
export function visibleWhyEvents<E extends { date: string; deductOn?: string | null }>(events: E[], start: string | null): E[] {
  return events.filter((e) => !start || e.date >= start || (!!e.deductOn && e.deductOn >= start));
}

/** 오늘이 속한 연차 연도의 시작일: 오늘 이전 마지막 입사 기념일(1년 미만이면 입사일) */
export function currentYearStart(hireDate: string, today: string): string {
  let y = Number(today.slice(0, 4));
  if (anniversary(hireDate, y) > today) y -= 1;
  return y <= Number(hireDate.slice(0, 4)) ? hireDate : anniversary(hireDate, y);
}

export interface PastYearRequest { id: string; leave_date: string; unit: string; status: string; deduct_on?: string | null; unitLabel?: string; statusLabel?: string }
export interface PastYear<R extends PastYearRequest> {
  from: string;
  /** 다음 연차 연도 시작일 전날 */
  to: string;
  grantedMinutes: number;
  /** 그 연도에서 차감된 승인 사용 기록, 날짜순(취소 건은 DB에만 남고 화면에 안 보임, 2026-10-29 원장님) */
  entries: R[];
}

function dayBefore(iso: string): string {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

/**
 * 지난 연차 보기(2026-10-29 원장님): 표시 시작일 ~ 이번 연차 연도 시작 전까지를 연차 연도별로 나눠, 최근 연도부터.
 * 발생(+)은 grant 종류 기록만 더하고, 소멸·수당 대상 줄은 쓰지 않는다. 사용은 승인된 신청 기록만 차감 연도로 묶는다.
 * 표시만 한다 — 잔액 계산은 엔진 그대로.
 */
export function pastLeaveYears<R extends PastYearRequest>(
  hireDate: string,
  displayFrom: string,
  today: string,
  events: { date: string; kind: string; minutes: number }[],
  requests: R[],
): PastYear<R>[] {
  const cur = currentYearStart(hireDate, today);
  const starts: string[] = [];
  for (let s = currentYearStart(hireDate, dayBefore(cur)); s >= displayFrom && s < cur; s = currentYearStart(hireDate, dayBefore(s))) {
    starts.push(s);
    if (s === hireDate) break;
  }
  return starts.map((from, i) => {
    const next = i === 0 ? cur : starts[i - 1]!;
    const inYear = (d: string) => d >= from && d < next;
    return {
      from,
      to: dayBefore(next),
      grantedMinutes: events.filter((e) => e.kind.startsWith('grant') && inYear(e.date)).reduce((t, e) => t + e.minutes, 0),
      entries: requests
        .filter((r) => r.status === 'approved' && inYear(r.deduct_on ?? r.leave_date))
        .sort((a, b) => a.leave_date.localeCompare(b.leave_date)),
    };
  });
}
