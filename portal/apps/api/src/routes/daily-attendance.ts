// 출근일수 관리(일당) 달력: 데스크·원장이 날짜를 눌러 출근 예정·출근함을 표시(2026-10-29 원장님).
// 지난 날·오늘 = 출근함(데스크 입력), 앞날 = 출근 예정. 다시 누르면 해제(none, 행은 남김). 표시마다 감사 기록 + 접속 기록.
// 카드(키오스크) 출근이 있는 날은 자동 출근함이라 데스크가 해제할 수 없다.
import type { FastifyInstance } from 'fastify';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { badRequest, notFound } from '../errors.ts';
import { dailyMonths } from '../services/dailyAttendance.ts';
import { hourlyMonths } from '../services/hourlyWork.ts';
import { isoDate, parse, uuid, z } from '../validate.ts';
import { todayOf } from './common.ts';

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export function registerDailyAttendanceRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db } = deps;

  /** 이번 달(또는 month) 출근일수 관리 직원별 집계 */
  app.get('/api/daily-attendance', async (req) => {
    requireAuth(req, ['desk', 'owner']);
    const q = parse(z.object({ month: Month.optional() }), req.query);
    const today = todayOf(deps).toString();
    const month = q.month ?? today.slice(0, 7);
    return inTx(db, dbContext(req), async (trx) => ({ month, today, staff: await dailyMonths(trx, month) }));
  });

  /**
   * 근로시간 합산(시급) 직원별 이번 달(또는 month) 근무시간과 날짜별 출퇴근 시각(2026-10-29 16:26 원장님).
   * 고치기는 기존 출퇴근 보정(POST /api/attendance/corrections): 근로시간 합산 직원은 데스크·원장 모두 바로 반영(2026-10-29 19:09). 원본은 그대로.
   */
  app.get('/api/hourly-work', async (req) => {
    requireAuth(req, ['desk', 'owner']);
    const q = parse(z.object({ month: Month.optional() }), req.query);
    const today = todayOf(deps).toString();
    const month = q.month ?? today.slice(0, 7);
    return inTx(db, dbContext(req), async (trx) => ({ month, today, staff: await hourlyMonths(trx, month, today) }));
  });

  /** 하루 표시 바꾸기. status 생략 = 눌러서 켜기/끄기(오늘까지는 출근함, 앞날은 예정) */
  app.post('/api/daily-attendance/:staffId/days/:day', async (req) => {
    const a = requireAuth(req, ['desk', 'owner']);
    const p = parse(z.object({ staffId: uuid, day: isoDate }), req.params);
    const body = parse(z.object({ status: z.enum(['none', 'planned', 'attended']).optional() }), req.body ?? {});
    const today = todayOf(deps).toString();
    return inTx(db, dbContext(req), async (trx) => {
      const s = await trx.selectFrom('core.staff').select(['id', 'daily_attendance']).where('id', '=', p.staffId).executeTakeFirst();
      if (!s) throw notFound('직원');
      if (!s.daily_attendance) throw badRequest('출근일수 관리(일당) 직원이 아닙니다.');
      const month = p.day.slice(0, 7);
      const before = (await dailyMonths(trx, month, p.staffId))[0]!.days.find((d) => d.day === p.day);
      if (before?.source === 'card') throw badRequest('카드로 출근한 날은 바꿀 수 없습니다(출퇴근 기록은 보정으로 고치세요).');
      const want = body.status ?? (before ? 'none' : p.day <= today ? 'attended' : 'planned');
      if (want === 'attended' && p.day > today) throw badRequest('앞날은 출근 예정으로만 표시할 수 있습니다.');
      await trx
        .insertInto('attendance.day_mark')
        .values({ staff_id: p.staffId, day: p.day, status: want, updated_by: a.accountId })
        .onConflict((oc) => oc.columns(['staff_id', 'day']).doUpdateSet({ status: want, updated_at: deps.clock(), updated_by: a.accountId }))
        .execute();
      await logAccess(trx, 'attendance_day_marked', `core.staff:${p.staffId}`, { day: p.day, status: want });
      return { ok: true, status: want, summary: (await dailyMonths(trx, month, p.staffId))[0] };
    });
  });
}
