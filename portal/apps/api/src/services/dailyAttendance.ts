// 출근일수 관리(일당) 월 집계 (2026-10-29 원장님). 하루 1일, 반일 없음.
// - 그날 취소되지 않은 출근(in) 기록이 있으면 '출근함(카드)'. 카드·PIN 모두 키오스크 출근 기록이다.
// - 아니면 데스크 표시: attended → '출근함(데스크 입력)', planned → '출근 예정'.
import { sql } from 'kysely';
import type { Trx } from '../db/index.ts';

export type DaySource = 'card' | 'desk';
export interface DailyDay { day: string; status: 'planned' | 'attended'; source: DaySource | null }
export interface DailyMonth {
  staffId: string;
  name: string;
  month: string;
  days: DailyDay[];
  /** 출근함 일수(카드 + 데스크 입력) */
  attended: number;
  card: number;
  desk: number;
  /** 아직 출근 기록 없는 예정일 */
  plannedLeft: number;
  /** 이번 달 예정 전체 = 출근함 + 남은 예정 */
  plannedTotal: number;
}

/** 순수 계산: 카드 출근일과 데스크 표시를 합친다 */
export function combineDays(cardDays: string[], marks: { day: string; status: string }[]): DailyDay[] {
  const out = new Map<string, DailyDay>();
  for (const m of marks) {
    if (m.status === 'attended') out.set(m.day, { day: m.day, status: 'attended', source: 'desk' });
    else if (m.status === 'planned') out.set(m.day, { day: m.day, status: 'planned', source: null });
  }
  for (const d of cardDays) out.set(d, { day: d, status: 'attended', source: 'card' });
  return [...out.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export function summarize(staffId: string, name: string, month: string, days: DailyDay[]): DailyMonth {
  const card = days.filter((d) => d.source === 'card').length;
  const desk = days.filter((d) => d.source === 'desk').length;
  const plannedLeft = days.filter((d) => d.status === 'planned').length;
  return { staffId, name, month, days, attended: card + desk, card, desk, plannedLeft, plannedTotal: card + desk + plannedLeft };
}

/** month = 'YYYY-MM'. staffId를 주면 그 직원만(출근일수 관리 표시가 없어도) */
export async function dailyMonths(trx: Trx, month: string, staffId?: string): Promise<DailyMonth[]> {
  const from = `${month}-01`;
  let q = trx.selectFrom('core.staff').select(['id', 'name']).orderBy('name');
  q = staffId ? q.where('id', '=', staffId) : q.where('daily_attendance', '=', true).where('status', '=', 'active');
  const staff = await q.execute();
  if (!staff.length) return [];
  const ids = staff.map((s) => s.id);
  const punches = await trx
    .selectFrom('attendance.punch as p')
    .select(['p.staff_id', sql<string>`p.work_date::text`.as('day')])
    .distinct()
    .where('p.staff_id', 'in', ids)
    .where('p.direction', '=', 'in')
    .where(sql<boolean>`p.work_date >= ${from}::date AND p.work_date < (${from}::date + interval '1 month')`)
    .where(({ not, exists, selectFrom }) => not(exists(selectFrom('attendance.punch_cancel as c').select('c.punch_id').whereRef('c.punch_id', '=', 'p.id'))))
    .execute();
  const marks = await trx
    .selectFrom('attendance.day_mark')
    .select(['staff_id', sql<string>`day::text`.as('day'), 'status'])
    .where('staff_id', 'in', ids)
    .where(sql<boolean>`day >= ${from}::date AND day < (${from}::date + interval '1 month')`)
    .execute();
  return staff.map((s) =>
    summarize(
      s.id,
      s.name,
      month,
      combineDays(
        punches.filter((p) => p.staff_id === s.id).map((p) => p.day),
        marks.filter((m) => m.staff_id === s.id),
      ),
    ),
  );
}

/** 'YYYY-MM-DD'가 그달 말일(급여일)인가 */
export function isLastDayOfMonth(day: string): boolean {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.getUTCDate() === 1;
}
