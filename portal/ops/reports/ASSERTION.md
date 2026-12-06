# 포털 원장 → 덴트웹 보고서 단언

2026-11-09 원장 지시. 보고서용 두 번째 비밀번호는 없다. 포털 원장 세션(비밀번호 + 이미 등록된 OTP)으로 `/reports` 전체가 열린다. 원장이 아니면 아래 '원장이 아닌 경우' 표의 주소만 열리고, 그 밖은 거부한다(2026-11-26 리뷰 수정 1차에서 코드와 맞춤).

이 저장소는 덴트웹(`dentweb-lab-dashboard.service`, `127.0.0.1:5088`)을 바꾸지 않는다. 아래를 덴트웹이 검사하기 전에는 기존 로그인이 그대로다. 그 로그인을 끄지 않는다.

## 포털이 이미 하는 일

1. Caddy가 `/reports*` 전체를 `forward_auth app-proxy:3000` `/api/reports/gate`로 보낸 뒤에만 유닉스 소켓으로 넘긴다. HTML·API·다운로드·정적 경로가 같은 문이다.
2. 문은 포털 세션 쿠키만 본다. `requireAuth(['owner'])`이고 `setup_completed_at`이 있을 때만 단언을 만든다. 그 시각은 비밀번호 변경, OTP(RFC 6238) 등록, 복구 코드 확인이 끝난 뒤다. 그 다음 로그인은 비밀번호와 OTP(또는 일회 복구 코드)다. 문은 OTP를 다시 묻지 않는다.
3. 원장 세션이 없을 때(`apps/api/src/routes/reports-gate.ts`):

   | 누가 | 열리는 것 | 단언 `role`·`sub` |
   |---|---|---|
   | 지정 좌석(기기 `reports_role`, TV 제외) | 수술일정 + 기공장부 허용 주소. 오늘 예약은 좌석이 `desk`·`staff`일 때만(`lab` 아님) | 좌석 값 · 기기 id(직원 세션이 있어도 좌석 기준) |
   | 직원·데스크 로그인(좌석 없음) | 기공장부 허용 주소, `GET /reports/api/today-appointments` | `staff`·`desk` · 계정 id |
   | **로그인하지 않은 자리 기기**(체어·진료실·상담실 `station`, 데스크 `desk`, 원장실 `owner` PC) | 기공장부 허용 주소, `GET /reports/api/today-appointments` | `staff` · 기기 id |
   | 출퇴근 태블릿·대기실 TV | 없음(태블릿에 좌석이 있으면 수술일정만) | — |

   - 즉 **원장실·데스크·체어 PC는 아무도 로그인하지 않아도 기공장부와 오늘 예약을 연다**(업무망 + 등록 기기가 조건). 원장 PC라도 원장 세션이 없으면 경영·건수·내보내기는 열리지 않는다.
   - 위에 없는 주소: 세션도 좌석도 없는 일반 기기는 `302 /admin/login?next=<보고서 경로>`, 좌석 기기·직원·데스크 세션은 `403`. 첫 설치 전 원장은 `403 setup_required`. 만료·잠긴 계정은 `401 session_expired`. 로그아웃·취소된 세션은 다시 문을 통과하지 못한다.
4. 브라우저가 붙인 `X-Dental-Reports-Assertion`과 `X-Remote-User`, `X-Forwarded-User`, `X-Dental-Role`, `X-Dental-Account`, `X-Dental-Staff`는 문을 통과하기 전에 지운다. 쿼리의 `token`·역할 헤더는 권한이 아니다.

## 단언

헤더 이름: `X-Dental-Reports-Assertion`

값: `v1.<payload>.<mac>` (점 세 칸)

- `payload`, `mac`은 base64url(패딩 `=` 없음). 다시 인코딩한 결과가 그 칸과 같아야 한다. 마지막 글자의 안 쓰는 비트만 다른 표기는 거부한다.
- `mac`은 HMAC-SHA256. 열쇠는 열쇠 파일의 한 줄(끝 개행 제외, UTF-8). 입력은 payload 칸의 ASCII 그대로다(JSON 바이트가 아니다).
- payload를 디코드한 JSON은 UTF-8이고 칸 순서는 아래와 같다. 공백 없음.

```json
{"v":1,"aud":"dentweb-reports","sub":"<계정 uuid>","sid":"<세션 uuid>","role":"owner","iat":0,"exp":0,"method":"GET","path":"/reports/"}
```

| 필드 | 값 |
| --- | --- |
| v | `1` |
| aud | `dentweb-reports` |
| sub | 원장 세션이면 포털 원장 계정 uuid. 지정 좌석(원장 세션 없음)이면 `core.device.id`. 소문자 |
| sid | 원장 세션이면 포털 세션 uuid. 지정 좌석이면 그 기기 자격의 고정 uuid(요청마다 같고, 기기 토큰을 바꾸면 바뀜. 직원 세션 id가 아니고 토큰은 들어 있지 않음). 소문자 |
| role | `owner`, `lab`, `desk`, `staff` 중 하나(소문자). `owner`가 아니면 수술일정·기공장부, 또는 데스크·직원(`desk`·`staff`)의 `GET /reports/api/today-appointments`만. `lab`는 오늘 예약 API가 없다 |
| iat, exp | 초. 포털은 `exp = iat + 60` |
| method | 요청 메서드(대문자). GET HEAD POST PUT PATCH DELETE |
| path | 경로와 쿼리 원문. `/reports`로 시작. `..`, `//`, 공백, 제어 문자 없음 |

## 덴트웹이 검사할 것

보고서 내용이 나가는 모든 응답(HTML, API, 다운로드, 내용이 있는 정적 파일)에서:

1. 헤더가 없거나 아래 검사에 실패하면 기존 로그인(또는 401)이다. 보고서 바이트를 주지 않는다. 로그인을 끄지 않는다.
2. HMAC를 상수 시간으로 비교한다. 틀리면 거부.
3. `v`, `aud`, `role`은 `owner`·`lab`·`desk`·`staff` 중 하나, `sub`·`sid` uuid, `iat`·`exp` 정수. `owner`가 아니면 경로가 수술일정, 기공장부, 또는 데스크·직원의 오늘 예약 허용 주소일 때만 받는다. 수술일정: `/reports/surgery`(쿼리 허용), `GET /reports/api/surgery`, `POST /reports/api/surgery/check`. 기공장부: `GET /reports/lab-ledger`(쿼리 허용), `GET /reports/api/lab-ledger`, `POST /reports/api/lab-ledger/check`, `POST /reports/api/lab-ledger/note`, `POST /reports/api/lab-ledger/fixture` 와 그 아래 `POST /reports/api/lab-ledger/fixture/...`(쿼리 허용, 경로 원문 그대로. 픽스처만 슬래시 아래를 더 연다). `GET`·`POST /reports/api/lab-ledger/export` 는 원장만. 오늘 예약: `GET /reports/api/today-appointments` 만(`desk`·`staff`, 쿼리 허용, 경로 원문 그대로). 끝 슬래시, `..`, 퍼센트 인코딩, 대소문자 변경은 다른 주소다. 픽스처의 `%2e`·`%2f`·`%5c`·`..` 도 다른 주소다. `lab`와 GET 이 아닌 메서드는 원장만. 수술일정·기공장부는 `/reports/static/` 아래 파일도 받는다. 건수·비용(`/reports/lab-stats`)과 `/reports/` 경영, 그 밖은 거부. 칸은 위 JSON과 같고 추가 칸은 없다. 지정 좌석에 직원 세션이 있어도 `role`·`sub`·`sid`는 좌석 기준 그대로다. 로그인 없는 체어의 기공장부·오늘 예약 단언은 `role`이 `staff`이고 `sub`는 기기 id다. 그 단언으로 수술일정은 열리지 않는다. 기공 좌석의 단언으로는 오늘 예약이 열리지 않는다.
4. `1 <= exp - iat <= 120`. `now + 5 < iat` 이거나 `now >= exp` 이면 만료.
5. `method`와 `path`가 이번 요청과 한 글자까지 같다. 다른 주소의 단언은 거부.
6. 통과하면 그 요청만 포털 원장으로 연다. 계정을 새로 만들지 않는다.
7. 다음을 권한으로 믿지 않는다. `X-Dental-Role`, `X-Forwarded-User`, `X-Remote-User`, `X-Dental-Account`, `X-Dental-Staff`, 쿠키 `dco_session`, 쿼리 `token`·`role`·`user`.
8. `127.0.0.1:5088`에 단언 없이 닿는 요청도 기존 로그인(비밀번호가 없으면 503)이다. 루프백만으로 열지 않는다. 성공 응답에 새 로그인 쿠키를 넣지 않는다.
9. 경로는 요청 줄의 원문(`RAW_URI` 또는 `REQUEST_URI`, 경로+쿼리, 퍼센트 인코딩 그대로)과 한 글자까지 같다. 그 값이 없으면 거부한다. `HEAD`에 `GET`으로 서명한 단언은 거부한다.
10. 같은 단언을 같은 method+path 로 만료 전에 다시 보내도 된다. 일회용 캐시는 없다. 포털이 발급한 단언은 `exp = iat + 60` 이다. `now = iat + 59` 까지 받고 `now >= exp` 이면 거부한다. 120초는 서명된 수명의 상한일 뿐, 60초짜리 단언을 120초로 늘리지 않는다. 시계가 5초 빠르면 `iat` 전부터 받고, 만료 뒤로는 받지 않는다. 로그아웃이 이미 나간 단언을 덴트웹에서 바로 지우지는 않는다.
11. `sub`와 `sid`는 서명 안에 있다. POST CSRF를 `HMAC(sub+sid)`로 만들 수 있다. 그 값을 위한 헤더나 필드는 더하지 않는다.

기준 코드: `ops/reports/verify_assertion.py` (`check`, 토큰은 표준 입력).

로그아웃·세션 취소는 포털 문에서 바로 막힌다. 이미 나간 단언은 최대 60초, 서명한 method+path 에만 남는다. 덴트웹은 포털에 다시 묻지 않는다.

## 열쇠

- 이름: `REPORTS_ASSERTION_KEY`. `install.sh`가 `openssl rand -hex 32`로 `secrets.env`에 넣는다. 이미 있으면 바꾸지 않는다. 화면·인자·로그에 내지 않는다. 사용자 비밀번호가 아니다. 계정 화면과 OTP 설정은 바꾸지 않는다.
- 포털 사본: `/etc/dental/runtime/reports-assertion.key` (uid 1500, 600). compose가 앱에 `/run/dental/reports-assertion.key`로만 읽게 연결한다. 앱 비밀값 묶음(`app-secrets.env`)에는 넣지 않는다.
- 순서는 그룹 `dental-assert` → `/etc/dental`을 `710 root:dental-assert`(통과만, 목록·다른 비밀 파일은 그대로 600) → 덴트웹 사본 `/etc/dental/reports-assertion.key` `root:dental-assert` 640. 파일은 한 줄이고 끝의 개행은 검사 때 뺀다. 줄이 둘 이상이거나 뺀 뒤 32자 미만이면 거부한다.
- 환경 변수 `DENTAL_REPORTS_ASSERTION_KEY_FILE`이 덴트웹이 읽을 경로다. 기본값은 `/etc/dental/reports-assertion.key`. 요청마다 다시 읽는다.
- `reports-bridge.sh enable`이 `/etc/systemd/system/dentweb-lab-dashboard.service.d/assertion.conf`에 `SupplementaryGroups=dental-assert`와 그 경로만 넣고, 유닛이 있으면 `daemon-reload` 뒤 그 서비스만 다시 시작한다. `/opt/dentweb` 파일은 고치지 않는다. 열쇠 값은 넣지 않는다.
- Caddy는 유닉스 소켓으로만 넘긴다. `Host`는 `127.0.0.1:5088`로 맞추고, 경로와 쿼리는 요청 줄 그대로 둔다.
- NAS 백업은 `secrets.env`만 담는다. `reports-assertion.key`는 복원 뒤 `install.sh`가 그 값으로 다시 만든다. 클라우드로 보내지 않는다.

포털 열쇠 파일이 없거나 비어 있으면 앱은 켜지고(`/health` 유지) 보고서 문만 503이다.
