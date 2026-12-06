// ToDo 2.11 근거 조항 표: 날짜별 유효 조항 번호(2027-06-10 번호 변경 자동 반영).
import { describe, expect, it } from 'vitest';
import { d } from '../src/dates.ts';
import { citations, LEGAL_REFS, resolveLegalRef, type LegalRefId } from '../src/legalRefs.ts';
import { computeLeave } from '../src/ledger.ts';
import { makeInput } from './helpers.ts';

describe('2027-06-09 / 2027-06-10 경계', () => {
  const cases: [LegalRefId, string | null, string | null][] = [
    ['ART60_EXPIRY', '근로기준법 제60조 제7항', '근로기준법 제60조 제8항'],
    ['ART60_DEEMED', '근로기준법 제60조 제6항', '근로기준법 제60조 제7항'],
    ['ART60_TIMING', '근로기준법 제60조 제5항', '근로기준법 제60조 제6항'],
    ['ART60_SPLIT', null, '근로기준법 제60조 제5항'],
    ['ART60_NO_DISADVANTAGE', null, '근로기준법 제60조 제9항'],
    ['ART61', '근로기준법 제61조(제60조 제7항 인용)', '근로기준법 제61조(제60조 제8항 인용)'],
    ['ART60_1', '근로기준법 제60조 제1항', '근로기준법 제60조 제1항'],
  ];
  for (const [id, before, after] of cases) {
    it(`${id}: ${before ?? '(시행 전)'} → ${after}`, () => {
      expect(resolveLegalRef(id, d('2027-06-09'))).toBe(before);
      expect(resolveLegalRef(id, d('2027-06-10'))).toBe(after);
    });
  }
});

describe('2026-12-09 / 2026-12-10 경계 (제54조 단서)', () => {
  it('휴게 미사용 단서는 12/10부터 유효', () => {
    expect(resolveLegalRef('ART54_1_PROVISO', d('2026-12-09'))).toBeNull();
    expect(resolveLegalRef('ART54_1_PROVISO', d('2026-12-10'))).toBe('근로기준법 제54조 제1항 단서');
  });
});

describe('표 자체 점검', () => {
  it('어느 날짜든 한 조항에 유효한 문구는 하나뿐이다', () => {
    for (const [id, entry] of Object.entries(LEGAL_REFS)) {
      for (const day of ['2020-01-01', '2026-12-09', '2026-12-10', '2027-06-09', '2027-06-10', '2040-01-01']) {
        const hits = entry.versions.filter((v) => (!v.from || d(day).since(v.from).sign >= 0) && (!v.until || d(day).since(v.until).sign < 0));
        expect(hits.length, `${id} @ ${day}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('통장 기록의 근거는 그 날짜 기준으로 바뀐다: 같은 소멸 기록이 2027/6/10 전후로 다르게 표시', () => {
    const r = computeLeave(makeInput({ hire: '2025-03-02' }), d('2026-03-02'));
    const e = r.events.find((x) => x.kind === 'expire_payable')!;
    expect(citations(e.legalRefs, d('2027-06-09'))[0]).toBe('근로기준법 제60조 제7항');
    expect(citations(e.legalRefs, d('2027-06-10'))[0]).toBe('근로기준법 제60조 제8항');
  });
});
