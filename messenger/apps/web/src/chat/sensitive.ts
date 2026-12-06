// 보내기 전 경고: 전화번호·주민등록번호 형태. 서버(apps/server/src/chat/sensitive.ts)와 같은 규칙 — 서버가 최종 판단(422).
export type SensitiveKind = 'phone' | 'rrn';

const SEP = '[-.\\s]?';
const PATTERNS: [SensitiveKind, RegExp][] = [
  ['phone', new RegExp(`(?<!\\d)01[016789]${SEP}\\d{3,4}${SEP}\\d{4}(?!\\d)`)],
  ['phone', new RegExp(`(?<!\\d)0(?:2|[3-6][1-5])${SEP}\\d{3,4}${SEP}\\d{4}(?!\\d)`)],
  ['phone', /(?<!\d)1[5-9]\d{2}[-.\s]\d{4}(?!\d)/],
  ['rrn', /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\s?-\s?[1-8]\d{0,6}(?!\d)/],
  ['rrn', /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[1-8]\d{6}(?!\d)/],
];

export function findSensitive(text: string): SensitiveKind[] {
  const found = new Set<SensitiveKind>();
  for (const [kind, re] of PATTERNS) if (re.test(text)) found.add(kind);
  return [...found];
}

export const SENSITIVE_LABEL: Record<SensitiveKind, string> = { phone: '전화번호', rrn: '주민등록번호' };
