# ADR 006 — 원내 메신저 연동 추가: 대기실 TV(display)·대기 순번 백업·잠금/관리자 단일화

- 상태: 채택 (2026-10-22, 원장 결정) — Concept 결정 로그 C-3
- 관련: ToDo 맨 위 결정(2026-10-22)·4.13·8.1, ADR 002 C18, ADR 004, `db/migrations/0008_messenger_station.sql`·`0012_display_queue.sql`, `apps/api/src/auth.ts`·`routes/display.ts`, `apps/web/src/screens/Display.tsx`, `ops/backup-dump-args.sh`

## 1. 대기실 TV — 기기 용도 `display`, 표시 전용 역할

| 층 | 막는 방법 | 시험 |
|---|---|---|
| DB 기기 | `core.device`·`core.device_enrollment`의 purpose에 `display` 추가(등록 흐름은 다른 기기와 같은 일회용 코드) | `db/test/display.test.ts` |
| DB 세션 | `core.session` INSERT 트리거 `core.no_session_on_display()` — 표시 기기에는 로그인 세션 자체가 생기지 않음 | 같음 |
| DB 역할 | `r_display`(NOLOGIN, 앱이 요청마다 `SET LOCAL ROLE`, 메신저도 TV 경로에서만 — §8) — `messenger.v_queue_display` **하나만** SELECT. 원본 `queue_entry`·core·연차·출퇴근·운영 표 읽기와 모든 쓰기 거부 | 같음 |
| 이름 가림 | ~~뷰 안에서 `messenger.mask_name()`~~ → 2026-10-24부터 메신저 서버가 가린 `masked_name`을 써 넣음(§5). 화면은 원래 이름을 받지 않음 | 같음 + E2E |
| 서버 | 기기 확인 직후 **허용 목록**(`GET /api/display/queue`, `GET /api/display/events`, `GET /api/auth/me`, `POST /api/auth/logout`) 밖은 모두 403 `display_read_only` — 새 경로가 생겨도 기본 차단 | `apps/api/test-db/display.test.ts` |
| 화면 | `/display`: 버튼·입력칸 없음. 열 때 한 번 읽고, 순번이 바뀔 때 `GET /api/display/events`(SSE)로 다시 읽는다. 고정 간격은 없다. 오늘·대기/진료 중만. 다른 경로로 가면 서버 403 → 다시 `/display` | E2E '5b' |

- 무조작 자동 로그아웃 값은 60초로 두지만 로그인 자체가 없으므로 의미 없음(형식상).
- 원장 역할 `r_owner`도 같은 뷰만 읽음(대기 화면 미리 보기용). 원본 이름은 메신저 화면에서만.
- 직원·데스크 역할은 대기 순번을 읽지 않음.

## 2. 대기 순번 `messenger.queue_entry` — NAS 백업은 구조만

- 칸: id, patient_name(1~40자), status(waiting·called·in_treatment·done·cancelled), room, created_at·called_at·updated_at, created_by. 메신저(`messenger_app`)만 넣고 지움, 수정은 status·room·called_at·updated_at만.
- 그날만 쓰는 정보이고 환자 이름이 들어가므로 **백업에 데이터를 남기지 않음**. 복원하면 빈 표로 돌아옴(정상).
- `ops.backup_scope`에 kind `table` 추가, `structure_only` 칸 신설. 이 표의 structure_only는 제약으로 고정(해제 불가), schema·files 행에는 쓸 수 없음.
- **제외 인자는 DB 함수 `ops.pg_dump_args()` 한 곳에서 만든다.** 지금 결과: `--exclude-schema=patient`, `--exclude-schema=photo`, `--exclude-table-data=messenger.queue_entry`. `backup.sh`(8.1)는 `ops/backup-dump-args.sh` 출력을 그대로 붙이므로 스크립트에 표 이름을 적지 않음.
- `ops/test/backup-scope.test.sh`(CI)가 실제 PostgreSQL 18 `pg_dump`로 덤프해, 대기 순번은 `CREATE TABLE`만 있고 넣어 둔 환자 이름은 없는지, 직원 자료는 있는지, 사진 스키마는 없는지 확인.

## 3. PIN 잠금 규칙 하나, 관리자 하나

| 항목 | 규칙 | 근거·시험 |
|---|---|---|
| PIN·비밀번호 잠금 | core 하나: **5회 연속 실패 → 잠금, 원장만 해제**(`LOCK_AFTER_FAILURES`). 메신저도 `core.account`·`core.session`을 그대로 쓰므로 같은 규칙. 메신저 전용 잠금 규칙·실패 횟수 칸 없음 | Concept §8.3, `auth.test.ts` |
| 메신저 권한 | `messenger_app`은 계정 표 읽기(PIN·비밀번호 해시 포함)·잠금 칸 수정·계정 만들기 모두 거부 | `db/test/display.test.ts`, 0008 |
| 관리자 | **포털 원장 계정(아이디+비밀번호+OTP) 하나.** 계정 역할은 owner·desk·staff뿐(CHECK), 원장 계정은 하나뿐(`account_single_owner`) | 같음 |
| 메신저의 관리자 판단 | **포털 세션 확인(introspect) 응답의 `is_portal_admin`** 하나(2026-10-24부터, §7·§8) — 원장 계정 세션이고 첫 설치(비밀번호 변경+OTP)를 마쳤을 때만 true. 데스크·직원·없는 세션·첫 설치 전 원장·대기실 TV(기기만 확인)는 false. 0012의 DB 함수 `core.is_portal_admin`은 같은 규칙으로 남아 있으나 0018부터 `messenger_app`이 부를 수 없다 | `apps/api/test-db/introspect.test.ts`, `db/test/display.test.ts`, `db/test/messenger-role.test.ts` |
| 예외(유지) | 원장 본인 로그인 5회 실패는 **15분 자동 잠금**(ADR 002 C18). 원장은 1인이라 '원장 해제'를 할 사람이 없기 때문. 이 예외도 core에만 있음 | ADR 002 |

## 4. 결과

- 새 기기 종류가 생겼지만 로그인 경로가 늘지 않음(표시 기기는 세션 없음).
- 대기실 화면이 털려도 가린 이름·자리만 보임. 백업이 털려도 대기 순번의 환자 이름은 없음.
- 메신저 개발 쪽과 맞출 칸은 docs/questions.md Q21, 대기실 이름 표시의 법적 확인은 Q22에 남김(해석하지 않음).

## 5. 덧붙임(2026-10-24) — 메신저 봇과 합의한 대기 순번 규격에 맞춤(`0015_queue_align.sql`)

0012를 고치지 않고 새 마이그레이션으로 바꿨다. (요청은 0014였으나 0014는 이미 `leave_overlap_notice`가 써서 0015.)

- **소유 규칙**: `messenger` 스키마의 표·역할·RLS는 **포털 `db/migrations`에서만** 만든다. 메신저 저장소는 마이그레이션을 돌리지 않는다(표를 읽고 쓰기만). 스키마 설명(COMMENT)에도 적어 둠.
- **상태**: `waiting`·`in_treatment`·`done` 세 가지, 화면 글자 '대기 중·진료 중·완료'. 옛 값은 `called → in_treatment`(이미 불렀으면 진료실로 들어간 것), `cancelled → done`(대기열에서 빠진 것)으로 옮김. 옛 값은 CHECK로 거부.
- **새 칸**: `department`(과, `messenger.department(name)` 참조 — 기본 '대표원장'·'보존과', 관리자가 바꾸면 ON UPDATE CASCADE로 따라 바뀜), `sort_order`(정수, 기본 0), `reception_no`(접수 번호, 비어도 됨), `masked_name`(가린 이름 — **메신저 서버가 써 넣음**). 메신저가 고칠 수 있는 칸: status·room·called_at·updated_at·department·sort_order·reception_no·masked_name(환자 이름 원본은 못 고침).
- **이름 가림은 메신저 쪽으로 옮김**: DB 함수 `messenger.mask_name()` 삭제. 가짜 데이터·시험은 메신저 규칙 모양을 따름 — 기본 '김○수'(한글 2자 '김○', 3자 이상은 첫·끝만 '남○○수', 로마자는 낱말마다 첫 글자+나머지 ○ 'J○○○ S○○○○', 그 밖의 글자는 첫 글자+○○). 참고 구현 `db/seed/fake-data.ts`의 `fakeMaskName`(가짜 데이터용).
- **번호 모드**: 설정 `display_number_mode`(기본 꺼짐, 원장만 `PUT /api/settings/display_number_mode`). 켜면 TV에 접수 번호만, 끄면 가린 이름만.
- **뷰 `messenger.v_queue_display`가 내보내는 칸은 이것뿐**: masked_name(번호 모드면 NULL), status, department, sort_order, reception_no(번호 모드일 때만). 오늘(서울)·대기 중/진료 중만, sort_order·접수 순. `r_display`는 이 뷰만 읽음. 가린 이름이 비어 있으면 '○○○'(번호 모드에서 번호가 없을 때도 '○○○') — '대기 중'이라고 쓰지 않음.
- **하루 지우기**: 서버 systemd 타이머 `dental-queue-purge.timer`(매일 23:59 서울) → `ops/queue-purge.sh`가 `messenger.queue_entry` **전부** 지움(messenger_app 권한, 여러 번 돌려도 같음). 꺼져 있던 날은 다시 돌리지 않음(Persistent=false — 아침에 돌면 그날 순번을 지우므로). 메신저 앱도 시작할 때 오늘 이전 기록을 지움(메신저 쪽). `install.sh`가 설치·켜고 `selfcheck.sh`가 작동 중인지 확인.
- 대기 순번은 NAS·중계·다른 곳으로 보내지 않음. 백업은 계속 구조만(structure_only).
- 시험: `db/test/display.test.ts`(뷰 칸·번호 모드·'○○○'·과 이름 바꾸기·옛 상태 거부·지우기 두 번), `apps/api/test-db/display.test.ts`, E2E '5b', `ops/test/install.test.sh`(타이머 설치·켜기·selfcheck).

## 6. 덧붙임(2026-10-24) — 시스템 알림 표 `messenger.system_notice`(`0016_system_notice.sql`)

(요청 이름은 0015_system_notice였으나 0015는 §5 queue_align이 써서 0016.)

- 다른 앱(재고 inventory·사무 office 등) → 메신저 알림 한 건 = 한 줄. 칸: id, source, external_id, kind, level(0~3, 기본 1), title(40자), body(300자), target_type(channel·role·staff), target_value(jsonb), link, created_at. **읽음 칸 없음.** UNIQUE(source, external_id) — 메신저는 `INSERT … ON CONFLICT DO NOTHING`으로 같은 알림을 한 번만 넣음.
- 권한: `messenger_app`만 INSERT·SELECT·DELETE(UPDATE 없음), RLS는 다른 메신저 표와 같은 꼴(messenger_app 정책). 다른 역할 없음 — NAS 백업용 `backup_reader`는 `pg_read_all_data`로 모든 표를 읽는 것이 예외.
- **다른 앱은 이 표에 직접 쓰지 않는다.** 메신저 API(앱별 토큰 + HMAC 서명, Docker 내부망에서만)로 보내면 메신저 서버가 넣음. 열쇠 파일(이름 고정, root 600): 보내는 쪽 `/etc/dental/app-<앱>.env`(MESSENGER_APP_TOKEN·MESSENGER_APP_HMAC_KEY), 받는 쪽 `/etc/dental/messenger-notice-clients.env`(NOTICE_CLIENT_<앱>_TOKEN_SHA256·NOTICE_CLIENT_<앱>_HMAC_KEY). 컨테이너마다 자기 파일 하나만 연결. `install.sh`가 만들고 `selfcheck.sh`가 점검(ToDo 7.11). 원본은 root 600이라 메신저 컨테이너(node:26 `USER node`, uid 1000)는 `install.sh --runtime-only`(dental.service가 켤 때마다)가 만드는 사본 `/etc/dental/runtime/messenger-notice-clients.env`(uid 1000, 600, 원본과 같은 내용)를 읽기 전용으로 연결한다 — selfcheck '컨테이너용 열쇠 사본' 줄이 있음·권한·uid·내용 일치를 점검(2026-10-24 덧붙임).
- 백업: 환자 정보가 없어 NAS 백업에 포함(`ops.backup_scope` table 행, structure_only 아님).
  - **0035(2026-11-09):** 본문에 보고서 문구가 들어갈 수 있어 이후 NAS 백업은 구조만(`--exclude-table-data=messenger.system_notice`). 클라우드로 보내지 않는다(0010에서 cloud 칸 삭제). 마이그레이션은 서버의 행을 지우지 않고, 이미 있는 NAS 파일도 지우지 않는다. 그 이후 덤프를 복원하면 표는 비어 있고 빠져 있던 행은 되살아나지 않는다. `ops.backup_checks()`는 이 표를 행 수에서 빼므로 확인표 일치는 본문 복원을 뜻하지 않는다. 공지 `messenger.notice`·`notice_ack`의 구조만 복원(0023)은 그대로다.
- 보관: 메신저 일반 메시지와 같은 기간. 포털에는 메신저 메시지 보관(지우기) 장치가 없어 **지우는 일은 메신저 쪽**.
- 시험: `db/test/system-notice.test.ts`, `ops/test/keys.test.sh` 2b.

## 7. 덧붙임(2026-10-24, 원장 결정 A) — 세션 확인(introspection): 메신저에 SESSION_SECRET을 주지 않는다

**결정.** 메신저 봇은 `SESSION_SECRET`을 받지 않는다. 이 값으로 OTP(TOTP) 봉인 열쇠와 연차 기록(접속 기록 사슬) 해시 열쇠도 만들어지므로, 메신저가 이 값을 가지면 세션 위조뿐 아니라 OTP·기록 무결성까지 메신저 쪽 사고에 함께 노출된다. 대신 포털 API가 **내부 전용 세션 확인 엔드포인트**를 연다(선택지 A). 메신저는 받은 포털 세션 쿠키 원본을 보내고, 포털이 `tokenDigest(SESSION_SECRET, token)`을 직접 계산해 확인한다 — **비밀값은 포털 밖으로 나가지 않는다.** 메신저에 필요한 것은 부르는 쪽 토큰 하나(이것이 새어도 할 수 있는 일은 "이미 가진 쿠키가 유효한지 묻기"뿐).

규칙은 0008 `core.messenger_session`과 하나다: 0017 `core.session_introspect(token_hash, now)`가 규칙을 갖고, `messenger_session`은 이를 부른다(같은 규칙 두 벌 없음).

### 7.1 엔드포인트 규격(메신저 봇에 그대로 전달)

```
POST http://app:8081/internal/session/introspect
```

- **망**: Docker 내부망(`internal`)에서만. 포털 컨테이너 `app`의 내부 전용 리스너 `INTERNAL_PORT`(8081). compose는 이 포트를 게시하지 않는다(호스트·LAN에서 안 보임). 공개 리스너(3000)와 Caddy는 `/internal`·`/internal/*`를 모든 메서드에 대해 **404**로 끝낸다.
- **부르는 쪽 인증**: `Authorization: Bearer <PORTAL_INTROSPECT_TOKEN>`
  - 메신저 쪽 파일 `/etc/dental/messenger-portal-client.env`(root 600): `PORTAL_INTROSPECT_TOKEN=<64자 16진수>` — 메신저 컨테이너에만 연결. 메신저 컨테이너(node:26 `USER node`, uid 1000)는 `install.sh`가 만드는 사본 `/etc/dental/runtime/messenger-portal-client.env`(uid 1000, 600)을 읽기 전용으로 연결한다(원본 직접 연결 금지).
  - 포털 쪽 파일 `/etc/dental/portal-introspect-clients.env`(root 600): `INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256=<토큰 문자열의 SHA-256, 16진수 소문자 64자>` — **해시만**. 포털 컨테이너(uid 1500)는 `install.sh`가 만드는 사본 `/etc/dental/runtime/portal-introspect-clients.env`(uid 1500, 600)을 `/run/dental/introspect-clients.env`로 읽기 전용 연결(`INTROSPECT_CLIENTS_FILE`).
  - 이 두 파일은 `messenger-notice-clients.env`(시스템 알림)와 **별개**. `install.sh`(3단계, `--keys-only` 포함)가 만들고(이미 있는 토큰은 그대로), `selfcheck.sh`가 존재·권한·해시 일치를 점검(컨테이너용 사본 세 개 — 포털 1500·메신저 1000 두 개 — 는 '컨테이너용 열쇠 사본' 줄에서 있음·600·uid·원본과 같음 점검), **NAS 백업 제외**(`NEVER_BACKUP` — 새 서버에서는 install.sh가 두 쪽을 함께 새로 만듦).
  - 포털은 받은 토큰의 SHA-256을 상수 시간(`timingSafeEqual`)으로 비교한다.
- **요청**: `Content-Type: application/json`, 본문 2048바이트 이하.

```json
{ "token": "<dco_session 쿠키 값 원본>", "device_token": "<dco_device 쿠키 값 원본(선택, 권장)>", "touch": true }
```

  대기실 TV·진료실·체어 PC(공용 상태)는 `token` 없이 기기만 확인할 수 있다(아래 "응답 200 — 기기만 확인"):

```json
{ "device_token": "<대기실 TV·체어 PC의 dco_device 쿠키 값 원본>" }
```

  **판정 순서**(2026-10-24 22:08 원장 결정 — §7.3):

  1. `token` 없음 → 기기만 확인(`display`·`station`만 `kind:"device"`).
  2. `token`이 유효한 사람 세션 → `device_token`이 없거나 같은 기기면 `kind:"person"`(**사람 우선**), 다른 기기면 `{"active":false}`(불일치).
  3. `token`의 세션이 없음·만료(무조작·12시간)·로그아웃 → `device_token`이 있고 그 기기가 `display`·`station`이면 `kind:"device"`(**공용 상태로 돌아감**). 단 끝난 세션이 **다른 기기**의 것이면 `{"active":false}`(불일치 유지). 그 밖(`device_token` 없음, kiosk·desk·owner 기기, 모르는·해제된 기기)은 `{"active":false}`.

  | 칸 | 형식 | 뜻 |
  |---|---|---|
  | `token` | 문자열 1~512자, 사람 세션 확인에 필수 | 포털 세션 쿠키 `dco_session`의 값 그대로(base64url 43자). `dco_session=` 접두사·따옴표 없이. **빼면** 기기만 확인(`device_token` 필수) |
  | `device_token` | 문자열 1~512자, 선택(`token`이 없으면 필수) | `token`과 함께: 세션이 그 기기(`dco_device` 쿠키)의 것인지도 확인 — 포털 보통 요청과 같은 기기 묶음. 다르면 `{"active":false}`(불일치). 세션이 끝났으면 그 기기가 `display`·`station`일 때 공용 상태(`kind:"device"`)로 폴백. **보낼 수 있으면 보낼 것**. `token` 없이: 기기만 확인 — 대기실 TV(`display`)·진료실·체어 PC(`station`)만 |
  | `touch` | 불리언, 선택(기본 `true`) | `true`: 포털 보통 `/api` 요청처럼 세션의 마지막 사용 시각을 지금으로(무조작 자동 로그아웃 시계를 다시 시작). `false`: 읽기만 — **사람의 조작이 아닌 백그라운드 확인(주기 점검 등)은 반드시 `false`** (아니면 자동 로그아웃이 영영 안 됨). 기기만 확인에서는 무시(세션이 없음) |

  `token`·`device_token`이 둘 다 없으면 400.

- **응답 200 — 유효한 세션**(`Cache-Control: no-store`):

```json
{
  "active": true,
  "kind": "person",
  "account_id": "uuid",
  "staff_id": "uuid | null",
  "name": "문자열 | null",
  "role": "owner | desk | staff",
  "device_id": "uuid",
  "device_purpose": "kiosk | desk | owner | station",
  "location": "문자열 | null",
  "expires_at": "2026-10-24T14:05:00.000Z",
  "idle_expires_at": "2026-10-24T02:06:00.000Z | null",
  "is_portal_admin": false
}
```

  - `staff_id`·`name`: 직원에 연결되지 않은 계정(원장 admin)은 `null` — 역할(`role`)로 표시.
  - `location`: 기기 등록 때 적은 위치(없으면 `null`).
  - `expires_at`: 세션의 최대 시각(로그인 + 12시간, 늘어나지 않음. 단 원장 계정이 원장실 PC(`owner`)에서 로그인한 세션은 로그인 + 3650일 — 로그아웃·세션 취소까지 유지, 2026-10-31·2026-11-26 원장 결정). `idle_expires_at`: 이 시각까지 아무 요청이 없으면 무조작 자동 로그아웃(기기 용도별 `auto_logout_seconds`, `touch:true`였다면 연장된 값). 둘 다 UTC ISO 8601. 메신저는 둘 중 이른 시각 뒤에는 다시 확인할 것.
  - `idle_expires_at`는 **`null`일 수 있다** — 그 기기 종류의 무조작 자동 로그아웃이 0(없음)일 때(2026-10-24 22:20·22:21 원장 결정, §9.1). 단 개인 직원 PIN 로그인(`role: staff`)은 출퇴근 태블릿 말고 어느 자리든 개인 로그인 시간(설정 station 칸, 0이면 60초)이라 `null`이 아니다(2026-11-26 리뷰 수정 1차 PR-2, `core.idle_seconds_for`). 기본값: 원장실 PC(`owner`)·데스크 PC(`desk`) 0 → `null`, 진료실·체어·상담실 PC(`station`) 개인 PIN 로그인 60초, 출퇴근 태블릿(`kiosk`) 60초. 원장이 설정에서 바꾸면 그 값(0이면 `null`). `expires_at`(로그인 + 최대 12시간)은 늘 있다. 메신저는 `idle_expires_at`가 `null`이면 "무조작으로는 끝나지 않음"으로 읽는다.
  - `kind`: 사람 세션은 늘 `"person"`(2026-10-24 덧붙임 — 칸이 늘었을 뿐 기존 칸은 그대로. 모르는 칸은 무시할 것).
  - `is_portal_admin`: **첫 설치(비밀번호 변경·OTP)를 마친 원장 세션일 때만 `true`.** 이것이 메신저 관리자 판단의 유일한 근거(ADR 006 §3).
- **응답 200 — 기기만 확인·공용 상태**(`token` 없이 `device_token`만, 또는 위 판정 3의 폴백, `Cache-Control: no-store`): 그 기기가 등록되어 있고 해제되지 않았으며 **용도가 `display`(대기실 TV) 또는 `station`(진료실·체어 PC)일 때만**:

```json
{
  "active": true,
  "kind": "device",
  "device_id": "uuid",
  "device_purpose": "display | station",
  "location": "문자열 | null",
  "account_id": null,
  "staff_id": null,
  "name": null,
  "role": null,
  "is_portal_admin": false
}
```

  - 사람이 없으므로 `account_id`·`staff_id`·`name`·`role`은 늘 `null`, `is_portal_admin`은 늘 `false`. **`expires_at`·`idle_expires_at` 칸은 없다**(세션이 없고 기기 등록에는 만료가 없음 — 기기가 해제되면 다음 확인부터 `{"active":false}`). 메신저는 결과를 오래 들고 있지 말고 화면을 다시 그릴 때마다 확인할 것.
  - `kiosk`·`desk`·`owner` 기기·모르는 기기·해제된 기기는 `device_token`만으로는(폴백으로도) 모두 `{"active":false}`. 이 기기들은 사람 세션(`token`)으로만 확인한다. `station`의 `location`은 늘 있다(0008 필수, 0020부터 쓰는 중인 자리끼리 고유).
  - 아무것도 바꾸지 않는다(세션 없음, `touch` 무시).
- **응답 200 — 유효하지 않음**: 모르는 토큰·만료(최대 시각·무조작)·로그아웃·기기 해제·계정 잠김/비활성·퇴사·원장 첫 설치 전·데스크 첫 비밀번호 변경 전 — 이 중 공용 기기(`display`·`station`) `device_token`이 함께 오지 않은 경우 —, `device_token` 불일치, 기기만 확인에서 모르는·해제된·`display`·`station`이 아닌 기기 모두 **같은 본문**(이유를 알려 주지 않음):

```json
{ "active": false }
```

- **오류**(본문 `{"code": "...", "message": "..."}`, 판단은 `code`로):

  | 상태 | code | 언제 |
  |---|---|---|
  | 400 | `bad_request` | JSON이 아니거나 형식이 틀림(`token`·`device_token` 둘 다 없음, 빈 문자열·512자 초과·문자열 아님, `touch`가 불리언 아님 등) |
  | 401 | `unauthorized` | `Authorization` 없음·`Bearer` 아님·토큰 틀림 |
  | 404 | `not_found` | 다른 경로·메서드(이 리스너에는 이 엔드포인트 하나뿐) |
  | 413 | `payload_too_large` | 본문 2048바이트 초과 |
  | 415 | `unsupported_media_type` | `Content-Type`이 `application/json`이 아님 |
  | 429 | `rate_limited` | 요청 수 제한(아래), `Retry-After` 머리글(초) |
  | 503 | `introspect_not_configured` | 포털에 열쇠 파일이 아직 없음(`sudo ops/install.sh --keys-only`) |
  | 500 | `server_error` | 포털 내부 오류(다시 시도) |

  부르는 쪽 인증(401·429·503)은 본문을 읽기 전에 확인한다.
- **요청 수 제한**(보내는 IP별, 1분 고정 창): 요청 1200회/분, 인증 실패 10회/분 — 실패가 넘으면 그 창이 끝날 때까지 맞는 토큰으로도 429.
- **로그**: 부르는 쪽 토큰·세션 토큰·기기 토큰은 로그에 남지 않는다(요청 본문은 기록하지 않고 `authorization` 머리글은 가림). 인증 실패는 IP만 경고로 남긴다.
- **세션을 바꾸는 일**: `touch:true`일 때 `last_seen_at`만(보통 `/api` 요청과 같음). 최대 시각 연장·세션 폐기·새 쿠키 발급은 하지 않는다. 만료된 세션도 지우지 않고 `active:false`만 돌려준다.

### 7.2 근거·대안

- 대안 B(메신저에 `SESSION_SECRET` 공유)는 버림: 위 이유. 대안 C(포털이 메신저용 별도 토큰 발급)는 메신저 로그인 흐름이 바뀌어 이번 범위 밖.
- 별도 리스너·포트로 둔 이유: 공개 서버(Caddy 뒤)의 경로 실수 하나로 바깥에 열리는 일을 구조로 막는다(내부 리스너에는 이 엔드포인트 하나만, 공개 쪽은 404, Caddy도 404, compose 게시 없음 — 세 겹).
- 0012의 `messenger_app`용 `core.messenger_session`·`core.is_portal_admin` 권한은 메신저가 해시를 계산할 수 없어 쓰지 않으므로 0018에서 거뒀다(§8).
- 시험: `apps/api/test-db/introspect.test.ts`(유효·만료·엉터리·401·관리자는 첫 설치 끝난 원장만·touch·기기 묶음·400/413/415/429·공개 서버 404·로그에 토큰 없음), `apps/api/test/config.test.ts`, `db/test/messenger.test.ts`(0017), `ops/test/keys.test.sh` 2c·14, `ops/test/install.test.sh` 9, `ops/test/stack.test.sh` 4-1(내부망에서 200/401, 호스트·Caddy·공개 3000에서 404·포트 닫힘).

### 7.3 덧붙임(2026-10-24) — 기기만 확인: 대기실 TV, 그리고 진료실·체어 PC(원장 결정 22:08)

- 대기실 TV(`display`)는 로그인·입력 없는 표시 전용 기기(0012)라 사람 세션이 없다. 메신저가 대기실 화면을 띄울 때 "등록된 대기실 TV인지"만 알면 되므로 `token` 없이 `device_token`만 받는 기기만 확인을 둔다. 응답은 `kind:"device"`, 사람 칸 `null`, 관리자 아님, 만료 칸 없음(§7.1).
- 사람 세션 응답에 `kind:"person"`을 덧붙였다(기존 칸은 바뀌지 않음 — 덧붙임). 메신저는 `kind`로 둘을 가른다.
- ~~`station`의 기기만 확인은 원장 결정 대기~~ → **결정(2026-10-24 22:08, 원장, 메신저 봇 경유 원문): "구조를 연차 신청할때는 개인 로그인 / 체어피씨나 진료실 피씨는 공용상태 로그인 이렇게 해야 되겠어".**
  - 진료실·체어 PC(`station`)는 평소 **공용 상태**: `device_token`만으로 `kind:"device"`, `device_purpose:"station"`, `location`(예: `"체어 3"`). 메신저는 이것으로 "이 자리의 공용 화면"을 연다.
  - 연차 신청·내 연차·출퇴근 등 **개인 화면은 station에서도 늘 개인 PIN 로그인**(무조작 기본 60초 — 원장 설정으로 바꿀 수 있음, §9.1). 로그인 중에는 `token`+`device_token`이 `kind:"person"`(사람 우선), 로그아웃·만료 뒤에는 같은 요청이 `kind:"device"`(공용 상태로 돌아감). 포털 화면도 같다 — 계정 없이 개인 화면 주소로 가면 첫 화면(시계·직원 로그인)으로 돌려보냄(E2E 5c).
  - 끝난 세션이 다른 기기의 것이면 폴백하지 않는다(`{"active":false}`) — 불일치 처리는 그대로.
  - owner·desk·kiosk 정책은 그대로(기기만으로는 `{"active":false}`).
  - 바꾼 곳: `apps/api/src/internal.ts` `DEVICE_ONLY_PURPOSES = ['display', 'station']`(설정·환경 변수로 바꾸는 길은 여전히 없음)와 폴백(`introspectSession`).
- 시험: `apps/api/test-db/introspect.test.ts` '기기만 확인'(display·station 활성, 해제 비활성, kiosk·desk·owner 비활성, 모르는 기기 비활성, 유효 세션 + 다른 기기 불일치 — 체어 A 세션 + 체어 B, 만료된 체어 A 세션 + 체어 B 포함)·'폴백'(PIN 로그인 중 person → 로그아웃 device, 59초 person → 61초 device → 12시간 뒤 device, 모르는 토큰 + station·display device, + kiosk·desk·owner·모르는 기기·기기 없음 false, 끝난 kiosk 세션 + kiosk 기기 false), `apps/api/test-db/station-desk.test.ts`(체어 PC 개인 화면 401·로그아웃 뒤 계정 없음), E2E `flows.spec.ts` 5c.

## 8. 덧붙임(2026-10-24) — 메신저 역할 정리(`0018_messenger_role_tidy.sql`)

| 항목 | 규칙 | 시험 |
|---|---|---|
| 대기실 TV 경로 | `messenger_app`은 `r_display`의 멤버: **`GRANT r_display TO messenger_app WITH INHERIT FALSE, SET TRUE`**(PostgreSQL 16+ 문법 — 운영 `postgres:18.6`, CI·미리보기 `postgres:18`). 평소 `messenger_app` 권한에는 `r_display` 것이 섞이지 않고(물려받지 않음), TV 화면을 만들 때만 트랜잭션 안에서 `SET LOCAL ROLE r_display` → `messenger.v_queue_display`를 읽는다. SET ROLE 동안에는 `messenger_app` 자기 권한이 빠지므로 읽히는 것은 그 뷰 하나(가린 이름·오늘 것만). 다른 역할(r_owner·r_desk·r_staff·app_login·migrator 등)로는 SET ROLE 못 함 | `db/test/messenger-role.test.ts` |
| `r_display`가 가진 것 전부 | 스키마 `messenger` 사용권 + `messenger.v_queue_display` SELECT. 다른 표·뷰·시퀀스 권한 없음(시험이 카탈로그 전체를 훑어 확인) — 새로 얻는 데이터 없음(메신저는 원래 `queue_entry` 원본을 읽음) | 같음 |
| 멤버십을 주는 곳 | 역할 멤버십은 DB가 아니라 클러스터 단위이고 `migrator`는 NOCREATEROLE이라 마이그레이션이 줄 수 없다 → **`db/src/bootstrap.ts`(관리자)가 준다.** `install.sh`와 이제 `update.sh`(마이그레이션 직전)도 bootstrap을 실행(다시 실행해도 안전, 옵션은 같은 값으로 맞춤). 0018은 멤버십이 `r_display` 하나·INHERIT FALSE·SET TRUE·ADMIN 없음인지 **확인만** 하고, 아니면 마이그레이션을 중단 | 같음, `ops/test/stack.test.sh`(설치·업데이트) |
| 최소 권한 | 메신저는 포털 내부 세션 확인(§7)만 쓰므로 `messenger_app`에서 거둠: `core.messenger_session(bytea)` 실행, `core.is_portal_admin(bytea)` 실행, `core.v_staff_directory` SELECT, (남는 core 권한이 없어) `core` 스키마 사용권. 함수·뷰 자체는 지우지 않음 — 지금 부르는 역할은 없음(포털 API는 `core.session_introspect`를 씀) | `db/test/messenger-role.test.ts`, `messenger.test.ts`, `display.test.ts`, `ops/test/backup.test.sh`(복원 뒤 메신저: 자기 표·TV 경로 됨, core 거부) |
| 관리자 판단 | introspect 응답의 `is_portal_admin`(§3·§7.1) | `apps/api/test-db/introspect.test.ts` |

- 직원 목록이 필요하면(대화 상대 고르기 등) DB 직접 읽기가 아니라 포털 API로 — 필요해지면 따로 정한다(지금 메신저 쪽 요청 없음). → **2026-10-25 메신저 M2 요청으로 뷰 `messenger.v_person_directory`(이름·직종만)로 정함, §10**.

## 9. 덧붙임(2026-10-24) — 무조작 자동 로그아웃을 원장 설정으로(결정 J 변경), 메신저 자리(`0019`·`0020`)

### 9.1 무조작 자동 로그아웃: 기본 없음, 공용 PC 개인 로그인만 1분, 원장 설정으로 조절 — `0019_idle_logout_setting.sql`

- **결정 J 변경(2026-10-24 22:20)**. 원장 원문 세 번:
  - 22:10: "데스크는 데스크 직원만 pc를 쓰니" / "데스크 PC는 데스크 직원 로그인을 계속 유지(자동 로그아웃 없음)"
  - 22:20(22:10을 대체·확장): "원장실이든 체어든 개인이든 로그아웃 타임을 설정으로 조절할수있게 해줘 / 기본 로그아웃 타임은 0(자동로그아웃 방지) / 원장실 컴은 내가 일어날때마다 윈도우 화면잠금해서 자동로그아웃 필요 없어"
  - 22:21: "공용 PC의 개인 로그인만 기본 1분 뒤 공용 상태로 돌아가게"
- 옛 결정 J(공용 60초 / 데스크 5분 / 원장 10분, 기기 `auto_logout_seconds` 설정)는 **이 설정으로 대체**한다. 같은 설정 키 `core.setting.auto_logout_seconds`(기기 종류 → 초)를 그대로 쓰고 값만 바꿨다 — 따로 겹치는 설정이 없으므로 충돌 없음(새 값이 곧 유일한 값).

  | 칸 | 기기 | 기본값 | 원장 설정 화면 | 범위(서버 검사) |
  | --- | --- | --- | --- | --- |
  | `owner` | 원장실 PC | **0**(없음) | 있음(분) | 0~43200초 |
  | `desk` | 데스크 PC | **0**(없음) | 있음(분) | 0~43200초 |
  | `station` | 진료실·체어·상담실 PC의 개인 PIN 로그인 | **60초** | 있음(분) | 0~43200초 |
  | `kiosk` | 출퇴근 태블릿 | 60초 | **없음**(지시 범위 밖, 그대로 보냄) | 15~600초(옛 범위 그대로) |

- **0 = 무조작 자동 로그아웃 없음.** DB `core.session_introspect`(무조작 검사 건너뜀, `idle_expires_at = NULL`), API `auth.ts`(`DEFAULT_IDLE`, 0이면 검사 안 함), introspect 응답(`idle_expires_at: null`), 화면(`/api/auth/me`의 `account.idleSeconds`를 따라 타이머, 0이면 타이머 없음)이 같은 뜻으로 읽는다. 설정에 칸이 없으면 위 기본값.
- **최대 수명(`expires_at`)은 설정으로 바꾸지 않는다**: 원장실 PC의 원장 로그인만 로그아웃·세션 취소까지(3650일), 그 밖의 개인 세션은 로그인 + 12시간(2026-11-26 원장 결정 Q3로 정정). 공용(기기만 확인, `kind:"device"`) 상태는 만료가 없다(세션이 아님).
- station 개인 로그인이 무조작으로 끝나면 같은 요청(`token`+`device_token`)이 `kind:"device"`로 — 공용 상태로 돌아간다(§7.1 폴백).
- **누가·어떻게**: 원장만(`PUT /api/settings/auto_logout_seconds`, `requireAuth(['owner'])`, 데스크 403). 네 칸 모두 필요·모르는 칸 거부(`zod .strict()`). 바꿀 때마다 접속 기록 `ops.access_log`(`event='setting_changed'`, `target='setting:auto_logout_seconds'`, `detail={before, after}`).
- **화면**: 원장 홈 → '설정'(`/owner/settings`). 원장실 PC·데스크 PC·진료실·체어·상담실 PC를 **분** 단위로(0분 = 자동 로그아웃 안 함, 최대 720분). 출퇴근 태블릿은 보이지 않고 저장 때 지금 값 그대로 보낸다. 사진: `preview-logs/settings-desktop.png`, `settings-phone.png`.
- 개인 폰 같은 '기타 개인 세션' 기기 종류는 없다(`core.device.purpose`는 owner·desk·kiosk·station·display뿐) — 생기면 이 설정에 칸을 더한다.
- 세션은 계속 **개인 세션**(introspect `kind:"person"`). desk·owner `device_token`만으로는 `{"active":false}`.
- 시험: `db/test/places.test.ts`(기본값, 함수: 0이면 `idle_expires_at` null·11시간 59분 유효·12시간 1초 무효, station·kiosk 60초, 설정 바꾸면 바로·칸 없으면 기본값), `apps/api/test-db/station-desk.test.ts`(데스크 5분·8시간 무조작 200·12시간 뒤 401·`me.idleSeconds` 0, 설정 바꾸면 station 0·desk 120초 바로 따름, 저장 범위·필수 칸·kiosk 옛 범위·데스크 403·접속 기록), `auth.test.ts` P6(원장 기본 없음, 10분으로 정하면 10분), `introspect.test.ts`('데스크·원장실 PC' null), 화면 `apps/web/test/screens.test.ts`(분 → 초), E2E `flows.spec.ts` 5d.

### 9.2 메신저 자리(위치) 고유·자리 목록 뷰 — `0020_place_directory.sql`

- **결정(2026-10-24 22:11·22:14, 원장)**: 메신저가 장소 이름으로 보낸다(데스크 → 체어 3). 22:14 원문: "체어 1, 2, 3... / 진료실 1, 2, 3... / 상담실 / 원장실(원장) / 데스크 / 이런식으로 나눠서 서로 메신저 소통 가능하고 / 개인 아이디도 각각 자리로 메신저 보낼수있어야해".
- **자리** = 쓰는 중인(`core.device.revoked_at IS NULL`) 기기 중 `purpose IN ('station','desk','owner')`이고 `location IS NOT NULL`. 체어 N·진료실 N·상담실 = `station`, 데스크 = `desk`, 원장실 = `owner`. 출퇴근 태블릿(`kiosk`)·대기실 TV(`display`)는 메시지를 받는 자리가 아니다. 위치 칸은 0008부터 모든 기기에 있었고 station만 필수(desk·owner는 선택 — 위치를 적으면 자리).
- **고유**: 부분 고유 인덱스 `core.device_place_location_unique ON core.device (core.location_key(location)) WHERE purpose IN ('station','desk','owner') AND revoked_at IS NULL AND location IS NOT NULL`. `core.location_key(t) = regexp_replace(lower(t), '\s', '', 'g')` — 대소문자와 **모든 공백**을 무시(`lower(btrim())`보다 조금 엄격: '체어 3'·'체어3'·' 체어  3 '을 한 자리로 봄). 해제한 기기의 위치는 다시 쓸 수 있다.
  - 0020 적용 전 이미 겹친 기록(예: 미리보기에서 '체어 1'로 여러 번 등록)은 먼저 등록한 기기만 그대로 두고 나머지 위치 뒤에 ` (중복 N)`을 붙인다(NOTICE). 원장이 기기 화면에서 바꾸면 된다.
  - API: 등록 코드 만들 때 미리 확인, 등록·위치 바꾸기는 인덱스가 막음 — 모두 409 `location_taken`("이미 다른 기기가 쓰는 자리(위치)입니다…").
  - 미리보기 등록(`/api/preview/enroll`): 체어 PC는 비어 있는 가장 앞 '체어 N', 데스크·원장실은 비어 있을 때만 '데스크'·'원장실'(가짜 시드가 이미 쓰므로 보통 위치 없음).
  - 가짜 시드: 데스크 PC 1 = '데스크', 원장실 PC = '원장실', 공용 PC 체어 1~3·진료실 1~2·상담실(가짜 기기 토큰, 원문은 버림).
- **뷰 `messenger.v_place_directory`**(security_barrier, 주인 migrator — `v_queue_display`와 같은 방식):

  | 칸 | 형식 | 뜻 |
  |---|---|---|
  | `device_id` | uuid | 자리 기기 id. **메신저가 보낼 때 키로 쓸 것**(아래) |
  | `location` | text | 보이는 자리 이름(예: '체어 3', '데스크', '원장실') |
  | `purpose` | text | `station` · `desk` · `owner` |

  위 "자리" 조건의 행만, 이 세 칸만. `messenger_app`은 **SELECT만**(PUBLIC 회수, `app_login` 등 다른 역할은 못 읽음). core 스키마 USAGE는 다시 주지 않았다(뷰 주인 권한으로 `core.device`를 읽음).
- **장소 키는 `device_id`를 권장**: `location` 문자열은 원장이 기기 화면에서 언제든 바꿀 수 있고(PATCH), 해제 후 같은 이름을 다른 기기가 다시 쓸 수 있으며, 띄어쓰기·대소문자 표기가 흔들린다. 메신저는 받는 자리를 `device_id`로 저장·전송하고 `location`은 표시용으로만(목록은 `v_place_directory`에서 매번 새로) 쓰는 편이 안전하다. 이름으로 찾아야 할 때(사람이 "체어 3"이라고 입력)는 `v_place_directory`에서 같은 규칙(소문자·공백 제거)으로 한 번 찾아 `device_id`로 바꾼다. 개인 아이디가 자리로 보낼 때도 받는 쪽은 `device_id`, 보내는 쪽은 introspect의 `account_id`(person) 또는 `device_id`(공용 상태).
- 시험: `db/test/places.test.ts`(겹침 거부 — 공백·대소문자·종류 섞어도, kiosk·display·위치 없는 desk/owner·해제 기기는 제약 밖, 해제 되돌리기 거부, UPDATE도 거부, 뷰 세 칸·쓰는 중인 자리만·messenger_app SELECT만·core 못 읽음·app_login 못 읽음, 0019까지 적용된 DB의 겹친 위치 자동 고침), `apps/api/test-db/station-desk.test.ts`(409 `location_taken` — 코드·등록·위치 바꾸기, desk 위치도, display는 허용, 해제 뒤 다시 씀).

## 10. 덧붙임(2026-10-25) — 메신저 M2 채널·대화방·메시지 (`0021_messenger_m2_chat.sql`)

- **요청**: 메신저 봇(messenger `feature/m2-chat` `bce0842`, `db/dev/m2-portal-request.md`·`m2_chat_draft.sql`). §5대로 포털이 마이그레이션을 만들고, 메신저는 사본을 `docs/portal-schema`에 받고 초안을 지운다.
- **표**(모두 `messenger` 스키마, RLS 켜고 정책 `<표>_messenger TO messenger_app`, PUBLIC 회수 — 0012·0016과 같은 꼴):

  | 표 | messenger_app 권한 | 요점 |
  |---|---|---|
  | `channel` | SELECT | 팀·장소 대화방. 기본 4개 시드: 공지(`notice`, `post_policy='owner_desk'`)·데스크·진료실·기공실. 만들기·고치기는 관리 화면(M12)에서 다시 정함 |
  | `channel_device` | SELECT·INSERT·DELETE, UPDATE(`notify_level`) | 채널을 보는 기기·알림 강도 0~3. **`device_id` → `core.device(id)` 외래키**(아래) |
  | `conversation` | SELECT·INSERT, UPDATE(`last_message_at`) | `channel` / `place`(자리↔자리, 사람→자리) / `direct`(직원 1:1). 당사자는 정렬된 쌍 → 같은 둘 = 한 방(`conversation_pair`) |
  | `message` | SELECT·DELETE, INSERT(**`purge_after` 뺀 칸**), UPDATE(`body`, `deleted_at`) | 텍스트 500자, 첨부 없음. `client_id`로 같은 전송 한 건. 지우기 = 본문 NULL + 삭제 시각(**한 방향만, 트리거**) |
  | `conversation_read` | SELECT·INSERT, UPDATE(**`last_read_at`만**) | 공용 상태 = 자리(`device_id`), 개인 로그인 = 사람 기준 읽음 |

- **뷰 `messenger.v_person_directory(person_id, name, job_title)`**(security_barrier, 주인 migrator, PUBLIC 회수, `messenger_app` SELECT만 — `v_place_directory`와 같은 방식, core USAGE 없음): 재직 중(`status='active'`이고 마지막 근무일이 오늘(서울) 전이 아님 — `core.v_staff_directory.active`와 같은 뜻)이며 쓰는 계정(`disabled_at IS NULL`)이 있는 직원, 그리고 직원에 연결되지 않은 원장 계정 한 줄(`person_id = account_id`, 이름·직종 '원장'). 연락처·생년월일·주소·계정 정보는 없다. **§8의 '직원 목록은 필요해지면 포털 API로'를 이번 요청에서 뷰로 바꿈** — 뷰가 API보다 칸을 좁게 고정하고 메신저가 core를 못 읽는 상태(0018)를 그대로 지킨다. 원장 확인은 Q28.
- **`channel_device.device_id` 외래키 — 걸기로 함**: `REFERENCES core.device(id) ON DELETE CASCADE`. PostgreSQL 외래키 검사는 참조되는 표 주인(migrator) 권한으로 돌아서 `messenger_app`에 core USAGE·SELECT를 주지 않아도 된다(`db/test/messenger-chat.test.ts`가 messenger_app 연결로 넣기·없는 기기 거부를 확인). 기기는 지우지 않고 해제(`revoked_at`)만 하므로 행은 남고, 받는 자리 목록은 메신저가 `v_place_directory`와 맞춰 걸러 본다. 메시지 보낸 사람·대화 당사자(`sender_*`, `a_id`/`b_id`, `reader_id`)는 자리·사람이 섞인 기록 칸이라 외래키를 걸지 않았다(요청대로).
- **요청과 다르게 한 것(포털 규칙·보안 쪽으로)**:
  1. `message` INSERT를 칸 단위로 — `purge_after`(보관 기한)는 메신저가 넣거나 고칠 수 없고 늘 기본값. `CHECK (purge_after > created_at)`.
  2. `message` UPDATE(`body`, `deleted_at`)는 '지우기' 한 방향만 — 본문 고치기·되살리기·삭제 시각 바꾸기는 트리거 `messenger.message_soft_delete_only`가 거부(메시지 id와 내용이 할 일·Inbox 링크에서 바뀌지 않게).
  3. `conversation_read` UPDATE는 `last_read_at` 한 칸만(요청은 표 전체). 메신저의 upsert(`DO UPDATE SET last_read_at`)는 그대로 된다.
  4. 사람 목록의 '재직 중'에 마지막 근무일 조건을 더함(요청은 `status='active'`만).
  5. `messenger.todo`(M7 미리 보기)는 만들지 않음 — M7에서 칸을 정해 다시 요청.
- **보관 90일(Q27)**: 포털 문서에는 메신저 메시지 보관 기간 결정이 없다(서버배치 권고안 §4: '메신저 Concept에서 정함', §6 system_notice: '일반 메시지와 같은 기간'). 요청대로 `purge_after DEFAULT now() + interval '90 days'`로 두고 원장 확인을 받는다. 바꾸려면 새 마이그레이션 한 줄 `ALTER TABLE messenger.message ALTER COLUMN purge_after SET DEFAULT now() + interval 'N days'`(이미 있는 행은 그대로, 필요하면 같은 마이그레이션에서 UPDATE). 실제 지우기는 메신저(M11, DELETE 권한), 보관 정책 표는 M11에서.
- **백업**: messenger 스키마 NAS 포함 그대로(0010). `ops.backup_scope`에 `messenger.message` 표 행(기록용, `structure_only=false`) — 환자 이름이 메시지에 섞일 수 있음을 적어 둠. `ops.pg_dump_args()`는 바뀌지 않음.
- 시험: `db/test/messenger-chat.test.ts`(역할 9개 × 권한 매트릭스, 칸 단위 UPDATE·INSERT, RLS·정책·PUBLIC, core 여전히 거부, 기본 채널·대화방, 외래키를 messenger_app으로, 쌍 고유·칸 제약, 90일 기본·보관 기한 못 바꿈, client_id 한 건, 지우기 한 방향, 읽음 upsert, 사람 목록 필터·칸 셋, 백업 범위), `ops/test/backup-scope.test.sh`(실제 pg_dump에 메시지·채널 데이터가 들어감), `ops/test/backup.test.sh`(복원 뒤 채널 4개·사람 목록 읽힘). Kysely 타입 `apps/api/src/db/schema.ts` 다시 만듦(0020 자리 뷰 포함).

### 10.1 덧붙임(2026-10-25) — 메시지 보관 설정·사람 목록 표시, 원장 결정 Q27·Q28 (`0022_messenger_retention_display.sql`)

- **결정**(2026-10-25 08:52 KST, 원장님 답을 메신저 봇이 전달 — `docs/questions.md` Q27·Q28): 보관은 설정 하나(90일 기본 | 영구 보관), 원장만, 설정 화면 자동 로그아웃 옆(0019 꼴), 바꾸면 접속 기록, 새 메시지부터. 사람 목록은 이름은 재직 직원 모두, 직종은 기본 숨김(원장 토글, 기록), '팀장'·'데스크'는 이름 앞 접두어, 원장 두 분은 '대표원장'·'보존과 원장'을 같은 라벨로(하드코딩 '원장' 대신).
- **보관(Q27)**:
  - 설정 `messenger_message_retention_days` = `90`(기본) 또는 `null`(영구 보관). DB(`core.check_setting`, 0008 본문 + 새 키)는 1~3650 정수 또는 null을 받고, API·화면은 90/null 둘만(원장 결정 그대로). 직종 토글 `messenger_directory_show_job_title`(boolean, 기본 false)도 같은 함수에서 형식 검사.
  - `messenger.message.purge_after`: `DROP NOT NULL`, `DEFAULT messenger.message_purge_after_default()` — SQL·STABLE·SECURITY DEFINER(search_path pg_catalog, 주인 migrator, PUBLIC 회수, EXECUTE는 `messenger_app`만). 넣는 순간 설정을 읽어 `now() + N일` 또는 NULL. 설정 행이 없거나 형식이 틀리면 90일(안전한 쪽).
  - **트리거가 아니라 기본값**으로 한 까닭: 복원(pg_dump COPY)은 칸 값을 그대로 넣으므로 기존 기한이 바뀌지 않고, 메신저는 칸 권한이 없어(0021 그대로) 기본값만 쓸 수 있다.
  - 이미 있는 메시지는 손대지 않는다(새 메시지부터). CHECK `message_purge_after_created` = `purge_after IS NULL OR purge_after > created_at`. 색인 `message_purge`는 `WHERE purge_after IS NOT NULL` 부분 색인.
  - **메신저 M11 지우기는 `DELETE … WHERE purge_after <= now()`** — SQL 비교라 NULL(영구 보관)은 저절로 건너뛴다(시험이 확인). 포털 쪽 지우기 작업은 없다.
- **표시(Q28)**:
  - 포털에 직위 칸이 없어 표 `core.person_label`을 새로 둠: `staff_id`(UNIQUE) 또는 `account_id`(UNIQUE, 직원에 연결되지 않은 원장 계정만 — 트리거) 중 하나, `display_prefix`(1~10자, 다듬은 값), `display_name`(1~20자), `updated_at`·`updated_by`. 원장 계정은 접두어 없음. 포털 규칙(0005)대로 `r_owner` SELECT·INSERT·UPDATE + RLS `owner_all`, **삭제 없음**(빈 값 저장 = 없음), 감사 트리거, PUBLIC 회수. 메신저는 이 표를 못 읽는다.
  - 라벨 행이 있으면 그것이 기준. 없으면 접두어 자동: 쓰는 데스크 계정이 있는 직원 = '데스크'(기존 자료에서). '팀장'은 기존 자료에 없어(직종은 '실장' 등) 라벨로 정한다.
  - 뷰 `messenger.v_person_directory`를 다시 만듦(DROP + CREATE — 칸이 늘어 REPLACE 불가). security_barrier, 주인 migrator, PUBLIC 회수, `messenger_app` SELECT만, 연락처·계정 정보 없음. 행 거르기는 0021 그대로.

    | 칸 | 뜻 |
    |---|---|
    | `person_id` | 직원 = `core.staff.id`, 직원 없는 원장 = `core.account.id` (0021 그대로) |
    | `name` | 직원 = 실명. 원장 = 라벨 표시 이름, 없으면 '대표원장' |
    | `display_prefix` | 표시 이름이 정해져 있으면 NULL. 아니면 라벨 접두어(라벨 행이 있으면 그 값, 빈 값 = NULL), 라벨 행이 없으면 데스크 계정 → '데스크', 그 밖 NULL. 원장 줄은 늘 NULL |
    | `display_name` | **화면에 그대로 쓰는 최종 문자열**: 표시 이름 → 그것만(예: '보존과 원장'), 아니면 `접두어 + ' ' + name`(예: '팀장 강노을', '데스크 윤달'), 접두어 없으면 `name`. 정렬 기준 |
    | `job_title` | 설정 `messenger_directory_show_job_title`이 true일 때만 직원 직종, 아니면 NULL. 원장 줄은 늘 NULL |
  - 0021의 `job_title = '원장'`(원장 줄)은 없어짐 — 직종 칸이 아니라 표시 이름으로 보인다.
  - 화면: 설정 '메신저 메시지 보관'·'메신저 사람 목록'(직종 토글, 원장님 표시 이름), 직원 상세 '메신저 표시'(접두어·표시 이름·미리 보기). 모두 원장만, 바꾸면 접속 기록 `setting_changed`(`setting:<키>`, `display_label:staff:<id>`, `display_label:owner:<계정>`, before·after).
- **가짜 데이터**: 두 번째 원장(보존과)은 가짜 직원 '오솔'(치과의사, 입사일 = 시드 날, 출퇴근·연차 기록 없음, 표시 이름 '보존과 원장'). 강노을 '팀장' 라벨. 원장 계정은 라벨 없음 → '대표원장'. 재직 가짜 직원은 9명이 된다.
- 메신저 사본: `docs/portal-schema`에 0022를 받고, 사람 목록은 `display_name`을 그대로 쓰며, 지우기는 `purge_after <= now()`(NULL 건너뜀).
- 시험: `db/test/messenger-retention-display.test.ts`, `db/test/messenger-chat.test.ts`(칸 다섯·대표원장), `db/test/seed.test.ts`, `apps/api/test-db/messenger-display.test.ts`, 웹 단위 `screens.test.ts`, E2E '5e'.
