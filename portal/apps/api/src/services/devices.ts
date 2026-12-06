// 기기 등록 코드 (ToDo 4.4). 설치 코드(install.sh가 출력)와 원장이 설정에서 만드는 코드가 같은 방식이다.
// 코드는 사람이 옮겨 적는 8글자(예: K7QM-2XRP). DB에는 서버 비밀값으로 만든 지문(HMAC)만 저장한다.
import { humanCode, normalizeCode, tokenDigest } from '@dental/security';
import { sql } from 'kysely';
import type { AppConfig } from '../config.ts';
import type { Trx } from '../db/index.ts';
import type { DevicePurpose } from '../auth.ts';

export const ENROLL_CODE_HOURS = 24;

export function enrollmentDigest(config: AppConfig, code: string): Buffer {
  return tokenDigest(config.secrets.DEVICE_TOKEN_KEY, `enroll:${normalizeCode(code)}`);
}

/** 일회용 등록 코드를 만든다(원장 역할 트랜잭션 안에서). 코드 원문은 이때 한 번만 보인다. */
export async function createEnrollmentCode(
  trx: Trx,
  config: AppConfig,
  purpose: DevicePurpose,
  now: Date,
  hours = ENROLL_CODE_HOURS,
  location: string | null = null,
): Promise<{ code: string; expiresAt: Date }> {
  if (purpose === 'station' && !location) throw new Error('공용 PC(station)는 위치가 필요합니다.');
  const code = humanCode(2, 4);
  const expiresAt = new Date(now.getTime() + hours * 3600_000);
  await trx
    .insertInto('core.device_enrollment')
    .values({ code_hash: enrollmentDigest(config, code), purpose, expires_at: expiresAt, location })
    .execute();
  return { code, expiresAt };
}

/** 메신저 자리가 되는 기기 종류(0020, 2026-10-24 원장 결정): 체어·진료실·상담실 = station, 데스크 = desk, 원장실 = owner */
export const PLACE_PURPOSES: readonly DevicePurpose[] = ['station', 'desk', 'owner'];

/** 등록 코드에 자리 이름(위치)이 꼭 있어야 하는 종류(2026-11-02 원장님 승인): 체어·진료실 공용 PC, 데스크 PC */
export const LOCATION_REQUIRED: readonly DevicePurpose[] = ['station', 'desk'];
export const LOCATION_REQUIRED_MESSAGE = '자리 이름을 넣어 주세요.';

/** 쓰는 중인(해제 안 된) 자리 기기가 이 위치를 쓰고 있나 — 대소문자·띄어쓰기 무시(core.location_key, 0020) */
export async function placeLocationTaken(trx: Trx, location: string): Promise<boolean> {
  const q = trx
    .selectFrom('core.device')
    .select('id')
    .where('purpose', 'in', PLACE_PURPOSES)
    .where('revoked_at', 'is', null)
    .where(sql<boolean>`core.location_key(location) = core.location_key(${location})`);
  return (await q.executeTakeFirst()) !== undefined;
}
