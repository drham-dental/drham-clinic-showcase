// Concept.md §11.1 T1~T17 및 S11~S13·S15(계산 부분) 자동 검사.
// 기대값은 concept-cases.ts 한 곳에만 적는다(결과표와 공유).
import { describe, expect, it } from 'vitest';
import { CONCEPT_CASES } from './concept-cases.ts';

describe('Concept §11 테스트 케이스', () => {
  for (const c of CONCEPT_CASES) {
    it(`${c.id} ${c.title}`, () => {
      const r = c.evaluate();
      expect(r.actualValue, `${c.id} 실제: ${r.actual}`).toEqual(r.expectedValue);
    });
  }

  it('T1~T17이 하나도 빠지지 않았다', () => {
    const ids = CONCEPT_CASES.filter((c) => c.group === 'T').map((c) => c.id);
    expect(ids).toEqual(Array.from({ length: 17 }, (_, i) => `T${i + 1}`));
  });
});
