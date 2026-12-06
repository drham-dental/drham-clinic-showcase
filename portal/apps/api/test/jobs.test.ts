import { describe, expect, it } from 'vitest';
import { JOB_TITLES, canonicalJobTitle } from '../src/jobs.ts';

describe('직종', () => {
  it('목록에 있는 값은 그대로, 데스크·실장과 모르는 값은 없음', () => {
    for (const title of JOB_TITLES) expect(canonicalJobTitle(title)).toBe(title);
    expect(canonicalJobTitle('의사')).toBe('치과의사');
    expect(canonicalJobTitle('기공사')).toBe('치과기공사');
    expect(canonicalJobTitle('위생사')).toBe('치과위생사');
    expect(canonicalJobTitle('데스크')).toBe('없음');
    expect(canonicalJobTitle('실장')).toBe('없음');
    expect(canonicalJobTitle('진료 보조')).toBe('없음');
    expect(canonicalJobTitle('소독 보조')).toBe('없음');
    expect(canonicalJobTitle('팀장')).toBe('없음');
  });
});
