# ADR 001 — 기술 스택

- 상태: 채택 (2026-10-19, 원장님 위임 결정 메모 — ToDo.md 맨 위)
- 근거 문서: ToDo.md「추천 스택 (확정안)」, 「가이드와 다른 점」 D1~D15, Concept.md §10.3·부록 B

## 결정

| 층 | 선택 | 이유 (쉬운 말) |
|---|---|---|
| 화면 | React + TypeScript + Vite, React Router, TanStack Query | 브라우저만 있으면 병원 기기 어디서나 열림. 빌드하면 정적 파일이라 서버 부담이 적음. 글꼴(Pretendard)·아이콘은 **프로그램 안에 넣음**(인터넷 없는 내부망) |
| 서버 | Node.js 26 LTS + TypeScript + Fastify, Zod, Kysely, pino | 화면과 같은 언어(TypeScript)라 계산 규칙·입력 검사를 함께 씀 |
| 계산 엔진 | `packages/engine` 순수 함수 모듈 | 연차 계산을 화면·DB와 떼어 놓아 **테스트만으로** 정확성을 확인 (이번 단계) |
| 날짜 | Temporal `PlainDate`(폴리필 `temporal-polyfill`) | 날짜와 시각을 섞지 않아 자정 경계 오류가 생기지 않음 (Concept B2-5) |
| 인증 | argon2id, TOTP(OTP 앱), 서버 저장 세션 | OTP 앱은 인터넷 없이 동작 |
| DB | **PostgreSQL 18** | 민감 칼럼을 DB가 직접 막는 행 수준 보안(RLS), 구조 변경을 통째로 되돌릴 수 있음 (ToDo D1, 결정 0.1) |
| 테스트 | Vitest + fast-check(성질 테스트), Playwright(E2E), shellcheck | 계산 규칙은 수천 가지 무작위 입력으로도 검사 |
| 서버 OS·배포 | Ubuntu Server 26.04 LTS + Docker Compose(Ubuntu 저장소 docker.io), Caddy 내부 인증서 | Concept 결정 A·C, ToDo D2~D7 |
| 백업·정전·암호화 | pg_dump → age → **원내 NAS 공유 폴더만**(클라우드 백업 제거 2026-10-21, ADR 005), 정전은 BIOS 자동 켜짐 + DB 기동 점검(UPS 없음, ADR 005), LUKS+TPM | Concept 결정 B, ToDo D8~D13 |

## 이번 단계(ToDo 1·2장)에서 정한 세부 사항

1. **별도 빌드 없이 TypeScript 실행.** Node 26은 TypeScript 파일의 타입 표시만 지우고 바로 실행한다. 그래서 서버 이미지에 빌드 단계가 없고, 코드는 이 방식이 허용하는 문법만 쓴다(`erasableSyntaxOnly`). 타입 검사는 `tsc`가 따로 한다.
2. **TypeScript 6.0을 쓴다(7.0 아님).** 린트 도구(typescript-eslint 8.71)가 아직 6.0까지만 지원한다. 지원되면 올린다.
3. **패키지 관리자 pnpm 10.28**, 작업 공간(workspace)으로 `apps/*`, `packages/*`를 묶는다. 버전은 `package.json`의 `packageManager`에 고정.
4. **Node 26은 아직 'Current' 단계**(2026-10-14 기준, LTS 전환은 10월 말 예정)다. 스택표대로 26을 쓰고, LTS가 되면 그대로 이어 쓴다.
5. **엔진의 법령 해석이 불분명한 곳**은 추측해 확정하지 않는다. 근로자에게 불리하지 않은 잠정값으로 계산하되 결과에 '원장 확인 필요'와 질문 번호를 붙이고, 질문은 `docs/questions.md`에 모은다. 잠정값은 `packages/engine/src/policy.ts` 한 곳에 있다.
6. **연차는 정수 '분'으로** 계산·저장한다(Concept B2-6). 화면의 '일'은 그 직원의 1일 소정근로시간으로 나눠 보여 준다.

## 결과

- 장점: 화면·서버·엔진이 한 언어, 엔진은 DB 없이 테스트 가능, 서버 이미지가 단순.
- 감수: Node 26 타입 지우기 방식 때문에 TypeScript의 `enum` 같은 일부 문법을 쓰지 않는다(쓰면 타입 검사가 막음).
