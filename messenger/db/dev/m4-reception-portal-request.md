# M4 포털 요청 — 접수 대기 표 (`messenger.reception_item`)

원장님 결정: 2026-10-31 21:31(데스크 접수 → 체어 배정 흐름), 22:24(모든 PC 전체 이름, 환자 누르고 체어 누르기).
메신저 코드는 준비됨(`feature/m4-home-todo`). 표가 없으면 **접수 기능은 화면에서 숨겨집니다**(`GET /reception` → `available:false`).
반영됨: 포털 PR #14 3f022c1 의 0031 에 `messenger.reception_item` 이 들어감(사본 `docs/portal-schema/0031_messenger_m4_todo.sql`). 초안 SQL은 지움.

## 1. `messenger.reception_item`

| 열 | 형 | 뜻 |
|---|---|---|
| id | uuid PK default uuidv7() | |
| clinic_day | date default `messenger.clinic_today()` | 서울 날짜 |
| patient_name | text, 1~20자, 앞뒤 공백·제어 문자 없음 | 환자 이름(오늘만 보관) |
| note | text default '', ≤ 60자 | 짧은 메모(예: 2차프렙 스캔) |
| created_at | timestamptz default now() | |
| created_by_device_id | uuid null → `core.device` ON DELETE SET NULL | 접수한 기기 |
| assigned_at | timestamptz null | 체어 배정 시각(NULL = 대기) |
| assigned_by_device_id | uuid null → `core.device` ON DELETE SET NULL | 배정한 기기 |
| assigned_round_item_id | uuid null → `messenger.round_item` ON DELETE SET NULL | 만든 동선 줄 |

- CHECK: 대기(assigned_at NULL)면 assigned_by·assigned_round_item 도 NULL.
- 인덱스: `(clinic_day, created_at) WHERE assigned_at IS NULL`.

## 2. `messenger.round_item.reception_item_id`

- `uuid NULL REFERENCES messenger.reception_item ON DELETE SET NULL`, 부분 UNIQUE(배정 1번).
- 이름은 **복사하지 않고** 조인해서 읽습니다. round_item.text 에는 메모만(메모가 없으면 '접수').

## 3. 권한·RLS
- RLS 켜고 `messenger_app` 정책 USING(true) WITH CHECK(true), PUBLIC 권한 회수, `messenger_app` SELECT·INSERT·UPDATE·DELETE.

## 4. 지우기·백업
- 00:05 지우기(`ops/queue-purge.sql`, round_item 과 같은 회차): `DELETE FROM messenger.reception_item WHERE clinic_day < messenger.clinic_today()`. 메신저도 읽을 때 같은 조건으로 지웁니다.
- `ops.backup_scope`: 구조만(structure_only), 0031 `m4_structure_only` 제약 목록에 추가.
- 서버 로그: 메신저는 환자 이름을 로그에 남기지 않습니다(접수 API 오류는 오류 코드만 기록).

## 5. 동작(메신저)
- 배정 = 한 트랜잭션: 접수 줄 `FOR UPDATE` → 이미 배정이면 409 → round_item(원장 동선 맨 아래, 2인 진료일은 화면이 보낸 원장 열) 넣기 → assigned_* 채우기.
- 되돌리기(5초): 동선 줄 지우고 assigned_* 를 NULL 로.
- 낱말 학습: 메모만 배우고 **환자 이름 칸은 절대 넣지 않음**.

## 6. 나중 아이디어 (지금은 만들지 않음, future, not now)
- `source text NULL DEFAULT 'desk'` — 나중 값 `'self_checkin'`(환자 셀프 체크인), `'dentweb'`(덴트웹 예약표), `'qr'`(카카오톡으로 받은 QR 을 병원에서 스캔).
- `external_ref text NULL` — 외부 예약 참조(덴트웹 예약 id 등). 덴트웹 예약표와 맞춰 메모를 자동으로 채울 때.
- QR 체크인은 메신저가 병원 내부망 전용이므로 **따로, 안전하게 공개된 체크인 페이지**가 필요.
- 동선 줄 완료 이벤트: `round_item` done 이 바뀔 때 이벤트(예: NOTIFY 또는 이벤트 표)를 낼 수 있게 — 진료 낱말 → 주의사항 안내(유튜브·안내 링크) 템플릿을 카카오톡으로 보내는 기능용(직원 1탭 확인 후 발송, 환자 연락처·카카오 채널/알림톡·동의 필요).
