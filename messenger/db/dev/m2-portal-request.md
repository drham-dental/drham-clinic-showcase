# M2 채널·메시지 — 포털에 요청한 표·칸·권한 (기록)

> **반영됨: 포털 마이그레이션 0021**(`docs/portal-schema/0021_messenger_m2_chat.sql`, ADR 006 §10). 이름은 요청과 모두 같습니다. 개발 DB 초안(`m2_chat_draft.sql`)은 지웠고, 개발·시험 DB는 0021 사본을 그대로 씁니다.
>
> 포털이 요청과 다르게 한 것(포털 규칙·보안 쪽):
> - `channel_device.device_id`에 `core.device(id) ON DELETE CASCADE` 외래키를 걸었습니다. 그래서 실제 기기 id만 넣을 수 있습니다.
> - `message` INSERT 권한이 칸 단위라 `purge_after`는 넣을 수 없고, 늘 기본값(90일)이 들어갑니다.
> - `message` UPDATE는 지우기(본문 NULL + `deleted_at`) 한 방향만 되고, 트리거가 다른 고치기를 `check_violation`으로 거부합니다.
> - `conversation_read`는 `last_read_at`만 고칠 수 있습니다.
> - `v_person_directory`의 '재직 중'에 마지막 근무일이 지나지 않았다는 조건이 들어갔고, 직원 기록이 없는 원장 계정은 이름·직함이 '원장'으로 나옵니다.
> - `messenger.todo`는 만들지 않았습니다. M7에서 칸을 정해 **다시 요청**합니다(ToDo M7).
>
> **이어서 포털 0022**(`0022_messenger_retention_display.sql`, ADR 006 §10.1, 원장님 2026-10-25 결정): `purge_after` NULL 가능(설정 `messenger_message_retention_days` 90 | null = 영구 보관, 넣는 순간의 설정, 기존 메시지는 그대로), `v_person_directory`에 `display_prefix`·`display_name` 칸, `job_title`은 설정 `messenger_directory_show_job_title`(기본 꺼짐)일 때만, 직원 없는 원장은 '대표원장'. 메신저는 `display_name`을 그대로 쓰고, 지우기(M11)는 `purge_after <= now()`만 씁니다.
>
> 아래는 요청 당시의 내용입니다.

모든 표는 `messenger` 스키마에 두고, RLS는 기존 메신저 표와 같은 꼴(messenger_app 정책)입니다.

## 근거 (원장님 2026-10-24 22:13~22:14, `docs/portal-reference/README.md`)

- 자리끼리, 그리고 개인 아이디에서 자리로 메시지를 보냅니다. 받는 쪽 키는 `device_id`이고, `location`은 표시 이름입니다.
- 공용 상태에서는 자기 자리로 온 메시지와 장소/팀 대화방만 보입니다. 직원 1:1은 개인 로그인 때만 보입니다.
- 보낸 사람은 공용 상태면 자리 이름, 개인 로그인이면 이름으로 보입니다. 원장실이 로그아웃 중에 받은 메시지는 다음 로그인 때 보입니다.
- 할 일(S9) 연동은 기획 그대로입니다. 메시지에서 할 일을 만들고, 할 일에 출처 링크가 남고, 원장님 Inbox에는 비식별 한 줄이 갑니다. 할 일 표는 M7에서 따로 요청합니다.

## 표

| 표 | 칸 | 제약·색인 | messenger_app 권한 |
|---|---|---|---|
| `messenger.channel` | `id uuid PK default uuidv7()`, `key text UNIQUE`(`^[a-z][a-z0-9_-]{0,31}$`), `name text`(1~20자), `post_policy text default 'all'`(`all`·`owner_desk`), `sort_order int default 0`, `created_at`, `archived_at` | — | SELECT |
| `messenger.channel_device` | `channel_id uuid FK→channel ON DELETE CASCADE`, `device_id uuid`, `notify_level smallint default 1`(0~3), `created_at` | PK(`channel_id`,`device_id`), 색인(`device_id`). `device_id`→`core.device` 외래키는 포털 판단 | SELECT·INSERT·DELETE, UPDATE(`notify_level`) |
| `messenger.conversation` | `id uuid PK`, `kind text`(`channel`·`place`·`direct`), `channel_id uuid UNIQUE FK→channel`, `a_kind`·`b_kind text`(`place`·`person`), `a_id`·`b_id uuid`, `created_at`, `last_message_at` | CHECK: 채널 ⇔ `channel_id`, 채널이 아니면 두 당사자 필수, `place`는 한쪽이 꼭 자리, `direct`는 사람끼리, 정렬된 쌍(`a_kind:a_id` < `b_kind:b_id`). 부분 고유 색인(`a_kind`,`a_id`,`b_kind`,`b_id`) WHERE `kind<>'channel'` → 같은 두 당사자 = 한 방 | SELECT·INSERT, UPDATE(`last_message_at`) |
| `messenger.message` | `id uuid PK`, `conversation_id uuid FK`, `sender_kind text`(`place`·`person`·`system`), `sender_device_id uuid`, `sender_person_id uuid`, `sender_account_id uuid`, `sender_label text`(1~40자, 보낼 때의 표시 이름), `body text`(1~500자, 지우면 NULL), `sensitive_confirmed boolean default false`, `client_id uuid`, `created_at`, `deleted_at`, `purge_after timestamptz default now()+90일` | CHECK: (`deleted_at IS NULL`) = (`body IS NOT NULL`), system이 아니면 `sender_device_id` 필수, person ⇔ `sender_person_id`·`sender_account_id`. 색인(`conversation_id`, `created_at DESC`, `id DESC`), 부분 고유(`conversation_id`, `client_id`), 색인(`purge_after`) | SELECT·INSERT·DELETE(보관 파기, M11), UPDATE(`body`,`deleted_at`)만 |
| `messenger.conversation_read` | `conversation_id uuid FK ON DELETE CASCADE`, `reader_kind text`(`place`·`person`), `reader_id uuid`, `last_read_at timestamptz` | PK(`conversation_id`,`reader_kind`,`reader_id`) | SELECT·INSERT·UPDATE |

- 당사자 키: `place` = `core.device.id`(`messenger.v_place_directory.device_id`), `person` = `core.staff.id`입니다. 직원에 연결되지 않은 원장 계정만 `core.account.id`입니다.
- 기본 채널 4개(공지 `owner_desk`·데스크·진료실·기공실)와 각 채널의 대화방 한 줄은 마이그레이션이 넣습니다. 어느 기기가 보는지(`channel_device`)는 관리 화면(S7, M12)에서 정합니다. 개발 시드는 자리 이름 앞부분으로 넣습니다.
- 백업: 환자 이름이 섞일 수 있지만 운영 기록이므로 NAS 백업에 포함합니다(`messenger` 스키마 `nas=true`, 0010). 보관은 메시지 90일입니다(M11에서 정책 표로).

## 뷰 (포털 요청)

| 뷰 | 칸 | 목적 |
|---|---|---|
| `messenger.v_person_directory` | `person_id uuid`(staff_id, 직원 없는 원장은 account_id), `name text`, `job_title text` | 개인 로그인에서 1:1 상대를 고를 때 씁니다. 재직 중이고 쓰는 계정이 있는 직원만 나오고, 연락처·민감 정보는 없습니다. `v_place_directory`와 같은 방식(security_barrier, messenger_app SELECT만, core USAGE 없음)입니다. ADR 006 §8의 "직원 목록이 필요하면 포털 API로"에 따라 뷰 대신 API로 주셔도 됩니다. |

## 메신저 쪽에서 이미 맞춘 것

- 자리 목록은 `messenger.v_place_directory`에서만 읽습니다. core는 읽지 않습니다.
- 보이는지 여부는 서버가 정합니다(`apps/server/src/chat/store.ts`). 실DB 시험은 `db/test/chat.test.ts`에 있습니다. 0021 규칙(고치기 거부, `purge_after` 거부, 읽음 칸, 외래키, 사람 목록) 시험도 같은 파일에 있습니다.
