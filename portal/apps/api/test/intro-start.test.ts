// 앱 도입 기준일(2026-10-28 원장님 결정: 도입 전 연차는 모두 소진) — 가짜 날짜만 사용
import { describe, expect, it } from 'vitest';
import { introStartDate } from '../src/services/intro-start.ts';

describe('introStartDate', () => {
  it('등록 때 1년이 지난 직원: 등록일이 속한 연차 연도 시작일', () => {
    expect(introStartDate('2019-02-25', '2026-10-28')).toBe('2026-02-25');
    expect(introStartDate('2023-11-02', '2026-10-28')).toBe('2025-11-02');
    expect(introStartDate('2025-10-20', '2026-10-28')).toBe('2026-10-20');
  });
  it('1년 미만이거나 등록일이 없으면 null(입사일부터 그대로)', () => {
    expect(introStartDate('2026-03-03', '2026-10-28')).toBeNull();
    expect(introStartDate('2025-11-03', '2026-10-28')).toBeNull();
    expect(introStartDate('2019-02-25', null)).toBeNull();
  });
  it('2월 29일 입사: 평년에는 3월 1일', () => {
    expect(introStartDate('2020-02-29', '2026-10-28')).toBe('2026-03-01');
  });
});
