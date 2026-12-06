# 포털 인증 코드 참고본 (읽기 전용 사본)

포털 `portal` `feature/dashboard`(커밋 834065b, 2026-10-24 갱신; ADR 006은 ca38d0b 기준 2026-10-25 갱신 — §10 M2 채팅·§10.1 보관 설정·이름 표시)의 `apps/api/src/auth.ts`, `docs/adr/006-messenger-display-queue.md`(§7.1 세션 확인 규격), `apps/api/src/http.ts`(세션 쿠키 이름), `packages/security/src/tokens.ts`(tokenDigest) 사본입니다. 수정하지 말고 참고만 합니다.

M1 기준 (2026-10-24 연차관리 봇 확인):
- 포털 ToDo 4.13 완료. 지금 마이그레이션(0008·0012, docs/portal-schema)만으로 M1 시작 가능.
- **로그인·PIN 확인 화면은 포털 것**을 씁니다. 메신저는 같은 Caddy의 `/messenger` 경로에서 세션 쿠키의 토큰 해시로 `core.messenger_session(bytea)`를 부르고, 장소 모드는 그 결과의 기기 용도·위치를 씁니다.
- PIN 잠금(5회 → 원장님 해제)은 포털 core 담당. 메신저는 계정·PIN·잠금 칸을 읽거나 바꿀 수 없습니다.
- 관리자 여부는 `core.is_portal_admin(세션)`.
- 마이그레이션은 포털에서만 만듭니다(포털 ADR 006 §5). 사본과 다른 표가 있으면 표 이름을 정리해 연차관리 봇에 요청합니다.
- **세션 확인 방식 확정 (A안, 2026-10-24):** `SESSION_SECRET`은 포털에만 둡니다. 메신저는 포털의 Docker 내부망 전용 `POST /internal/session/introspect`에 `{token}`을 보내고, 응답으로 `messenger_session()` 칸 + `is_portal_admin`을 받습니다. 모르는 토큰은 `{active:false}`. 호출자 인증은 메신저 전용 bearer 토큰(`/etc/dental/messenger-portal-client.env`의 `PORTAL_INTROSPECT_TOKEN`, root 600). Caddy에서 `/internal/*`은 404. **포트 번호와 응답 JSON 확정 규격은 포털이 커밋 후 알려 줌** — 그전까지 SessionVerifier 한 모듈 + 가짜 응답으로 개발·테스트. 메신저는 토큰 해시를 직접 계산하지 않고 DB의 `core.messenger_session()`도 직접 부르지 않습니다.

## 세션 확인 API 확정 규격 (포털 bb45157·bce300a·834065b, ADR 006 §7.1)
- `POST http://app:8081/internal/session/introspect` — Docker 내부망 전용. 3000번·Caddy의 `/internal`은 404.
- `Authorization: Bearer <PORTAL_INTROSPECT_TOKEN>` (`/etc/dental/messenger-portal-client.env`, root 600, install.sh가 만듦, NAS 백업 제외).
- 본문 JSON(2048바이트 이하): `{token: <dco_session 쿠키 값>, device_token: <dco_device 쿠키 값, 권장>, touch: true|false}`(기본 true). **사람 조작이 아닌 백그라운드 확인은 반드시 `touch:false`.** 사람이 메신저를 쓸 때는 `touch:true`로 보내 포털 세션을 연장.
- 200 유효: `{active:true, account_id, staff_id|null, name|null, role(owner|desk|staff), device_id, device_purpose, location|null, expires_at, idle_expires_at(UTC ISO), is_portal_admin}`. 유효하지 않으면 이유 상관없이 `{active:false}`. `expires_at`·`idle_expires_at` 중 이른 시각이 지나면 다시 확인.
- 오류 `{code,message}`: 400 bad_request, 401 unauthorized, 404, 413, 415, 429 rate_limited(Retry-After), 503 introspect_not_configured, 500 server_error. 제한: IP당 분당 1200회, 인증 실패 분당 10회.
- 0008·0012의 `messenger_session()`·`is_portal_admin()` 직접 권한은 호환용일 뿐. **메신저는 이 엔드포인트만 씁니다.**
- 메신저 컨테이너는 `node`(uid 1000) 사용자로 실행.

## 추가 확정 (포털 3e925dc·7fb5e69, ADR 006 §6·§7.1·§7.3)
- 메신저 컨테이너(uid 1000)는 **사본만 읽기 전용으로 연결**: `/etc/dental/runtime/messenger-portal-client.env`, `/etc/dental/runtime/messenger-notice-clients.env` (uid 1000, 600, `install.sh --runtime-only`가 만듦). `/etc/dental/` 원본 직접 연결 금지.
- 사람 세션 응답에 `kind:'person'` 추가(기존 칸 그대로). token과 다른 기기의 device_token을 함께 보내면 `active:false`.
- **기기만 확인:** `{device_token}`만 보내면 display 기기일 때만 `{active:true, kind:'device', device_id, device_purpose:'display', location, account_id/staff_id/name/role: null, is_portal_admin:false}`. 만료 칸 없음 → TV 화면을 다시 그릴 때마다 확인. station·kiosk·desk·owner는 `{active:false}`. token·device_token 둘 다 없으면 400.
- 쿠키(dco_session·dco_device)는 JS에서 읽거나 로그에 남기지 않음. HttpOnly·Secure·SameSite 유지.
- 체어·데스크 PC의 사람 없는 장소 세션: **원장님 결정 대기.** 정해질 때까지 장소 모드는 가짜 응답으로만 개발.

## 로그인 구조 확정 (원장님 2026-10-24 22:08~22:11)
- 체어·진료실 PC(station): 공용 상태 상시 로그인. 포털 introspect에 `{token(있으면), device_token}`을 늘 함께 보냄 → 사람 세션 유효 시 `kind:'person'`, 없거나 만료·로그아웃이면 station/display는 `kind:'device'`(공용 상태 복귀), 그 외 `active:false`. station PIN 개인 로그인은 60초 무입력 시 해제(포털 결정 J).
- 공용 상태에서 허용: 자기 자리 앞으로 온 메시지·호출, 장소/팀 대화방, 알림. 보낸 사람 표시는 장소명(location). 직원 개인 1:1 대화는 개인 로그인 때만.
- 데스크 → 어느 자리로든(체어 1·2·3번, 진료실 등) 골라서 메시지 보내기 필수(M2).
- 데스크 PC: 데스크 직원 개인 세션 유지, idle 로그아웃 없음, 최대 12시간(포털 반영 중).
- 연차·내 연차·출퇴근은 station에서 늘 개인 로그인 필요.
- 메신저 내부 키는 `device_id`, `location`은 표시 이름으로만(포털이 사용 중 station의 location 고유 제약 마이그레이션 추가 중).

## 자리 구성·자리 메시지 (원장님 2026-10-24 22:13)
- 자리: 체어 1·2·3…, 진료실 1·2·3…, 상담실, 원장실(원장), 데스크. (개수는 관리자가 추가·변경)
- 자리 ↔ 자리: 모든 자리끼리 서로 메시지 주고받기 가능.
- 개인 아이디 → 자리: 직원 개인 로그인 상태에서도 원하는 자리로 메시지 보내기 가능.
- 자리 메시지는 그 자리 기기(공용 상태 포함)에서 보고 답함. 내부 키는 device_id, 표시는 location.

## 자리(장소) 구성과 메신저 소통 (원장님 2026-10-24 22:14)
- 자리: 체어 1·2·3…, 진료실 1·2·3…, 상담실, 원장실(원장), 데스크. (번호는 예시, 관리자가 추가·이름 변경 가능하게)
- 모든 자리끼리 서로 메시지 가능(자리 → 자리).
- 개인 아이디(개인 로그인)도 원하는 자리로 메시지 보내기 가능(사람 → 자리). 자리 → 사람(1:1)은 받는 사람이 개인 로그인했을 때 보임.
- 메신저 ↔ 할 일(S9) 연동은 기존 기획 그대로 전부 유지: 메시지에서 할 일 만들기, 직원 할 일 목록, 원장님 Inbox 봇으로 한 줄 요약(환자 이름·증상 없음).

## 자리 규격 (포털 답변 2026-10-24 22:15, 마이그레이션 번호·커밋 대기)
- 체어N·진료실N·상담실 = `station`(공용 상태), 데스크 = `desk`(데스크 직원 개인 세션, 최대 12시간), 원장실 = `owner`(10분 자동 로그아웃 유지 → 로그아웃 중 온 원장실 메시지는 다음 로그인 때 보이게 쌓아 둠). 모두 `core.device.location`.
- kiosk·display는 메시지 받는 자리가 아님.
- location 고유 제약: 사용 중인 station·desk·owner 기기 전체(대소문자·앞뒤 공백 무시).
- 자리 목록: 읽기 전용 뷰 `messenger.v_place_directory(device_id, location, purpose)`, messenger_app은 SELECT만(core USAGE 없음). 받는 사람 키는 `device_id`.

## 자동 로그아웃 설정 (원장님 2026-10-24 22:20, 포털 반영 요청)
- 원장실·체어·데스크·개인 로그인 모두 자동 로그아웃 시간을 관리자 설정에서 조절. 기본값 0 = 자동 로그아웃 안 함.
- 원장실 PC는 원장님이 자리 비울 때 윈도우 화면잠금 → 자동 로그아웃 불필요(앞의 '원장실 10분' 대체).
- 메신저는 introspect의 `expires_at`·`idle_expires_at`만 따름(null이면 자동 로그아웃 없음으로 처리, 포털 응답 규격 확인 대기).
- (원장님 22:21) 공용 PC(station)에서 한 개인 로그인만 기본 1분 무입력 시 공용 상태로 복귀(설정 변경 가능). 나머지 기본 0.
- 포털 응답 규격: `idle_expires_at` null 가능(= idle 로그아웃 없음). 개인 세션 `expires_at`은 항상 값, 최대 12시간. `kind:'device'`는 두 칸 모두 null. 출퇴근 태블릿은 60초 유지.

## 원장님 결정 (2026-10-25 08:52·08:55) — 보관 기간 설정·업무 매뉴얼 추가 사항·이름 표시
- **메시지 보관 기간**: 기본은 **90일 지나면 자동 삭제**. 관리자 설정에서 `계속 저장` / `90일 자동 삭제` 중 고름. **원장님만** 바꿀 수 있고, 바꿀 때마다 접속기록에 남김.
  - 바뀐 설정은 **새 메시지부터** 적용(이미 있는 메시지의 `purge_after`는 그대로) — 메신저 제안, 포털이 정함.
  - 지금 0021은 `purge_after DEFAULT now() + 90일`, messenger_app은 `purge_after`를 넣거나 고치지 못함(ADR 006 §10). `계속 저장`을 고를 수 있으려면 포털 스키마 변경 필요 → 연차관리 봇에 요청.
  - **완료: 포털 0022(ca38d0b, ADR 006 §10.1).** 설정 `messenger_message_retention_days` = `90`(기본) | `null`(영구 보관 = `계속 저장`), 원장만, 포털 설정 화면(자동 로그아웃 옆), 바꾸면 접속기록 `setting_changed`. `purge_after`는 NULL 가능, 기본값 `messenger.message_purge_after_default()`가 넣는 순간 설정을 읽음(90일 또는 NULL) → 새 메시지부터. 메신저 M11 지우기는 **`DELETE … WHERE purge_after <= now()`**(NULL = 영구 보관은 저절로 빠짐).
- **업무 매뉴얼(S10, M10 — 기존 설계 그대로: 대화 주 1회 정리 + 공지 즉시, 11/23 MVP)에 추가**: 반복해서 나오는 문제는 매뉴얼에서 강조, 회의 안건 목록에 자동으로 모음(S9 할 일과 연결). 이게 잘 되면 90일 삭제해도 잃는 것 없음. **(원장님 08:55 변경) 대화 요약·회의 안건 목록에 환자 이름은 가린 형태로 표기**(예: `이○수`, 대기실 TV `김○수`와 같은 가운데 가림) — 회의 때 어느 환자 건에서 실수·오류가 있었는지 이야기해야 해서. Concept 19.2.1 비식별화의 예외(`[환자]` 대신 `이○수`), 드라이브 공유는 계속 '나만'. 연락처·주민번호 등 다른 환자 정보는 넣지 않음. 증상은 문제를 설명하는 데 필요한 만큼만, 진료 내용 전체는 넣지 않음. 포털 표 변경 없음.
- **이름 표시**:
  - 위생사·조무사 같은 **직종은 기본으로 안 보임**, 관리자 설정에서 보이게 할 수 있음.
  - `팀장`·`데스크`는 **이름 앞에** 붙임(예: `팀장 홍길동`).
  - 원장 두 분은 `대표원장`·`보존과 원장`으로 표시, 관리자가 표시 이름을 고칠 수 있음.
  - 지금 `messenger.v_person_directory`는 `person_id·name·job_title`만 있고, 직원 없는 원장 계정은 '원장'. 포털 뷰 변경(이름 앞 표시·표시 이름 칸 + 직종 보이기 설정) 연차관리 봇에 요청.
  - **완료: 포털 0022(ca38d0b, ADR 006 §10.1).** `v_person_directory(person_id, name, display_prefix, display_name, job_title)`, `display_name` 순 정렬. 화면은 **`display_name`을 그대로 씀**(예: `팀장 강노을`, `데스크 윤달`, `보존과 원장`). `job_title`은 설정 `messenger_directory_show_job_title`(기본 false)이 켜졌을 때만 값, 아니면 NULL. 직원 없는 원장 줄은 `대표원장`, `display_prefix`·`job_title` NULL. 라벨은 포털 `core.person_label`(원장만, 직원 상세 '메신저 표시'), 메신저는 못 읽음. 데스크 계정 있는 직원은 라벨 없으면 자동 `데스크`.

