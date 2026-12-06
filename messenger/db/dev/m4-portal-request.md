# M4 포털 요청 — 할 일(원장 동선 · 할 일 보내기) 표

공용 DB 구조는 포털이 관리합니다. 메신저는 표를 직접 만들지 않습니다.
그래서 지금 M4 코드는 **임시로 서버 메모리**에 할 일을 둡니다(`apps/server/src/todo/store.ts`). 서버를 다시 켜면 할 일이 사라집니다.
아래 표가 포털 마이그레이션으로 생기면 메모리 저장을 DB 저장으로 바꿉니다.

## 1. `messenger.round_item` — 진료 중 원장 동선

| 열 | 형 | 뜻 |
|---|---|---|
| id | uuid PK | |
| clinic_day | date | 서울 시간 기준 날짜. 자정이 지나면 지난 날짜 줄은 지움 |
| position | int | 순서 |
| chair | varchar(12) null | 체어 이름(원장 설정 목록의 값, 기본 '1번'…'7번','수술실') |
| text | varchar(60) | 짧은 진료 메모 (환자 이름 쓰지 않기) |
| done | boolean | |
| created_at | timestamptz | |

- 원장님 결정(2026-10-31 20:22): 하루 지나면 지우고, **백업 안 함** → NAS 백업 대상에서 빼 주세요.

## 2. `messenger.todo_task` — 할 일 보내기

| 열 | 형 | 뜻 |
|---|---|---|
| id | uuid PK | |
| target | text check in ('전체','원장','기공사','데스크','진료실') | 받는 곳('전체' = 모든 자리) |
| text | varchar(60) | |
| from_place | text | 보낸 자리 이름 |
| done | boolean | |
| done_at | timestamptz null | |
| done_by | text null | 완료한 자리 이름 |
| created_at | timestamptz | |

- 원장님 결정(2026-10-31 20:31): 끝난 할 일은 `done_at` 7일 뒤 지움. 인덱스 `(done, done_at)` 권장.

## 3. `messenger.todo_word_day` — '자주 쓰는 말' 버튼 (낱말 × 날짜)

| 열 | 형 | 뜻 |
|---|---|---|
| word | varchar(8) | 낱말만. 메모 문장·환자 이름 줄은 저장하지 않음 |
| clinic_day | date | 그 낱말을 쓴 병원 날짜(서울) |
| PK | (word, clinic_day) | 같은 날 여러 번 = 한 줄 |

`messenger.todo_word_hidden(word varchar(8) PK)` — ×로 지운 낱말(다시 배우지 않음).

- 버튼 조건: 최근 14일 안에 **서로 다른 3일 이상** 쓴 낱말만. 14일 지난 줄은 매일 지움.
- 백업 제외 가능.

## 3-1. `messenger.todo_setting` — 원장 설정

| 열 | 형 | 뜻 |
|---|---|---|
| key | text PK | `chairs`, `device_kinds` |
| value | jsonb | `chairs`: 체어 이름 배열(기본 `["1번",…,"7번","수술실"]`), `device_kinds`: `{"<core.device.id>": "체어"|"진료실"|"데스크"|"기공사"|"원장"}` (PC 종류, 20:55) |
| updated_at | timestamptz | |

- 기공실 PC 고르기는 기존 `messenger.v_place_directory`(device_id, location, purpose)를 읽어 목록으로 보여 줍니다(새 뷰 필요 없음).
- (20:55) 예전 `lab_device_ids` 키가 있으면 `device_kinds` 로 옮김: 각 id → `"기공사"`, 그 뒤 `lab_device_ids` 줄 삭제. 설정에 없는 기기는 포털 용도 기본값(owner→원장, desk→데스크, station→진료실).
- `device_kinds` 키가 `core.device(id)` 를 가리키므로, 기기를 지우거나 해지하면 설정에서도 빠지게 해 주세요(또는 메신저가 목록에 없는 id는 무시).

## 4. 권한

- `messenger_app` 역할에 위 표들(round_item, todo_task, todo_word_day, todo_word_hidden, todo_setting, todo_phrase_day) SELECT/INSERT/UPDATE/DELETE.

## 5. 포털에 함께 확인할 것

- 기기 전용 세션(`DEVICE_ONLY_PURPOSES`)에 `desk`, `owner` 가 들어가나요? 메신저는 이제 둘 다 받습니다.
- 첫 PIN 표시 필드 이름이 `pin_is_initial` 이 맞나요? 409 `pin_change_required` 를 어느 API가 돌려주나요?
- `GET /api/kiosk/board?for=leave` 응답 모양, 연차 이름+PIN 화면 주소(지금 임시 `/leave/kiosk?staff=…&next=…`).
- 재고 앱 주소(지금 임시 `/inventory/`)와 '부족' 표시를 읽을 곳.

## 6. 첫 화면 (원장님 2026-10-31 20:32)

- 메신저 앱(`/messenger/`)의 첫 화면이 곧 메신저 + 할 일입니다. PWA `start_url` 은 `/messenger/`, 이름 '닥터함치과 메신저 · 할 일'.
- 원내 PC에 설치된 크롬 앱이 포털 루트(`https://192.0.2.10/`)라면, 포털이 **등록 기기(owner·desk·station)는 `/messenger/` 로 보내는 리다이렉트**를 넣어 주세요(포털·연차 봇 일). 메신저 쪽에서는 확인할 수 없습니다.

## 추가 요청 (2026-10-31 20:52) — 연관 문구 표

`messenger.todo_phrase_day`
- `prev2 varchar(8) null` — 두 단계 앞 말(없으면 null)
- `prev1 varchar(8) not null` — 바로 앞 말
- `word varchar(8) not null` — 그 다음에 쓴 말
- `clinic_day date not null`
- PK: `(coalesce(prev2,''), prev1, word, clinic_day)` — 하루에 여러 번 써도 한 줄

규칙
- 메모 원문은 저장하지 않음. 말 순서와 날짜만.
- 14일 넘은 줄은 매일 지움(todo_word_day와 같은 정리 작업).
- 백업 대상에서 뺌.
- 권한: messenger 앱 계정에 select/insert/delete.
- 원장이 ×로 지운 말은 이 표에서도 지움.
