# 덴트웹 원장 전용 보고·명단 수신

상태: **메신저에 구현됨** (새 포털 DDL 없이 동작). 실환자 명단을 받기 **전에** 아래 백업 변경이 필요하다.

같은 클리닉 서버의 덴트웹 보내는 쪽이 일일·주간·월간·기공 요약과 미내원·리콜 명단(이름·전화 포함)을 **원장에게만** 보낸다. 데스크·직원 전달은 없다. `/reports/` 화면과 포털 홈은 만들지 않는다.

## 조사한 것

- `POST /internal/v1/notices`(Bearer + `X-Timestamp` + HMAC, `title` 40자·`body` 300자, 호출자가 `target`·`link`를 고름)는 ToDo·포털 문서에만 있다. **이 저장소 서버에는 그 라우트가 없다.**
- `messenger.system_notice`(포털 `0016`)는 있다. `body`는 `varchar(300)`이라 명단이 잘린다. `UNIQUE(source, external_id)`, `messenger_app`은 INSERT·SELECT·DELETE만(UPDATE 없음). identity 시퀀스 권한은 0016에 없다.
- 보내는 쪽 현재 본문은 `{kind, recipients, text}`이고, 필드 추가는 가능하다.
- 운영·개발 Compose 모두 `messenger` 서비스의 3000 포트를 **호스트에 열지 않는다.** Caddy(`deploy/portal/Caddyfile.messenger`)는 `/messenger/api/internal`과 `/messenger/api/internal/*`를 **404**로 끝낸다.

그래서 300자 본문·호출자가 고르는 링크/수신자 계약은 쓰지 않는다.

## 실제 호출 경로

같은 Compose 망에 붙은 컨테이너에서, 서비스 이름 `messenger`로 직접 호출한다. 호스트의 `localhost:3000`이나 `https://…/messenger/api/internal/…`(Caddy)가 아니다.

```
POST http://messenger:3000/messenger/api/internal/dentweb/reports
Authorization: Bearer <DENTWEB_INGRESS_TOKEN>
Content-Type: application/json
```

개발 Compose 프로젝트 이름은 `dental-messenger-dev`, 운영은 포털 Compose에 `deploy/portal/compose.messenger.yaml`의 `messenger` 서비스를 붙인 망이다. 포트 3000은 그 망 안에서만 보인다.

`DENTWEB_INGRESS_TOKEN`이 없거나 빈 값이면 이 POST는 **404**(서버는 그대로 시작). 토큰은 주소·로그에 넣지 않는다. 쿼리(`token`, `access_token`, `bearer`)에 있으면 400.

## 요청 본문

```json
{
  "kind": "daily | weekly | monthly | lab | missed_visit | missed-visit | recall",
  "external_id": "보내는 쪽 고유 번호(영문·숫자·._:- , 1~80자)",
  "text": "요약 또는 명단 전문(최대 2만 자, 자르지 않음)",
  "recipients": ["owner"]
}
```

- `recipients`를 빼면 서버가 원장으로 정한다. `owner` 하나만 아니면 **403**, 저장하지 않는다. 데스크·직원·역할 혼합은 거절.
- `link`, `target`, 그 밖 모르는 칸은 **400**(무시하지 않음). 링크는 서버가 `/reports/?kind=…&id=<external_id>`만 만든다.
- 인증은 Bearer 토큰만. HMAC·`X-Timestamp`는 쓰지 않는다(문서 계약이고, 보내는 쪽도 서명하지 않음).
- 본문 상한 96KB. 넘으면 413. 분당 30건(실패·재시도 포함, `Retry-After`). 프로세스 재시작 시 횟수는 초기화된다.

## 응답·재시도

| 상황 | HTTP | 본문 |
|---|---|---|
| 처음 저장 | 201 | `{ "id", "duplicate": false }` |
| 같은 `external_id` + 같은 내용 | 200 | `{ "id", "duplicate": true }` (알림을 다시 보내지 않음) |
| 같은 번호 + 다른 내용 | 409 | `external_id_conflict` |
| 토큰 없음·틀림 | 401 | |
| 원장 아님 | 403 | `recipient_not_owner` |
| 형식 | 400 | |
| 너무 김 | 413 | `payload_too_large` |
| 너무 잦음 | 429 | `retryAfterSeconds` |

같은 번호의 재시도는 첫 행을 그대로 돌려준다(UPDATE 없음). 네트워크 오류면 **같은 본문**으로 다시 보낸다. 409이면 새 `external_id`가 필요하다.

저장은 `messenger.system_notice` 한 행이다. `source=dentweb`, `target_type=role`, `target_value.role=owner`, 전문은 `target_value.text`만. 표의 `title`·`body`는 이름·전화가 없는 문장(`덴트웹 …`, `원장 화면에서 확인`)이다. id는 앱이 넣어 identity 시퀀스를 쓰지 않는다.

## 원장 화면

- `GET /messenger/api/dentweb/reports`와 `GET /messenger/api/dentweb/reports/:id`는 **원장 개인 로그인만**. 원장실 PC에 앉은 직원, 데스크, 공용 자리, 대기실 TV는 403. 번호가 없어도 원장이 아니면 403.
- 실시간 이벤트 `dentweb.report`는 `{id, kind, title, link}`만, 원장 소켓에만. 다시 연결하면 화면이 목록을 다시 읽는다(이벤트를 놓쳐도 전문은 조회에 있다).
- 대화 검색(`GET /search`)에는 넣지 않는다. 화면의 "이름·전화로 찾기"는 이미 받아 둔 목록을 거른다(전화가 주소에 나가지 않음).
- Windows 알림·잠금 화면·화면 위 띠는 허용된 제목과 `원장 화면에서 확인`만. 이름·전화·본문은 없다.
- `보고서 열기`는 `/reports/?kind=…&id=…`로만 이동한다. 그 페이지는 포털·보고 서비스 담당이다.

## 환경 변수 (이름만)

| 이름 | 있을 때 | 없을 때 |
|---|---|---|
| `DENTWEB_INGRESS_TOKEN` | 수신 POST를 연다. 32자 이상. 운영에서 `dev-fake-`로 시작하면 서버 시작을 거부 | 수신 POST 404. 조회 API는 빈 목록 |

메신저: `/etc/dental/messenger.env`(기존 env_file). 보내는 쪽 env에 **같은 값**. 코드·저장소·로그에 값을 적지 않는다. 다른 비밀(`PORTAL_INTROSPECT_TOKEN`, HMAC 키)과 섞지 않는다.

## 배포 조건 — 포털 백업 (메신저는 DDL을 적용하지 않음)

`messenger.system_notice`는 0016에서 "환자 정보 없음"으로 **NAS 백업에 데이터까지** 들어간다. 이 기능의 `target_value.text`에는 이름·전화가 있다.

**실환자 명단으로 `DENTWEB_INGRESS_TOKEN`을 켜기 전에** 포털이 아래를 적용한다. 적용 전에는 가짜 데이터·시험만.

```sql
UPDATE ops.backup_scope
   SET structure_only = true,
       note = '시스템 알림. 덴트웹 원장 보고가 이름·전화를 target_value에 넣으므로 NAS에는 구조만(데이터 제외). 2026-11-08 메신저 요청.'
 WHERE kind = 'table' AND name = 'messenger.system_notice';
```

이 변경은 재고 등 다른 시스템 알림 행의 데이터 백업도 빼다. 그 알림은 `external_id`로 다시 보낼 수 있다. 표 분리(덴트웹만 데이터 제외)가 필요하면 포털이 새 표를 만든 뒤 메신저에 알려 준다. 메신저는 그 DDL을 소유하지 않는다.

시퀀스 권한이 없어 INSERT가 `permission denied for sequence messenger.system_notice_id_seq`로 실패할 때만, 포털이 다음을 추가한다. 지금 구현은 id를 직접 넣어 시퀀스를 쓰지 않는다.

```sql
GRANT USAGE, SELECT ON SEQUENCE messenger.system_notice_id_seq TO messenger_app;
```
