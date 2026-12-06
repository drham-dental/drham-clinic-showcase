// 첫 설치 원장 계정 (ToDo 7.2 5단계, ADR 002 C3). install.sh가 마이그레이션 뒤에 부른다.
//   admin / 12345, 첫 로그인 때 비밀번호 변경 → OTP 등록 → 복구 코드 확인을 마쳐야 다른 기능이 열린다(O3).
// 원장 계정이 이미 있으면 아무것도 하지 않는다(다시 실행해도 안전 — 운영 중인 원장 비밀번호를 되돌리지 않음).
import type { ClientBase } from 'pg';
import { hashSecret, INITIAL_ADMIN_LOGIN_ID, INITIAL_ADMIN_PASSWORD } from '@dental/security';

export async function ensureFirstAdmin(client: ClientBase): Promise<'created' | 'exists'> {
  const hash = await hashSecret(INITIAL_ADMIN_PASSWORD);
  const r = await client.query(
    `INSERT INTO core.account (role, login_id, password_hash, must_change_password)
     SELECT 'owner', $1, $2, true WHERE NOT EXISTS (SELECT 1 FROM core.account WHERE role = 'owner')`,
    [INITIAL_ADMIN_LOGIN_ID, hash],
  );
  return r.rowCount === 1 ? 'created' : 'exists';
}
