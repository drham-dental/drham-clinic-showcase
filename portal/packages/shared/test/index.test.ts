import { describe, expect, it } from 'vitest';
import { EMPLOYMENT_TYPES, ROLES } from '../src/index.ts';

describe('공통 타입', () => {
  it('역할은 원장·데스크·직원 세 가지다', () => {
    expect(ROLES).toEqual(['owner', 'desk', 'staff']);
  });
  it('고용형태는 정규·단시간·기간제다', () => {
    expect(EMPLOYMENT_TYPES).toHaveLength(3);
  });
});
