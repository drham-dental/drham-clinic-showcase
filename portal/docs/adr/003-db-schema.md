# ADR 003 — DB 설계 (PostgreSQL 18)

- 상태: 채택 (2026-10-19, ToDo 3장)
- 근거: Concept §7·§8·부록 B2·B3·B5, ToDo 3.1~3.8, ToDo 맨 위 결정(QR 카드 출퇴근, 출퇴근 사진 확인, 알바 연차 끄기)
- 파일: `db/migrations/0001~0005_*.sql`, 실행기 `db/src/migrate.ts`, 역할 만들기 `db/src/bootstrap.ts`, 가짜 데이터 `db/seed/`

## 1. 모듈별 스키마

| 스키마 | 내용 |
|---|---|
| `core` | 직원, 민감 정보(분리), 근로조건 이력, 계정·복구 코드·세션, 기기·등록 코드, 설정, 달력, 개인정보 동의서 |
| `leave` | 제62조 합의서, 출근율 예외, 연차 신청, **연차 통장(추가 전용)**, 사용 촉진 기록, 매일 작업 기록 |
| `attendance` | 출퇴근 카드(QR·RFID), **출퇴근 원본(추가 전용)**, 5초 취소, 사진 참조, 휴게 미사용 요청, 수정 이력 |
| `ops` | 감사 기록, **접속 기록(해시 사슬)**, 상태·백업·복원 시험·에러, 명령 대기열 |
| `inventory`·`revenue`·`patient` | 이름만 예약, 권한 없음 |
| `meta` | 마이그레이션 적용 기록(실행기가 만듦) |

## 2. 역할(DB 계정)

| 역할 | 접속 | 권한 |
|---|---|---|
| `migrator` | 예 | 모든 표의 주인. 마이그레이션만. 역할 생성·보안 우회 불가 |
| `app_login` | 예 | 앱 서버. 스스로는 로그인 전 단계 최소 권한(계정 조회, 세션, 키오스크 출퇴근 함수)만. 요청마다 `SET LOCAL ROLE`로 아래 셋 중 하나만 씀(NOINHERIT) |
| `r_owner` / `r_desk` / `r_staff` | 아니오 | 원장 / 데스크 / 직원 본인 권한 (Concept §3.2 권한표) |
| `ops_writer` | 예 | 호스트 감시·백업 스크립트. ops에 쓰기만, 사진 파기 함수 실행 |
| `backup_reader` | 예 | pg_dump용 전체 읽기(행 수준 보안 무시), 쓰기 불가 |

- 비밀번호는 설치 스크립트가 서버에서 무작위로 만든다(저장소에 없음). 개발용 DB(`pnpm db:up`)는 개발 전용 고정값.
- **삭제(DELETE) 권한은 어느 업무 역할에도 없다.** 퇴사는 상태 변경, 잘못된 기록은 정정 기록 추가.

## 3. 행 수준 보안(RLS)과 민감 정보

- 요청 문맥: 앱이 트랜잭션마다 `app.account_id`, `app.staff_id`, `app.device_id`를 설정하고 정책이 이를 읽는다.
- 생년월일·성별·주소·이력·퇴직 사유는 `core.staff_private`로 분리: 원장 전체, 직원 본인만, **데스크는 표 권한 자체가 없음(P7)**.
- 직원 역할은 통장·신청·출퇴근 모두 본인 행만 보인다(P8). 동료는 `leave.calendar`(이름·날짜·종일/반차·상태)와 `core.staff_names`(이름)만.
- 데스크(2026-11-26 리뷰 수정 1차 PR-2로 바뀜): 명부는 이름·직종·연락처(결정 ⑥)·재직 상태만(`core.staff` 열 단위 권한, 아래 줄 — 3-e·10-e). **연차 대리 신청 권한은 없다**(대리는 중간관리자 개인 로그인만, 0052 — 연차 표의 데스크 정책은 데스크 본인 행만). 출퇴근 보정은 '확인 대기'가 원칙이지만, **근로시간 합산(시급, `hourly_hours_sum`) 직원의 보정은 API가 바로 `confirmed`로 넣는다**(`routes/attendance.ts`, 원장은 월 합계 화면에서 확인). 일당 직원 출근 표시(`attendance.day_mark`)는 데스크·원장. 승인·확정 칸은 권한이 없다.
- 연락처(`core.staff.phone`) SELECT: 원장·데스크는 모든 행, 직원(`r_staff`, 중간관리자 포함)은 **본인 행만**(동료 행을 읽던 `staff_proxy_read_*` 정책은 0052에서 지움), 메신저(`messenger_app`)·대기실 TV(`r_display`)·`app_login`은 표 권한 없음. 리뷰 수정 1차에서 새로 준 연락처 권한은 없다.
- **데스크가 읽는 직원 칸(2026-11-26 리뷰 3-e·10-e, 0052 9)**: `core.staff` 는 열 단위 권한으로 `id·name·job_title·phone·status`(명부)와 `daily_attendance·hourly_hours_sum`(일당 출근 표시·시급 직원 보정 대상 고르기)만 SELECT. 입사일·연차 없음·겹침 제외·보상반차 대상·중간관리자 표시·마지막 근무일·등록 시각은 표 권한이 없다. 데스크 계정에 연결된 본인 행은 정의자 함수 `core.own_staff_row()`(본인 한 줄)로만 읽는다. API `/api/staff`·`/api/staff/:id`(다른 직원)는 원장이 아니면 `id·name·job_title·phone·status` 다섯 칸만 준다.
- **데스크와 근로조건 표(`core.work_term`, 0052 10)**: 데스크 공용 계정은 계정에 연결된 **본인 행만** 읽는다(정책 `desk_read_own`). 다른 직원의 주 소정근로시간·요일별 시간·고용형태는 표로 읽지 못한다. 근로조건이 필요한 화면과 받는 값:

  | 화면(역할) | API | 근로조건이 필요한 이유 | 데스크가 다른 직원에 대해 받는 것 |
  |---|---|---|---|
  | 근로시간 합산(데스크·원장, `/hourly-work`) | `GET /api/hourly-work` → `workDays` | 근무표 휴게 공제, 휴게 미사용 요청 가능 날(정확히 4시간) | `attendance.desk_schedule_days`: 날짜·`four_hour_day`·`break_minutes`만 → 결과(하루 공제·실근로·합계)는 원장과 같음 |
  | 주간 근무시간(원장 화면 `/owner/hours`, API 는 데스크도 다른 직원 조회 가능) | `GET /api/attendance/week?staffId=` → `weekReport` | 위 두 값 + 주 15시간 판정(계약) | 위 함수 + `attendance.desk_below_fifteen_hours`(주 15시간 미만인가만). 응답의 `scheduledMinutes`·`scheduledWeekMinutes` 는 null, `fifteenHours` 는 `belowFifteenHours·leaveApplies·actualAverageMinutes·contractReviewWarning·message`(계약 시간 값 없음) |
  | 본인 홈(직원·데스크 계정 본인, `/me`) | `GET /api/attendance/week`(본인) | 이번 주 남은 소정근로 | 본인 근로조건 그대로(행 수준 보안) |
  | 본인 연차·본인 상세(데스크 계정 본인) | `/api/leave/me`, `/api/staff/:본인` | 연차 계산 | 본인 행 그대로 |
  | 출근일수(일당)·자동 출석·출퇴근 보정 | `/api/daily-attendance`, `/api/lan-attendance`, `/api/attendance/corrections` | 쓰지 않음 | — |
  | 원장 화면(명부·직원 상세·근로조건·연차·내보내기·대시보드·메신저 원장 요약) | 원장만 | — | — |

  두 함수는 원장·데스크 계정만 부를 수 있고(직원 역할 거부), 기간은 63일 이내. 시험 `apps/api/test-db/desk-work-term.test.ts`.
- **중간관리자 대상 목록**: `leave.proxy_targets()` 는 `id·name·job_title·leave_target(연차 없음·단시간이 아닌 재직자)·compensatory_half_day_eligible` 만. 주 소정근로시간·연차 없음 값 자체는 주지 않는다.

## 3-1. DB가 실제로 막아 주는 범위와 한계 (2026-11-26 리뷰 수정 1차)

'화면·API·DB 세 겹'의 DB 겹은 **앱이 고른 역할과 앱이 넣은 문맥을 믿는다**. 앱의 실수는 막지만 앱 서버가 뚫린 경우는 막지 못한다.

| 한계 | 내용 |
|---|---|
| `SET ROLE r_owner` | `app_login`은 요청마다 `SET LOCAL ROLE`로 `r_owner`·`r_desk`·`r_staff` 중 하나가 된다. 원장 역할도 고를 수 있으므로, 앱 서버를 장악하면 원장 권한이다 |
| `app.*` 세션 변수 | `app.account_id`·`app.staff_id`·`app.device_id`·`app.session_id`·`app.holiday_sync`·`app.comp_converting` 등은 앱이 `set_config`로 넣는 값이다. DB는 진위를 확인하지 않는다(신원 확인은 앱의 세션 쿠키·기기 토큰 몫) |
| API만 검사하는 규칙 | 신청 날짜 400일 이내, 직원·대리 신청의 선사용 금지(잔여 초과 — 엔진 `checkRequest`), 보상반차 조건(그 주 휴일·휴진·제62조 대체일·본인 연차·중복 — 엔진 `checkCompensatoryEligibility`), 중간관리자의 **자리 조건**(데스크·원장실 자리 — `apps/api/src/leave-roles.ts` 한 곳). DB 제약·트리거가 없어 다른 경로로 넣으면 들어간다 |
| DB가 막는 것(예) | 통장 추가 전용·같은 기록 정정 한 번(0053), 한 날 한 신청(`request_one_active_per_day`), 근로조건 기간 겹침, 민감 표(`staff_private`) 권한, 역할별 행 범위(RLS), 대리 신청 자격(직원 표시 + 개인 직원 계정 — 0052), 공식 공휴일은 갱신 트랜잭션만(0045) |

그래서 앱 서버를 지키는 장치(Caddy 고정 주소만 믿기 — ADR 004, 읽기 전용 컨테이너, 앱은 DB 관리자 비밀번호를 모름 — ADR 007)가 DB 권한과 같이 중요하다.

## 4. 기록은 지우지 않는다

| 표 | 방식 |
|---|---|
| `leave.ledger` | UPDATE·DELETE·TRUNCATE를 트리거로 막음(표의 주인도 — 예외는 §4-1 원장 승인 삭제뿐). 정정은 반대 부호 `correction` 기록. `entry_key` = 계산 엔진 멱등 키(유니크) |
| `attendance.punch` | 원본 추가 전용. 취소는 `punch_cancel`, 수정은 `attendance.correction`(사유 필수, 데스크는 대기 → 원장 확인, 확인 뒤 변경 불가). `attendance.daily_record` 뷰가 원본과 확인된 수정을 나란히 보여 줌 |
| `ops.audit_log` | 공통 트리거 하나로 변경 전/후 JSON, 접속 계정·권한·앱 사용자·기기 기록. 해시·OTP 비밀은 복사하지 않음 |
| `ops.access_log` | 추가 전용 + 해시 사슬(각 행 hash = sha256(직전 hash ‖ 내용)). 잠금 후 id를 매겨 id 순서 = 사슬 순서. `ops.verify_access_log_chain()`이 변조·삭제 위치를 찾음(O2) |

## 4-1. 보관·파기 예외 (원장 결정 Q29, 0054)

위 '지우지 않는다'의 예외는 아래 세 정의자 함수뿐이다. 앱 역할(r_owner 포함)에는 표 DELETE·UPDATE 권한을 주지 않는다.

- **파기 문 `ops.retention_gate`**: 함수가 자기 트랜잭션(xid) 안에서만 '이 표·이 동작'을 열고, 끝나면 닫는다(실패하면 되돌려져 사라짐). 공통 트리거 `ops.prevent_change()`(와 자동 출석 `lan_presence_guard`)는 문이 열린 표·동작만 통과시키고, 그 밖에는 예전 문구 그대로 거부한다. TRUNCATE 는 언제나 거부. 앱 역할은 문 표를 쓸 수도, 문을 여는 함수를 부를 수도 없다.
- **① 접속 기록 기간 삭제 `ops.purge_access_log(기준 시각)`**: 설정 `access_log_retention_days`(730 미만이면 730)보다 오래된 줄 가운데 **기간 안 가장 앞 줄보다 id 가 작은 줄만** 지운다 → 언제나 사슬의 앞부분만 사라지고, `verify_access_log_chain()`은 남은 첫 줄의 `prev_hash`를 믿고 이어 검사하므로 통과한다(0001:141). 사슬 잠금(7302027)을 같이 잡는다. 지운 건수·기준 시각을 `access_log_purged` 한 줄로 남긴다(남은 사슬 끝에 붙음).
- **② 변경 기록 가림 `ops.mask_retired_audit(기준 시각)`**: 마지막 근무일 3주년(서울 날짜)이 지난 퇴사자의 `core.staff_private` 감사 줄에서 `address`·`birth_date` 값만 `"가림"`. 다른 칸은 그대로, 이미 가린 칸·빈 칸은 건드리지 않음(멱등). 가린 사실은 `audit_private_masked`(직원 id·줄 수만)와 `ops.staff_retention_case.audit_masked_at`. 접속 기록 `detail` 은 고치지 않는다(사슬이 끊김).
- **③ 원장 승인 삭제 `ops.erase_retired_staff(직원, 기준 시각)`**: 원장 계정 문맥(`core.current_account_role() = 'owner'`)에서만. 일일 작업(계정 없는 r_owner 문맥)으로는 부를 수 없다. 그 직원의 민감 정보·근로조건·연차·출퇴근·자동 출석·카드·동의·표시 이름·세션·복구 코드를 지우고, `core.staff` 행과 계정 행은 남겨 이름('삭제된 직원')·전화·로그인 정보만 비운다(다른 직원 기록의 '처리한 사람' 외래키가 깨지지 않게). 삭제로 새로 생긴 민감 정보 감사 줄도 곧바로 가린다. 결과는 `ops.staff_retention_case`(status `erased`, 승인자·시각·표별 줄 수)와 `retention_staff_erased` 접속 기록. 지운 기록은 고치거나 지울 수 없다.
- **일일 작업 `ops.run_retention(기준 시각)`** = 알림 갱신(`refresh_retention_cases`) → ② → ①. 앱 scheduler 00:10(서울) 연차 작업 뒤 + 기동 시 한 번. 새 타이머 없음. 다시 입사하거나 마지막 근무일이 바뀌어 대상이 아니게 된 알림은 거둔다.
- 백업 파일(ADR 007)은 건드리지 않는다. 운영 DB에서 지운 내용도 그 전 백업 안에는 백업 보관이 끝날 때까지 남는다(Q29 ④).

## 5. 출퇴근 (ToDo 결정: QR 카드, 사진 확인)

- **카드 토큰**: QR(또는 RFID)에는 개인정보 없는 무작위 토큰만. DB에는 SHA-256 해시만 저장 → DB가 유출돼도 카드 위조 불가. 그 대가로 **카드 다시 인쇄 = 재발급**(기존 카드 무효)이다(Q18).
- **찍기 함수** `attendance.record_punch(방식, 토큰, 직원, 기기)`: 시각은 서버 시각만, 그날 첫 스캔 = 출근 / 다음 = 퇴근, 같은 직원 60초 안 재스캔 무시(설정), 퇴사자 거부. 결과 `recorded / duplicate_ignored / already_complete / unknown_card / inactive_staff`. 방식은 `qr / pin(예비) / rfid(확장)`.
- **5초 취소** `attendance.cancel_punch`: 같은 기기에서, 설정한 초 안에서만. 원본은 남음.
- **사진**: 0006에서 조건을 확정 반영했다(아래 §5-1).
- **휴게 미사용 요청**: 2026-12-10 이후 날짜, 본인 PIN 확인(`self_pin`)만, 날마다 1건.

## 5-1. 출퇴근 사진 조건 (0006, ToDo 결정 '출퇴근 사진 조건 확정' · legal-check '출퇴근 사진 촬영')

| 조건 | DB에서 지키는 방법 |
|---|---|
| 직원별 선택 동의·거부·철회 기록 | `core.privacy_consent`: decision(동의/거부), 동의서 판, 동의한 보관 기간(최대 30일), 원본 보관 위치, 스캔본 위치(`consents/…`), 철회일·철회 기록자·시각. 동의에는 원본 위치 필수 |
| 동의한 직원만 촬영 | `record_punch` 결과의 `photo_required` = 기능 켜짐 + 유효한 동의 + 카드 스캔. 사진 저장 트리거가 기능·동의·카드 스캔·찍은 뒤 2분 안을 다시 확인 |
| 거부·철회자 = PIN + 원장 확인 | 사진 없는 출퇴근(PIN, 또는 기능 켜짐인데 동의 없는 카드 스캔)은 `attendance.punch_review`에 '원장 확인 대기'로 자동 등록, 원장만 확인 표시(확인자·시각) |
| 30일 실제 파기 | 보관 기한 = 촬영 + min(설정, 동의서 기간). `photo.purge_due()`가 매일 파기 표시 + 지울 파일 목록(호스트가 파일 삭제). 기한 연장·파기 취소·삭제 불가. 설정을 동의서보다 늘리면 저장 거부 |
| 철회 시 즉시 파기 | 철회를 기록하는 순간 그 직원의 남은 사진 기한을 지금으로 앞당김 → 다음 파기 실행에서 '동의 철회' 사유로 파기 |
| 원장만 열람 + 열람 기록 | 원장도 표 직접 조회 불가. `photo.view_photo(출퇴근 1건)`만 가능하고, 부를 때마다 접속 기록(해시 사슬)에 `view_photo`·대상·계정·기기가 남음. 목록·갤러리·검색 없음. 데스크·직원·키오스크는 사진 존재 여부도 모름 |
| 백업에 넣지 않음, 서버 디스크에만 30일 (0006 → 0009: 외장 SSD 없음, NAS 백업에서도 제외, ADR 005. 클라우드 백업은 2026-10-21 제거) | 사진 정보를 별도 스키마 `photo`로 분리. `ops.backup_scope`: photo 스키마·사진 파일 폴더 = 백업 제외(0009 제약 `photo_never_nas`로 고정 — 누가 바꿔도 NAS에 못 넣음). 백업 스크립트(ToDo 8.1)가 이 표를 읽음. 클라우드 칸은 `0010_nas_only_backup.sql`에서 삭제(클라우드 백업 자체가 없음) |
| 얼굴인식 금지 | 정지 이미지 1장만(JPEG/WebP, 640×480·200KB 이하, 동영상 불가), 특징값·임베딩 칸 없음(테스트로 확인), 스키마 설명에 금지 명시. 앱에 인식·대조 코드를 넣지 않음 |

- 사진 파일 자체는 DB에 넣지 않는다(DB 백업이 NAS로 가도 사진은 안 감). 서버 내부 `photos/` 폴더에만 둔다.
- 남은 확인 사항(legal-check '확인 필요'): 스캔 시 1장 촬영 태블릿이 '고정형 영상정보처리기기'인지, 데스크 촬영 범위·안내문(화면·현장 조치).

## 6. 계산 엔진과의 관계

- 통장 기록은 계산 엔진(`packages/engine`)의 `LedgerEvent`를 그대로 저장한다(종류·분·유효기간·근거 조항·설명·원장 확인 표시).
- 승인된 미래 사용도 승인 순간 기록한다(부록 B2-8). 그래서 직원별 통장 합계 = 엔진의 '잔여'.
- 알바 판단(`core.is_part_time`) = 그날 근로조건의 계약상 주 소정근로시간 < 통상 근로자(설정, 기본 40시간) — Q16 결정(2026-10-19).

## 7. 마이그레이션 규칙

- `0001_설명.sql` 순번 파일, 파일마다 트랜잭션, 앞으로만. 적용한 파일을 고치면 실행 거부(체크섬). 실패하면 그 파일 전체가 되돌아감(O1).
- 동시 실행 방지 잠금. `CONCURRENTLY` 금지(트랜잭션 안에서 불가).
