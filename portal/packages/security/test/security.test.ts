import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  decrypt,
  deriveKey,
  encrypt,
  hashSecret,
  humanCode,
  isTrivialPin,
  normalizeCode,
  passwordProblems,
  randomPin,
  tokenDigest,
  totpAt,
  verifySecret,
  verifyTotp,
} from '../src/index.ts';

describe('비밀번호·PIN', () => {
  it('argon2id로 해시하고 맞는 것만 통과, 해시가 아닌 값은 항상 실패', async () => {
    const h = await hashSecret('정답-비밀번호1');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifySecret(h, '정답-비밀번호1')).toBe(true);
    expect(await verifySecret(h, '틀림')).toBe(false);
    expect(await verifySecret('!seed-unset', '12345')).toBe(false);
  });

  it('비밀번호 규칙: 12자·영문+숫자·금지어·이전과 다름', () => {
    expect(passwordProblems('short1')).toContain('12자 이상이어야 합니다.');
    expect(passwordProblems('onlylettersxyz')).toContain('영문과 숫자를 함께 써야 합니다.');
    expect(passwordProblems('admin12345678abc', { loginId: 'admin' }).join()).toMatch(/짐작/);
    expect(passwordProblems('maleunsup2026Clinic', { clinicName: 'maleunsup' }).join()).toMatch(/짐작/);
    expect(passwordProblems('Forest-Garden-2026')).toEqual([]);
  });

  it('무작위 초기 PIN은 4자리이고 쉬운 PIN이 아니다', () => {
    for (let i = 0; i < 200; i++) {
      const p = randomPin();
      expect(p).toMatch(/^\d{4}$/);
      expect(isTrivialPin(p)).toBe(false);
    }
    expect(isTrivialPin('1111')).toBe(true);
    expect(isTrivialPin('1234')).toBe(true);
    expect(isTrivialPin('4321')).toBe(true);
    for (const p of ['0000', '9999', '0123', '9876', '3456', '7890', '1004', '2580', '1212', '3434']) expect(isTrivialPin(p)).toBe(true);
    for (const p of ['7301', '5829']) expect(isTrivialPin(p)).toBe(false);
  });
});

describe('TOTP (RFC 6238 부록 B 시험값, SHA-1)', () => {
  const secret = Buffer.from('12345678901234567890');
  it('공식 시험값과 같은 코드(마지막 6자리)', () => {
    const cases: [number, string][] = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']];
    for (const [t, code] of cases) expect(totpAt(secret, Math.floor(t / 30))).toBe(code);
  });

  it('±30초까지 허용, 이미 쓴 칸의 코드는 다시 받지 않음', () => {
    const now = 1111111111 * 1000;
    const step = verifyTotp(secret, '050471', now);
    expect(step).toBe(Math.floor(1111111111 / 30));
    expect(verifyTotp(secret, '050471', now + 30_000)).not.toBeNull();
    expect(verifyTotp(secret, '050471', now + 90_000)).toBeNull();
    expect(verifyTotp(secret, '050471', now, step)).toBeNull();
    expect(verifyTotp(secret, 'abc123', now)).toBeNull();
  });

  it('base32 왕복', () => {
    expect(base32Encode(Buffer.from('12345678901234567890'))).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('GEZD GNBV-GY3T QOJQ GEZDGNBVGY3TQOJQ').toString()).toBe('12345678901234567890');
  });
});

describe('토큰·암호화', () => {
  it('HMAC 지문은 32바이트, 키가 다르면 다름', () => {
    expect(tokenDigest('k1', 't')).toHaveLength(32);
    expect(tokenDigest('k1', 't').equals(tokenDigest('k2', 't'))).toBe(false);
  });

  it('AES-GCM 암호화 왕복, 한 바이트만 바뀌어도 복호화 실패', () => {
    const key = deriveKey('server-secret', 'totp-v1');
    const enc = encrypt(key, Buffer.from('비밀'));
    expect(decrypt(key, enc).toString()).toBe('비밀');
    enc[enc.length - 1]! ^= 1;
    expect(() => decrypt(key, enc)).toThrow();
  });

  it('사람이 옮겨 적는 코드: 헷갈리는 글자 없음, 입력 정규화', () => {
    for (let i = 0; i < 100; i++) expect(humanCode()).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(normalizeCode('k7qm 2xrp')).toBe('K7QM2XRP');
  });
});
