// 자동 출석 화면. 근무시간·기존 출퇴근 기록은 바꾸지 않는다.
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { badRequest, notFound } from '../errors.ts';
import { consentActive, parseStaffMac, seoulDate } from '../lan-attendance.ts';
import { isoDate, parse, uuid, z } from '../validate.ts';
import { seoulTimestamp, todayOf } from './common.ts';

export function registerLanAttendanceRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, clock } = deps;

  app.get('/api/lan-attendance', async (req) => {
    requireAuth(req, ['owner', 'desk']);
    const q = parse(z.object({ date: isoDate.optional() }), req.query);
    const date = q.date ?? todayOf(deps).toString();
    return inTx(db, dbContext(req), async (trx) => {
      const flag = await trx.selectFrom('core.setting').select('value').where('key', '=', 'lan_attendance_enabled').executeTakeFirst();
      const rows = await sql<{
        staff_id: string;
        name: string;
        seen_at: Date | null;
        corrected_seen_at: Date | null;
        consented: boolean;
      }>`
        SELECT s.id AS staff_id, s.name,
               p.seen_at, p.corrected_seen_at,
               (c.staff_id IS NOT NULL) AS consented
        FROM core.staff s
        LEFT JOIN attendance.lan_consent c ON c.staff_id = s.id AND c.withdrawn_on IS NULL AND c.consented_on <= ${date}::date
        LEFT JOIN attendance.lan_device d ON d.staff_id = s.id
        LEFT JOIN attendance.lan_presence p ON p.staff_id = s.id AND p.work_date = ${date}::date
        WHERE s.status = 'active' AND (p.id IS NOT NULL OR (c.staff_id IS NOT NULL AND d.staff_id IS NOT NULL))
        ORDER BY s.name
      `.execute(trx);
      return {
        date,
        enabled: flag?.value === true,
        rows: rows.rows.map((r) => ({
          staffId: r.staff_id,
          name: r.name,
          consented: r.consented,
          seenAt: (r.corrected_seen_at ?? r.seen_at)?.toISOString() ?? null,
          originalSeenAt: r.seen_at?.toISOString() ?? null,
          corrected: r.corrected_seen_at !== null,
          auto: r.seen_at !== null,
        })),
      };
    });
  });

  app.post('/api/lan-attendance/corrections', async (req) => {
    const a = requireAuth(req, ['owner', 'desk']);
    const body = parse(
      z.object({
        staffId: uuid,
        workDate: isoDate,
        time: z.string().regex(/^\d{2}:\d{2}$/),
        reason: z.string().trim().min(1).max(200),
      }),
      req.body,
    );
    const seen = new Date(seoulTimestamp(body.workDate, body.time));
    return inTx(db, dbContext(req), async (trx) => {
      const row = await trx
        .updateTable('attendance.lan_presence')
        .set({ corrected_seen_at: seen, corrected_by: a.accountId, corrected_at: clock(), correction_reason: body.reason })
        .where('staff_id', '=', body.staffId)
        .where('work_date', '=', body.workDate)
        .returning('id')
        .executeTakeFirst();
      if (!row) throw notFound('출석');
      await logAccess(trx, 'lan_presence_corrected', `staff:${body.staffId}`, { work_date: body.workDate, time: body.time });
      return { ok: true };
    });
  });

  app.get('/api/staff/:id/lan', async (req) => {
    requireAuth(req, ['owner', 'desk']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      const staff = await trx.selectFrom('core.staff').select('id').where('id', '=', id).executeTakeFirst();
      if (!staff) throw notFound('직원');
      const consent = await trx.selectFrom('attendance.lan_consent').select(['consented_on', 'withdrawn_on']).where('staff_id', '=', id).executeTakeFirst();
      const device = await trx.selectFrom('attendance.lan_device').select('mac').where('staff_id', '=', id).executeTakeFirst();
      const today = seoulDate(clock());
      return {
        consent: consent ? { consentedOn: consent.consented_on, active: consentActive({ consentedOn: consent.consented_on, withdrawnOn: consent.withdrawn_on }, today) } : null,
        mac: device?.mac ?? null,
      };
    });
  });

  app.put('/api/staff/:id/lan-consent', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ consentedOn: isoDate }), req.body);
    const today = seoulDate(clock());
    if (body.consentedOn > today) throw badRequest('동의일은 오늘까지입니다.');
    return inTx(db, dbContext(req), async (trx) => {
      const staff = await trx.selectFrom('core.staff').select(['id', 'hire_date', 'status']).where('id', '=', id).executeTakeFirst();
      if (!staff) throw notFound('직원');
      if (staff.status !== 'active') throw badRequest('퇴사한 직원은 동의할 수 없습니다.');
      if (body.consentedOn < staff.hire_date) throw badRequest('동의일이 입사일보다 빠릅니다.');
      await trx
        .insertInto('attendance.lan_consent')
        .values({ staff_id: id, consented_on: body.consentedOn, recorded_by: a.accountId, withdrawn_on: null })
        .onConflict((oc) => oc.column('staff_id').doUpdateSet({ consented_on: body.consentedOn, recorded_by: a.accountId, recorded_at: clock(), withdrawn_on: null }))
        .execute();
      await logAccess(trx, 'lan_consent_recorded', `staff:${id}`, { consented_on: body.consentedOn });
      return { ok: true };
    });
  });

  app.post('/api/staff/:id/lan-consent/withdraw', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const today = seoulDate(clock());
    return inTx(db, dbContext(req), async (trx) => {
      const r = await trx
        .updateTable('attendance.lan_consent')
        .set({ withdrawn_on: today })
        .where('staff_id', '=', id)
        .where('withdrawn_on', 'is', null)
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw notFound('자동 출석 동의');
      await logAccess(trx, 'lan_consent_withdrawn', `staff:${id}`, { withdrawn_on: today, by: a.accountId });
      return { ok: true };
    });
  });

  app.put('/api/staff/:id/lan-device', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ mac: z.string().min(1).max(40) }), req.body);
    const mac = parseStaffMac(body.mac);
    if (!mac.ok) throw badRequest(mac.message);
    return inTx(db, dbContext(req), async (trx) => {
      const today = seoulDate(clock());
      const consent = await trx.selectFrom('attendance.lan_consent').select(['consented_on', 'withdrawn_on']).where('staff_id', '=', id).executeTakeFirst();
      if (!consentActive(consent ? { consentedOn: consent.consented_on, withdrawnOn: consent.withdrawn_on } : null, today)) {
        throw badRequest('자동 출석 동의가 없습니다.');
      }
      await trx
        .insertInto('attendance.lan_device')
        .values({ staff_id: id, mac: mac.mac, registered_by: a.accountId })
        .onConflict((oc) => oc.column('staff_id').doUpdateSet({ mac: mac.mac, registered_by: a.accountId, registered_at: clock() }))
        .execute();
      await logAccess(trx, 'lan_device_registered', `staff:${id}`, {});
      return { mac: mac.mac };
    });
  });

  app.delete('/api/staff/:id/lan-device', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      const row = await trx.deleteFrom('attendance.lan_device').where('staff_id', '=', id).returning('staff_id').executeTakeFirst();
      if (!row) throw notFound('휴대폰');
      await logAccess(trx, 'lan_device_removed', `staff:${id}`, {});
      return { ok: true };
    });
  });
}

