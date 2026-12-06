// 진료일 20일 이하. 쉬는 날 한 곳(core.closed_day: 공휴일·휴진·제62조 대체일, 0053)을 뺀다.
// 토요일을 진료일로 표시하는 칸은 없다. 그래서 토요일은 세지 않는다.
import { d, shortClinicMonths, clinicDaysInMonth, type ClinicMonthCount, CLINIC_DAY_TARGET } from '@dental/engine';
import { sql } from 'kysely';
import type { Trx } from '../db/index.ts';

export async function insertOwnerNotice(trx: Trx, kind: 'holiday_year' | 'clinic_days', dedupeKey: string, message: string): Promise<boolean> {
  const row = await trx
    .insertInto('core.owner_notice')
    .values({ kind, dedupe_key: dedupeKey, message })
    .onConflict((oc) => oc.column('dedupe_key').doNothing())
    .returning('id')
    .executeTakeFirst();
  return !!row;
}

export async function listOwnerNotices(trx: Trx, accountId: string): Promise<{ id: string; kind: string; message: string }[]> {
  const rows = await trx
    .selectFrom('core.owner_notice as n')
    .select(['n.id', 'n.kind', 'n.message'])
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom('core.owner_notice_ack as a').select('a.notice_id').whereRef('a.notice_id', '=', 'n.id').where('a.account_id', '=', accountId))),
    )
    .orderBy('n.created_at', 'desc')
    .execute();
  return rows;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function clinicWindow(today: string): { from: string; to: string; nextYear: number } {
  const date = d(today);
  return { from: `${date.year}-${pad(date.month)}-01`, to: `${date.year + 1}-12-31`, nextYear: date.year + 1 };
}

export async function loadClinicInput(trx: Trx, from: string, to: string) {
  // 쉬는 날 한 곳(core.closed_day, 0053). 진료일수는 공휴일과 휴진(제62조 대체일 포함 — 진료하지 않는 날)을 뺀다
  const off = await trx.selectFrom('core.closed_day').select(['day', 'kind']).where('day', '>=', from).where('day', '<=', to).execute();
  const holidays = off.filter((x) => x.kind === 'public_holiday');
  const closures = off.filter((x) => x.kind === 'clinic_closed' || x.kind === 'art62_substitution');
  return {
    holidays: new Set(holidays.map((h) => String(h.day).slice(0, 10))),
    closures: new Set(closures.map((c) => String(c.day).slice(0, 10))),
  };
}

export async function shortMonths(trx: Trx, today: string): Promise<ClinicMonthCount[]> {
  const window = clinicWindow(today);
  const input = await loadClinicInput(trx, window.from, window.to);
  return shortClinicMonths(d(window.from), window.nextYear, input);
}

/**
 * 휴진을 넣어 그 달이 20일 이하가 되면 그 달 문구를 돌려준다.
 * persist면 원장 알림을 한 번 남긴다(원장만 그 표에 쓸 수 있음). 이미 20 이하였으면 알리지 않는다.
 */
export async function noticeIfClinicDaysDropped(trx: Trx, day: string, persist: boolean): Promise<string | null> {
  const date = d(day);
  const from = `${date.year}-${pad(date.month)}-01`;
  const to = `${date.year}-${pad(date.month)}-${pad(date.daysInMonth)}`;
  const input = await loadClinicInput(trx, from, to);
  const withDay = input.closures;
  const without = new Set(withDay);
  without.delete(day.slice(0, 10));
  const before = clinicDaysInMonth(date.year, date.month, { holidays: input.holidays, closures: without });
  const after = clinicDaysInMonth(date.year, date.month, { holidays: input.holidays, closures: withDay });
  if (after.days <= CLINIC_DAY_TARGET && before.days > CLINIC_DAY_TARGET) {
    if (persist) await insertOwnerNotice(trx, 'clinic_days', `clinic-days:${date.year}-${pad(date.month)}`, after.label);
    return after.label;
  }
  return null;
}

export async function markHolidaySync(trx: Trx): Promise<void> {
  await sql`SELECT set_config('app.holiday_sync', '1', true)`.execute(trx);
}
