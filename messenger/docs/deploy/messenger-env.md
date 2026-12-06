# 운영 설정 항목 — `/etc/dental/messenger.env`

원내 서버(clinic-server)에서 메신저 컨테이너(`dental-messenger-app:0.1.0`)가 읽는 설정 항목 목록입니다.
**값은 적지 않습니다.** 이 문서는 포털 설치기(install.sh)가 `messenger.env`를 만들 때 쓰는 항목 표입니다.

- 근거 코드: `apps/server/src/config.ts`(zod 스키마 — 설정을 읽는 곳은 여기 한 곳뿐, `main.ts`가 `process.env`를 넘김).
- 필수 항목이 비었거나 형식이 틀리면 서버는 **시작하지 않고**(종료 코드 1) 빠진 항목 **이름만** 출력합니다. 값은 출력하지 않습니다.
- 빈 값(`KEY=`)은 "없음"으로 봅니다.
- 파일 두 개를 씁니다(`deploy/portal/compose.messenger.yaml`의 `env_file` 순서):
  1. `/etc/dental/messenger.env` — root 소유, 600. 아래 표의 항목.
  2. `/etc/dental/runtime/messenger-portal-client.env` — 포털 install.sh가 만드는 컨테이너용 사본(uid 1000, 600). `PORTAL_INTROSPECT_TOKEN` 한 줄. 원본 `/etc/dental/messenger-portal-client.env`(root 600)를 직접 연결하지 않습니다.
- compose의 `environment:`(HOST·PORT·TZ)는 env 파일보다 우선합니다.

## 항목 표

비밀값 열: **설치기** = 포털 설치기가 만들거나 채움. 봇·저장소·패키지·로그 어디에도 값이 나오면 안 됩니다.

| 항목 | 필수 | 기본값(코드에 없으면 권장값) | 비밀값 | 뜻 |
|---|---|---|---|---|
| `NODE_ENV` | 필수 | 코드 기본값 없음 → `production` | 아니오 | 실행 환경(`development`·`test`·`production`). `production`은 개발용 가짜 토큰(`dev-fake-…`)과 `DEV_TOOLS=true`를 거부 |
| `HOST` | 필수 | 코드 기본값 없음 → compose가 `0.0.0.0` 넣음 | 아니오 | 듣는 주소. messenger.env에 적지 않아도 됨(compose `environment:`가 우선) |
| `PORT` | 필수 | 코드 기본값 없음 → compose가 `3000` 넣음 | 아니오 | 듣는 포트(1~65535). Caddy `MESSENGER_UPSTREAM=messenger:3000`과 맞춤. 이미지 HEALTHCHECK도 이 값을 씀 |
| `LOG_LEVEL` | **필수** | 코드 기본값 없음 → `info` | 아니오 | 로그 자세함(`fatal`·`error`·`warn`·`info`·`debug`·`trace`·`silent`). **compose가 넣지 않으므로 messenger.env에 꼭 적을 것** |
| `DB_HOST` | 필수 | `db` | 아니오 | 포털 Postgres 서비스 이름 |
| `DB_PORT` | 필수 | `5432` | 아니오 | Postgres 포트 |
| `DB_NAME` | 필수 | 포털 DB 이름 | 아니오 | 포털과 같은 DB(메신저 표는 `messenger` 스키마, 포털 마이그레이션 0021~0023이 만듦) |
| `DB_USER` | 필수 | `messenger_app` | 아니오 | 메신저 전용 DB 역할(LOGIN). 다른 역할 쓰지 않음 |
| `DB_PASSWORD` | 필수 | 없음 | **예 — 설치기가 생성** | `messenger_app` 비밀번호. 설치기가 임의로 만들어 DB 역할(`ALTER ROLE messenger_app PASSWORD …`)과 이 파일에 같은 값으로 넣음 |
| `PORTAL_INTROSPECT_URL` | 필수 | `http://app:8081/internal/session/introspect` | 아니오 | 포털 세션 확인 API(포털 app 서비스의 내부 전용 리스너, ADR 006 §7.1). `http://`·`https://`로 시작해야 함 |
| `PORTAL_INTROSPECT_TOKEN` | 필수 | 없음 | **예 — 설치기가 생성** | 세션 확인 API용 메신저 전용 bearer 토큰(32자 이상, `dev-fake-`로 시작하면 운영에서 거부). **messenger.env가 아니라** `/etc/dental/runtime/messenger-portal-client.env`(두 번째 env_file)에 있음. 포털이 같은 값을 검증용으로 가짐 |
| `PORTAL_LOGIN_URL` | 선택 | `/` | 아니오 | 세션이 없을 때 안내할 포털 로그인 주소(같은 Caddy 아래, `/`로 시작) |
| `DEV_TOOLS` | 선택 | `false` | 아니오 | 개발용 가짜 세션 도구. 운영에서 `true`면 시작 거부. 적지 않는 것을 권장 |
| `TODO_STORE` | **0.2.0부터 운영 필수** | 코드 기본값 `memory` → 운영은 `db` | 아니오 | 할 일·원장 동선·접수 대기 저장소. `memory`는 재시작하면 지워짐(시험용). `db`는 포털 0031 표(PR #14) 적용 뒤에만. 접수 대기 표 유무는 서버가 60초마다 다시 봄(설정 아님) |
| `ROUNDS_EXPORT_DIR` | 선택 | `/var/lib/dental/exports` | 아니오 | 오늘 동선 엑셀 저장 폴더(0.2.7). 원장 PC에서만 내려받음. 컨테이너가 `read_only`이므로 이 경로에 쓰기 가능한 볼륨을 붙여야 함(호스트 `/var/lib/dental/exports`, uid 1000, 권한 700). 파일은 30일 뒤 자동 삭제 |
| `WEB_DIST_DIR` | 선택 | 이미지 안 `/app/apps/web/dist` | 아니오 | 화면 빌드 폴더. 운영에서는 적지 않음 |
| `MESSENGER_ENV_FILE` | 선택 | 없음 | 아니오 | 설정 파일 경로를 직접 줄 때만(있으면 그 파일이 반드시 있어야 함). 컨테이너는 compose `env_file`로 받으므로 적지 않음 |
| `DENTWEB_INGRESS_TOKEN` | 선택 | 없음(수신 입구 닫힘) | **예 — 운영자가 만듦** | 덴트웹 원장 보고 수신 Bearer. 32자 이상. 없거나 빈 값이면 `POST /messenger/api/internal/dentweb/reports`가 404이고 서버는 시작된다. `dev-fake-`로 시작하면 운영에서 시작 거부. 계약은 `docs/requests/dentweb-owner-reports.md`. 실환자 명단 전에 포털 백업 변경이 필요 |

이미지·compose가 정하는 값(설정 파일에 적지 않음): `TZ=Asia/Seoul`(Dockerfile·compose).

## 설정이 아닌 것 (헷갈리기 쉬운 항목)

- **경로 `/messenger`**: 코드에 고정(`apps/server/src/app.ts`의 `BASE_PATH`, `apps/web/vite.config.ts`의 `base`). 설정 항목이 없습니다.
- **보관 기한(retention)**: env가 아니라 **포털 DB**가 정합니다 — 메시지 `purge_after`는 포털 설정을 읽는 `messenger.message_purge_after_default()`(설정 없음·형식 오류 시 90일), 내린 공지는 트리거가 `archived_at + 1년`. 메신저 env에는 보관 항목이 없습니다.
- **포털 `SESSION_SECRET`**: 메신저에 주지 않습니다(A안).
- **`POSTGRES_PASSWORD`·`CADDY_SITE_ADDRESS`**: 이 저장소의 개발용 compose 전용. 운영 파일에 적지 않습니다.
- **`MESSENGER_UPSTREAM`**: 메신저가 아니라 **포털 Caddy 컨테이너**의 env(`messenger:3000`).
- **`VITE_PORTAL_ORIGIN`**: 서버 env가 아니라 **웹 화면 빌드 때** 읽는 값(`apps/web/src/home/portal.ts`). PIN 바꾸기 등 포털 화면으로 보낼 때 앞에 붙는 포털 출처(예: `https://<portal-host>`). 비우면 같은 출처 — 메신저가 포털과 같은 Caddy 아래에 있는 운영 구성의 기본값입니다.

## 견본 (값 없음)

```dotenv
# /etc/dental/messenger.env  (root:root 600, 포털 설치기가 만듦)
NODE_ENV=production
LOG_LEVEL=info
DB_HOST=db
DB_PORT=5432
DB_NAME=
DB_USER=messenger_app
DB_PASSWORD=
PORTAL_INTROSPECT_URL=http://app:8081/internal/session/introspect
PORTAL_LOGIN_URL=/
TODO_STORE=db
# ROUNDS_EXPORT_DIR=/var/lib/dental/exports
# DENTWEB_INGRESS_TOKEN=

# /etc/dental/runtime/messenger-portal-client.env  (uid 1000, 600, 포털 설치기가 만드는 사본)
# PORTAL_INTROSPECT_TOKEN=
```

## 설치 뒤 확인

- `docker compose ps messenger` → `healthy` (이미지 HEALTHCHECK = `GET /messenger/api/health`, DB `select 1`).
- 설정이 틀리면 `docker compose logs messenger`에 "설정이 올바르지 않아 서버를 시작하지 않습니다"와 항목 이름이 나옵니다.
