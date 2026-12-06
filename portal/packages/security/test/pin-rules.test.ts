// 리뷰 수정 1차 PR-4: PIN 4자리(기본) + 선택 6자리·영문+숫자 6~12자. 서버·화면이 같은 규칙 파일을 쓴다.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PIN_KIND,
  isTrivialPin,
  isValidPinFormat,
  PIN_LENGTH,
  PIN_PATTERN,
  pinKindOf,
  pinProblem,
  pinProblemMessage,
} from '../src/pin-rules.ts';
import { randomPin } from '../src/password.ts';

describe('PIN 형식', () => {
  it('숫자 4자리(기본)·숫자 6자리·영문+숫자 6~12자만 받는다', () => {
    expect(DEFAULT_PIN_KIND).toBe('digit4');
    expect(PIN_LENGTH).toBe(4);
    expect(pinKindOf('7301')).toBe('digit4');
    expect(pinKindOf('730159')).toBe('digit6');
    expect(pinKindOf('kim7301')).toBe('alnum');
    expect(pinKindOf('A1b2C3d4E5f6')).toBe('alnum'); // 12자
    for (const bad of ['730', '73015', '7301592', 'abcdef', 'ABCDEFGH', 'kim73', 'kim7301kim730', 'kim 7301', 'kim-7301', '한글1234', '', '７３０１']) {
      expect(pinKindOf(bad), bad).toBeNull();
      expect(isValidPinFormat(bad), bad).toBe(false);
    }
  });

  it('서버 입력 정규식은 세 형식 모두(로그인 때 받는 값)와 같은 범위', () => {
    for (const ok of ['7301', '730159', 'kim7301', 'abcdef', 'A1b2C3d4E5f6']) expect(PIN_PATTERN.test(ok), ok).toBe(true);
    for (const bad of ['73015', '7301592x!', 'abcdefghijklm', 'kim 7301']) expect(PIN_PATTERN.test(bad), bad).toBe(false);
  });
});

describe('쉬운 PIN 거부(길이·종류별)', () => {
  it('4자리: 반복·연속·짝 반복·흔한 값', () => {
    for (const p of ['0000', '9999', '1234', '4321', '0123', '9876', '7890', '1004', '2580', '1212', '3434']) expect(isTrivialPin(p), p).toBe(true);
    for (const p of ['7301', '5829', '8264']) expect(isTrivialPin(p), p).toBe(false);
  });

  it('6자리: 반복·연속·묶음 반복·대칭·흔한 값', () => {
    for (const p of ['000000', '111111', '123456', '654321', '345678', '121212', '123123', '112233', '147258', '123321', '520520']) {
      expect(isTrivialPin(p), p).toBe(true);
    }
    for (const p of ['730159', '582913', '948271']) expect(isTrivialPin(p), p).toBe(false);
  });

  it('영문+숫자: 반복·글자/숫자 둘 다 연속·흔한 값(대소문자 무관)', () => {
    for (const p of ['abc123', 'ABC123', 'qwer1234', 'aaa111', 'a1a1a1', 'password1', 'Passw0rd', '1q2w3e4r', 'abcd1234', '1234abcd', 'asdf1234', 'a12345']) {
      expect(isTrivialPin(p), p).toBe(true);
    }
    for (const p of ['kim7301', 'Hana2026', 'seo9na4', 'dr4tree']) expect(isTrivialPin(p), p).toBe(false);
  });

  it('pinProblem: 형식·같은 값·쉬움, 그리고 안내 문구', () => {
    expect(pinProblem('73015')).toBe('format');
    expect(pinProblem('abcdef')).toBe('format');
    expect(pinProblem('kim7301', 'kim7301')).toBe('same');
    expect(pinProblem('123456')).toBe('weak');
    expect(pinProblem('kim7301', '7392')).toBeNull();
    expect(pinProblemMessage('format')).toMatch(/숫자 4자리.*숫자 6자리.*영문\+숫자 6~12자/);
    expect(pinProblemMessage('weak', 'alnum')).toMatch(/abc123/);
  });

  it('무작위 초기 PIN은 늘 숫자 4자리이고 쉽지 않다', () => {
    for (let i = 0; i < 200; i++) {
      const p = randomPin();
      expect(pinKindOf(p)).toBe('digit4');
      expect(isTrivialPin(p)).toBe(false);
    }
  });
});
