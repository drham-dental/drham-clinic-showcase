// 퇴사 3년이 지난 직원 자료 (원장 결정 Q29 ③, 0054). 원장만.
// 일일 작업이 알림만 만들고, 원장이 목록에서 '삭제'를 누르고 한 번 확인하면 그때 지운다. 배너 '확인'은 배너만 닫는다.
// 지운 뒤(커밋 뒤) 직원 명부 파일(staff-roster.json)에서 그 직원을 뺀다.
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { dbContext, requireAuth, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { conflict, notFound } from '../errors.ts';
import { queueStaffRosterPublish } from '../services/staffRoster.ts';
import { parse, uuid, z } from '../validate.ts';

export interface RetentionCaseView {
  staffId: string;
  name: string;
  lastWorkDate: string;
  dueOn: string;
}

export function registerRetentionRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, clock } = deps;

  app.get('/api/owner/retention', async (req) => {
    requireAuth(req, ['owner']);
    return inTx(db, dbContext(req), async (trx) => {
      const rows = await trx
        .selectFrom('ops.staff_retention_case as c')
        .innerJoin('core.staff as s', 's.id', 'c.staff_id')
        .select(['c.staff_id', 's.name', 'c.last_work_date', 'c.due_on', 'c.banner_dismissed_at'])
        .where('c.status', '=', 'notified')
        .orderBy('c.due_on')
        .orderBy('s.name')
        .execute();
      const cases: RetentionCaseView[] = rows.map((r) => ({ staffId: r.staff_id, name: r.name, lastWorkDate: r.last_work_date, dueOn: r.due_on }));
      return { cases, banner: rows.some((r) => !r.banner_dismissed_at) ? rows.length : 0 };
    });
  });

  app.post('/api/owner/retention/dismiss', async (req) => {
    requireAuth(req, ['owner']);
    return inTx(db, dbContext(req), async (trx) => {
      const r = await sql<{ n: number }>`SELECT ops.dismiss_retention_banner() AS n`.execute(trx);
      return { dismissed: Number(r.rows[0]!.n) };
    });
  });

  app.post('/api/owner/retention/:staffId/erase', async (req) => {
    requireAuth(req, ['owner']);
    const { staffId } = parse(z.object({ staffId: uuid }), req.params);
    const erased = await inTx(db, dbContext(req), async (trx) => {
      const c = await trx.selectFrom('ops.staff_retention_case').select('status').where('staff_id', '=', staffId).executeTakeFirst();
      if (!c) throw notFound('삭제 대기 직원');
      if (c.status === 'erased') throw conflict('already_erased', '이미 자료를 지운 직원입니다.');
      const r = await sql<{ counts: Record<string, number> }>`SELECT ops.erase_retired_staff(${staffId}::uuid, ${clock().toISOString()}::timestamptz) AS counts`.execute(trx);
      return { ok: true, counts: r.rows[0]!.counts };
    });
    // 커밋 뒤. 지운 직원은 직원 명부 파일에서 빠진다. 실패해도 응답은 그대로
    void queueStaffRosterPublish(deps, app.log);
    return erased;
  });
}
