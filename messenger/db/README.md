# db/ — 개발·테스트용 DB 준비와 가짜 데이터

**운영 DB에는 쓰지 않습니다.** 운영 `messenger` 스키마(표·역할·RLS·백업 범위)는 포털 저장소 `portal`의 `db/migrations`가 만듭니다(2026-10-24 연차관리 봇과 합의). 메신저에 새 표·칸이 필요하면 스펙을 연차관리 봇에 보내고, 포털 마이그레이션으로 받은 뒤 사본을 `docs/portal-schema/`에 갱신합니다.

## 명령

| 명령 (저장소 루트에서) | 하는 일 |
|---|---|
| `npm run db:dev:up` | PostgreSQL 18 개발 컨테이너 켜기 (`127.0.0.1:5433`, 이 PC 안에서만) |
| `npm run db:dev:reset` | `.env`의 `DB_NAME` DB를 **지우고 새로 만든 뒤** 아래 순서로 적용 |
| `npm run seed:fake` | 가짜 직원 9명 + 포털 계정 12개(가짜 해시, 원장 계정은 직원 기록 없음) + 기기 15대(PC 14 + 대기실 TV 1, 상담실 포함) + 채널 구성원(0021 `channel_device` — 실제 기기 id만, `core.device` 외래키) + 이름표(0022 `core.person_label` — `팀장`·`보존과 원장`) + 가짜 공지 1건(0023 `notice` — 대표원장, 고정, 원장실 확인). 이미 있으면 아무것도 안 함 |
| `npm run dev:session -- <장면>` | 가짜 '포털 로그인 상태'(기기 토큰 + 세션 토큰, TV·`chair3-nobody`는 기기 토큰만)를 가짜 포털에 등록(`.dev/fake-portal-sessions.json`) → 브라우저에 넣을 주소 출력. `clear`는 모두 지우기 |
| `npm run dev:fake-portal` | 개발용 가짜 포털 세션 확인 API(ADR 006 §7.1 확정 규격, `POST /internal/session/introspect`, 127.0.0.1:8081). `npm run dev`가 같이 켬 |
| `npm run test:db` | 시험용 DB(`messenger_test`·`messenger_chat_test`·`messenger_notice_test`)를 새로 만들어 권한·시드·세션·대화·공지 통합 테스트(파일은 하나씩 차례로) |

## 적용 순서 (`scripts/reset-dev-db.ts`)

1. `dev/00_roles.sql` — 포털 마이그레이션이 전제로 하는 DB 역할(`messenger_app`, `r_display` 등). 운영에서는 포털 설치 스크립트가 만들므로 마이그레이션 사본에는 없습니다. `messenger_app` 비밀번호는 `.env`의 `DB_PASSWORD`. 대기실 TV용 `GRANT r_display TO messenger_app WITH INHERIT FALSE, SET TRUE`도 여기서 줍니다(포털 0018·bootstrap.ts와 같은 옵션 — 역할 멤버십은 클러스터 단위라 마이그레이션이 아니라 이 파일에서). core 권한 회수는 0018 사본이 그대로 적용합니다.
2. `docs/portal-schema/0001_*.sql` ~ `0023_*.sql` — **포털 사본 전체를 번호 순서대로, 고치지 않고 그대로.** 사본이 새로 오면 파일만 바꾸면 자동으로 순서대로 적용됩니다. 포털처럼 **`migrator` 역할로**(`SET LOCAL ROLE migrator`, 슈퍼유저 아님) 돌려서 표·뷰·함수의 주인이 운영과 같습니다(0022가 `OWNER TO migrator`를 직접 씀).

M2 채널·메시지 표(`channel`·`channel_device`·`conversation`·`message`·`conversation_read`, 뷰 `v_person_directory`)는 포털 **0021**이 만들고, **0022**가 보관 설정(`purge_after` NULL = 영구 보관, 기본값 함수)과 사람 목록 칸(`display_prefix`·`display_name`, 직종은 설정을 켰을 때만)을 더했습니다. 사본이 2번에서 그대로 적용됩니다. 요청 기록은 `dev/m2-portal-request.md`에 있습니다. 할 일 표(`todo`)는 0021/0022에 없고, M7에서 다시 요청합니다.

M3 공지 표(`notice`·`notice_ack`)는 포털 **0023**이 만듭니다(요청 기록 `dev/m3-portal-request.md`; 처음엔 0024였으나 공지를 먼저 내보내려고 포털이 번호를 당김 — 포털 0024는 덴트웹 서버 잠금, 보류 중이라 사본에 없음).

M4 할 일 표(`round_item`(+`doctor_staff_id`)·`todo_task`(+`from_device_id`)·`todo_word_day`·`todo_word_hidden`·`todo_phrase_day`·`todo_setting`(chairs·device_kinds·lab_device_ids·rounds.second_doctor_staff_id·rounds.chair_default_doctor), 함수 `clinic_today()`·`is_chair_name()`)는 포털 **0031 초안**(portal PR #14 head `50828c5`, 병합 전)의 사본입니다. 서버는 `TODO_STORE=db` 일 때 `PgTodoStore`로 이 표를 씁니다(기본 `memory`). 시험은 `test/todo.test.ts`(`messenger_todo_test`). `todo_phrase_day`는 `messenger_app`에 SELECT·INSERT·DELETE 만 — ×로 숨긴 낱말이 든 줄은 메신저가 지웁니다. 설정의 staff id 는 DB 가 모양만 보므로 없는·퇴사 직원 id 는 메신저가 무시합니다.

**NAS 백업(포털 0023)**: `messenger.notice`·`messenger.notice_ack`는 NAS 백업에 **구조만**(데이터 제외, 게시 중 공지도 행 없음 — 게시 중 공지는 원장님께 다시 여쭙는 중). **복원하면 공지·공지 확인은 비어 있습니다 — 복원 절차·시험은 공지·확인이 돌아온다고 가정하지 않습니다.** 공지 보관 기한 `purge_after`(내린 뒤 1년, 트리거)와 M11 지우기는 그대로입니다.

M0 때 있던 개발 전용 보충(`0002x_portal_gaps.sql`)·대기 순번 초안(`0014_queue_draft.sql`)과 M2 초안(`m2_chat_draft.sql`)·M3 초안(`m3_notice_draft.sql`)은 사본으로 대체되어 지웠습니다. 지금 개발 DB의 `messenger` 스키마는 포털 사본 그대로입니다.

## 안전장치

`db:dev:reset`·`seed:fake`는 아래 중 하나라도 맞지 않으면 실행하지 않습니다.

- `DB_NAME`이 `_dev` 또는 `_test`로 끝남
- `DB_HOST`가 `localhost`·`127.0.0.1`·`::1`·`db`(이 PC의 개발 컨테이너)
- `NODE_ENV`가 `production`이 아님
- (시드) `core.setting`의 `data_kind`가 `production`이 아님 — 넣고 나면 `fake`로 표시

## 가짜 데이터 (`scripts/fake-data.ts`)

- 직원: `원장 B (가짜)`(보존과 원장 — 표시 이름 `보존과 원장`), `직원 A·B`(데스크 계정 → 화면에는 `데스크 직원 A·B`), `진료 스탭 A`(`팀장` 접두어)·`B`·`C`, `기공사 A`, `아르바이트 A`, `퇴사 직원 A`(퇴사 확인용). 연락처·생년월일 등은 넣지 않습니다.
- 원장 계정(포털 admin, 하나뿐)은 **직원 기록에 연결하지 않습니다** → 사람 목록·보낸 사람 표시가 `대표원장`(그 경로를 시험하려고).
- 기기: 데스크 PC(`desk`), 원장실 PC(`owner`), 진료실 1~3·체어 1~7·기공실 PC(`station`, 위치 포함), 대기실 TV(`display`).
- 포털 계정: 원장 1(첫 설치 완료로 표시, 직원 기록 없음), 데스크 2, 직원 9. 비밀번호·PIN 해시 칸에는 `dev-fake-hash-…` 문자열만 넣어 **어떤 비밀번호·PIN으로도 로그인할 수 없습니다.**
- 기기 증명 토큰은 아무도 모르는 임의 값의 해시만 넣습니다. 기기 등록 흐름은 포털 담당입니다.
- 가짜 세션(`dev:session`)은 DB에 쓰지 않습니다. 개발 DB에서 기기·계정 id·이름과 포털 무조작 시간만 읽어 가짜 포털 파일(`sessions`·`devices`)에 적고, 가짜 포털(`scripts/fake-portal.ts`)은 그 파일만 보고 답합니다(DB·키 없음). 퇴사·잠금은 만들 때 `ended`로 표시해 `{active:false}`로 답합니다. `touch:true`로 늘린 마지막 사용 시각은 가짜 포털 메모리에만 둡니다(다시 켜면 처음부터).
