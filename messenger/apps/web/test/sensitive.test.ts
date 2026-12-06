// 서버(apps/server/test/chat-unit.test.ts SENSITIVE_CASES)와 같은 예시로 화면 쪽 즉시 경고를 시험한다.
import { describe, expect, it } from 'vitest';
import { findSensitive } from '../src/chat/sensitive';

const CASES: [string, string[]][] = [
  ['010-1234-5678 로 연락 주세요', ['phone']],
  ['01012345678', ['phone']],
  ['010 1234 5678', ['phone']],
  ['032-123-4567 데스크', ['phone']],
  ['02-1234-5678', ['phone']],
  ['1588-1234', ['phone']],
  ['900101-1234567', ['rrn']],
  ['주민번호 900101-1', ['rrn']],
  ['9001011234567', ['rrn']],
  ['체어3 김○○님 마취 확인', []],
  ['오후 2시 신환 두 분 차트 미리 출력해 주세요', []],
  ['2026-10-24 10:30 예약', []],
  ['임플란트 36번 2차', []],
  ['수납 125000원', []],
];

describe('화면 쪽 민감 형태 검사(서버와 같은 예시)', () => {
  it.each(CASES)('%j → %j', (text, kinds) => {
    expect(findSensitive(text).sort()).toEqual([...kinds].sort());
  });
});
