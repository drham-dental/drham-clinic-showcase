#!/usr/bin/env bash
# 운영 구성 시험 (ToDo 7.2 5단계·7.4·7.5·7.7·8장, O7 일부·O8 일부). root + Docker.
# 진짜 운영 이미지(dental-app:<판>)·compose.yml·Caddyfile로 install.sh 3·4·5단계를 실제로 돌린다:
#   비밀값 → DB 켜기 → 역할·마이그레이션·첫 원장 계정 → 앱·Caddy 켜기 → HTTPS 헬스체크(루트 인증서로 확인)
# 그다음 같은 서버 구성에서 backup.sh·restore-test.sh(compose exec 경로)·boot-check.sh·설치 코드, 다시 설치해도 데이터 그대로.
# OS 수준(패키지·방화벽·systemd·TPM)은 ToDo 10 가상 머신·실서버에서 확인한다.
#
#   docker build -f apps/api/Dockerfile --build-arg DENTAL_VERSION=0.9.0-test -t dental-app:0.9.0-test .
#   sudo DENTAL_STACK_TEST=1 ops/test/stack.test.sh
#
# ⚠ /etc/dental·/var/lib/dental·/opt/dental을 실제로 만들고 끝나면 지운다. 시험용 기계(CI·개발 컨테이너)에서만.
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$OPS/.." && pwd)"
VERSION="${STACK_VERSION:-0.9.0-test}"
WORK_T="$(mktemp -d)"
MARK=/etc/dental/.stack-test
# 서버 자신(127.0.0.1·dental.test)에 바로 접속(개발 환경의 프록시 설정을 타지 않게)
unset HTTPS_PROXY https_proxy HTTP_PROXY http_proxy ALL_PROXY all_proxy

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() {
  printf '  실패  %s\n' "$1" >&2
  docker compose -f /opt/dental/compose.yml logs --tail 30 2>/dev/null >&2 || true
  exit 1
}

[ "$(id -u)" -eq 0 ] || fail "root로 실행해야 합니다"
[ "${DENTAL_STACK_TEST:-}" = 1 ] || fail "시험용 기계에서만: DENTAL_STACK_TEST=1 을 붙여 실행"
if [ -e /etc/dental ] && [ ! -e "$MARK" ]; then fail "/etc/dental이 이미 있습니다(진짜 서버?). 멈춥니다."; fi
docker image inspect "dental-app:$VERSION" >/dev/null 2>&1 || fail "이미지 dental-app:$VERSION 이 없습니다(먼저 docker build)"

wipe() {
  docker compose -f /opt/dental/compose.yml down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf /etc/dental /var/lib/dental /opt/dental /opt/dental-releases
}
cleanup() {
  [ "${STACK_KEEP:-}" = 1 ] && return  # 고장 찾기: 끝난 뒤 그대로 두기
  wipe
  rm -rf "$WORK_T"
}
trap cleanup EXIT
wipe

echo "운영 구성 시험(dental-app:$VERSION)"

# 진짜 꾸러미(이미지 3개·서명) → 풀기. 서명 열쇠는 시험용으로 새로 만든다
openssl genpkey -algorithm ed25519 -out "$WORK_T/sign.key" 2>/dev/null
"$OPS/release/build-bundle.sh" --version "$VERSION" --key "$WORK_T/sign.key" --out "$WORK_T/dist" >/dev/null || fail "꾸러미 만들기"
tar -x -C "$WORK_T" -f "$WORK_T/dist/dental-$VERSION.tar"
B="$WORK_T/dental-$VERSION"
mkdir -p "$WORK_T/nas"
mkdir -p /etc/dental && chmod 700 /etc/dental && touch "$MARK"
printf 'SERVER_IP=127.0.0.1\nSERVER_NAME=dental.test\nLAN_CIDRS=127.0.0.0/8,172.16.0.0/12\nGATEWAY=127.0.0.1\nDNS_SERVERS=127.0.0.1\nADMIN_SSH_IP=\nMESSENGER_RELAY_HOST=\n' >/etc/dental/install.env
printf 'NAS_TYPE=dir\nNAS_PATH=%s\n' "$WORK_T/nas" >/etc/dental/backup-nas.env
chmod 600 /etc/dental/*.env

# 1. 설치 3·5단계
out="$(printf '같음\n' | "$B/install" --only 3,4,5 2>&1)" || fail "./install --only 3,4,5 실패: $out"
grep -q <<<"$out" '확인 완료 — 판' || fail "꾸러미 확인 문구: $out"
cmp -s /etc/dental/release-signing.pub "$B/release-signing.pub" || fail "서명 열쇠가 서버에 고정되지 않음"
{ grep -q <<<"$out" '\[5/8\]' && grep -q <<<"$out" "판 $VERSION, https://127.0.0.1 응답 확인"; } || fail "설치 출력: $out"
[ "$(readlink -f /opt/dental)" = "/opt/dental-releases/$VERSION" ] || fail "/opt/dental 연결"
grep -qx "DENTAL_VERSION=$VERSION" /opt/dental/.env || fail ".env 판"
ok "꾸러미 ./install(서명 확인·열쇠 고정) → install.sh 3·4·5단계: 비밀값 → DB → 역할·마이그레이션·첫 원장 계정 → 앱·Caddy → HTTPS 헬스체크(/opt/dental → 판 폴더)"

# 1-1. 메신저 꾸러미가 없으면 메신저는 꺼짐: 컨테이너 없음, /messenger는 포털로, 내부 주소는 404, messenger.env는 미리 만들어 둠
grep -qx 'MESSENGER=off' /opt/dental/.env || fail ".env 메신저 꺼짐"
grep -qx 'COMPOSE_PROFILES=' /opt/dental/.env || fail ".env profile 비어 있어야 함"
[ -z "$(docker ps -aq --filter label=com.docker.compose.project=dental --filter label=com.docker.compose.service=messenger)" ] || fail "꺼져 있는데 메신저 컨테이너가 있음"
CA0=/var/lib/dental/caddy/pki/authorities/local/root.crt
# 경로가 어디로 가는지: blocked(Caddy가 404) | messenger(대역 이미지) | portal(앱). curl --path-as-is로 우회 모양 그대로 보냄
route() {
  local r code
  r="$(curl -s --path-as-is --max-time 10 --cacert "$CA0" -w '\n%{http_code}' "https://127.0.0.1$1" || true)"
  code="${r##*$'\n'}"
  if [ "$code" = 404 ] && grep -qF '없는 주소입니다.' <<<"$r"; then echo blocked
  elif grep -qF -e 'messenger-stub' -e '"status":"ok"' <<<"${r%$'\n'*}" && ! grep -qF '"mode"' <<<"$r"; then echo messenger
  else echo "portal"; fi
}
# 메신저 저장소가 Caddy 2.10.2로 확인한 우회 모양(대문자·%69·//·/./·/x/../·%2f) — 켜짐·꺼짐 모두 Caddy가 404
INTERNAL_VARIANTS=(/messenger/api/internal /messenger/api/internal/x /MESSENGER/API/INTERNAL/x /messenger/api/Internal/x
  /messenger/api/%69nternal/x //messenger/api/internal/x /messenger//api/internal/x /messenger/api//internal/x
  /./messenger/api/internal/x /messenger/./api/internal/x /x/../messenger/api/internal/x /messenger/api/x/../internal/x
  /messenger/api/internal%2fx /messenger%2fapi%2finternal/x)
check_routes() { # $1 = 상태 이름, $2 = /messenger가 가야 할 곳(messenger|portal)
  local u
  for u in "${INTERNAL_VARIANTS[@]}"; do
    [ "$(route "$u")" = blocked ] || fail "$1: $u 가 막히지 않음($(route "$u"))"
  done
  for u in /messenger /messenger/ /messenger/app; do
    [ "$(route "$u")" = "$2" ] || fail "$1: $u → $(route "$u") ($2 이어야 함)"
  done
  # 인코딩된 앞부분(/%6Dessenger)은 메신저가 아니라 포털로
  for u in /messengerx / /%6Dessenger/api/me /%6dessenger/app; do
    [ "$(route "$u")" = portal ] || fail "$1: $u 가 포털로 가지 않음($(route "$u"))"
  done
  # /messenger 아래 인코딩된 영문·숫자·%25·%2F·%5C·%2E(메신저 63f38e5가 찾은 우회): 켜짐이면 Caddy가 404(메신저까지 안 감), 꺼짐이면 포털
  local enc=blocked
  [ "$2" = messenger ] || enc=portal
  for u in /messenger/%61pi/me /messenger/%2569nternal/x /messenger/api/%6De /messenger/%2e%2e/api/me /messenger/a%2Fb /messenger/a%5cb; do
    [ "$(route "$u")" = "$enc" ] || fail "$1: $u → $(route "$u") ($enc 이어야 함)"
  done
}
# 메신저 대역은 받은 주소를 그대로 돌려준다 → Caddy가 디코딩·정리하지 않고 원래 주소 그대로 넘기는지
raw_forward() { # $1 = 상태 이름
  local u body
  for u in /messenger/api/me /messenger/files/%EC%82%AC /messenger/files/a%20b '/messenger/api/search?q=%41%2F'; do
    body="$(curl -s --path-as-is --max-time 10 --cacert "$CA0" "https://127.0.0.1$u" || true)"
    [ "$body" = "messenger-stub $u" ] || fail "$1: $u 가 그대로 넘어가지 않음: $body"
  done
}
[ "$(curl -s -o /dev/null -w '%{http_code}' --cacert "$CA0" https://127.0.0.1/messenger/api/internal/x)" = 404 ] || fail "메신저 꺼짐: 내부 주소가 404가 아님"
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1/messenger/api/internal/x)" = 404 ] || fail "HTTP(80) 메신저 내부 주소가 404가 아님"
curl -fsS --cacert "$CA0" https://127.0.0.1/health >/dev/null || fail "메신저 꺼짐: 포털 헬스체크"
check_routes "메신저 꺼짐" portal
[ "$(stat -c '%a %U' /etc/dental/messenger.env)" = "600 root" ] || fail "messenger.env 권한 $(stat -c '%a %U' /etc/dental/messenger.env)"
ok "메신저 꾸러미 없음 → MESSENGER=off(컨테이너 없음), /messenger/api/internal*(우회 모양 14개 포함)은 HTTPS·HTTP 모두 404, /messenger·/messengerx·/는 포털, messenger.env는 root 600으로 미리 생성"

# 2. 비밀값 파일 권한: 컨테이너마다 자기 것만(앱 1500 dental-app, DB 999), 나머지는 root 600
[ "$(stat -c '%a %u' /etc/dental/runtime/app-secrets.env)" = "600 1500" ] || fail "앱 비밀값 권한 $(stat -c '%a %u' /etc/dental/runtime/app-secrets.env)"
[ "$(stat -c '%a %u' /etc/dental/runtime/postgres-password)" = "600 999" ] || fail "DB 비밀번호 파일 권한"
[ "$(stat -c '%a %U' /etc/dental/secrets.env)" = "600 root" ] || fail "secrets.env 권한"
for k in POSTGRES_PASSWORD DB_PASSWORD DB_PW_MIGRATOR DB_PW_OPS_WRITER DB_PW_BACKUP_READER DB_PW_MESSENGER_APP SESSION_SECRET DEVICE_TOKEN_KEY REPORTS_ASSERTION_KEY; do
  [ "$(grep -c "^$k=[0-9a-f]\{64\}$" /etc/dental/secrets.env)" = 1 ] || fail "비밀값 $k"
done
[ "$(stat -c '%a %u' /etc/dental/runtime/reports-assertion.key)" = "600 1500" ] || fail "포털 보고서 단언 열쇠 권한"
[ "$(stat -c '%a %G' /etc/dental/reports-assertion.key)" = "640 dental-assert" ] || fail "덴트웹용 보고서 단언 열쇠 권한 $(stat -c '%a %G' /etc/dental/reports-assertion.key)"
cmp -s /etc/dental/runtime/reports-assertion.key /etc/dental/reports-assertion.key || fail "보고서 단언 열쇠 사본이 다름"
grep -q REPORTS_ASSERTION /etc/dental/runtime/app-secrets.env && fail "앱 비밀값 묶음에 보고서 단언 열쇠가 섞임"
ok "비밀값 64자 무작위 9개(root 600), 컨테이너용 파일은 앱(uid 1500)·DB(uid 999)만 읽음, 보고서 단언 열쇠는 포털 600·덴트웹 그룹 640"

# 3. HTTPS(7.4): 루트 인증서로 경고 없이, HTTP는 HTTPS로, 루트 인증서는 HTTP로 내려받기, HSTS
CA=/var/lib/dental/caddy/pki/authorities/local/root.crt
health="$(curl -fsS --cacert "$CA" --resolve dental.test:443:127.0.0.1 https://dental.test/health)" || fail "이름 주소 HTTPS"
grep -q <<<"$health" '"mode":"production"' || fail "운영 모드가 아님: $health"
hdr="$(curl -sSI --cacert "$CA" https://127.0.0.1/health)"
grep -qi <<<"$hdr" '^strict-transport-security: max-age=31536000' || fail "HSTS 없음: $hdr"
if grep -qi <<<"$hdr" '^server:'; then fail "Server 머리글이 보임"; fi
[ "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://127.0.0.1/staff)" = "308 https://127.0.0.1/staff" ] || fail "HTTP→HTTPS"
{ curl -fsS http://127.0.0.1/dental-root.crt -o "$WORK_T/root.crt" && cmp -s "$WORK_T/root.crt" "$CA"; } || fail "루트 인증서 내려받기"
# 브라우저가 http를 https로 바꿔 열어도(2026-10-26 현장) 앱의 '등록되지 않은 기기' 화면이 아니라 인증서 파일
{ curl -fsS -k https://127.0.0.1/dental-root.crt -o "$WORK_T/root-https.crt" && cmp -s "$WORK_T/root-https.crt" "$CA"; } || fail "https로 루트 인증서 내려받기"
if curl -fsS https://127.0.0.1/health >/dev/null 2>&1; then fail "루트 인증서 없이도 신뢰됨"; fi
ok "HTTPS: 루트 인증서로 IP·이름 모두 경고 없음, HTTP→HTTPS 308, /dental-root.crt(HTTP·HTTPS 둘 다), HSTS, Server 머리글 숨김"

# 3-1. 접속 주소 위조(리뷰 수정 1차 PR-1): 기기가 보낸 X-Forwarded-For 는 Caddy 가 버린다. 업무망 밖 주소(10.99.99.99)를 적어 보내도
#      앱은 실제 접속 주소로 판단한다(업무망 안 → '등록되지 않은 기기', outside_lan 아님). 앱은 Caddy 고정 주소(proxy 망)만 믿는다.
spoof="$(curl -s --cacert "$CA" -H 'X-Forwarded-For: 10.99.99.99' https://127.0.0.1/api/auth/me || true)"
grep -q '"unregistered_device"' <<<"$spoof" || fail "위조한 X-Forwarded-For 가 앱까지 감: $spoof"
[ "$(docker inspect dental-caddy-1 -f '{{(index .NetworkSettings.Networks "dental_proxy").IPAddress}}')" = 172.30.3.2 ] || fail "Caddy proxy 망 주소가 172.30.3.2 가 아님"
app_proxy_ip="$(docker inspect dental-app-1 -f '{{(index .NetworkSettings.Networks "dental_proxy").IPAddress}}')"
# 앱은 고정 주소 없이 ip_range(172.30.3.8/29)에서 받는다 — Caddy 주소를 차지하지 않고, 다시 설치(O7)의 일회용 컨테이너와 부딪히지 않음
case "$app_proxy_ip" in 172.30.3.8|172.30.3.9|172.30.3.1[0-5]) ;; *) fail "앱 proxy 망 주소가 ip_range(172.30.3.8/29) 밖: $app_proxy_ip" ;; esac
[ "$(docker network inspect dental_proxy -f '{{.Internal}}')" = true ] || fail "proxy 망이 internal 이 아님"
ok "접속 주소: 기기가 보낸 X-Forwarded-For 는 버려짐, Caddy(고정 172.30.3.2)↔앱(ip_range 172.30.3.8/29) 전용 망"

# 4. 네트워크: DB는 바깥에 안 열림, 앱·DB는 인터넷 없는 내부 네트워크(O8의 컨테이너 쪽 — 호스트 방화벽은 ToDo 10)
if ss -ltn | grep -qE '[:.]5432\s'; then fail "DB 포트가 호스트에 열림"; fi
if docker compose -f /opt/dental/compose.yml exec -T app node -e "fetch('https://example.com',{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0),()=>process.exit(1))"; then fail "앱 컨테이너가 인터넷에 나감"; fi
[ "$(docker network inspect dental_internal -f '{{.Internal}}')" = true ] || fail "내부 네트워크가 internal이 아님"
[ "$(docker inspect dental-app-1 -f '{{.HostConfig.ReadonlyRootfs}}')" = true ] || fail "앱 파일 시스템 읽기 전용 아님"
ok "DB 포트 비공개, 앱·DB는 인터넷 없는 internal 네트워크(앱에서 바깥 접속 실패), 앱은 읽기 전용"

# 4-1. 포털 세션 확인(ADR 006 §7): 내부망의 다른 컨테이너에서만 app:8081, 바깥(호스트·Caddy)에서는 없음
itok="$(sed -n 's/^PORTAL_INTROSPECT_TOKEN=//p' /etc/dental/messenger-portal-client.env)"
[ -n "$itok" ] || fail "메신저용 세션 확인 토큰 없음"
iwget() { docker compose -f /opt/dental/compose.yml exec -T caddy wget -q -O- -T 5 --header "Authorization: Bearer $1" --header 'Content-Type: application/json' --post-data "$2" "$3" 2>&1 || true; }
[ "$(iwget "$itok" '{"token":"stack-test-garbage"}' http://app:8081/internal/session/introspect)" = '{"active":false}' ] || fail "내부망에서 세션 확인: $(iwget "$itok" '{"token":"x"}' http://app:8081/internal/session/introspect)"
iwget wrong-token '{"token":"x"}' http://app:8081/internal/session/introspect | grep -q '401' || fail "틀린 부르는 쪽 토큰이 401이 아님"
iwget "$itok" '{"token":"x"}' http://app:3000/internal/session/introspect | grep -q '404' || fail "공개 리스너(3000)에 /internal이 있음"
for u in https://dental.test/internal/session/introspect https://dental.test/internal; do
  [ "$(curl -s -o /dev/null -w '%{http_code}' --cacert "$CA" --resolve dental.test:443:127.0.0.1 -X POST -H "Authorization: Bearer $itok" -H 'Content-Type: application/json' -d '{"token":"x"}' "$u")" = 404 ] || fail "Caddy가 $u 를 넘김"
done
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1/internal/session/introspect)" = 404 ] || fail "HTTP(80)에서 /internal이 404가 아님"
if ss -ltn | grep -qE '[:.]8081\s'; then fail "내부 포트 8081이 호스트에 열림"; fi
[ "$(docker inspect dental-app-1 -f '{{len .HostConfig.PortBindings}}')" = 0 ] || fail "앱 컨테이너 포트가 게시됨"
[ "$(stat -c '%a %u' /etc/dental/runtime/portal-introspect-clients.env)" = "600 1500" ] || fail "세션 확인 해시 사본 권한"
docker logs dental-app-1 2>&1 | grep -qF "$itok" && fail "앱 로그에 세션 확인 토큰"
ok "포털 세션 확인: 내부망 app:8081만(토큰 맞으면 200, 틀리면 401), 공개 3000·Caddy(HTTPS·HTTP)·호스트에서는 /internal 없음(404·포트 닫힘), 로그에 토큰 없음"

# 5. 첫 원장 계정·설치 코드
psqlc() { docker compose -f /opt/dental/compose.yml exec -T db psql -X -q -At -U postgres -d dental -c "$1"; }
# 가장 큰 파일 번호(번호 사이가 비어도 됨: 갈래마다 번호를 따로 잡을 때)
latest_migration="$(find "$REPO/db/migrations" -name '[0-9][0-9][0-9][0-9]_*.sql' -printf '%f\n' | sort | tail -1 | cut -c1-4)"
latest_migration=$((10#$latest_migration))
[ "$(psqlc "SELECT login_id || '|' || must_change_password FROM core.account WHERE role = 'owner'")" = "admin|true" ] || fail "첫 원장 계정"
[ "$(psqlc "SELECT max(version) FROM meta.schema_migrations")" = "$latest_migration" ] || fail "마이그레이션 버전"
code="$(docker compose -f /opt/dental/compose.yml exec -T app node apps/api/src/cli.ts enroll-code --purpose owner --hours 72)" || fail "설치 코드"
grep -q <<<"$code" '기기 등록 코드(owner): ' || fail "설치 코드 출력: $code"
ok "첫 원장 계정 admin(첫 로그인 강제 변경), 마이그레이션 최신, 원장 기기 일회용 설치 코드"

# 6. 같은 구성에서 NAS 백업·복원 시험(compose exec 경로) → 기록
out="$("$OPS/backup.sh" --kind daily 2>&1)" || fail "백업 실패: $out"
[[ "$(printf '%s' "$out" | tail -n 1)" == "NAS 백업 완료 "* ]] || fail "백업 요약: $out"
out="$("$OPS/restore-test.sh" 2>&1)" || fail "복원 시험 실패: $out"
[[ "$(printf '%s' "$out" | tail -n 1)" == "복원 시험 통과: "* ]] || fail "복원 시험 요약: $out"
[ "$(psqlc "SELECT (SELECT count(*) FROM ops.backup_run WHERE ok) || '|' || (SELECT count(*) FROM ops.restore_test WHERE ok)")" = "1|1" ] || fail "백업·복원 시험 기록"
ok "운영 구성 그대로 NAS 백업(daily)·월간 복원 시험 통과, ops.backup_run·ops.restore_test 기록"

# 7. 기동 점검(7.7): pg_amcheck·접속 기록 사슬 → ops.health_snapshot
out="$(COMPOSE_FILE=/opt/dental/compose.yml "$OPS/boot-check.sh" 2>&1)" || fail "기동 점검 실패: $out"
[ "$(psqlc "SELECT metrics -> 'boot_check' ->> 'ok' FROM ops.health_snapshot WHERE metrics ? 'boot_check' ORDER BY id DESC LIMIT 1")" = true ] || fail "기동 점검 기록"
[ "$(psqlc "SHOW fsync")|$(psqlc "SHOW full_page_writes")|$(psqlc "SHOW synchronous_commit")|$(psqlc "SHOW data_checksums")" = "on|on|on|on" ] || fail "정전 대비 설정"
ok "기동 점검(pg_amcheck·접속 기록 사슬) 통과 기록, fsync·full_page_writes·synchronous_commit·데이터 체크섬 켜짐"

# 7-1. selfcheck(7.10)를 실제 구성에서: DB·HTTPS·백업 줄은 통과(방화벽·systemd는 시험 기계라 확인 필요가 정상)
sc="$(COMPOSE_FILE=/opt/dental/compose.yml "$OPS/selfcheck.sh" 2>&1)" || true
for want in '[통과] HTTPS: https://127.0.0.1 응답' '[통과] 마지막 성공 백업:' '[통과] 월간 복원 시험:' '[통과] DB 무결성(pg_amcheck):' \
  '[통과] 정전 대비 DB 설정:' '[통과] 접속 기록 해시 사슬:' '[통과] NAS 연결:' '[통과] 메신저 중계 개인키:' '[통과] 비밀값:'; do
  grep -qF <<<"$sc" "$want" || fail "selfcheck에 '$want' 없음: $sc"
done
ok "selfcheck를 실제 구성에서: HTTPS·마지막 백업·월간 복원 시험·pg_amcheck·정전 대비 설정·접속 기록 사슬·NAS·열쇠 통과"

# 8. O7: 같은 기계에서 다시 설치해도 비밀값·데이터 그대로, 앱 다시 켜기(--runtime-only + compose)
before="$(sha256sum /etc/dental/secrets.env /etc/dental/backup-age.key /etc/dental/messenger-relay.key 2>/dev/null || sha256sum /etc/dental/secrets.env)"
psqlc "UPDATE core.setting SET value = to_jsonb('닥터함치과(시험)'::text) WHERE key = 'clinic_name'" >/dev/null
out="$(BUNDLE_DIR="$B" "$OPS/install.sh" --only 3,4,5 2>&1)" || fail "두 번째 설치 실패: $out"
grep -q <<<"$out" '비밀값 파일이 이미 있어 그대로 둡니다' || fail "두 번째 설치 비밀값 문구"
grep -q <<<"$out" '원장 계정이 이미 있어 그대로 둡니다' || fail "두 번째 설치 원장 계정 문구"
[ "$before" = "$(sha256sum /etc/dental/secrets.env /etc/dental/backup-age.key /etc/dental/messenger-relay.key 2>/dev/null || sha256sum /etc/dental/secrets.env)" ] || fail "다시 설치하면서 비밀값이 바뀜"
[ "$(psqlc "SELECT value #>> '{}' FROM core.setting WHERE key = 'clinic_name'")" = "닥터함치과(시험)" ] || fail "다시 설치하면서 데이터가 바뀜"
"$OPS/install.sh" --runtime-only || fail "--runtime-only"
{ docker compose -f /opt/dental/compose.yml restart app >/dev/null && docker compose -f /opt/dental/compose.yml up -d --wait >/dev/null; } || fail "앱 다시 켜기"
curl -fsS --cacert "$CA" https://127.0.0.1/health >/dev/null || fail "다시 켠 뒤 헬스체크"
ok "O7: 두 번째 설치에도 비밀값·데이터 그대로(역할 비밀번호만 다시 맞춤), 앱 다시 켜도 정상"

# 9. 업데이트(7.9): 서명 확인 → 사전 백업 → 새 판 → 마이그레이션 → 헬스체크
docker tag "dental-app:$VERSION" dental-app:0.9.1-test
# 메신저 대역 이미지(진짜 메신저 아님): /messenger/api/health → ok, Upgrade 요청 → 101. 0.9.1 꾸러미에 같이 싣는다
stub="$WORK_T/msgstub"
mkdir -p "$stub"
cat >"$stub/server.js" <<'JS'
const http = require("node:http");
const s = http.createServer((req, res) => {
  if (req.url === "/messenger/api/health" && process.env.STUB_SICK === "1") { res.writeHead(503); res.end("sick"); return; }
  if (req.url === "/messenger/api/health") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"status":"ok"}'); return; }
  res.writeHead(200, { "content-type": "text/plain" }); res.end("messenger-stub " + req.url);
});
s.on("upgrade", (req, sock) => { sock.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"); });
s.listen(Number(process.env.PORT || 3000), process.env.HOST || "0.0.0.0");
JS
printf 'FROM dental-app:%s\nCOPY server.js /stub/server.js\nUSER 1000\nCMD ["node", "/stub/server.js"]\n' "$VERSION" >"$stub/Dockerfile"
docker build -q -t dental-messenger-app:0.0.1-test "$stub" >/dev/null || fail "메신저 대역 이미지 만들기"
docker save dental-messenger-app:0.0.1-test | gzip -1 >"$WORK_T/messenger.tar.gz"
"$OPS/release/build-bundle.sh" --version 0.9.1-test --key "$WORK_T/sign.key" --images dental-app:0.9.1-test \
  --messenger-image "$WORK_T/messenger.tar.gz" --messenger-version 0.0.1-test --out "$WORK_T/dist" >/dev/null || fail "새 꾸러미"
out="$(/opt/dental/ops/update.sh "$WORK_T/dist/dental-0.9.1-test.tar" 2>&1)" || fail "업데이트 실패: $out"
[ "$(readlink -f /opt/dental)" = /opt/dental-releases/0.9.1-test ] || fail "새 판으로 안 바뀜"
[ "$(psqlc "SELECT count(*) FROM ops.backup_run WHERE kind = 'pre_update' AND ok")" = 1 ] || fail "사전 백업 기록"
[ "$(psqlc "SELECT value #>> '{}' FROM core.setting WHERE key = 'clinic_name'")" = "닥터함치과(시험)" ] || fail "업데이트 뒤 데이터"
curl -fsS --cacert "$CA" https://127.0.0.1/health >/dev/null || fail "업데이트 뒤 헬스체크"
ok "업데이트: 고정 열쇠로 서명 확인 → NAS 사전 백업 → 판 0.9.1 → 헬스체크, 데이터 그대로"

# 9-1. 메신저 켜짐(꾸러미에 이미지 + 체크섬): 컨테이너 healthy, Caddy /messenger(웹소켓 포함), 내부 주소 404, DB 접속
msg_check() {
  grep -qx 'MESSENGER=on' /opt/dental/.env || fail "$1: .env 메신저 켜짐 아님"
  grep -qx 'MESSENGER_VERSION=0.0.1-test' /opt/dental/.env || fail "$1: 메신저 판"
  local st=""
  for _ in $(seq 1 30); do
    st="$(docker inspect -f '{{.State.Health.Status}}' dental-messenger-1 2>/dev/null || true)"
    [ "$st" = healthy ] && break
    sleep 2
  done
  [ "$st" = healthy ] || fail "$1: 메신저 컨테이너 상태 '$st'"
  [ "$(docker inspect -f '{{.Config.User}}|{{.HostConfig.ReadonlyRootfs}}' dental-messenger-1)" = "1000:1000|true" ] || fail "$1: 메신저 컨테이너 설정"
  [ "$(docker inspect -f '{{len .HostConfig.PortBindings}}' dental-messenger-1)" = 1 ] || fail "$1: 메신저 포트가 하나가 아님"
  [ "$(docker inspect -f '{{len (index .HostConfig.PortBindings "3000/tcp")}}' dental-messenger-1)" = 1 ] || fail "$1: 3000 바인딩이 하나가 아님"
  [ "$(docker inspect -f '{{(index .HostConfig.PortBindings "3000/tcp" 0).HostIp}}|{{(index .HostConfig.PortBindings "3000/tcp" 0).HostPort}}' dental-messenger-1)" = "127.0.0.1|13000" ] || fail "$1: 메신저 포트가 127.0.0.1:13000만이어야 함"
  # 러너의 docker-proxy는 ss에 안 잡힐 수 있다. 게시 주소와 루프백 응답으로 확인한다.
  [ "$(docker port dental-messenger-1 3000)" = "127.0.0.1:13000" ] || fail "$1: 게시 주소가 127.0.0.1:13000이 아님: $(docker port dental-messenger-1 3000)"
  curl -fsS --max-time 5 http://127.0.0.1:13000/messenger/api/health | grep -q '"status":"ok"' || fail "$1: 루프백 13000에서 메신저 헬스체크 실패"
  [ "$(docker network inspect dental_loopback -f '{{.Internal}}')" = false ] || fail "$1: loopback 네트워크가 internal"
  [ "$(docker network inspect dental_loopback -f '{{index .Options "com.docker.network.bridge.enable_ip_masquerade"}}')" = false ] || fail "$1: loopback 네트워크가 NAT를 켬"
  docker inspect dental-messenger-1 -f '{{json .NetworkSettings.Networks}}' | grep -q 'dental_internal' || fail "$1: 메신저가 internal에 없음"
  docker inspect dental-messenger-1 -f '{{json .NetworkSettings.Networks}}' | grep -q 'dental_loopback' || fail "$1: 메신저가 loopback에 없음"
  if docker compose -f /opt/dental/compose.yml exec -T messenger node -e "fetch('https://example.com',{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0),()=>process.exit(1))"; then
    fail "$1: 메신저 컨테이너가 인터넷에 나감"
  fi
  local lan_ip
  lan_ip="$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1 || true)"
  if [ -n "$lan_ip" ] && curl -fsS --max-time 3 "http://${lan_ip}:13000/messenger/api/health" >/dev/null 2>&1; then
    fail "$1: 메신저 13000이 ${lan_ip} 에서도 열림"
  fi
  if grep -q DENTWEB_INGRESS_TOKEN /etc/dental/messenger.env; then fail "$1: 수신 토큰이 messenger.env에 있음"; fi
  curl -fsS --cacert "$CA" https://127.0.0.1/messenger/api/health | grep -q '"status":"ok"' || fail "$1: Caddy → 메신저 헬스체크"
  [ "$(curl -s -o /dev/null -w '%{http_code}' --http1.1 --max-time 5 --cacert "$CA" -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: c3RhY2stdGVzdC1rZXkxMg==' https://127.0.0.1/messenger/api/ws)" = 101 ] || fail "$1: 웹소켓 업그레이드가 101이 아님"
  for u in /messenger/api/internal /messenger/api/internal/notice; do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --cacert "$CA" -X POST "https://127.0.0.1$u")" = 404 ] || fail "$1: Caddy가 $u 를 넘김"
  done
  check_routes "$1" messenger
  raw_forward "$1"
  curl -fsS --cacert "$CA" https://127.0.0.1/health >/dev/null || fail "$1: 포털 헬스체크"
}
msg_check "업데이트 뒤"
[ "$(stat -c '%a %U' /etc/dental/messenger.env)" = "600 root" ] || fail "messenger.env 권한"
mpw="$(sed -n 's/^DB_PASSWORD=//p' /etc/dental/messenger.env)"
[ -n "$mpw" ] || fail "messenger.env DB_PASSWORD 없음"
[ "$(PGPASSWORD="$mpw" docker compose -f /opt/dental/compose.yml exec -T -e PGPASSWORD db psql -X -At -h 127.0.0.1 -U messenger_app -d dental -c 'SELECT current_user' 2>/dev/null)" = messenger_app ] || fail "messenger.env 비밀번호로 messenger_app 접속 실패"
unset mpw
sc="$(COMPOSE_FILE=/opt/dental/compose.yml "$OPS/selfcheck.sh" 2>&1)" || true
grep -qF <<<"$sc" '[통과] 원내 메신저' || fail "selfcheck 메신저 줄: $(grep -F '메신저' <<<"$sc")"
ok "메신저(대역 이미지) 켜짐: 꾸러미 체크섬 → docker load → healthy(uid 1000·읽기 전용·127.0.0.1:13000만), Caddy /messenger 200·웹소켓(/messenger/api/ws) 101, /messenger/api/internal*(우회 모양 포함)·/messenger 아래 인코딩 영문·%25·%2F·%5C·%2E 404, /%6Dessenger·/messengerx·/는 포털, 원래 주소 그대로 전달, messenger.env 비밀번호로 messenger_app 접속, selfcheck 통과"

# 9-2. 메신저가 안 떠도(healthy 아님) 포털 켜기는 성공: dental.service와 같은 순서(--runtime-only → start.sh)로 다시 켬
#      → 포털 헬스체크·기동 점검 통과, selfcheck는 '원내 메신저'만 확인 필요. 예전 방식(전부 up --wait)은 여기서 healthy를 기다림
echo 'STUB_SICK=1' >>/etc/dental/messenger.env
docker compose -f /opt/dental/compose.yml stop -t 20 >/dev/null 2>&1 || fail "끄기"
/opt/dental/ops/install.sh --runtime-only >/dev/null || fail "메신저 아픔: --runtime-only"
[ "$(stat -c '%a %U' /etc/dental/messenger.env)" = "600 root" ] || fail "messenger.env 권한(수동 줄 추가 뒤)"
t0="$(date +%s)"
out="$(WAIT_TIMEOUT=180 /opt/dental/ops/start.sh 2>&1)" || fail "메신저가 아픈데 start.sh(dental.service) 실패: $out"
dt=$(($(date +%s) - t0))
st="$(docker inspect -f '{{.State.Health.Status}}' dental-messenger-1 2>/dev/null || true)"
[ "$st" != healthy ] || fail "대역 메신저가 아파야 하는데 $st"
[ "$(docker inspect -f '{{.State.Running}}' dental-messenger-1)" = true ] || fail "메신저 컨테이너가 켜지지 않음"
curl -fsS --cacert "$CA" https://127.0.0.1/health >/dev/null || fail "메신저 아픔: 포털 헬스체크"
out="$(COMPOSE_FILE=/opt/dental/compose.yml /opt/dental/ops/boot-check.sh 2>&1)" || fail "메신저 아픔: 기동 점검 실패: $out"
sc="$(COMPOSE_FILE=/opt/dental/compose.yml "$OPS/selfcheck.sh" 2>&1)" || true
grep -qF <<<"$sc" '[확인 필요] 원내 메신저: 컨테이너' || fail "selfcheck 메신저 확인 필요 줄: $(grep -F '메신저' <<<"$sc")"
grep -qF <<<"$sc" '[통과] HTTPS: https://127.0.0.1 응답' || fail "메신저 아픔: selfcheck HTTPS 줄"
# 대역이 정말 아픈지(헬스 503) 확인 — 예전 방식(전부 up --wait)은 이 상태에서 healthy를 기다리다 멈추거나(최대 5분) 실패한다
[ "$(curl -s -o /dev/null -w '%{http_code}' --cacert "$CA" https://127.0.0.1/messenger/api/health)" = 503 ] || fail "대역 메신저 헬스가 503이 아님"
sed -i '/^STUB_SICK=/d' /etc/dental/messenger.env
WAIT_TIMEOUT=180 /opt/dental/ops/start.sh >/dev/null 2>&1 || fail "메신저 고친 뒤 start.sh"
msg_check "메신저 고친 뒤"
ok "메신저가 healthy가 아니어도 --runtime-only → start.sh(dental.service) ${dt}초 만에 성공·포털 정상·기동 점검 통과, selfcheck는 '원내 메신저'만 확인 필요(메신저 헬스 503), 고치면 다시 통과"

# 10. P13: 깨진 꾸러미(서명은 맞지만 앱이 안 켜지고, 마이그레이션 하나가 DB를 바꿈) → 자동으로 이전 판 + 사전 백업으로 복귀
bad="$WORK_T/bad"
mkdir -p "$bad"
printf 'CREATE TABLE core.update_marker (x int);\n' >"$bad/0099_update_marker.sql"
printf 'FROM dental-app:%s\nCOPY 0099_update_marker.sql /app/db/migrations/\nCMD ["node", "-e", "process.exit(1)"]\n' "$VERSION" >"$bad/Dockerfile"
docker build -q -t dental-app:0.9.2-test "$bad" >/dev/null || fail "깨진 이미지 만들기"
"$OPS/release/build-bundle.sh" --version 0.9.2-test --key "$WORK_T/sign.key" --images dental-app:0.9.2-test --out "$WORK_T/dist" >/dev/null || fail "깨진 꾸러미"
t0="$(date +%s)"
set +e
out="$(HEALTH_TRIES=20 /opt/dental/ops/update.sh "$WORK_T/dist/dental-0.9.2-test.tar" 2>&1)"
code=$?
set -e
[ "$code" = 3 ] || fail "되돌리기 끝 상태 $code: $out"
grep -q <<<"$out" '되돌리기 완료: 판 0.9.1-test' || fail "되돌리기 문구: $out"
[ "$(readlink -f /opt/dental)" = /opt/dental-releases/0.9.1-test ] || fail "이전 판으로 안 돌아감"
[ "$(psqlc "SELECT count(*) FROM pg_tables WHERE schemaname = 'core' AND tablename = 'update_marker'")" = 0 ] || fail "깨진 판의 DB 변경이 남음"
[ "$(psqlc "SELECT max(version) FROM meta.schema_migrations")" = "$latest_migration" ] || fail "DB 버전이 되돌아가지 않음"
[ "$(psqlc "SELECT value #>> '{}' FROM core.setting WHERE key = 'clinic_name'")" = "닥터함치과(시험)" ] || fail "되돌린 뒤 데이터"
curl -fsS --cacert "$CA" https://127.0.0.1/health >/dev/null || fail "되돌린 뒤 헬스체크"
[ $(($(date +%s) - t0)) -lt 600 ] || fail "되돌리기가 10분을 넘음"
msg_check "되돌린 뒤"
ok "P13: 깨진 꾸러미 → $(($(date +%s) - t0))초 만에 이전 판·업데이트 직전 데이터로 자동 복귀(깨진 판의 마이그레이션 흔적 없음)"

# 11. 변조·다른 열쇠 꾸러미는 아무것도 바꾸기 전에 거부(사전 백업도 안 함)
runs="$(psqlc "SELECT count(*) FROM ops.backup_run")"
tamper="$WORK_T/tamper" && mkdir -p "$tamper" && tar -x -C "$tamper" -f "$WORK_T/dist/dental-0.9.1-test.tar"
mv "$tamper/dental-0.9.1-test" "$tamper/dental-0.9.3-test"
echo "0.9.3-test" >"$tamper/dental-0.9.3-test/VERSION"
tar -C "$tamper" -cf "$WORK_T/dist/tampered.tar" dental-0.9.3-test
if out="$(/opt/dental/ops/update.sh "$WORK_T/dist/tampered.tar" 2>&1)"; then fail "변조 꾸러미로 업데이트됨"; fi
grep -q <<<"$out" '체크섬이 맞지 않습니다' || fail "변조 문구: $out"
openssl genpkey -algorithm ed25519 -out "$WORK_T/other.key" 2>/dev/null
"$OPS/release/build-bundle.sh" --version 0.9.4-test --key "$WORK_T/other.key" --no-images --out "$WORK_T/dist" >/dev/null
if out="$(/opt/dental/ops/update.sh "$WORK_T/dist/dental-0.9.4-test.tar" 2>&1)"; then fail "다른 열쇠 꾸러미로 업데이트됨"; fi
grep -q <<<"$out" '서명이 맞지 않습니다' || fail "다른 열쇠 문구: $out"
{ [ "$(psqlc "SELECT count(*) FROM ops.backup_run")" = "$runs" ] && [ "$(readlink -f /opt/dental)" = /opt/dental-releases/0.9.1-test ]; } || fail "거부했는데 무언가 바뀜"
ok "변조(VERSION 1바이트)·다른 서명 열쇠 꾸러미 → 업데이트 거부, 백업·판 그대로"

echo "결과: ${passed}개 통과"
