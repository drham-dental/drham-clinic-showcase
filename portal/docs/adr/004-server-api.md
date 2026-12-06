# ADR 004 — 서버 기능 API (ToDo 4장)

- 상태: 채택 (2026-10-19, `feature/server-api`)
- 근거: Concept §3·§4·§7·§8, 부록 B2·B3·B7, ToDo 4.1~4.12, ToDo 맨 위 결정(QR 카드 출퇴근, 출퇴근 사진 조건 확정, 알바 연차 끄기), ADR 002(문서 충돌), ADR 003(DB)
- 파일: `apps/api/src/` (경로 `routes/`, 계산·저장 연결 `services/`), 보안 도구 `packages/security/`, DB 추가 `db/migrations/0007_server_support.sql`, `0008_messenger_station.sql`

## 1. 요청 한 건이 지나가는 길

```
브라우저(등록된 기기) ─► Caddy(받은 X-Forwarded-For 버림) ─► ① 업무망 IP(설정 시, 실제 접속 주소) ─► ② 다른 사이트 요청 거부(Origin)
   ─► ③ 기기 쿠키 확인(미등록이면 "등록되지 않은 기기"만, 접속 기록)
   ─► ④ 세션 쿠키 확인(기기 종류별 무조작 시간·최대 수명(원장실 PC의 원장만 로그아웃까지, 그 밖 12시간)·잠금·퇴사 → 즉시 끝냄)
   ─► ⑤ 경로가 역할 확인(원장 첫 설치·데스크 첫 비밀번호 전에는 거부)
   ─► ⑥ 트랜잭션: SET LOCAL ROLE r_owner|r_desk|r_staff + 요청 문맥(계정·직원·기기·세션)
   ─► DB 권한·행 수준 보안·트리거가 한 번 더 막는다
```

- 앱 코드에 실수가 있어도 ⑥의 DB 규칙이 막는다(P7·P8은 경로 검사와 DB 양쪽에서 시험).
- 로그인 전 단계(기기 등록, 로그인, 키오스크 출퇴근)는 역할 없이 `app_login`의 최소 권한으로만 실행한다.

## 2. 인증과 기기

| 항목 | 결정 | 근거 |
|---|---|---|
| 기기 토큰 | 무작위 32바이트, HttpOnly·Secure·SameSite=Strict 쿠키, DB에는 HMAC(서버 비밀값)만 | ToDo 4.4, 부록 B3-19 |
| 기기 등록 | 사람이 옮겨 적는 8글자 일회용 코드(24시간). 처음 입력한 브라우저만 등록, 재사용 거부(O4). `cli enroll-code`가 설치 코드도 만든다 | ToDo 4.4 |
| 세션 | 서버 저장(쿠키는 무작위 토큰, DB에는 HMAC). 무조작 시간은 설정 `auto_logout_seconds`(원장이 설정 화면에서 조절, 0 = 없음. 기본 원장실·데스크 0, 진료실·체어·상담실 PC 개인 로그인 60초, 출퇴근 태블릿 60초. **개인 직원 로그인(role staff)은 출퇴근 태블릿 말고 모든 자리에서 개인 로그인 시간(station 칸, 0이면 60초)** — 판단은 DB `core.idle_seconds_for(용도, 역할)` 한 곳, 포털 API·메신저 세션 확인 공용(0052, 정리안 D) — 2026-10-24 22:20·22:21 원장 결정, ADR 006 §9.1. 최대 수명은 따로 — 원장 계정 + 원장실 PC(`owner`)만 로그아웃·취소까지, 그 밖은 12시간(2026-11-26 원장 결정 Q3))를 **서버가** 강제(P6). 비밀번호·PIN·OTP가 바뀌면 그 요청의 세션(`app.session_id`)만 남기고 같은 계정의 다른 세션을 DB 트리거가 끝냄(0050). 원장 설정 "다른 모든 기기에서 로그아웃"(`POST /api/account/sessions/revoke-others`) | ToDo 4.2 |
| 비밀번호·PIN | argon2id(19MiB, 2회). 실패 횟수는 오류를 내기 **전에** 커밋(트랜잭션이 되돌리지 않게) | ToDo 4.2 |
| 잠금 | 직원 PIN·데스크: 5회 → 원장만 해제(P5). 원장: 5회 → 15분(ADR 002 C18) | Concept §8.3, Design v4 |
| 원장 OTP | TOTP(30초, ±1칸), 같은 코드 재사용 거부. 비밀은 서버 비밀값에서 만든 키로 AES-256-GCM 암호화 저장. 휴대폰 분실 대비 복구 코드 10개(해시만, 한 번씩) | ToDo 4.3 |
| 첫 설치(O3) | admin/12345 → ① 비밀번호(12자 이상·영문+숫자·금지 목록) ② OTP(6자리 확인 성공해야 저장) ③ 복구 코드 확인 → 완료. 그 전에는 다른 모든 API가 `setup_required` | ToDo 4.3 |
| 데스크 첫 비밀번호 | 원장이 정해 준 비밀번호는 바꾸기 전까지 다른 기능 거부 | 같은 취지 |
| 추측 공격 | 계정 잠금과 별도로 IP별 요청 횟수 제한(등록 코드 10회/10분, 로그인 30회/10분) | 부록 B3 |
| 본인 PIN·비밀번호 변경 | 직원·데스크는 계정 표 수정 권한이 없어 **본인 행만 바꾸는 DB 함수**(`core.change_own_pin/password`)로 | 최소 권한 |

## 3. 연차·출퇴근 처리

- **계산은 항상 엔진**(`@dental/engine`)이 한다. 서버는 DB에서 그 직원의 자료를 모아 넘기고(`services/leave.ts`), 결과를 저장·표시만 한다.
- **신청 검사(S2)**: 대기분까지 반영한 `checkRequest`. 같은 직원의 신청·승인·발생 작업은 직원별 잠금(`pg_advisory_xact_lock`)으로 한 번에 하나씩.
- **일괄 승인(S3)**: 한 트랜잭션. 엔진이 '승인했다고 가정한' 계산에서 문제가 하나라도 나오면 아무것도 바꾸지 않는다. 승인과 동시에 통장에 `use` 기록(엔진 멱등 키 그대로).
- **승인 건 취소**: 원장만. 통장 기록은 지우지 않고 `correction`(반대 부호)을 더한다.
- **제62조 일괄 차감**: 합의서 없으면 409 + 확인 요구(S8). 연차가 부족하면 차감하지 않고 `leave.art62_paid_off`에 '유급 휴무(합의서 제5조)' 기록(S16). 같은 날 다시 실행해도 중복 없음.
- **매일 발생 작업(4.11)**: 서버 기동 시 1회 + 매일 00:10(서울). 직원마다 별도 트랜잭션, 통장에 없는 키만 `ON CONFLICT DO NOTHING`. 한 직원 자료 문제는 그 직원만 실패로 기록(이름 대신 해시). 실행 기록은 `leave.accrual_run`, 원장 홈에서 경고.
- **공식 공휴일(0045)**: 받아 오기는 호스트 `dental-holiday-fetch.timer`(부팅 + 매주 월요일 03:10 서울, 최대 15분 흩어짐). `curl`은 `calendar.google.com`의 한국 공휴일 iCal만, 키 파일 `/etc/dental/kasi-holiday-api.key`(root 600)가 있으면 `apis.data.go.kr` 특일정보만. 크기·형식·한국어 공휴일 이름을 확인한 뒤 `/var/lib/dental/holidays`에 둔다. 앱은 그 폴더를 읽기 전용으로 마운트하고, 기동 때 한 번 넣은 뒤 그 폴더의 파일이 바뀔 때(원자적 교체 포함) 넣는다. 월요일 04:10·한 시간 간격은 없다. `HOLIDAY_FETCH_NETWORK` 기본 0. 앱 컨테이너 나가기(forward)는 열지 않는다. 프록시 허용 목록에 그 두 도메인만 추가한다. 있는 날짜는 지우지 않고, 새 날짜만 넣거나 비어 있는 이름만 채운다. 그 해 공휴일이 처음 생기면 원장 알림. 이미 넣은 2026~2027 시드는 `core.calendar_day`로 복사하지 않아 기존 연차 계산은 그대로다. 새로 넣는 공식 공휴일만 `calendar_day.public_holiday`에도 넣어 그 뒤 소정근로일과 맞춘다. 진료일수(월~금 − 공식 공휴일 − 휴진)는 `kr_public_holiday`를 직접 본다. 토요일을 진료일로 표시하는 칸은 없어서 토요일은 세지 않는다.
- **연차 달력 범위**: 2026년 1월부터. 끝은 다음 해 12월, 공휴일·휴진이 더 뒤까지 있으면 그 해 12월(`GET /api/calendar/span`). 그 사이 빈 달도 그린다. 달 고르기는 해를 묶음에 한 번만 보이고 항목은 `11월`. 연차 달력 API는 기간으로 자르지 않는다.
- **출퇴근**: 시각은 DB 서버 시각(C6). 휴게 공제·경고·주 15시간은 엔진(`computeWorkDay`, `checkFifteenHours`). 보정은 원본을 두고 이력 추가, 데스크는 '확인 대기'(S14).
- **출퇴근 사진**: 헤더만 읽어 JPEG/WebP·640×480·200KB 이하만 받는다(얼굴 검출·특징 추출 없음). 파일은 `dataDir/photos/YYYY/MM/무작위.jpg`(권한 600), DB가 거부하면 파일도 지운다. **찍은 기기에서만** 붙일 수 있게 DB 트리거에 기기 확인을 더함(0007). 원장 열람은 DB 함수(열람마다 접속 기록), 응답은 `no-store`. 파기는 `cli purge-photos`(ops_writer).

## 4. 오류와 기록

| 종류 | 응답 | 기록 |
|---|---|---|
| 입력 형식 | 400 + 틀린 칸 이름 | — |
| 규칙 위반(DB 트리거·제약의 한국어 메시지) | 409 그대로 | 감사 기록(트리거) |
| 권한 | 403 | 미등록 기기·로그인 실패·잠금은 접속 기록 |
| 직원 자료 문제(엔진 입력 오류) | 409 `data_problem` + 고칠 곳 안내 | `ops.error_log` warn |
| 예상하지 못한 오류 | 500 일반 안내 | `ops.error_log` error: 메시지의 숫자·날짜·이메일·id 가림, 직원은 해시(부록 B7-35) |

- 로그(pino)는 쿠키·PIN·비밀번호·OTP·생년월일·주소 칸을 자동으로 가린다.

### 4-1. 오류 코드 목록 (2026-11-26 리뷰 수정 1차 보충)

응답 본문은 `{ code, message, details? }`. 화면은 `message`(한국어)를 그대로 보이고, 분기는 `code`로 한다. 아래는 코드에 실제로 있는 값 전부(`apps/api/src/errors.ts`·각 routes).

| 상태 | code | 언제 | 기록 |
|---|---|---|---|
| 400 | `invalid_input` | 입력 형식·범위(날짜 400일 밖 등). DB `22P02` 등 형식 오류도 이 코드 | — |
| 400 | `wrong_password` · `wrong_otp` | 비밀번호·PIN 변경, OTP 등록·원장 재확인에서 지금 값이 틀림 | 원장 재확인 실패는 계정에 횟수 기록(0050) |
| 400 | `invalid_code` | 기기 등록 코드가 틀림 | 접속 기록 |
| 400 | `bad_reports_target` | 보고서 문에 넘어온 주소가 형식 밖 | — |
| 401 | `login_required` | 로그인이 필요한 API를 세션 없이 부름 | — |
| 401 | `session_expired` | 무조작·최대 수명 초과, 로그아웃·취소된 세션 | — |
| 401 | `login_failed` | 퇴사·비활성·없는 계정, 틀린 비밀번호·PIN(잠금 전) | 접속 기록 `login_failed` |
| 401 | `otp_required` | 설치를 마친 원장이 OTP·복구 코드 없이 로그인 | — |
| 403 | `outside_lan` | 접속 주소가 업무망(`LAN_CIDRS`) 밖. 주소는 Caddy 고정 주소가 보낸 헤더만 믿고 판단(PR-1) | — |
| 403 | `cross_origin` | GET·HEAD가 아닌 요청의 `Origin`이 이 서버와 다름 | — |
| 403 | `unregistered_device` | 기기 토큰이 없거나 해제된 기기 | 접속 기록 `unregistered_device` |
| 403 | `display_read_only` | 대기실 TV에서 허용 목록 밖 API | — |
| 403 | `setup_required` · `password_change_required` | 원장 첫 설정 3단계 전 / 데스크 첫 비밀번호 변경 전 | — |
| 403 | `forbidden` | 역할·자리 권한 밖. DB `42501`(RLS·권한 거부)도 이 코드 | 민감 기능은 접속 기록 |
| 404 | `not_found` · `no_otp` · `no_photo` | 대상 없음 / OTP 미등록 / 사진 없음 | — |
| 409 | `rule_violation` | DB 트리거·CHECK의 한국어 규칙 메시지 | 감사 기록(트리거) |
| 409 | `duplicate` · `overlap` · `reference` · `location_taken` | 유일 색인 / 기간 겹침(EXCLUDE) / 외래 키 / 기기 자리 겹침 | — |
| 409 | `request_rejected` · `not_eligible` | 연차 규칙(잔여·휴일·한 날 한 건 등, 엔진 `checkRequest`) / 보상반차 자격 | — |
| 409 | `data_problem` | 직원 자료(근로조건 등) 때문에 엔진이 계산 못 함 | `ops.error_log` warn |
| 409 | `pin_change_required` | 처음 받은 PIN을 아직 안 바꿈 | — |
| 409 | `too_late` · `already_cancelled` | 출퇴근 5초 취소 시간 지남 / 이미 취소됨 | — |
| 409 | 그 밖 업무 코드 | `art62_day`, `not_pending`, `cannot_approve`, `approved_owner_only`, `past_owner_only`, `past_date`, `not_working_day`, `agreement_not_valid`, `already_retired`, `retired`, `retired_history`, `not_retired`, `future_last_day`, `first_term`, `same_start`, `no_current_term`, `not_active`, `current_device`, `code_used`, `setup_done`, `steps_first`, `password_first`, `otp_not_started`, `use_setup` — 메시지가 고칠 방법을 말함 | — |
| 410 | `code_expired` | 기기 등록 코드 유효 시간 지남 | — |
| 423 | `locked` | ① 직원 PIN 5회(원장만 해제) ② **데스크 계정 비밀번호 5회(`locked_at`, 원장만 해제)** ③ 원장 로그인 5회 → 15분 ④ 원장 OTP 재확인 5회 → 15분(0050) | 접속 기록 |
| 429 | `too_many_attempts` | 로그인 시도(접속 주소당 10분 30회)·등록 코드(접속 주소당 10분 10회)·출퇴근 스캔(기기당 분당 120회)·**한 기기 PIN 실패 10분 10회**(PR-4) 초과 | — |
| 503 | `reports_unavailable` | 보고서 단언 열쇠 파일이 없거나 비어 있음(앱·`/health`는 정상) | — |
| 500 | `server_error` | 예상하지 못한 오류 | `ops.error_log` error |

- 접속 기록(해시 사슬)에 남는 일: 로그인·로그아웃·실패·잠금·해제, 민감 정보 열람, **사진 열람**, **내보내기**, 설정 변경, 기기 등록·해제, 미등록 기기 접근.

## 5. 도구 선택

| 항목 | 선택 | 이유 |
|---|---|---|
| DB 접근 | Kysely 0.29 + `kysely-codegen`으로 만든 타입(`apps/api/src/db/schema.ts`, `pnpm --filter @dental/db types`) | SQL에 가깝고 타입 검사. ORM의 숨은 질의 없음. 날짜(date)는 문자열 그대로(자정 밀림 방지) |
| 입력 검증 | zod 4 | 쉬운 한국어 오류 |
| 엑셀 | **직접 만든 작은 xlsx 작성기**(`src/xlsx.ts`, Node 기본 zlib만) | 표 2종만 필요. 큰 라이브러리(의존성 수십 개)를 폐쇄망 서버에 들이지 않음. 글자는 텍스트 칸으로만 넣어 수식이 실행되지 않음 |
| 일정 | 연차 00:10(앱). 공휴일 받기는 호스트 월요일 03:10, 넣기는 기동 한 번과 공휴일 폴더의 파일이 바뀔 때 | 앱은 파일을 읽기만 함. 키는 호스트 `/etc/dental/kasi-holiday-api.key`(없어도 됨) |
| 쿠키·IP | 직접 작성(`src/http.ts`) | 필요한 기능이 작음 |

## 6. 2026-10-19 추가 결정 반영 (0008)

| 결정 | 반영 |
|---|---|
| Q17 퇴근 뒤 같은 카드 | '이미 퇴근 완료' 안내, 출퇴근·확인 대기 기록 모두 만들지 않음. 재출근 등 예외는 원장 전용 `POST /api/attendance/manual-entry`(확인된 보정 기록으로 추가, 원본 보존, 사유 필수) |
| Q18 카드 재발급 | 사유(분실·파손·기타) 기록, 기존 카드 즉시 무효, 새 카드에 `replaces_id`(대신하는 카드)·발급자. 한 카드는 한 번만 대신됨 |
| 출퇴근 사진 동의서 | 양식 `docs/출퇴근사진_동의서_초안.md`(판 `2026-10-초안`). 유효한 동의가 한 명도 없으면 사진 기능을 켤 수 없음(DB 설정 검사) |
| Q16 알바 연차 | 보류: 연차 숨김·근무시간 집계만, 엔진은 설정으로 꺼 둔 채 유지(코드 변경 없음) |
| 4.13 공용 PC | 기기 용도 `station` + 위치(필수, 등록 코드에서 물려받음, 원장이 변경). 세션에 위치를 DB가 복사. 자동 로그아웃 60초. 원장·데스크 로그인과 출퇴근 스캔은 거부, 직원 PIN 로그인만 |
| 4.13 메신저 역할 | `messenger_app`: `core.v_staff_directory` 읽기, `core.messenger_session(토큰 지문)`(읽기만, 앱과 같은 유효성 규칙), `messenger` 스키마 사용. 그 밖의 core·연차·출퇴근·사진·운영 표는 권한 없음 |
| 큰 파일은 NAS | 서버에는 텍스트만. 파일 첨부 API·표를 만들지 않음(요청 본문 상한 256KB, 예외는 30일 보관 저해상도 출퇴근 사진뿐) |
| 7.3 바깥 연결 | `ops/egress-allowlist.conf`에 메신저 중계 수신함(443) 1건 추가. 7장 install.sh가 읽음 |

## 7. 이번 단계에서 하지 않은 것 / 다음 단계

- 화면(ToDo 5장). 인쇄용 화면은 같은 API 응답으로 5장에서 만든다(ToDo 4.10).
- HTTPS·업무망 방화벽은 Caddy·설치 스크립트(ToDo 7장). 사진 폴더 권한·볼륨, 파기 작업 예약(cron)도 7장.
- 알바 연차: 원장 결정으로 보류(questions Q16). 설정이 꺼진 동안은 계산도 하지 않는다(켜면 입사일부터 따라잡음).
- 메신저 자체 표(대화방·메시지 등)와 중계 수신함 연결은 메신저 모듈 작업에서.

## 첫 로그인 PIN 변경 강제 (2026-10-28 원장님)

- 원장님이 정해 준 PIN(직원 등록·PIN 초기화)은 `pin_is_initial=true`. 이 상태로 로그인한 직원 세션은 PIN 변경만 쓸 수 있다.
- `POST /api/auth/staff` 응답에 `pinIsInitial`(boolean). `GET /api/auth/me`의 `account.pinIsInitial`도 같다.
- 첫 PIN 세션이 다른 /api를 부르면 **409 `pin_change_required`** ("처음 받은 PIN을 먼저 본인 PIN으로 바꿔 주세요."). 열려 있는 것: `/api/account/pin`, `/api/auth/me`, `/api/auth/logout`, 로그인, `/api/kiosk/*`·`/api/device/*`(출퇴근은 세션이 아니라 기기·PIN·QR로 동작해 계속 됨).
- `POST /api/account/pin` `{ currentPin, newPin, newPinConfirm }`(4자리). 400: 두 번 다름(`details.problem='mismatch'`), 지금과 같음(`same`), 약한 PIN(`weak` — 같은 숫자 반복, 오르내리는 연속(1234·4321·0123·9876), 두 자리 반복(1212), 1004·2580 계열 등 흔한 번호). 지금 PIN이 틀리면 401(5회 잠김 규칙 그대로). 성공하면 `pin_is_initial=false`, 접속 기록 `pin_changed`.
- 웹 화면: `https://192.0.2.10/account/pin` (선택 `?next=/me` — 바꾼 뒤 갈 화면). 직원 로그인(PinPad) 뒤 첫 PIN이면 자동으로 이 화면, 지금 PIN은 방금 누른 PIN을 그대로 씀. 기기별 무조작 자동 로그아웃(진료실 PC 60초)은 이 화면에도 그대로.
- **메신저 봇**: 로그인 응답 `pinIsInitial=true`이거나 어떤 호출이 409 `pin_change_required`면, 직원에게 "처음 받은 PIN을 먼저 바꿔 주세요 — 진료실 PC 또는 데스크에서 https://192.0.2.10/account/pin" 안내. 봇에서 PIN을 받거나 대신 바꾸지 않는다.
- 원장 PIN 초기화(`/api/staff/:id/pin-reset`)는 계속 `pin_is_initial=true`로 만들어 이 규칙이 다시 적용된다.
