// 세션·기기·카드 토큰과 일회용 코드. DB에는 원문 대신 HMAC(서버 비밀값, 토큰)만 저장한다.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomInt } from 'node:crypto';

/** 32바이트 무작위 토큰(URL에 써도 되는 문자). 쿠키·QR에 담는다. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** DB 저장용 지문: HMAC-SHA256(서버 비밀값, 토큰) → 32바이트. DB가 유출돼도 원래 토큰을 만들 수 없다. */
export function tokenDigest(key: string, token: string): Buffer {
  return createHmac('sha256', key).update(token).digest();
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0·O·1·I 제외

/** 사람이 손으로 옮겨 적는 코드. 예) 'K7QM-2XRP' */
export function humanCode(groups = 2, size = 4): string {
  const parts: string[] = [];
  for (let g = 0; g < groups; g++) {
    let s = '';
    for (let i = 0; i < size; i++) s += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
    parts.push(s);
  }
  return parts.join('-');
}

/** 입력한 코드를 비교 가능한 형태로(대문자, 하이픈·공백 제거) */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '');
}

/** 서버 비밀값에서 용도별 32바이트 키를 만든다(HKDF). */
export function deriveKey(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'dental-clinic-office', purpose, 32));
}

/** AES-256-GCM 암호화: [12바이트 IV | 16바이트 태그 | 암호문] */
export function encrypt(key: Buffer, plain: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function decrypt(key: Buffer, data: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  d.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([d.update(data.subarray(28)), d.final()]);
}

/** 로그·에러 기록용 직원 식별자 해시(부록 B7-35). 같은 직원은 같은 값, 원래 id는 알 수 없음 */
export function staffLogHash(key: string, staffId: string): string {
  return createHmac('sha256', key).update(`staff:${staffId}`).digest('hex').slice(0, 16);
}
