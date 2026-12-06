// 메신저 사람 목록 표시 라벨(0022, Q28 원장 결정). 원장만 보고 고친다. 바꿀 때마다 접속 기록 'setting_changed'.
// 최종 표시(displayName)는 DB 뷰 messenger.v_person_directory와 같은 규칙 — 화면 미리 보기용으로 여기서도 계산한다.
//   - 표시 이름(displayName)을 정했으면 그것만(접두어 안 씀). 예: '보존과 원장'
//   - 아니면 접두어 + 이름. 라벨 행이 없으면 접두어는 자동(쓰는 데스크 계정이 있으면 '데스크'). 행이 있으면 그 접두어(빈 칸 = 없음)
//   - 직원 없는 원장 계정: 표시 이름이 없으면 '대표원장'
import type { FastifyInstance } from 'fastify';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { inTx, type Trx } from '../db/index.ts';
import { badRequest, notFound } from '../errors.ts';
import { parse, uuid, z } from '../validate.ts';

export const OWNER_DEFAULT_DISPLAY = '대표원장';
export const AUTO_DESK_PREFIX = '데스크';
export const PREFIX_MAX = 10;
export const DISPLAY_NAME_MAX = 20;

/** 빈 칸·공백만 = null(없음) */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v ? v : null));

export interface StaffDisplay {
  /** 라벨 행이 있는지(없으면 접두어 자동) */
  hasLabel: boolean;
  prefix: string | null;
  displayName: string | null;
  /** 라벨이 없을 때 쓰는 자동 접두어 */
  autoPrefix: string | null;
  /** 메신저에 나오는 최종 표시 */
  effective: string;
}

/** 뷰와 같은 규칙으로 최종 표시를 만든다 */
export function staffDisplay(name: string, label: { display_prefix: string | null; display_name: string | null } | undefined, hasDeskAccount: boolean): StaffDisplay {
  const autoPrefix = hasDeskAccount ? AUTO_DESK_PREFIX : null;
  const prefix = label ? label.display_prefix : autoPrefix;
  const displayName = label?.display_name ?? null;
  return { hasLabel: !!label, prefix: label ? label.display_prefix : null, displayName, autoPrefix, effective: displayName ?? (prefix ? `${prefix} ${name}` : name) };
}

async function loadStaffDisplay(trx: Trx, id: string): Promise<StaffDisplay> {
  const s = await trx.selectFrom('core.staff').select('name').where('id', '=', id).executeTakeFirst();
  if (!s) throw notFound('직원');
  const label = await trx.selectFrom('core.person_label').select(['display_prefix', 'display_name']).where('staff_id', '=', id).executeTakeFirst();
  const desk = await trx.selectFrom('core.account').select('id').where('staff_id', '=', id).where('role', '=', 'desk').where('disabled_at', 'is', null).executeTakeFirst();
  return staffDisplay(s.name, label, !!desk);
}

async function loadOwnerDisplay(trx: Trx, accountId: string) {
  const label = await trx.selectFrom('core.person_label').select('display_name').where('account_id', '=', accountId).executeTakeFirst();
  const displayName = label?.display_name ?? null;
  return { displayName, defaultName: OWNER_DEFAULT_DISPLAY, effective: displayName ?? OWNER_DEFAULT_DISPLAY };
}

export function registerDisplayLabelRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db } = deps;

  app.get('/api/staff/:id/display-label', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return inTx(db, dbContext(req), (trx) => loadStaffDisplay(trx, id));
  });

  app.put('/api/staff/:id/display-label', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ prefix: optionalText(PREFIX_MAX), displayName: optionalText(DISPLAY_NAME_MAX) }).strict(), req.body);
    return inTx(db, dbContext(req), async (trx) => {
      const before = await loadStaffDisplay(trx, id);
      const values = { display_prefix: body.prefix, display_name: body.displayName, updated_by: a.accountId };
      await trx
        .insertInto('core.person_label')
        .values({ staff_id: id, ...values })
        .onConflict((oc) => oc.column('staff_id').doUpdateSet(values))
        .execute();
      const after = await loadStaffDisplay(trx, id);
      await logAccess(trx, 'setting_changed', `display_label:staff:${id}`, {
        before: { prefix: before.hasLabel ? before.prefix : before.autoPrefix, displayName: before.displayName, effective: before.effective, auto: !before.hasLabel },
        after: { prefix: after.prefix, displayName: after.displayName, effective: after.effective },
      });
      return after;
    });
  });

  /** 직원 없는 원장 계정(지금 로그인한 원장)의 표시 이름. 기본 '대표원장' */
  app.get('/api/owner/display-label', async (req) => {
    const a = requireAuth(req, ['owner']);
    return inTx(db, dbContext(req), (trx) => loadOwnerDisplay(trx, a.accountId));
  });

  app.put('/api/owner/display-label', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(z.object({ displayName: optionalText(DISPLAY_NAME_MAX) }).strict(), req.body);
    return inTx(db, dbContext(req), async (trx) => {
      const acc = await trx.selectFrom('core.account').select('staff_id').where('id', '=', a.accountId).executeTakeFirst();
      if (!acc || acc.staff_id !== null) throw badRequest('직원에 연결된 계정은 직원 상세 화면에서 바꿉니다.');
      const before = await loadOwnerDisplay(trx, a.accountId);
      const values = { display_name: body.displayName, updated_by: a.accountId };
      await trx
        .insertInto('core.person_label')
        .values({ account_id: a.accountId, ...values })
        .onConflict((oc) => oc.column('account_id').doUpdateSet(values))
        .execute();
      const after = await loadOwnerDisplay(trx, a.accountId);
      await logAccess(trx, 'setting_changed', `display_label:owner:${a.accountId}`, {
        before: { displayName: before.displayName, effective: before.effective },
        after: { displayName: after.displayName, effective: after.effective },
      });
      return after;
    });
  });
}
