// 보상반차. 입력이 곧 확정(승인 없음). 연차 통장에는 쓰지 않는다.
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { badRequest, conflict, forbidden, notFound } from '../errors.ts';
import {
  assertCompensatoryWeekOpen,
  assertDayWindow,
  assertEligible,
  compensatoryDateChangeBlocked,
  COMP_WEEK_LOCK_MESSAGE,
  PAST_COMP_DATE_MESSAGE,
  listCompNotices,
  listCompensatory,
  loadCompFacts,
  mayEnterCompensatory,
  requireEnter,
} from '../services/compensatory.ts';
import { queueClosedDaysPublish, queueDesiredPublish } from '../services/leaveSync.ts';
import { reconcileAll, summarizeReconcile as summarize } from '../services/reconcile.ts';
import { isoDate, parse, uuid, z } from '../validate.ts';
import { todayOf } from './common.ts';

const COMP_NOT_ACTIVE_MESSAGE = '이미 취소된 보상반차입니다. 새로 고친 뒤 다시 확인하세요.';

export function registerCompensatoryRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db } = deps;
  const publishDentweb = () => {
    queueDesiredPublish(deps, app.log);
    queueClosedDaysPublish(deps, app.log);
  };

  app.get('/api/compensatory', async (req) => {
    const a = requireAuth(req, ['owner', 'desk', 'staff']);
    const q = parse(z.object({ from: isoDate, to: isoDate, staffId: uuid.optional() }), req.query);
    if (q.from > q.to) throw badRequest('기간이 바뀌었습니다.');
    return inTx(db, dbContext(req), async (trx) => {
      const editor = await mayEnterCompensatory(trx, a);
      if (!editor && q.staffId && q.staffId !== a.staffId) throw forbidden('다른 직원의 보상반차는 볼 수 없습니다.');
      const staffId = editor ? q.staffId : a.staffId ?? undefined;
      return { entries: await listCompensatory(trx, q.from, q.to, staffId), canEdit: editor };
    });
  });

  app.get('/api/compensatory/notices', async (req) => {
    const a = requireAuth(req, ['owner', 'desk', 'staff']);
    return inTx(db, dbContext(req), async (trx) => {
      if (!(await mayEnterCompensatory(trx, a))) throw forbidden('자동 취소 알림은 입력 권한이 있는 직원과 원장님만 봅니다.');
      return { notices: await listCompNotices(trx, a.accountId) };
    });
  });

  app.post('/api/compensatory/notices/:id/ack', async (req) => {
    const a = requireAuth(req, ['owner', 'desk', 'staff']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), async (trx) => {
      if (!(await mayEnterCompensatory(trx, a))) throw forbidden('자동 취소 알림은 입력 권한이 있는 직원과 원장님만 확인합니다.');
      const notice = await trx.selectFrom('leave.compensatory_notice').select('id').where('id', '=', id).executeTakeFirst();
      if (!notice) throw notFound('알림');
      await trx
        .insertInto('leave.compensatory_notice_ack')
        .values({ notice_id: id, account_id: a.accountId })
        .onConflict((oc) => oc.columns(['notice_id', 'account_id']).doNothing())
        .execute();
      return { ok: true };
    });
  });

  app.post('/api/compensatory', async (req) => {
    const a = requireAuth(req, ['owner', 'desk', 'staff']);
    const body = parse(z.object({ staffId: uuid, day: isoDate }), req.body);
    const today = todayOf(deps).toString();
    assertDayWindow(body.day, today);
    const created = await inTx(db, dbContext(req), async (trx) => {
      await requireEnter(trx, a);
      const facts = await loadCompFacts(trx, body.staffId, body.day);
      if (!facts.active) throw badRequest('재직 중인 직원만 보상반차를 넣을 수 있습니다.');
      assertEligible(facts);
      const row = await trx
        .insertInto('leave.compensatory_half_day')
        .values({ staff_id: body.staffId, day: body.day, entered_by: a.accountId })
        .returning(['id', 'day'])
        .executeTakeFirstOrThrow();
      await logAccess(trx, 'compensatory_half_day_entered', `leave.compensatory_half_day:${row.id}`, {
        staff_id: body.staffId,
        day: body.day,
      });
      return { entry: { id: row.id, staffId: body.staffId, day: row.day, uiLabel: '보상반차' as const } };
    });
    publishDentweb();
    return created;
  });

  app.patch('/api/compensatory/:id', async (req) => {
    const a = requireAuth(req, ['owner', 'desk', 'staff']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ day: isoDate }), req.body);
    const today = todayOf(deps).toString();
    const changed = await inTx(db, dbContext(req), async (trx) => {
      await sql`SELECT set_config('app.as_of', ${deps.clock().toISOString()}, true)`.execute(trx);
      await requireEnter(trx, a);
      const cur = await trx
        .selectFrom('leave.compensatory_half_day')
        .select(['id', 'staff_id', 'day', 'status'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!cur || cur.status !== 'active') throw notFound('보상반차');
      const currentDay = String(cur.day).slice(0, 10);
      assertCompensatoryWeekOpen(a.role, currentDay, body.day, today);
      if (compensatoryDateChangeBlocked(currentDay, body.day, today)) throw conflict('past_date', PAST_COMP_DATE_MESSAGE);
      assertDayWindow(body.day, today);
      const facts = await loadCompFacts(trx, cur.staff_id, body.day, id);
      assertEligible(facts);
      const updated = await trx
        .updateTable('leave.compensatory_half_day')
        .set({ day: body.day, updated_by: a.accountId, updated_at: deps.clock() })
        .where('id', '=', id)
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) === 0) throw forbidden(a.role === 'owner' ? undefined : COMP_WEEK_LOCK_MESSAGE);
      await logAccess(trx, 'compensatory_half_day_changed', `leave.compensatory_half_day:${id}`, {
        staff_id: cur.staff_id,
        from: cur.day,
        day: body.day,
      });
      return { entry: { id, staffId: cur.staff_id, day: body.day, uiLabel: '보상반차' as const } };
    });
    publishDentweb();
    return changed;
  });

  app.post('/api/compensatory/:id/cancel', async (req) => {
    const a = requireAuth(req, ['owner', 'desk', 'staff']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const today = todayOf(deps).toString();
    const cancelled = await inTx(db, dbContext(req), async (trx) => {
      await sql`SELECT set_config('app.as_of', ${deps.clock().toISOString()}, true)`.execute(trx);
      await requireEnter(trx, a);
      const cur = await trx
        .selectFrom('leave.compensatory_half_day')
        .select(['id', 'staff_id', 'day', 'status'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!cur) throw notFound('보상반차');
      // 이미 취소·연차로 바뀐(converted) 건은 연차 취소와 같이 409(2026-12-01). 되돌리기 경로는 없다
      if (cur.status !== 'active') throw conflict('not_active', COMP_NOT_ACTIVE_MESSAGE);
      const currentDay = String(cur.day).slice(0, 10);
      assertCompensatoryWeekOpen(a.role, currentDay, null, today);
      const now = deps.clock();
      const updated = await trx
        .updateTable('leave.compensatory_half_day')
        .set({ status: 'cancelled', cancel_reason: 'manual', cancelled_by: a.accountId, cancelled_at: now, updated_by: a.accountId, updated_at: now })
        .where('id', '=', id)
        .where('status', '=', 'active')
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) === 0) {
        // 그 사이 다른 사람이 취소했으면 409, 아니면 DB 주 잠금(중간관리자, 0037 정책)
        const again = await trx.selectFrom('leave.compensatory_half_day').select('status').where('id', '=', id).executeTakeFirst();
        if (again && again.status !== 'active') throw conflict('not_active', COMP_NOT_ACTIVE_MESSAGE);
        throw forbidden(a.role === 'owner' ? undefined : COMP_WEEK_LOCK_MESSAGE);
      }
      await logAccess(trx, 'compensatory_half_day_cancelled', `leave.compensatory_half_day:${id}`, { staff_id: cur.staff_id, day: cur.day });
      return { ok: true };
    });
    publishDentweb();
    return cancelled;
  });

  /** 임시공휴일. 공식 공휴일 행은 지우지 못한다(DB가 막음). */
  app.get('/api/holidays', async (req) => {
    requireAuth(req);
    const q = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100) }), req.query);
    return inTx(db, dbContext(req), async (trx) => ({
      days: await trx
        .selectFrom('core.kr_public_holiday')
        .select(['day', 'name', 'kind', 'source'])
        .where('day', '>=', `${q.year}-01-01`)
        .where('day', '<=', `${q.year}-12-31`)
        .orderBy('day')
        .execute(),
    }));
  });

  app.post('/api/holidays', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(z.object({ day: isoDate, name: z.string().trim().min(1).max(40) }), req.body);
    const added = await inTx(db, dbContext(req), async (trx) => {
      await trx
        .insertInto('core.kr_public_holiday')
        .values({ day: body.day, name: body.name, kind: 'temporary', source: 'owner', created_by: a.accountId, source_note: '원장 임시공휴일' })
        .execute();
      await logAccess(trx, 'temporary_holiday_added', `core.kr_public_holiday:${body.day}`, { name: body.name });
      return { ok: true };
    });
    // 휴일 원천이 하나(core.closed_day)라 연차 소정근로일도 바뀐다 → 모든 직원 통장 대조(PR-3)
    const reconciled = await reconcileAll(db, todayOf(deps), { reason: `임시공휴일 추가(${body.day})`, createdBy: a.accountId });
    publishDentweb();
    return { ...added, reconciled: summarize(reconciled) };
  });

  app.delete('/api/holidays/:day', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { day } = parse(z.object({ day: isoDate }), req.params);
    const removed = await inTx(db, dbContext(req), async (trx) => {
      const row = await trx.selectFrom('core.kr_public_holiday').select(['kind', 'source', 'name']).where('day', '=', day).executeTakeFirst();
      if (!row) throw notFound('공휴일');
      if (row.kind !== 'temporary' || row.source !== 'owner') throw forbidden('공식 공휴일은 지울 수 없습니다. 임시공휴일만 지울 수 있습니다.');
      await trx.deleteFrom('core.kr_public_holiday').where('day', '=', day).execute();
      await logAccess(trx, 'temporary_holiday_removed', `core.kr_public_holiday:${day}`, { name: row.name });
      return { ok: true };
    });
    const reconciled = await reconcileAll(db, todayOf(deps), { reason: `임시공휴일 삭제(${day})`, createdBy: a.accountId });
    publishDentweb();
    return { ...removed, reconciled: summarize(reconciled) };
  });
}
