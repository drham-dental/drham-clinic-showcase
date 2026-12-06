# 포털 DB 구조 참고본 (읽기 전용 사본)

연차관리 포털 저장소 `portal`의 `feature/dashboard` 브랜치(커밋 84f824d, 2026-10-24 갱신; 0021·0022·0023은 아래 커밋)의 마이그레이션 전체를 복사한 **참고용 사본**입니다.

- **이 저장소는 DB 마이그레이션을 직접 돌리지 않습니다.** messenger 스키마의 표·역할·RLS·백업 범위는 모두 포털의 `db/migrations`가 만듭니다 (2026-10-24 연차관리 봇과 합의).
- 메신저에 새 표나 칸이 필요하면 스펙을 연차관리 봇에 보내고, 포털 마이그레이션으로 받습니다.
- **0015_queue_align**(579f7d2): `messenger.queue_entry` 정리 — 상태 waiting/in_treatment/done, department·sort_order·reception_no·masked_name, 번호 모드(기본 꺼짐), 빈 masked_name은 번호 또는 `○○○`, DB `mask_name` 삭제(가림 `김○수`는 메신저 서버가 함), 23:59 전체 삭제는 포털 systemd 타이머.
- **0016_system_notice**(c874177, 84f824d): `messenger.system_notice`(M5b). 보관기간 삭제는 메신저 담당(포털 ADR 006 §6), backup_reader 읽기 가능, NAS 백업 포함.
- 로컬 개발·테스트에서는 이 사본 전체(0001~0016)를 그대로 적용한 **개발용 DB**를 씁니다. 운영 DB에는 적용하지 않습니다.

## 0017·0018 (포털 feature/dashboard 8750a5a, CI 통과)
- 0017_session_introspect: 포털 세션 확인(introspect) 관련. 메신저는 HTTP로만 씀.
- 0018_messenger_role_tidy: `r_display`는 `messenger_app`에 **WITH INHERIT FALSE, SET TRUE**(PG18). 부여는 포털 `db/src/bootstrap.ts`(역할 멤버십은 클러스터 단위), 0018은 확인만 하고 틀리면 중단.
  - TV 경로는 반드시 `BEGIN; SET LOCAL ROLE r_display; SELECT … FROM messenger.v_queue_display; COMMIT;` — SET ROLE 없이는 거부.
  - 회수: `core.messenger_session()`·`core.is_portal_admin()` EXECUTE, `core.v_staff_directory` SELECT, `core` 스키마 USAGE. 메신저 서버는 core를 읽지 않음.
  - 메신저 개발 DB(`db/dev/00_roles.sql`)도 같은 옵션으로 맞추고 임시 GRANT 제거.

## 0019·0020 (포털 feature/dashboard 34271f4, CI 통과)
- 0019 idle_logout_setting: `auto_logout_seconds` 기본 {owner:0, desk:0, station:60, kiosk:60}. 0이면 `idle_expires_at=null`. 개인 세션 `expires_at` 최대 12h. 원장만 변경.
- 0020 place_directory: `core.location_key`(소문자+공백 제거), 부분 고유 인덱스 `device_place_location_unique`(station·desk·owner, revoked_at IS NULL). 뷰 `messenger.v_place_directory(device_id uuid, location text, purpose text)` — messenger_app SELECT만, kiosk·display 제외. 키는 device_id, location은 표시용.
- introspect 판정: 유효 사람 세션 → `kind:'person'`(station이면 idle +60초), 세션 없음 + station·display → `kind:'device'`(만료 칸 없음), 그 외 `active:false`. 전체 규격 ADR 006 §7.1·§9.1·§9.2(docs/portal-reference 사본).

## 0021 (포털 feature/dashboard 7f00a9b·16d3b97, 포털 main에는 아직 없음)
- 0021_messenger_m2_chat: 메신저 M2 채팅. 전체 규격 ADR 006 §10(docs/portal-reference 사본).
- 표(messenger 스키마, RLS + `<표>_messenger` 정책, PUBLIC 회수):
  - `channel`(SELECT만): key·name·post_policy(all|owner_desk)·sort_order·archived_at.
  - `channel_device`(SELECT·INSERT·DELETE, UPDATE `notify_level` 0~3): `device_id` → `core.device(id) ON DELETE CASCADE`.
  - `conversation`(SELECT·INSERT, UPDATE `last_message_at`): kind channel|place|direct, 당사자 정렬 쌍 `a_kind/a_id < b_kind/b_id`, 고유 `conversation_pair`.
  - `message`(SELECT·DELETE, INSERT는 `purge_after` 뺀 칸, UPDATE `body`·`deleted_at`): 텍스트 500자, `client_id` 한 건(`message_client_once`), `purge_after` 기본 90일·`CHECK (purge_after > created_at)`. 트리거 `message_soft_delete_only` — 지우기(본문 NULL + `deleted_at`) 한 방향만, 고치기·되살리기 거부.
  - `conversation_read`(SELECT·INSERT, UPDATE `last_read_at`만): reader_kind place|person + reader_id. upsert(`DO UPDATE SET last_read_at`) 가능.
- 뷰 `messenger.v_person_directory(person_id, name, job_title)`: 재직 중(status active + 마지막 근무일 안 지남) + 쓰는 계정 있는 직원, 직원 없는 원장 계정은 이름·직종 '원장'. messenger_app SELECT만.
- 시드: 기본 채널 4개(공지 `notice`(owner_desk)·데스크 `desk`·진료실 `clinic`·기공실 `lab`)와 각 채널 대화방. `ops.backup_scope`에 `messenger.message` 기록 행.
- `messenger.todo`(M7)는 없음 — M7에서 다시 요청.

## 0022 (포털 feature/dashboard ca38d0b, 포털 main에는 아직 없음)
- 0022_messenger_retention_display: 원장님 10/25 결정(메시지 보관 설정·이름 표시, 포털 Q27·Q28). 전체 규격 ADR 006 §10.1(docs/portal-reference 사본).
- **보관 설정**: `core.setting` `messenger_message_retention_days` = `90`(기본) | `null`(영구 보관). 원장만, 포털 설정 화면, 바꾸면 접속기록. DB 검사는 1~3650 정수 또는 null.
- `messenger.message.purge_after`: **NULL 가능**(= 지우지 않음), 기본값 `messenger.message_purge_after_default()` — 넣는 순간 설정을 읽어 `now()+N일` 또는 NULL(설정 없거나 형식 틀리면 90일). 이미 있는 메시지는 그대로(새 메시지부터). messenger_app은 여전히 `purge_after` 칸 INSERT·UPDATE 권한 없음. CHECK `purge_after IS NULL OR purge_after > created_at`, 색인 `message_purge`는 `WHERE purge_after IS NOT NULL` 부분 색인.
- **지우기(M11)는 `DELETE FROM messenger.message WHERE purge_after <= now()`만** — NULL은 비교에서 저절로 빠짐.
- **사람 목록 뷰** `messenger.v_person_directory(person_id, name, display_prefix, display_name, job_title)`(DROP + CREATE, `display_name` 순 정렬):
  - `display_name` = 화면에 그대로 쓰는 최종 문자열(표시 이름 → 그것, 아니면 `접두어 + ' ' + name`, 접두어 없으면 `name`).
  - `display_prefix` = `팀장`·`데스크` 등(라벨, 라벨 없고 데스크 계정 있으면 자동 `데스크`), 없으면 NULL.
  - `job_title` = 설정 `messenger_directory_show_job_title`(기본 false)이 켜졌을 때만, 아니면 NULL.
  - 직원 없는 원장 계정: `name`·`display_name` = 라벨 표시 이름 또는 `대표원장`(0021의 '원장' 대체), `display_prefix`·`job_title` NULL.
- 새 표 `core.person_label`(직원 또는 직원 없는 원장 계정별 접두어·표시 이름, 원장만 고침, 삭제 없음, 감사). 메신저는 읽지 못함.
- 가짜 데이터: 두 번째 원장 '오솔'(치과의사, 표시 이름 `보존과 원장`), 강노을 `팀장` 라벨 → 재직 가짜 직원 9명.

## 0023 (포털 feat/messenger-notice-first f678bd3·0421a88, CI 40513406750 통과, 포털 main에는 아직 없음)
- 0023_messenger_m3_notice: 메신저 M3 공지(요청 `db/dev/m3-portal-request.md`, 초안 `m3_notice_draft.sql`은 지움). 처음 사본은 0024(feat/messenger-notice 21e8072·e11e5b6)였으나, **원장님 2026-10-27 22:30 결정(공지를 서버 잠금보다 먼저 따로 냄)**으로 포털이 번호를 바꿈: **0023 = 공지(먼저 출시), 0024 = 덴트웹 서버 잠금(보류, 사본에 없음)**. 예전 '운영에는 서버 잠금 0023이 먼저' 조건은 없어짐 — 공지 마이그레이션이 먼저 나감.
- 0024 사본과 비교: 표·트리거·RLS·권한은 같음(번호·설명만 다름). 바뀐 것은 **백업 범위**뿐(아래).
- 표 `messenger.notice`(RLS, 정책은 명령별 `notice_messenger_select`·`_insert`·`_update`·`_purge`, PUBLIC 회수):
  - messenger_app: SELECT, INSERT(`id`,`title`,`body`,`pinned`,`author_*`,`sensitive_confirmed`,`client_id`,`replaces_id`만), UPDATE(`pinned`,`archived_at`,`archived_by_account_id`만), DELETE는 **RLS로 `purge_after <= now()`인 행만** — 게시 중·보관 중 공지는 오류 없이 0행.
  - CHECK `notice_not_self`(`replaces_id <> id`), 내림 ⇔ `archived_by_account_id`, 내린 공지는 고정 아님, 내림 ⇔ `purge_after`, `archived_at >= created_at`. 부분 고유 `notice_client`, 색인 `notice_live`·`notice_archived`·`notice_purge`·`notice_replaces`(replaces_id NOT NULL).
  - `replaces_id` → `notice(id) ON DELETE SET NULL`. 작성자 칸(`author_*`)·`archived_by_account_id`는 외래키 없음(기록용, message.sender_*와 같음).
  - 트리거 `notice_guard`(BEFORE UPDATE, 23514): `id`·제목·내용·작성자·`client_id`·`replaces_id`·`created_at` 고치기 거부 — 예외는 옛 공지가 지워져 `replaces_id`가 NULL이 되는 것(ON DELETE SET NULL)뿐. 내린 공지는 아무것도 못 바꿈. **내릴 때 `archived_at := now()`(DB 시각, 메신저가 보낸 값은 무시)**, `pinned := false`, `purge_after := archived_at + 1년`. 게시 중 `purge_after`는 거부.
- 표 `messenger.notice_ack`(PK `notice_id, device_id`, `notice_id` CASCADE, `device_id` → `core.device` CASCADE): messenger_app SELECT, **INSERT(`notice_id`, `device_id`)만** — `acked_at`은 늘 DB 기본값 now().
- 백업: `ops.backup_scope`에 `messenger.notice`·`messenger.notice_ack` **구조만**(structure_only=true, 제약 `notice_structure_only`로 고정) — NAS 백업에 행이 들어가지 않음(게시 중 공지 포함; 게시 중 공지는 원장님께 다시 여쭙는 중). **복원하면 공지·공지 확인은 비어 있음 — 복원은 공지·확인이 돌아온다고 가정하지 않음.** 보관 기한 `purge_after`(내린 뒤 1년, 트리거)와 메신저 M11 지우기는 그대로. 내린 공지 내용은 메신저가 비식별해 업무 매뉴얼로 옮김(M10).

## 0031 (포털 PR #14 `feat/messenger-m4-tables` 3f022c1, 아직 원장 승인 전 초안)
- 메신저 M4: round_item·todo_task·todo_word_day·todo_word_hidden·todo_phrase_day·todo_setting·**reception_item**(접수 대기), 함수 `clinic_today()`·`is_chair_name()`·`todo_setting_valid()`.
- messenger_app: 표 여섯 개 SELECT·INSERT·UPDATE·DELETE(RLS), todo_phrase_day는 SELECT·INSERT·DELETE, 함수 셋 EXECUTE. 시퀀스 없음(id는 uuidv7()).
- reception_item 이름·메모 규칙은 BEFORE 트리거(오류 글에 환자 이름 없음). 지난 날짜는 포털 00:05 회차가 지움(메신저도 같은 날 바뀔 때 지움).
