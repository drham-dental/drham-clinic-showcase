// 보관·파기 (원장 결정 Q29, 2026-11-27, 마이그레이션 0054).
// 일일 작업(00:10 서울 + 기동 시 한 번)이 ops.run_retention(지금)을 부른다:
//   ① 접속 기록 보관 기간(설정 access_log_retention_days, 730일 이상)이 지난 앞부분 삭제
//   ② 퇴사 3년이 지난 직원의 변경 기록 속 주소·생년월일 가림
//   ③ 퇴사 3년이 지난 직원 알림(원장 홈). 자료 삭제는 원장 승인(/api/owner/retention/:staffId/erase) 때만.
// 여러 번 돌려도 같은 결과. 직원 이름은 기록(앱 로그)에 남기지 않는다(숫자만).
import { sql } from 'kysely';
import { inTx, type Db } from '../db/index.ts';

export interface RetentionOutcome {
  ok: boolean;
  casesNotified: number;
  auditRowsMasked: number;
  accessLogDeleted: number;
  error?: string;
}

export async function runRetention(db: Db, asOf: Date): Promise<RetentionOutcome> {
  try {
    const r = await inTx(db, { role: 'r_owner' }, (trx) =>
      sql<{ cases_notified: number; audit_rows_masked: string; access_log_deleted: string }>`SELECT * FROM ops.run_retention(${asOf.toISOString()}::timestamptz)`.execute(trx),
    );
    const row = r.rows[0]!;
    return { ok: true, casesNotified: Number(row.cases_notified), auditRowsMasked: Number(row.audit_rows_masked), accessLogDeleted: Number(row.access_log_deleted) };
  } catch (error) {
    return { ok: false, casesNotified: 0, auditRowsMasked: 0, accessLogDeleted: 0, error: (error as Error).message.slice(0, 200) };
  }
}
