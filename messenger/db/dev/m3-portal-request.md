# M3 공지 — 포털에 요청할 표·권한 (요청서)

> **상태: 요청 전 초안**(2026-10-26). 개발·시험 DB에만 `db/dev/m3_notice_draft.sql`을 포털 사본 다음에 `migrator` 역할로 적용합니다(`db/scripts/reset-dev-db.ts`).
> 포털이 같은 이름·칸·제약·권한으로 마이그레이션을 만들면 사본을 `docs/portal-schema/`에 받고, 초안 파일과 `reset-dev-db.ts`의 `dev('m3_notice_draft.sql')` 줄을 지웁니다.
> **운영에 올리기 전에 꼭 포털 마이그레이션이 먼저 있어야 합니다** — 메신저 서버의 공지 API(`/messenger/api/notices…`)는 이 표를 씁니다.

모든 표는 `messenger` 스키마, 0021/0022와 같은 꼴입니다: 주인 `migrator`, RLS `messenger_app` 정책(USING true), PUBLIC 회수, 칸 단위 권한.

## 근거

- Concept 4.3: 공지 확인은 **기기 단위**(장소 모드·개인 모두), 공지 작성은 **원장·데스크 근무자**만. 13장 표 "공지 확인 | 공지, 기기, 시각". 개인별 확인은 '이후'(14.2).
- Concept 8.2: 공지 보관은 **게시 해제 후 1년**, 완전 삭제.
- Design S6(프로토타입 v2): 고정 공지, "n대 중 n대 확인", 기기별 확인 표, 공지 작성(원장·데스크만), 상단 고정.
- **원장님 2026-10-26 답**: 공지는 **고치지 않고 새로 올린 뒤 옛 공지를 내립니다.** `# 공지` 채널(0021)은 채팅용으로 그대로 둡니다. 대기실 TV 공지 한 줄은 M9(대기실 TV, S11)에서(이 요청에 없음).

## 표

| 표 | 칸 | 제약·색인 | messenger_app 권한 |
|---|---|---|---|
| `messenger.notice` | `id uuid PK default uuidv7()`, `title text`(다듬은 값 1~40자), `body text`(1~1000자), `pinned boolean default false`, `author_device_id uuid`, `author_person_id uuid`(staff_id, 직원 없는 원장은 account_id), `author_account_id uuid`, `author_label text`(1~40자, 올릴 때의 0022 `display_name`), `sensitive_confirmed boolean default false`, `client_id uuid`, `replaces_id uuid FK→notice ON DELETE SET NULL`, `created_at`, `archived_at`, `archived_by_account_id uuid`, `purge_after timestamptz` | CHECK: `archived_at >= created_at`, 내림 ⇔ `archived_by_account_id`, 내린 공지는 고정 아님, 내림 ⇔ `purge_after`. 부분 고유(`client_id`), 색인(게시 중 `pinned DESC, created_at DESC`), (내린 `archived_at DESC`), (`purge_after` NOT NULL) | SELECT·DELETE(보관 파기, M11), INSERT(`id`,`title`,`body`,`pinned`,`author_*`,`sensitive_confirmed`,`client_id`,`replaces_id`만), UPDATE(`pinned`,`archived_at`,`archived_by_account_id`만) |
| `messenger.notice_ack` | `notice_id uuid FK→notice ON DELETE CASCADE`, `device_id uuid FK→core.device ON DELETE CASCADE`, `acked_at timestamptz default now()` | PK(`notice_id`,`device_id`), 색인(`device_id`) | SELECT·INSERT |

- **트리거 `messenger.notice_guard`**(BEFORE UPDATE, check_violation): 제목·내용·작성자·`client_id`·`replaces_id`·`created_at` 고치기 거부, 내린 공지는 아무것도 못 바꿈(되살리기·다시 고정 거부), 내릴 때 `pinned := false`, `purge_after := archived_at + 1년`, 게시 중에 `purge_after`를 넣으면 거부. 메신저는 DB 거절(23514)을 409로 바꿉니다.
- `purge_after`는 메신저가 넣거나 고치지 못합니다(칸 권한 없음 — 0021 `message`와 같은 방식). 지우기(M11)는 `DELETE … WHERE purge_after <= now()`만(게시 중 NULL은 빠짐). 확인 기록은 CASCADE로 같이 지워집니다.
- `notice_ack.device_id`는 0021 `channel_device`처럼 `core.device` 외래키(검사는 주인 migrator 권한, messenger_app에 core 권한 불필요).
- 백업: `ops.backup_scope`에 `('table','messenger.notice', nas=true, structure_only=false)` — 업무 지시 이력이라 NAS 백업 포함. → **바뀜(원장님 2026-10-27, 포털 0023): `notice`·`notice_ack` 모두 구조만(데이터 제외).**

## 메신저 쪽에서 이미 맞춘 것

- 확인 대상 기기 수("n대 중 n대"의 n대)는 `messenger.v_place_directory`(자리 목록, 대기실 TV 제외 — 지금 14대)에서 셉니다. 자리 목록에서 빠진 기기의 확인은 세지 않습니다.
- 누가 올리고 내릴 수 있는지는 서버가 정합니다(`apps/server/src/notice/store.ts`, 원장·데스크 개인 로그인). 실DB 시험은 `db/test/notice.test.ts`(초안 규칙 시험 포함).

---

> **반영됨(2026-10-27): 포털 마이그레이션 0023**(`docs/portal-schema/0023_messenger_m3_notice.sql`, 포털 feat/messenger-notice-first f678bd3·0421a88 — 처음 0024(21e8072·e11e5b6)에서 번호를 당김). 초안 `m3_notice_draft.sql`과 `reset-dev-db.ts`의 초안 줄은 지웠고, 개발·시험 DB는 0023 사본을 그대로 씁니다. 표·칸 이름은 요청과 같습니다.
>
> 포털이 요청과 다르게 한 것:
> - 내릴 때 `archived_at`은 트리거가 DB 시각(now())으로 정합니다(메신저가 보낸 값은 무시). `purge_after = archived_at + 1년`, 고정은 풀림.
> - messenger_app DELETE는 RLS로 `purge_after <= now()`인 행만 — 게시 중·보관 중 공지를 지우려 하면 오류 없이 0행.
> - `notice_ack` INSERT는 `notice_id`, `device_id` 칸만 — `acked_at`은 늘 DB 시각.
> - CHECK `replaces_id <> id`, 트리거가 `id` 바꾸기도 거부. 옛 공지가 지워져 `replaces_id`가 NULL이 되는 것(ON DELETE SET NULL)만 트리거를 통과.
> - 색인 `notice_replaces` 추가. 작성자 칸·`archived_by_account_id`는 외래키 없음(일부러).
