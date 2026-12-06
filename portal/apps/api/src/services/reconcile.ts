// 연차 표시 단일 원천과 통장 대조(리뷰 수정 1차 PR-3, 확인표 6).
//
// 정답 = 승인된 연차 기록 + 연차 통장(leave.ledger). 화면에 보이는 잔여·사용은 모두 leaveSummary() 한 함수에서 읽는다
// (연차상세·직원 화면·원장 승인 대기함·명부·내보내기). 계산 엔진 결과와 통장 합계가 다르면 matches=false 로 알리고,
// 원장 홈에 '연차 통장과 계산이 맞지 않는 직원' 경고 한 줄이 뜬다.
//
// 통장 대조(reconcileLedger): 매일 작업과 모든 소급 입력(결근·근로조건·휴일·퇴사일·지난 연차 취소)이 부른다.
// 엔진 결과와 통장을 키·분 단위로 비교해 다르면 정정 기록(reverses_id)을 더한다. 기존 기록은 지우지 않는다(엔진 planLedgerReconcile).
// 같은 기록을 두 번 정정하려 하면 DB 가 거부한다(0053 UNIQUE reverses_id). 두 번 돌려도 추가 기록이 없다(멱등).
import { computeLeave, planLedgerReconcile, type LeaveResult, type PlainDate } from '@dental/engine';
import { sql } from 'kysely';
import { inTx, type Db, type Trx } from '../db/index.ts';
import { lockStaff } from '../routes/common.ts';
import { ledgerRow, leaveView, loadLeaveInput } from './leave.ts';

export interface ReconcileResult {
  staffId: string;
  /** 새로 넣은 기록(처음 발생·다시 넣은 판) */
  added: number;
  /** 되돌린(정정) 기록 */
  reversed: number;
  /** 연차 계산 대상이 아니라(연차 없음·파트타임 꺼짐) 건드리지 않음 */
  skipped: boolean;
}

/**
 * 한 직원의 통장을 엔진 결과(오늘까지의 기록 + 승인된 앞날 사용)에 맞춘다. 원장 역할 트랜잭션에서 부른다.
 * reason 은 정정 기록 설명에 들어간다(예: '결근 소급 입력', '휴일 변경').
 */
export async function reconcileLedger(trx: Trx, staffId: string, today: PlainDate, opts: { reason: string; createdBy?: string | null }): Promise<ReconcileResult> {
  await lockStaff(trx, staffId);
  const input = await loadLeaveInput(trx, staffId, { includePending: false });
  const result = computeLeave(input, today);
  if (result.leaveStatus !== 'active') return { staffId, added: 0, reversed: 0, skipped: true };
  const rows = await trx
    .selectFrom('leave.ledger')
    .select(['id', 'entry_key', 'kind', 'minutes', 'reverses_id', 'request_id'])
    .where('staff_id', '=', staffId)
    .orderBy('id')
    .execute();
  const plan = planLedgerReconcile(
    [...result.events, ...result.scheduledUses],
    rows.map((r) => ({ id: String(r.id), entryKey: r.entry_key, kind: r.kind, minutes: r.minutes, reversesId: r.reverses_id === null ? null : String(r.reverses_id) })),
  );
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  for (const ref of plan.reverse) {
    const r = byId.get(String(ref.id))!;
    await trx
      .insertInto('leave.ledger')
      .values({
        staff_id: staffId,
        entry_key: `${r.entry_key}|fix`,
        kind: 'correction',
        effective_date: today.toString(),
        minutes: -r.minutes,
        reverses_id: r.id,
        request_id: r.request_id,
        explanation: `정정(${opts.reason}): 다시 계산한 값과 달라 이 기록(${r.entry_key})을 되돌림`,
        created_by: opts.createdBy ?? null,
      })
      .execute();
  }
  for (const ins of plan.insert) {
    const row = ledgerRow(ins.event, staffId, { requestId: ins.event.usage?.id ?? null, createdBy: opts.createdBy ?? null });
    await trx
      .insertInto('leave.ledger')
      .values({
        ...row,
        entry_key: ins.entryKey,
        explanation: ins.reissue ? `정정 후 다시 기록(${opts.reason}): ${row.explanation}` : row.explanation,
      })
      .execute();
  }
  return { staffId, added: plan.insert.length, reversed: plan.reverse.length, skipped: false };
}

/** 여러 직원(휴일 변경처럼 모두에게 영향)을 원장 역할로 따로따로 대조한다. 한 사람이 실패해도 나머지는 한다 */
export async function reconcileStaff(db: Db, staffIds: readonly string[], today: PlainDate, opts: { reason: string; createdBy?: string | null }): Promise<{ results: ReconcileResult[]; failed: string[] }> {
  const results: ReconcileResult[] = [];
  const failed: string[] = [];
  for (const id of staffIds) {
    try {
      results.push(await inTx(db, { role: 'r_owner', accountId: opts.createdBy ?? null }, (trx) => reconcileLedger(trx, id, today, opts)));
    } catch {
      failed.push(id);
    }
  }
  return { results, failed };
}

/** 재직 중(또는 오늘까지 일한) 모든 직원 대조 — 휴일·제62조처럼 모두에게 영향이 있는 입력 뒤 */
export async function reconcileAll(db: Db, today: PlainDate, opts: { reason: string; createdBy?: string | null }) {
  const staff = await inTx(db, { role: 'r_owner' }, (trx) => trx.selectFrom('core.staff').select('id').where('hire_date', '<=', today.toString()).execute());
  return reconcileStaff(db, staff.map((s) => s.id), today, opts);
}

/** 응답용 요약: 정정이 생긴 직원 수와 실패 수 */
export function summarizeReconcile(r: { results: ReconcileResult[]; failed: string[] }): { staffChanged: number; added: number; reversed: number; failed: number } {
  return {
    staffChanged: r.results.filter((x) => x.added + x.reversed > 0).length,
    added: r.results.reduce((t, x) => t + x.added, 0),
    reversed: r.results.reduce((t, x) => t + x.reversed, 0),
    failed: r.failed.length,
  };
}

/** 통장 합계(분). 정정 기록이 되돌린 몫까지 모두 더한 값 */
export async function ledgerSumMinutes(trx: Trx, staffId: string): Promise<number> {
  const r = await trx.selectFrom('leave.ledger').select(sql<number>`coalesce(sum(minutes), 0)::int`.as('n')).where('staff_id', '=', staffId).executeTakeFirstOrThrow();
  return r.n;
}

export interface LeaveSummary {
  staffName: string;
  result: LeaveResult;
  view: ReturnType<typeof leaveView>;
  /** 통장 합계와 화면 잔여(= 통장 잔액 − 승인된 앞날 사용이 아니라, 통장에 앞날 사용까지 들어 있으므로 잔여)가 같은지 */
  ledger: { sumMinutes: number; matches: boolean } | null;
}

/**
 * 화면에 보이는 잔여·사용의 단일 원천. 연차상세(/api/leave/me·/staff/:id)·원장 승인 대기함·명부·내보내기가 이 함수만 부른다.
 * 통장(정정 포함) 합계 = 엔진의 남은 연차(remainingMinutes)여야 한다. 다르면 matches=false(원장 홈 경고).
 * 연차 계산 대상이 아니면(연차 없음·파트타임 꺼짐) ledger=null.
 */
export async function leaveSummary(trx: Trx, staffId: string, today: PlainDate): Promise<LeaveSummary & { input: Awaited<ReturnType<typeof loadLeaveInput>> }> {
  const input = await loadLeaveInput(trx, staffId);
  const result = computeLeave(input, today);
  const view = leaveView(result);
  if (result.leaveStatus !== 'active') return { input, staffName: input.staffName, result, view, ledger: null };
  const sumMinutes = await ledgerSumMinutes(trx, staffId);
  return { input, staffName: input.staffName, result, view, ledger: { sumMinutes, matches: sumMinutes === result.remainingMinutes } };
}
