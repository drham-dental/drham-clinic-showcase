// 직원 직종. 데스크·실장은 직종이 아니다(자리·표시 접두어).
export const JOB_TITLES = ['치과의사', '치과기공사', '치과위생사', '간호조무사', '코디네이터', '없음'] as const;
export type JobTitle = (typeof JOB_TITLES)[number];

const KNOWN = new Set<string>(JOB_TITLES);

/** 옛 직종을 새 목록으로. 모르거나 데스크·실장이면 없음. 마이그레이션 0042와 같다. */
export function canonicalJobTitle(value: string): JobTitle {
  const title = value.trim();
  if (KNOWN.has(title)) return title as JobTitle;
  if (title === '의사' || title === '원장') return '치과의사';
  if (title === '기공사') return '치과기공사';
  if (title === '위생사') return '치과위생사';
  return '없음';
}
