// 출퇴근 조회·보정·확인 (ToDo 4.7, S11~S14).
//
// - 주간 근무시간표: 휴게 공제 순서(실제 기록 → 휴게 미사용 요청 → 근무표 → 법정 최소)와 경고는 엔진이 계산.
// - 보정: 원본은 그대로 두고 수정 이력을 더한다. 데스크 보정은 '원장 확인 대기', 원장이 직접 고치면 바로 확인(S14). 단 근로시간 합산(시급) 직원은 데스크 보정도 바로 확인(2026-10-29 19:09 원장님). 사유 필수.
// - 사진 없는 출퇴근(PIN·사진 미동의) 확인함, 원장 전용 사진 열람(한 번에 한 장, 열람마다 기록).
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { dbContext, requireAuth, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { ApiError, badRequest, forbidden, notFound } from '../errors.ts';
import { weekReport } from '../services/attendance.ts';
import { readPhotoFile } from '../services/photos.ts';
import { isoDate, parse, uuid, z } from '../validate.ts';
import { parseDay, seoulTimestamp, todayOf } from './common.ts';

export function registerAttendanceRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, config, clock } = deps;

  /** 주간 근무시간표. 직원은 본인만 */
  app.get('/api/attendance/week', async (req) => {
    const a = requireAuth(req);
    const q = parse(z.object({ staffId: uuid.optional(), date: isoDate.optional() }), req.query);
    const staffId = a.role === 'staff' ? a.staffId! : (q.staffId ?? a.staffId);
    if (!staffId) throw badRequest('직원을 골라 주세요.');
    if (a.role === 'staff' && q.staffId && q.staffId !== a.staffId) throw forbidden('다른 직원의 출퇴근은 볼 수 없습니다.');
    const date = q.date ? parseDay(q.date) : todayOf(deps);
    return inTx(db, dbContext(req), (trx) => weekReport(trx, staffId, date));
  });

  /** 보정 요청(데스크) / 보정(원장, 바로 확인). 근로시간 합산(시급) 직원은 데스크 보정도 바로 확인(2026-10-29 19:09 원장님) */
  app.post('/api/attendance/corrections', async (req) => {
    const a = requireAuth(req, ['desk', 'owner']);
    const body = parse(
      z.object({
        staffId: uuid,
        workDate: isoDate,
        field: z.enum(['clock_in', 'clock_out', 'break_minutes']),
        time: z.string().optional(),
        breakMinutes: z.number().int().min(0).max(600).optional(),
        reason: z.string().trim().min(1).max(300),
      }),
      req.body,
    );
    if (body.field === 'break_minutes' ? body.breakMinutes === undefined : !body.time) {
      throw badRequest(body.field === 'break_minutes' ? '휴게시간(분)을 입력하세요.' : '시각을 입력하세요(예: 09:05).');
    }
    const now = clock();
    return inTx(db, dbContext(req), async (trx) => {
      const hourly = a.role === 'desk' && !!(await trx.selectFrom('core.staff').select('hourly_hours_sum').where('id', '=', body.staffId).executeTakeFirst())?.hourly_hours_sum;
      const owner = a.role === 'owner' || hourly;
      return {
      correction: await trx
        .insertInto('attendance.correction')
        .values({
          staff_id: body.staffId,
          work_date: body.workDate,
          field: body.field,
          new_time: body.field === 'break_minutes' ? null : seoulTimestamp(body.workDate, body.time!),
          new_break_minutes: body.field === 'break_minutes' ? body.breakMinutes! : null,
          reason: body.reason,
          requested_by: a.accountId,
          status: owner ? 'confirmed' : 'pending',
          confirmed_by: owner ? a.accountId : null,
          confirmed_at: owner ? now : null,
        })
        .returning(['id', 'status'])
        .executeTakeFirstOrThrow(),
      };
    });
  });

  /**
   * 원장 수동 추가(Q17 결정): 퇴근 뒤 재출근처럼 카드로 기록할 수 없는 예외를 원장이 직접 넣는다.
   * 원본 출퇴근은 그대로 두고, 확인된 보정 기록(출근·퇴근 시각, 휴게시간)을 한 번에 더한다. 사유 필수.
   * 예) 9:00 출근, 13:00 퇴근, 15:00 재출근, 18:00 퇴근 → 퇴근 18:00 + 휴게 120분(빠진 시간 포함)
   */
  app.post('/api/attendance/manual-entry', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(
      z.object({
        staffId: uuid,
        workDate: isoDate,
        clockIn: z.string().optional(),
        clockOut: z.string().optional(),
        breakMinutes: z.number().int().min(0).max(900).optional(),
        reason: z.string().trim().min(1).max(300),
      }),
      req.body,
    );
    if (!body.clockIn && !body.clockOut && body.breakMinutes === undefined) throw badRequest('출근·퇴근 시각이나 휴게시간 중 하나 이상을 입력하세요.');
    const now = clock();
    const base = { staff_id: body.staffId, work_date: body.workDate, reason: body.reason, requested_by: a.accountId, status: 'confirmed', confirmed_by: a.accountId, confirmed_at: now };
    const rows = [
      ...(body.clockIn ? [{ ...base, field: 'clock_in', new_time: seoulTimestamp(body.workDate, body.clockIn), new_break_minutes: null }] : []),
      ...(body.clockOut ? [{ ...base, field: 'clock_out', new_time: seoulTimestamp(body.workDate, body.clockOut), new_break_minutes: null }] : []),
      ...(body.breakMinutes !== undefined ? [{ ...base, field: 'break_minutes', new_time: null, new_break_minutes: body.breakMinutes }] : []),
    ];
    return inTx(db, dbContext(req), async (trx) => ({
      corrections: await trx.insertInto('attendance.correction').values(rows).returning(['id', 'field', 'status']).execute(),
    }));
  });

  app.get('/api/attendance/corrections', async (req) => {
    requireAuth(req, ['desk', 'owner']);
    const q = parse(z.object({ status: z.enum(['pending', 'confirmed', 'withdrawn']).optional(), staffId: uuid.optional() }), req.query);
    return inTx(db, dbContext(req), async (trx) => {
      let query = trx
        .selectFrom('attendance.correction as c')
        .innerJoin('core.staff_names as s', 's.id', 'c.staff_id')
        .select(['c.id', 'c.staff_id', 's.name', 'c.work_date', 'c.field', 'c.new_time', 'c.new_break_minutes', 'c.reason', 'c.status', 'c.requested_at', 'c.confirmed_at'])
        .orderBy('c.requested_at', 'desc')
        .limit(300);
      if (q.status) query = query.where('c.status', '=', q.status);
      if (q.staffId) query = query.where('c.staff_id', '=', q.staffId);
      return { corrections: await query.execute() };
    });
  });

  app.post('/api/attendance/corrections/:id/:action', async (req) => {
    const a = requireAuth(req, ['owner']);
    const p = parse(z.object({ id: uuid, action: z.enum(['confirm', 'withdraw']) }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      const r = await trx
        .updateTable('attendance.correction')
        .set(p.action === 'confirm' ? { status: 'confirmed', confirmed_by: a.accountId, confirmed_at: clock() } : { status: 'withdrawn' })
        .where('id', '=', p.id)
        .returning(['id', 'status'])
        .executeTakeFirst();
      if (!r) throw notFound('보정 기록');
      return { correction: r };
    });
  });

  /** 사진 없는 출퇴근(PIN·사진 미동의) 확인함 */
  app.get('/api/attendance/reviews', async (req) => {
    requireAuth(req, ['owner']);
    return inTx(db, dbContext(req), async (trx) => ({
      reviews: await trx
        .selectFrom('attendance.punch_review as v')
        .innerJoin('attendance.punch as p', 'p.id', 'v.punch_id')
        .innerJoin('core.staff_names as s', 's.id', 'p.staff_id')
        .select(['v.punch_id', 'v.reason', 'v.created_at', 'p.staff_id', 's.name', 'p.work_date', 'p.punched_at', 'p.direction', 'p.method'])
        .where('v.confirmed_at', 'is', null)
        .orderBy('v.created_at')
        .execute(),
    }));
  });

  app.post('/api/attendance/reviews/confirm', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(z.object({ punchIds: z.array(z.number().int().positive()).min(1).max(500) }), req.body);
    return inTx(db, dbContext(req), async (trx) => {
      const r = await trx
        .updateTable('attendance.punch_review')
        .set({ confirmed_by: a.accountId, confirmed_at: clock() })
        .where('punch_id', 'in', body.punchIds.map(String))
        .where('confirmed_at', 'is', null)
        .executeTakeFirst();
      return { confirmed: Number(r.numUpdatedRows) };
    });
  });

  /** 사진이 있는 출퇴근 표시(파일 위치 없음, 열람 기록 대상 아님) */
  app.get('/api/attendance/photos', async (req) => {
    requireAuth(req, ['owner']);
    const q = parse(z.object({ staffId: uuid, from: isoDate, to: isoDate }), req.query);
    return inTx(db, dbContext(req), async (trx) => {
      const { rows } = await sql<{ punch_id: string; available: boolean }>`SELECT * FROM photo.photo_available(${q.staffId}::uuid, ${q.from}::date, ${q.to}::date)`.execute(trx);
      return { photos: rows.map((r) => ({ punchId: Number(r.punch_id), available: r.available })) };
    });
  });

  /** 출퇴근 사진 1장(원장만). 열람할 때마다 접속 기록에 남는다. 목록·검색·내려받기 기능은 없다 */
  app.get('/api/attendance/punches/:id/photo', async (req, reply) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const photo = await inTx(db, dbContext(req), async (trx) => {
      const { rows } = await sql<{ storage_ref: string; content_type: string }>`SELECT * FROM photo.view_photo(${id}::bigint)`.execute(trx);
      return rows[0] ?? null;
    });
    if (!photo) throw new ApiError(404, 'no_photo', '사진이 없거나 보관 기간이 지나 파기되었습니다.');
    let buf: Buffer;
    try {
      buf = await readPhotoFile(config.dataDir, photo.storage_ref);
    } catch {
      throw new ApiError(404, 'no_photo', '사진 파일을 찾을 수 없습니다(파기되었을 수 있음).');
    }
    return reply
      .header('content-type', photo.content_type)
      .header('cache-control', 'no-store')
      .header('content-disposition', 'inline')
      .header('x-content-type-options', 'nosniff')
      .send(buf);
  });
}
