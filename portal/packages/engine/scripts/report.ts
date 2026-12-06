// 결과표 자동 생성 (ToDo 2.13): docs/test-report.md에 T1~T17 기대값/실제값 표를 쓴다.
// 실행: 저장소 맨 위 폴더에서 `pnpm report`
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Temporal } from 'temporal-polyfill';
import { CONCEPT_CASES, type CaseResult } from '../test/concept-cases.ts';
import { QUESTIONS } from '../src/policy.ts';

const OUT = fileURLToPath(new URL('../../../docs/test-report.md', import.meta.url));

function commit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return '(알 수 없음)';
  }
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

const rows = CONCEPT_CASES.map((c) => {
  let r: CaseResult;
  let pass: boolean;
  try {
    r = c.evaluate();
    pass = JSON.stringify(r.actualValue) === JSON.stringify(r.expectedValue);
  } catch (error) {
    r = { actual: `오류: ${(error as Error).message}`, expectedValue: null, actualValue: undefined };
    pass = false;
  }
  return { c, r, pass };
});

const now = Temporal.Now.zonedDateTimeISO('Asia/Seoul');
const tRows = rows.filter((x) => x.c.group === 'T');
const sRows = rows.filter((x) => x.c.group === 'S');
const passCount = (xs: typeof rows) => xs.filter((x) => x.pass).length;

const table = (xs: typeof rows) =>
  [
    '| 번호 | 상황 | 기대 결과 (Concept §11) | 엔진 실제 결과 | 판정 |',
    '|---|---|---|---|:-:|',
    ...xs.map(({ c, r, pass }) => `| **${c.id}** | ${cell(c.title)} | ${cell(c.expected)} | ${cell(r.actual)} | ${pass ? '✅ 통과' : '❌ 실패'} |`),
  ].join('\n');

const notes = rows
  .filter(({ r }) => r.notes && r.notes.length > 0)
  .map(({ c, r }) => `- **${c.id}**: ${r.notes!.join(' / ')}`)
  .join('\n');

const md = `# 계산 엔진 결과표 (T1~T17)

> 이 파일은 \`pnpm report\`가 자동으로 만듭니다. 손으로 고치지 마세요.
> 기대 결과는 Concept.md §11.1 문구 그대로이고, 실제 결과는 계산 엔진(\`packages/engine\`)이 가짜 직원으로 계산한 값입니다.

- 만든 시각: ${now.toPlainDate()} ${now.toPlainTime().toString({ smallestUnit: 'minute' })} (서울)
- 코드 버전(커밋): \`${commit()}\`
- 결과: **T1~T17 ${passCount(tRows)}/${tRows.length} 통과**, S(계산 부분) ${passCount(sRows)}/${sRows.length} 통과

## 1. 연차 계산 (Concept §11.1)

통상 근로자는 주 40시간·1일 8시간, 가짜 직원의 입사일은 2025/3/2(일)입니다. 알바는 월·수·금 6시간(주 18시간)입니다.

> **알바 연차는 1차 버전에서 꺼져 있습니다**(설정 \`parttime_leave_enabled=false\`, ToDo 맨 위 결정 2026-10-19). 알바는 출퇴근·주간 근무시간 집계만 하고 연차는 화면·알림에 나오지 않습니다. 비례 연차 로직은 엔진에 그대로 있으므로, 아래 T12·T13·T14·T17은 **설정을 켠 상태로** 계산이 맞는지 계속 검사합니다.

${table(tRows)}

## 2. 신청·근태 중 엔진이 계산하는 부분 (Concept §11.2)

화면·서버가 필요한 부분(기록 저장, 화면 표시)은 ToDo 4·5장에서 다시 확인합니다.

${table(sRows)}

## 3. 원장님 확인이 필요한 표시

${notes || '- 없음'}

법령 해석이 정해지지 않은 곳은 엔진이 추측으로 확정하지 않고 **'원장 확인 필요'**를 붙입니다. 질문 목록은 \`docs/questions.md\`에 있습니다.

| 번호 | 질문 |
|---|---|
${Object.entries(QUESTIONS)
  .map(([q, t]) => `| ${q} | ${t} |`)
  .join('\n')}

## 4. 원장님 확인 서명 (ToDo 2.13)

위 표를 Concept.md §11.1과 대조했고, 기대 결과와 일치함을 확인합니다. **여기서 틀리면 다음 단계로 가지 않습니다.**

- 확인일: ____________
- 확인자: 원장 ____________ (서명)
`;

writeFileSync(OUT, md);
console.log(`결과표를 썼습니다: docs/test-report.md — T1~T17 ${passCount(tRows)}/${tRows.length} 통과, S ${passCount(sRows)}/${sRows.length} 통과`);
if (rows.some((x) => !x.pass)) process.exitCode = 1;
