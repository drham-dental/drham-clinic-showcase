// 직원 PIN 형식·쉬운 PIN 규칙 — 서버(API·DB 함수 인자)와 화면(로그인·키오스크·PIN 바꾸기)이 같은 이 파일 하나를 쓴다.
// 2026-11-26 원장 결정(리뷰 수정 1차 PR-4, 확인표 7): 기본·초기 PIN은 숫자 4자리. 원하면 숫자 6자리, 또는 영문+숫자 섞어 6~12자.
// 이 파일은 node 모듈을 쓰지 않는다(화면 번들에 들어간다). 해시·무작위는 password.ts.

/** 저장하는 PIN 종류(core.account.pin_kind). 로그인·키오스크는 이 값에 맞는 자판을 보여 준다 */
export type PinKind = 'digit4' | 'digit6' | 'alnum';
export const PIN_KINDS: readonly PinKind[] = ['digit4', 'digit6', 'alnum'];
/** 직원 등록·PIN 초기화 때 원장이 받는 첫 PIN 종류 */
export const DEFAULT_PIN_KIND: PinKind = 'digit4';
/** 숫자 PIN 자릿수 */
export const PIN_DIGIT_LENGTHS: Record<'digit4' | 'digit6', number> = { digit4: 4, digit6: 6 };
/** 영문+숫자 PIN 길이 */
export const ALNUM_PIN_MIN = 6;
export const ALNUM_PIN_MAX = 12;
/** 숫자 4자리(기본) — 옛 이름 PIN_LENGTH 와 같은 값 */
export const PIN_LENGTH = PIN_DIGIT_LENGTHS.digit4;

/** 입력 칸 정규식(서버 검증 스키마). 로그인할 때 받는 PIN도 이 셋 중 하나 */
export const PIN_PATTERN = new RegExp(`^(?:\\d{4}|\\d{6}|[A-Za-z0-9]{${ALNUM_PIN_MIN},${ALNUM_PIN_MAX}})$`);

export const PIN_KIND_LABEL: Record<PinKind, string> = {
  digit4: '숫자 4자리',
  digit6: '숫자 6자리',
  alnum: `영문+숫자 ${ALNUM_PIN_MIN}~${ALNUM_PIN_MAX}자`,
};

export function isPinKind(v: unknown): v is PinKind {
  return typeof v === 'string' && (PIN_KINDS as readonly string[]).includes(v);
}

/**
 * PIN 이 어느 종류인지. 형식에 맞지 않으면 null.
 * 숫자만 4·6자리 = digit4·digit6, 영문과 숫자를 둘 다 섞어 6~12자 = alnum. 숫자만 5·7자리, 영문만, 13자 이상, 기호·공백은 null.
 */
export function pinKindOf(pin: string): PinKind | null {
  if (/^\d{4}$/.test(pin)) return 'digit4';
  if (/^\d{6}$/.test(pin)) return 'digit6';
  if (pin.length >= ALNUM_PIN_MIN && pin.length <= ALNUM_PIN_MAX && /^[A-Za-z0-9]+$/.test(pin) && /[A-Za-z]/.test(pin) && /\d/.test(pin)) {
    return 'alnum';
  }
  return null;
}

/** 옛 이름: 형식에 맞는 PIN 인지(종류 무관) */
export function isValidPinFormat(pin: string): boolean {
  return pinKindOf(pin) !== null;
}

/** 흔한 4자리 PIN(1004·2580, 키패드 줄, 생일 모양 등) */
export const COMMON_PINS: readonly string[] = ['1004', '2580', '0852', '1472', '2589', '3690', '1379', '1397', '7410', '1122', '1212', '1313', '0101', '1010', '1234', '0000', '1111', '5282', '0520', '1225', '0815'];
/** 흔한 6자리 PIN(키패드 줄·짝 반복·대칭 등) */
export const COMMON_PINS_6: readonly string[] = [
  '123456', '654321', '111111', '000000', '121212', '123123', '112233', '102030', '147258', '258369', '159753', '147852', '789456', '456123',
  '520520', '100400', '101010', '135790', '246810', '159357', '753951', '123321', '654456', '696969', '777777', '888888', '142536',
];
/** 흔한 영문+숫자(소문자로 비교) */
export const COMMON_ALNUM_PINS: readonly string[] = [
  'password1', 'password12', 'password123', 'passw0rd', 'qwer1234', 'qwerty1', 'qwerty12', 'qwerty123', 'asdf1234', 'zxcv1234', 'abcd1234',
  'abc123', 'abc1234', 'abc12345', 'a1b2c3', 'a1b2c3d4', '1q2w3e', '1q2w3e4r', '1q2w3e4r5t', 'q1w2e3r4', 'aaa111', 'aa1234', 'test1234',
  'admin1', 'admin123', 'admin1234', 'dental1', 'dental123', 'love1004', 'iloveyou1', 'qwe123', 'asd123', 'zxc123',
];

const DIGIT_RUN = '01234567890';
const DIGIT_RUN_DESC = '09876543210';
const ALPHA_RUN = 'abcdefghijklmnopqrstuvwxyz';
const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890'];

function isRun(s: string): boolean {
  if (DIGIT_RUN.includes(s) || DIGIT_RUN_DESC.includes(s)) return true;
  const rev = [...s].reverse().join('');
  return ALPHA_RUN.includes(s) || ALPHA_RUN.includes(rev) || KEYBOARD_ROWS.some((r) => r.includes(s) || r.includes(rev));
}

/** 앞부분 몇 글자를 되풀이한 것(1212·123123·abab12ab 아님, ababab 맞음) */
function isRepeat(s: string): boolean {
  for (let n = 1; n <= s.length / 2; n++) {
    if (s.length % n === 0 && s.slice(0, n).repeat(s.length / n) === s) return true;
  }
  return false;
}

/**
 * 너무 쉬운 PIN(남이 짐작하기 쉬움). 길이·종류별로 본다.
 * - 숫자: 같은 숫자 반복(1111·000000), 짧은 묶음 반복(1212·123123·121212), 오르내리는 연속(1234·4321·345678), 흔한 값.
 * - 영문+숫자: 같은 글자 반복, 묶음 반복(ab12ab12), 글자 부분과 숫자 부분이 각각 연속·반복(abc123·aaa111·qwer1234), 흔한 값.
 */
export function isTrivialPin(pin: string): boolean {
  const kind = pinKindOf(pin);
  const p = pin.toLowerCase();
  if (isRepeat(p)) return true;
  if (kind === 'digit4' || kind === null) {
    if (/^\d+$/.test(p) && (COMMON_PINS.includes(p) || isRun(p))) return true;
  }
  if (kind === 'digit6') {
    if (COMMON_PINS_6.includes(p) || isRun(p)) return true;
    // 앞 세 자리를 뒤집어 붙임(123321)
    if (p.slice(0, 3) === [...p.slice(3)].reverse().join('')) return true;
  }
  if (kind === 'alnum') {
    if (COMMON_ALNUM_PINS.includes(p)) return true;
    // 글자 덩어리 + 숫자 덩어리(또는 반대) 둘 다 연속·반복이면 쉬움: abc123, qwer1234, aaa111, 1234abcd
    const m = /^([a-z]+)(\d+)$/.exec(p) ?? /^(\d+)([a-z]+)$/.exec(p);
    if (m) {
      const easy = (x: string) => isRepeat(x) || isRun(x) || x.length === 1;
      if (easy(m[1]!) && easy(m[2]!)) return true;
    }
  }
  return false;
}

export type PinProblem = 'format' | 'weak' | 'same';

/** 새 PIN 을 쓸 수 있는지(직원이 직접 정할 때). 문제가 없으면 null */
export function pinProblem(pin: string, current?: string | null): PinProblem | null {
  if (!pinKindOf(pin)) return 'format';
  if (current && pin === current) return 'same';
  if (isTrivialPin(pin)) return 'weak';
  return null;
}

/** 화면·서버 안내 문구 */
export function pinProblemMessage(problem: PinProblem, kind?: PinKind | null): string {
  if (problem === 'format') {
    return `PIN은 ${PIN_KIND_LABEL.digit4}(기본), ${PIN_KIND_LABEL.digit6}, 또는 ${PIN_KIND_LABEL.alnum}(영문과 숫자를 함께)로 정해 주세요.`;
  }
  if (problem === 'same') return '지금 PIN과 다른 PIN으로 정해 주세요.';
  if (kind === 'alnum') return 'abc123·qwer1234·aaa111·password1처럼 짐작하기 쉬운 PIN은 쓸 수 없어요.';
  return '같은 숫자 반복(0000·111111), 이어지는 숫자(1234·654321), 짝 반복(1212·123123), 흔한 번호(1004·2580 등)는 쓸 수 없어요.';
}
