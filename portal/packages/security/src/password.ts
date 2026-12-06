// 비밀번호·PIN 해시와 규칙 (Concept 부록 B3-16, ToDo 4.2·4.3).
import { hash, verify } from '@node-rs/argon2';
import { randomInt } from 'node:crypto';
import { isTrivialPin, PIN_LENGTH } from './pin-rules.ts';

// OWASP 권장 수준의 argon2id 설정(메모리 19MiB, 반복 2회). 미니 PC에서 한 번에 수십 ms.
// 알고리즘은 라이브러리 기본값 argon2id(테스트에서 '$argon2id$' 접두어로 확인).
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashSecret(plain: string): Promise<string> {
  return hash(plain, OPTIONS);
}

/** 해시가 아닌 값(설치 전 자리표시 등)이면 false. 예외를 밖으로 내지 않는다. */
export async function verifySecret(stored: string | null | undefined, plain: string): Promise<boolean> {
  if (!stored || !stored.startsWith('$argon2')) return false;
  try {
    return await verify(stored, plain);
  } catch {
    return false;
  }
}

/** 설치 직후 첫 로그인용 초기 비밀번호(ToDo 0.2 C3). 첫 로그인 즉시 바꿔야 한다. */
export const INITIAL_ADMIN_LOGIN_ID = 'admin';
export const INITIAL_ADMIN_PASSWORD = '12345';
export const PASSWORD_MIN_LENGTH = 12;

const BANNED = ['12345', '123456', '1234567890', 'password', 'qwerty', 'admin', 'dental', '치과', '닥터함'];

/**
 * 새 비밀번호 규칙(ToDo 4.3: 12자 이상, 금지 목록). 문제가 없으면 빈 배열.
 * 영문과 숫자를 함께 쓰게 한다(Design v4 규칙 체크리스트와 같은 취지).
 */
export function passwordProblems(pw: string, ctx: { loginId?: string; clinicName?: string; previous?: string } = {}): string[] {
  const problems: string[] = [];
  if (pw.length < PASSWORD_MIN_LENGTH) problems.push(`${PASSWORD_MIN_LENGTH}자 이상이어야 합니다.`);
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) problems.push('영문과 숫자를 함께 써야 합니다.');
  const lower = pw.toLowerCase();
  const banned = [...BANNED, ctx.loginId, ctx.clinicName].filter((x): x is string => !!x && x.length >= 3);
  if (banned.some((b) => lower.includes(b.toLowerCase()))) problems.push('쉽게 짐작할 수 있는 말(12345, admin, 병원명 등)이 들어 있습니다.');
  if (ctx.previous && pw === ctx.previous) problems.push('이전(초기) 비밀번호와 달라야 합니다.');
  if (/^(.)\1+$/.test(pw)) problems.push('같은 글자만 반복할 수 없습니다.');
  return problems;
}

// PIN 형식·쉬운 PIN 규칙은 pin-rules.ts 한 곳(화면도 같은 파일을 씀).
/** 무작위 초기 PIN 4자리(쉬운 PIN 제외). 직원 등록·PIN 초기화 때 1회 보여 준다. */
export function randomPin(): string {
  for (;;) {
    const pin = String(randomInt(0, 10 ** PIN_LENGTH)).padStart(PIN_LENGTH, '0');
    if (!isTrivialPin(pin)) return pin;
  }
}
