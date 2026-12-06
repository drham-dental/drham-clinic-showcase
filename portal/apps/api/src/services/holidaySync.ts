// 올해·내년 공식 공휴일을 가져와 넣는다. 실패해도 서버는 계속 돈다. 있는 행은 지우지 않는다.
import { d, holidayYearNotice, planHolidaySync, type HolidayDraft } from '@dental/engine';
import { sql, type SqlBool } from 'kysely';
import type { Db } from '../db/index.ts';
import { inTx } from '../db/index.ts';
import { logAccess } from '../auth.ts';
import { insertOwnerNotice, markHolidaySync, shortMonths } from './clinicDays.ts';
import type { HolidaySource } from './holidaySource.ts';
import { reconcileAll } from './reconcile.ts';

export interface HolidaySyncOutcome {
  ok: boolean;
  source: string | null;
  inserted: number;
  nameFilled: number;
  keptMissing: number;
  newYears: number[];
  error?: string;
}

type Log = { info: (o: object, m: string) => void; error: (o: object, m: string) => void };

const NOTE: Record<string, string> = {
  data_go_kr: '공공데이터포털 특일정보 getRestDeInfo',
  google_ical: 'Google 한국 공휴일 달력(공휴일만)',
};

export async function runHolidaySync(db: Db, source: HolidaySource, today: string, log: Log): Promise<HolidaySyncOutcome> {
  const year = Number(today.slice(0, 4));
  const years = [year, year + 1];
  let incoming: HolidayDraft[];
  try {
    incoming = await source.load(years);
  } catch (error) {
    const message = (error as Error).message.slice(0, 300);
    log.error({ err: message, source: source.id }, '공휴일 갱신: 원격 목록을 가져오지 못했습니다. 다음 실행에 다시 시도합니다.');
    return { ok: false, source: source.id, inserted: 0, nameFilled: 0, keptMissing: 0, newYears: [], error: message };
  }
  try {
    const outcome = await inTx(db, { role: 'r_owner' }, async (trx) => {
      await markHolidaySync(trx);
      const beforeShort = await shortMonths(trx, today);
      const existing = await trx.selectFrom('core.kr_public_holiday').select(['day', 'name']).execute();
      const plan = planHolidaySync(
        existing.map((r) => ({ day: String(r.day).slice(0, 10), name: r.name })),
        incoming,
        years,
      );
      let insertedRows: { day: string; name: string }[] = [];
      if (plan.inserts.length > 0) {
        insertedRows = await trx
          .insertInto('core.kr_public_holiday')
          .values(
            plan.inserts.map((h) => ({
              day: h.day,
              name: h.name.slice(0, 80),
              kind: h.kind,
              source: h.source,
              source_note: NOTE[h.source] ?? h.source,
              external_key: h.externalKey ?? null,
            })),
          )
          .onConflict((oc) => oc.column('day').doNothing())
          .returning(['day', 'name'])
          .execute();
      }
      let nameFilled = 0;
      for (const fill of plan.nameFills) {
        const updated = await trx
          .updateTable('core.kr_public_holiday')
          .set({ name: fill.name.slice(0, 80) })
          .where('day', '=', fill.day)
          .where(sql<SqlBool>`btrim(name) = ''`)
          .returning('day')
          .execute();
        nameFilled += updated.length;
      }
      for (const row of insertedRows) {
        await trx
          .insertInto('core.calendar_day')
          .values({ day: String(row.day).slice(0, 10), kind: 'public_holiday', name: row.name.slice(0, 80) })
          .onConflict((oc) => oc.column('day').doNothing())
          .execute();
      }
      const short = await shortMonths(trx, today);
      const shortLabels = short.map((m) => m.label);
      const announcedYears = plan.newYears.filter((y) => insertedRows.some((r) => String(r.day).slice(0, 4) === String(y)));
      for (const y of announcedYears) {
        await insertOwnerNotice(trx, 'holiday_year', `holiday-year:${y}`, holidayYearNotice(y, shortLabels));
      }
      const beforeKeys = new Set(beforeShort.map((m) => `${m.year}-${String(m.month).padStart(2, '0')}`));
      for (const label of short) {
        const key = `${label.year}-${String(label.month).padStart(2, '0')}`;
        if (beforeKeys.has(key) || announcedYears.includes(label.year)) continue;
        await insertOwnerNotice(trx, 'clinic_days', `clinic-days:${key}`, label.label);
      }
      if (plan.keptMissing.length > 0) {
        log.info(
          { source: source.id, kept: plan.keptMissing.length, days: plan.keptMissing },
          '공휴일 갱신: 원격 목록에 없는 기존 날짜는 그대로 둡니다',
        );
      }
      if (insertedRows.length > 0 || nameFilled > 0) {
        await logAccess(trx, 'holiday_calendar_synced', 'core.kr_public_holiday', {
          source: source.id,
          inserted: insertedRows.length,
          name_filled: nameFilled,
          kept_missing: plan.keptMissing.length,
          new_years: plan.newYears,
        });
      }
      const outcome: HolidaySyncOutcome = {
        ok: true,
        source: source.id,
        inserted: insertedRows.length,
        nameFilled,
        keptMissing: plan.keptMissing.length,
        newYears: announcedYears,
      };
      log.info(outcome, '공휴일 갱신');
      return outcome;
    });
    // 새 공휴일이 들어오면 연차 소정근로일이 바뀐다 → 모든 직원 통장 대조(PR-3, 휴일 원천 core.closed_day 하나)
    if (outcome.inserted > 0) await reconcileAll(db, d(today), { reason: '공휴일 자동 갱신' });
    return outcome;
  } catch (error) {
    const message = (error as Error).message.slice(0, 300);
    log.error({ err: message, source: source.id }, '공휴일 갱신: 저장에 실패했습니다. 다음 실행에 다시 시도합니다.');
    return { ok: false, source: source.id, inserted: 0, nameFilled: 0, keptMissing: 0, newYears: [], error: message };
  }
}
