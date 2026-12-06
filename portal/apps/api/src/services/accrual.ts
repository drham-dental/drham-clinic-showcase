// 매일 연차 자동 발생 작업 (ToDo 4.11, Concept 부록 B2-12, S15).
//
// 매일 00:10(서울)과 서버를 켤 때 같은 함수를 부른다. 엔진이 '오늘까지 생겼어야 할 기록'을 계산하고
// 통장과 키·분으로 대조한다(services/reconcile.ts — 없는 것은 넣고, 달라진 것은 정정 기록, PR-3). 그래서 두 번 돌아도 중복이 없고, 서버가 며칠 꺼져 있었어도
// 켜진 날 한 번에 빠짐없이 채운다. 직원마다 따로 처리해, 한 사람 자료에 문제가 있어도 나머지는 기록된다.
//
// 알바(단시간) 연차: 설정 parttime_leave_enabled=false(1차 버전)이면 엔진이 기록을 만들지 않는다.
// 나중에 켜면 입사일부터 따라잡아 기록한다. Design v4의 '화면만 숨기고 계산은 계속' 안은 docs/questions.md Q16 참고.
import type { PlainDate } from '@dental/engine';
import { staffLogHash } from '@dental/security';
import { inTx, type Db } from '../db/index.ts';
import { reconcileLedger } from './reconcile.ts';

export interface AccrualOutcome {
  runFor: string;
  inserted: number;
  failedStaff: number;
  ok: boolean;
}

export async function runAccrual(db: Db, asOf: PlainDate, opts: { logKey: string }): Promise<AccrualOutcome> {
  const owner = { role: 'r_owner' as const };
  const run = await inTx(db, owner, (trx) =>
    trx.insertInto('leave.accrual_run').values({ run_for: asOf.toString() }).returning('id').executeTakeFirstOrThrow(),
  );
  const staff = await inTx(db, owner, (trx) => trx.selectFrom('core.staff').select('id').where('hire_date', '<=', asOf.toString()).execute());
  let inserted = 0;
  const failures: string[] = [];
  for (const { id } of staff) {
    try {
      // 통장 대조(PR-3): 없는 기록은 넣고, 소급 변경으로 달라진 기록은 정정 기록을 더한다(지우지 않음). 두 번 돌아도 같다
      inserted += await inTx(db, owner, async (trx) => {
        const r = await reconcileLedger(trx, id, asOf, { reason: '매일 대조' });
        return r.added + r.reversed;
      });
    } catch (error) {
      // 직원 이름·id 대신 해시만 남긴다(부록 B7-35)
      failures.push(`${staffLogHash(opts.logKey, id)}: ${(error as Error).message.slice(0, 200)}`);
    }
  }
  const ok = failures.length === 0;
  await inTx(db, owner, (trx) =>
    trx
      .updateTable('leave.accrual_run')
      .set({ finished_at: new Date(), inserted_count: inserted, ok, message: ok ? null : `직원 ${failures.length}명 처리 실패: ${failures.join(' | ')}`.slice(0, 2000) })
      .where('id', '=', run.id)
      .execute(),
  );
  return { runFor: asOf.toString(), inserted, failedStaff: failures.length, ok };
}
