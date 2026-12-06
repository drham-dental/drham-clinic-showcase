// 원장 OTP 비밀과 비상 복구 코드 (ToDo 4.3).
// OTP 비밀은 서버 비밀값에서 만든 키로 암호화해 DB에 둔다(DB만 유출돼서는 OTP를 만들 수 없음).
import { decrypt, deriveKey, encrypt, hashSecret, humanCode, normalizeCode, verifySecret, verifyTotp } from '@dental/security';
import type { AppConfig } from '../config.ts';
import type { Trx } from '../db/index.ts';

export const RECOVERY_CODE_COUNT = 10;

function totpKey(config: AppConfig): Buffer {
  return deriveKey(config.secrets.SESSION_SECRET, 'totp-secret');
}

export function sealTotp(config: AppConfig, secret: Buffer): Buffer {
  return encrypt(totpKey(config), secret);
}

export function openTotp(config: AppConfig, sealed: Buffer): Buffer {
  return decrypt(totpKey(config), sealed);
}

/** 계정의 OTP 확인. 맞으면 마지막 사용 칸을 저장(같은 코드 재사용 방지)하고 true */
export async function checkOtp(
  trx: Trx,
  config: AppConfig,
  acc: { id: string; totp_secret: Buffer | null; totp_last_step: string | null },
  code: string,
  now: Date,
): Promise<boolean> {
  if (!acc.totp_secret) return false;
  const step = verifyTotp(openTotp(config, acc.totp_secret), code, now.getTime(), acc.totp_last_step === null ? null : Number(acc.totp_last_step));
  if (step === null) return false;
  await trx.updateTable('core.account').set({ totp_last_step: step }).where('id', '=', acc.id).execute();
  return true;
}

/** 비상 복구 코드 1개 사용(맞으면 사용 표시). 한 번 쓴 코드는 다시 쓸 수 없다. */
export async function useRecoveryCode(trx: Trx, accountId: string, code: string, now: Date): Promise<boolean> {
  const plain = normalizeCode(code);
  if (plain.length < 8) return false;
  const rows = await trx
    .selectFrom('core.recovery_code')
    .select(['id', 'code_hash'])
    .where('account_id', '=', accountId)
    .where('used_at', 'is', null)
    .execute();
  for (const r of rows) {
    if (await verifySecret(r.code_hash, plain)) {
      await trx.updateTable('core.recovery_code').set({ used_at: now }).where('id', '=', r.id).execute();
      return true;
    }
  }
  return false;
}

/** 새 복구 코드 10개(원장 역할). 이전에 쓰지 않은 코드는 모두 무효로 한다. 원문은 이때 한 번만 보인다. */
export async function issueRecoveryCodes(trx: Trx, accountId: string, now: Date): Promise<string[]> {
  await trx.updateTable('core.recovery_code').set({ used_at: now }).where('account_id', '=', accountId).where('used_at', 'is', null).execute();
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => humanCode(3, 4));
  const rows = await Promise.all(codes.map(async (c) => ({ account_id: accountId, code_hash: await hashSecret(normalizeCode(c)) })));
  await trx.insertInto('core.recovery_code').values(rows).execute();
  return codes;
}
