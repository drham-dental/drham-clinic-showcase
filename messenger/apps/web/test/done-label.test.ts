import { describe, expect, it } from 'vitest';
import { doneLabel } from '../src/todo/done-label';

describe('할 일 완료 문구', () => {
  it('해주세요·하기만 완료로 바꾸고 나머지는 ·완료', () => {
    expect(doneLabel('재료 주문해주세요')).toBe('재료 주문 완료');
    expect(doneLabel('주문하기')).toBe('주문 완료');
    expect(doneLabel('야간 소독기 점검')).toBe('야간 소독기 점검·완료');
  });
});