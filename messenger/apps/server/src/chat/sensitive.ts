// 보내기 전 경고: 전화번호·주민등록번호 형태(Concept 5.1 "간단한 패턴 검사"). 막지는 않고, 확인하고 보내면 기록만 남긴다.
// 화면(apps/web/src/chat/sensitive.ts)도 같은 규칙으로 바로 경고한다 — 같은 시험 예시를 양쪽에서 쓴다.

export type SensitiveKind = 'phone' | 'rrn';

// 숫자 사이에 하이픈·점·공백이 0~1개. 앞뒤가 숫자면 다른 숫자의 일부로 본다.
const SEP = '[-.\\s]?';
const PATTERNS: [SensitiveKind, RegExp][] = [
  // 휴대전화 010·011·016·017·018·019 + 3~4 + 4
  ['phone', new RegExp(`(?<!\\d)01[016789]${SEP}\\d{3,4}${SEP}\\d{4}(?!\\d)`)],
  // 지역번호 02 + 3~4 + 4, 0xx(031~064 등) + 3~4 + 4
  ['phone', new RegExp(`(?<!\\d)0(?:2|[3-6][1-5])${SEP}\\d{3,4}${SEP}\\d{4}(?!\\d)`)],
  // 대표번호 1588·1577 등 + 4 (구분자 필요)
  ['phone', /(?<!\d)1[5-9]\d{2}[-.\s]\d{4}(?!\d)/],
  // 주민등록번호 앞 6자리(생년월일) + 하이픈 + 뒤 첫 자리 1~8 (뒷자리 일부만 적어도)
  ['rrn', /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\s?-\s?[1-8]\d{0,6}(?!\d)/],
  // 하이픈 없이 13자리
  ['rrn', /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[1-8]\d{6}(?!\d)/],
];

/** 본문에서 찾은 민감 형태 종류(중복 없이) */
export function findSensitive(text: string): SensitiveKind[] {
  const found = new Set<SensitiveKind>();
  for (const [kind, re] of PATTERNS) if (re.test(text)) found.add(kind);
  return [...found];
}
