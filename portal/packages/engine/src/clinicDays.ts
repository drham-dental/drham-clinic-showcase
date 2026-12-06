// 진료일수. 주 40시간 계약에서 한 달 진료일이 20일 이하면 토요일 진료를 더해 20을 채운다(원장 규칙).
// 진료일 = 그 달 월~금 − 공식 공휴일(kr_public_holiday) − 치과 휴진(clinic_closed).
// 토요일은 진료일로 표시하는 칸이 없으면 세지 않는다. saturdayClinic 이 있으면 그 토요일만 더한다.
import { d, type PlainDate } from './dates.ts';

export const CLINIC_DAY_TARGET = 20;

export interface ClinicDayInput {
  /** YYYY-MM-DD. 공식 공휴일. 주말 공휴일도 들어 있어도 월~금에서만 빠진다 */
  holidays: ReadonlySet<string>;
  /** YYYY-MM-DD. 원장이 넣은 휴진(여름휴가 등) */
  closures: ReadonlySet<string>;
  /**
   * 토요일을 진료일로 표시한 날짜. 지금 달력에는 그런 칸이 없어 보통 비어 있다.
   * 공휴일·휴진인 토요일은 넣어도 세지 않는다.
   */
  saturdayClinic?: ReadonlySet<string>;
}

export interface ClinicMonthCount {
  year: number;
  month: number;
  /** 월~금 진료일 + 표시된 토요일 진료 */
  days: number;
  /** 월~금만 */
  weekdayClinicDays: number;
  saturdayClinicDays: number;
  /** 예: 2027년 2월 진료일 18일 */
  label: string;
}

export function clinicDayLabel(year: number, month: number, days: number): string {
  return `${year}년 ${month}월 진료일 ${days}일`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 그 달의 진료일 수. year·month는 1~12. */
export function clinicDaysInMonth(year: number, month: number, input: ClinicDayInput): ClinicMonthCount {
  const first = d(`${year}-${pad(month)}-01`);
  const n = first.daysInMonth;
  let weekdayClinicDays = 0;
  let saturdayClinicDays = 0;
  for (let day = 1; day <= n; day++) {
    const iso = `${year}-${pad(month)}-${pad(day)}`;
    const date = d(iso);
    const off = input.holidays.has(iso) || input.closures.has(iso);
    if (date.dayOfWeek >= 1 && date.dayOfWeek <= 5) {
      if (!off) weekdayClinicDays++;
    } else if (date.dayOfWeek === 6 && input.saturdayClinic?.has(iso) && !off) {
      saturdayClinicDays++;
    }
  }
  const days = weekdayClinicDays + saturdayClinicDays;
  return { year, month, days, weekdayClinicDays, saturdayClinicDays, label: clinicDayLabel(year, month, days) };
}

/** 이번 달부터 nextYear 12월까지, 진료일이 target(기본 20) 이하인 달. */
export function shortClinicMonths(
  from: PlainDate,
  nextYear: number,
  input: ClinicDayInput,
  target = CLINIC_DAY_TARGET,
): ClinicMonthCount[] {
  const out: ClinicMonthCount[] = [];
  let year = from.year;
  let month = from.month;
  const last = nextYear * 12 + 12;
  while (year * 12 + month <= last) {
    const counted = clinicDaysInMonth(year, month, input);
    if (counted.days <= target) out.push(counted);
    month++;
    if (month === 13) {
      month = 1;
      year++;
    }
  }
  return out;
}
