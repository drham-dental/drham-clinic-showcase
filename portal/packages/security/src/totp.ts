// OTP(TOTP, RFC 6238) — 휴대폰 인증 앱으로 인터넷 없이 동작 (Concept 부록 B3-16).
import { createHmac, randomBytes } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('base32 형식이 아닙니다.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 20바이트(160비트) 무작위 비밀 */
export function generateTotpSecret(): Buffer {
  return randomBytes(20);
}

export const TOTP_STEP_SECONDS = 30;

/** 특정 시간 칸(step)의 6자리 코드. RFC 4226 HOTP + RFC 6238 */
export function totpAt(secret: Buffer, step: number, digits = 6): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(code).padStart(digits, '0');
}

export function stepOf(epochMs: number): number {
  return Math.floor(epochMs / 1000 / TOTP_STEP_SECONDS);
}

/**
 * 코드 확인. 서버·휴대폰 시계 차이를 위해 앞뒤 1칸(±30초)까지 허용.
 * 맞으면 그 칸 번호를 돌려준다(같은 코드 재사용 방지에 씀). 틀리면 null.
 * @param lastUsedStep 이미 쓴 마지막 칸. 이 칸 이하의 코드는 다시 받지 않는다.
 */
export function verifyTotp(secret: Buffer, code: string, epochMs: number, lastUsedStep: number | null = null): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = stepOf(epochMs);
  for (const step of [now, now - 1, now + 1]) {
    if (lastUsedStep !== null && step <= lastUsedStep) continue;
    if (totpAt(secret, step) === code) return step;
  }
  return null;
}

/** 인증 앱 등록용 주소(QR로 보여 줌). 병원 이름과 아이디만 담는다. */
export function otpauthUri(secret: Buffer, accountName: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  const params = new URLSearchParams({ secret: base32Encode(secret), issuer, algorithm: 'SHA1', digits: '6', period: String(TOTP_STEP_SECONDS) });
  return `otpauth://totp/${label}?${params.toString()}`;
}
