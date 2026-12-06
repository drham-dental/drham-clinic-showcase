// 앱 도입 기준일(직원별) — 2026-10-28 원장님 결정: "작년거는 연차 다 쓴걸로 계산해서 가야해. 기존 직원들 연차 모두 소진했어".
// 앱에 등록될 때 입사 1년이 지났던 직원: 등록일(core.staff.created_at, 서울 날짜)이 속한 연차 연도 시작일(입사 기념일).
// 그 전에 생긴 연차는 도입 전에 모두 쓴 것으로 보고 다시 계산하지 않는다(엔진의 도입 기준일 ledgerStartDate, 기초 잔액 0).
// 입사 1년 미만으로 등록된 직원: null(입사일부터 법 규칙 그대로). 화면(apps/web/src/lib/season.ts)과 같은 기준.
function anniversary(hireDate: string, year: number): string {
  const [, m, d] = hireDate.split('-');
  const iso = `${year}-${m}-${d}`;
  // 2월 29일 입사: 평년에는 3월 1일
  return new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : `${year}-03-01`;
}

export function introStartDate(hireDate: string, registeredOn: string | null | undefined): string | null {
  if (!registeredOn) return null;
  let y = Number(registeredOn.slice(0, 4));
  if (anniversary(hireDate, y) > registeredOn) y -= 1;
  if (y - Number(hireDate.slice(0, 4)) < 1) return null;
  return anniversary(hireDate, y);
}

/**
 * 그 날짜가 속한 연차 연도의 첫날(입사 기념일 기준 — 근로기준법 제60조는 입사일부터 1년 단위로 센다).
 * 입사 1년 전이면 입사일. 같은 연차 연도인지 비교할 때 쓴다(원장 날짜 바꾸기, 2026-11-27).
 */
export function leaveYearStart(hireDate: string, day: string): string {
  let y = Number(day.slice(0, 4));
  if (anniversary(hireDate, y) > day) y -= 1;
  if (y <= Number(hireDate.slice(0, 4))) return hireDate;
  return anniversary(hireDate, y);
}
