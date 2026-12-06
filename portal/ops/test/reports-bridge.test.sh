#!/usr/bin/env bash
# 보고서 운반: 가짜 업스트림으로 유닉스 소켓 브리지만 확인한다.
# 5088에 서버를 새로 띄우지 않고, 덴트웹 앱·비밀번호 파일을 만들지 않는다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OPS="$ROOT/ops"
WORK="$(mktemp -d)"
UP_PID=""
BR_PID=""
CLOSED_PID=""
PERM_PID=""
cleanup() {
  if [ -n "$UP_PID" ]; then kill "$UP_PID" 2>/dev/null || true; fi
  if [ -n "$BR_PID" ]; then kill "$BR_PID" 2>/dev/null || true; fi
  if [ -n "$CLOSED_PID" ]; then kill "$CLOSED_PID" 2>/dev/null || true; fi
  if [ -n "$PERM_PID" ]; then kill "$PERM_PID" 2>/dev/null || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }

echo "보고서 브리지 시험(가짜 업스트림)"

[ ! -e "$ROOT/apps/reports" ] || fail "apps/reports 가 남아 있음"
[ ! -e "$OPS/reports/dental-reports.service" ] || fail "5088을 여는 dental-reports.service 가 남아 있음"
[ ! -e "$OPS/compose.reports.yml" ] || fail "보고서용 compose 가 남아 있음"
grep -q 'path="/login"' "$ROOT/apps/web/src/App.tsx" || fail "포털 /login 이 없음"
grep -q 'REPORTS_BRIDGE_TARGET=127.0.0.1:5088' "$OPS/reports/dental-reports-bridge.service" || fail "브리지 대상이 기존 루프백이 아님"
grep -q 'dentweb-lab-dashboard.service' "$OPS/reports/dental-reports-bridge.service" || fail "기존 보고서 유닛을 언급하지 않음"
if grep -qE 'docker run|ListenStream|0\.0\.0\.0|/opt/dentweb|set_owner_password' "$OPS/reports/dental-reports-bridge.service"; then
  fail "브리지 유닛이 새 서버·덴트웹 설치 경로를 다룸"
fi
if grep -q 'dental-reports' "$OPS/lib/install.sh"; then fail "install.sh 가 보고서 유닛을 켬"; fi
if grep -E '5088|REPORTS_TOKEN|DENTWEB_REPORTS_TOKEN' "$OPS/compose.yml"; then fail "기본 compose 가 보고서 포트를 염"; fi
# shellcheck disable=SC2016
grep -q 'reports-${REPORTS:-off}.caddy' "$OPS/compose.yml" || fail "보고서 길은 기본 off"
grep -q 'unix//run/dental/reports.sock' "$OPS/caddy/reports-on.caddy" || fail "Caddy가 소켓을 보지 않음"
if grep -E 'host\.docker\.internal|0\.0\.0\.0' "$OPS/caddy/reports-on.caddy"; then fail "켠 Caddy 조각이 호스트 포트를 가리킴"; fi
if grep -E '5088' "$OPS/caddy/reports-on.caddy" | grep -v 'header_up Host 127.0.0.1:5088' | grep -q .; then
  fail "Caddy가 5088로 직접 프록시함"
fi
grep -q 'header_up Host 127.0.0.1:5088' "$OPS/caddy/reports-on.caddy" || fail "Host 를 127.0.0.1:5088 로 맞추지 않음"
grep -q 'header_up -X-Dental-Role' "$OPS/caddy/reports-on.caddy" || fail "신원 헤더를 지우지 않음"
grep -q 'forward_auth app-proxy:3000' "$OPS/caddy/reports-on.caddy" || fail "보고서 문이 포털 세션을 확인하지 않음"
grep -q 'copy_headers X-Dental-Reports-Assertion' "$OPS/caddy/reports-on.caddy" || fail "단언을 업스트림으로 넘기지 않음"
strip_at="$(grep -n -F 'request_header -X-Dental-Reports-Assertion' "$OPS/caddy/reports-on.caddy" | head -n1 | cut -d: -f1)"
auth_at="$(grep -n -F 'forward_auth app-proxy:3000' "$OPS/caddy/reports-on.caddy" | head -n1 | cut -d: -f1)"
proxy_at="$(grep -n -F 'reverse_proxy unix//run/dental/reports.sock' "$OPS/caddy/reports-on.caddy" | head -n1 | cut -d: -f1)"
if [ -z "$strip_at" ] || [ -z "$auth_at" ] || [ -z "$proxy_at" ] || [ "$strip_at" -ge "$auth_at" ] || [ "$auth_at" -ge "$proxy_at" ]; then
  fail "단언을 지우기 전에 포털 문·업스트림 순서가 아님"
fi
if awk '/reverse_proxy unix\/\//,/^}/' "$OPS/caddy/reports-on.caddy" | grep -q 'X-Dental-Reports-Assertion'; then
  fail "업스트림으로 가기 전에 포털 단언을 지움"
fi
grep -F '@reports path /reports*' "$OPS/caddy/reports-off.caddy" >/dev/null || fail "기본 /reports 규칙 없음"
grep -F '404' "$OPS/caddy/reports-off.caddy" >/dev/null || fail "기본 /reports 가 404가 아님"
grep -F '/run/dental:/run/dental' "$OPS/compose.reports-bridge.yml" >/dev/null || fail "소켓 디렉터리 마운트 없음"
grep -F './caddy:/etc/caddy:ro' "$OPS/compose.reports-bridge.yml" >/dev/null || fail "override가 기본 Caddyfile 마운트를 빼 먹음"
if grep -E 'TOKEN=|set_owner_password|/opt/dentweb|^[[:space:]]*ports:' "$OPS/compose.reports-bridge.yml" "$OPS/reports/reports-bridge.sh"; then
  fail "override·켜기 스크립트가 포트·토큰·설치된 앱을 다룸"
fi
grep -q 'reports-bridge.on' "$OPS/lib/install.sh" || fail "설치가 보고서 켜기 표시를 보지 않음"
grep -F 'handle /messenger/api/internal*' "$OPS/caddy/Caddyfile" >/dev/null || fail "HTTP 내부 경로 404 없음"
grep -F '@messenger_internal path /messenger/api/internal /messenger/api/internal/*' "$OPS/caddy/Caddyfile" >/dev/null || fail "HTTPS 내부 경로 404 없음"
grep -F '/messenger/api/internal/dentweb/reports' "$OPS/caddy/Caddyfile" >/dev/null || fail "dentweb 수신 경로를 Caddy가 적지 않음"
rule_at="$(grep -n -F '@messenger_internal path /messenger/api/internal ' "$OPS/caddy/Caddyfile" | head -n1 | cut -d: -f1)"
# shellcheck disable=SC2016
import_at="$(grep -n -F 'import {$MESSENGER_ROUTES' "$OPS/caddy/Caddyfile" | head -n1 | cut -d: -f1)"
if [ -z "$rule_at" ] || [ -z "$import_at" ] || [ "$rule_at" -ge "$import_at" ]; then
  fail "내부 경로 404가 메신저 프록시보다 뒤"
fi
pin_value() { sed -n "s/^$1=//p" "$OPS/release/messenger.pin" | head -n1 | tr -d '[:space:]'; }
[ "$(pin_value MESSENGER_VERSION)" = 0.2.27 ] || fail "메신저 pin 판: $(pin_value MESSENGER_VERSION)"
[ "$(pin_value MESSENGER_TAG)" = v0.2.27 ] || fail "메신저 pin 태그"
[ "$(pin_value MESSENGER_ASSET)" = dental-messenger-app-0.2.27-linux-amd64.tar.gz ] || fail "메신저 pin 파일 이름"
[ "$(pin_value MESSENGER_SHA256)" = 669033a6edbaa8b88ed5d1a6b127dbe1b09de3c220dbc1058443cb1173f69c31 ] || fail "메신저 pin SHA-256"
[ "$(pin_value MESSENGER_IMAGE_ID)" = sha256:d4561091c8a73d7957a8a25bf866dad2874fea01b47d834c38cbafcd9f962b8a ] || fail "메신저 pin 이미지 ID"
[ "$(pin_value MESSENGER_IMAGE_REF)" = ghcr.io/drham-dental/dental-messenger-app@sha256:2530f9800b2eaf5d01e2ce0585d16a9f1450e28fc4553cc71d0203b3b71c1527 ] || fail "메신저 pin 이미지 주소"
[ "$(pin_value MESSENGER_IMAGE_DIGEST)" = sha256:2530f9800b2eaf5d01e2ce0585d16a9f1450e28fc4553cc71d0203b3b71c1527 ] || fail "메신저 pin GHCR digest"
[ "$(pin_value MESSENGER_COMMIT)" = 336769c7c8ffa14e3d93c424ca676e80e89c4dec ] || fail "메신저 pin 커밋"
if grep -q '^MESSENGER_IMAGE_DIGEST=sha256:8b4699f1' "$OPS/release/messenger.pin"; then fail "OCI 아카이브 digest 를 GHCR pin 에 넣음"; fi
case "$(pin_value MESSENGER_ASSET)" in *"$(pin_value MESSENGER_VERSION)"*) ;; *) fail "asset 이름과 판이 다름" ;; esac
case "$(pin_value MESSENGER_IMAGE_REF)" in
  *:"$(pin_value MESSENGER_VERSION)") ;;
  *"@$(pin_value MESSENGER_IMAGE_DIGEST)") ;;
  *) fail "이미지 주소가 판 태그도 digest도 아님" ;;
esac
case "$(pin_value MESSENGER_TAG)" in "v$(pin_value MESSENGER_VERSION)") ;; *) fail "릴리스 태그와 판이 다름" ;; esac
# 릴리스 때 fetch-messenger.sh 가 이미지 ID·GHCR digest 를 확인하고, 서버 update.sh 는 그 tar 체크섬을 확인한 뒤 불러온다.
grep -q 'got_id' "$OPS/release/fetch-messenger.sh" || fail "fetch-messenger 가 이미지 ID를 확인하지 않음"
grep -q 'image_digest' "$OPS/release/fetch-messenger.sh" || fail "fetch-messenger 가 GHCR digest 를 확인하지 않음"
grep -q 'inst_messenger_load' "$OPS/update.sh" || fail "update.sh 가 메신저 묶음을 확인하지 않음"
grep -q 'sha256sum --check' "$OPS/lib/install.sh" || fail "update 경로가 tar 체크섬을 확인하지 않음"
msg_block="$(awk '/^  messenger:$/{p=1; next} p && /^  [^ ]/{exit} p{print}' "$OPS/compose.yml")"
ports="$(printf '%s\n' "$msg_block" | awk '/^    ports:$/{g=1; next} g && /^    [^ ]/{exit} g{print}')"
[ "$(printf '%s\n' "$ports" | sed '/^[[:space:]]*$/d')" = '      - "127.0.0.1:13000:3000"' ] || fail "메신저 포트가 127.0.0.1:13000:3000 만이어야 함: ${ports}"
if printf '%s\n' "$msg_block" | grep -q 'DENTWEB_INGRESS_TOKEN'; then fail "메신저 서비스에 수신 토큰이 있음"; fi
if grep -E '13000:3000' "$OPS/compose.yml" "$OPS/compose.messenger-loopback.yml" | grep -v '127.0.0.1:13000:3000'; then fail "13000이 루프백이 아님"; fi
grep -q 'networks: \[internal, loopback\]' "$OPS/compose.yml" || fail "메신저가 internal 만이면 Docker가 13000을 게시하지 않음"
grep -q 'com.docker.network.bridge.enable_ip_masquerade: "false"' "$OPS/compose.yml" || fail "loopback 네트워크가 NAT를 켬"
if awk '/^  loopback:$/{p=1; next} p && /^  [^ ]/{exit} p{print}' "$OPS/compose.yml" | grep -q 'internal: true'; then
  fail "loopback 네트워크가 internal이라 포트가 안 열림"
fi
if grep -R -n -E --exclude-dir=test 'DENTWEB_INGRESS_TOKEN=.+' "$OPS" --include='*.yml' --include='*.sh' --include='*.env' --include='*.caddy'; then fail "DENTWEB_INGRESS_TOKEN 값을 넣음"; fi
ok "포털 운반 설정: 새 보고서 서버 없음, /login 유지, 기본 404, pin 0.2.27, 메신저 포트는 127.0.0.1:13000만"

if REPORTS_BRIDGE_TARGET='10.1.1.1:5088' REPORTS_BRIDGE_SOCKET="$WORK/bad.sock" python3 "$OPS/reports/bridge.py"; then
  fail "업무망 주소를 허용함"
fi
[ ! -e "$WORK/bad.sock" ] || fail "거절했는데 소켓이 생김"
if REPORTS_BRIDGE_TARGET='0.0.0.0:5088' REPORTS_BRIDGE_SOCKET="$WORK/bad2.sock" python3 "$OPS/reports/bridge.py"; then
  fail "모든 인터페이스 주소를 허용함"
fi
ok "브리지는 루프백이 아닌 주소를 거부"

python3 - <<'PY' >"$WORK/up.port" &
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _body(self, status, payload):
        data = payload.encode()
        self.send_response(status)
        self.send_header("content-type", "text/plain; charset=utf-8")
        self.send_header("content-length", str(len(data)))
        self.send_header("connection", "close")
        role = self.headers.get("X-Dental-Role")
        self.send_header("x-saw-role", role if role else "absent")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.startswith("/reports/login"):
            self._body(503, "locked")
            return
        self._body(200, self.path)

    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(n)
        self._body(200, self.path + "\n" + raw.decode())

    def log_message(self, fmt, *args):
        return

httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
print(httpd.server_address[1], flush=True)
httpd.serve_forever()
PY
UP_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -s "$WORK/up.port" ] && break
  sleep 0.1
done
port="$(head -n1 "$WORK/up.port")"
[ -n "$port" ] || fail "가짜 업스트림 포트 없음"
[ "$port" != "5088" ] || fail "가짜 업스트림이 5088을 씀"

REPORTS_BRIDGE_TARGET="127.0.0.1:$port" REPORTS_BRIDGE_SOCKET="$WORK/reports.sock" python3 "$OPS/reports/bridge.py" &
BR_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -S "$WORK/reports.sock" ] && break
  sleep 0.1
done
[ -S "$WORK/reports.sock" ] || fail "소켓이 생기지 않음"

BR_PID="$BR_PID" python3 - "$WORK/reports.sock" <<'PY'
import os, socket, sys
sock_path = sys.argv[1]

def exchange(raw: bytes) -> bytes:
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(sock_path)
    s.sendall(raw)
    data = b""
    while True:
        chunk = s.recv(65536)
        if not chunk:
            break
        data += chunk
    s.close()
    return data

deep = exchange(b"GET /reports/?kind=&id=fake:r2 HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n")
if b"HTTP/1.1 200" not in deep or b"/reports/?kind=&id=fake:r2" not in deep:
    sys.stderr.write(deep.decode(errors="replace") + "\n")
    raise SystemExit("쿼리 깊은 주소가 그대로 전달되지 않음")
body = deep.split(b"\r\n\r\n", 1)[-1]
if b"%3A" in body:
    raise SystemExit("쿼리의 콜론이 바뀜")
static = exchange(b"GET /reports/static/app.css HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n")
if b"HTTP/1.1 200" not in static or b"/reports/static/app.css" not in static:
    raise SystemExit("정적 경로가 전달되지 않음")
login = exchange(b"GET /reports/login HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n")
if b"HTTP/1.1 503" not in login or b"locked" not in login:
    raise SystemExit("잠긴 503이 전달되지 않음")
if b"x-saw-role: absent" not in login.lower():
    raise SystemExit("브리지가 신원 헤더를 붙임")
post_body = b"id=chair:r12"
post = exchange(
    b"POST /reports/api/open HTTP/1.1\r\nHost: test\r\nConnection: close\r\nContent-Length: "
    + str(len(post_body)).encode()
    + b"\r\n\r\n"
    + post_body
)
if b"HTTP/1.1 200" not in post or b"/reports/api/open" not in post or b"id=chair:r12" not in post:
    raise SystemExit("API 본문이 전달되지 않음")
pid = os.environ["BR_PID"]
inodes = set()
for name in os.listdir(f"/proc/{pid}/fd"):
    try:
        target = os.readlink(f"/proc/{pid}/fd/{name}")
    except OSError:
        continue
    if target.startswith("socket:[") and target.endswith("]"):
        inodes.add(target[len("socket:["):-1])
for net in ("tcp", "tcp6"):
    lines = open(f"/proc/{pid}/net/{net}", encoding="ascii").read().splitlines()[1:]
    for line in lines:
        parts = line.split()
        if len(parts) > 9 and parts[3] == "0A" and parts[9] in inodes:
            raise SystemExit("브리지가 TCP 포트를 열고 있음")
print("transport-ok")
PY
ok "가짜 업스트림: 쿼리 :rN·정적 경로·503·API 본문을 그대로 전달하고 TCP는 열지 않음"

# 업스트림이 없으면 502. 포털 경로를 이 브리지가 가로채지는 않는다(소켓은 /reports 운반만).
closed="$WORK/closed.sock"
REPORTS_BRIDGE_TARGET="127.0.0.1:1" REPORTS_BRIDGE_SOCKET="$closed" python3 "$OPS/reports/bridge.py" &
CLOSED_PID=$!
# 164행에서 띄운 브리지를 덮어쓰면 그 프로세스가 시험이 끝나도 남는다.
# 죽은 소켓 파일이 남아 있으면 아래 '다시 켜도' 대기가 새 프로세스를 기다리지 않는다.
kill "$BR_PID" 2>/dev/null || true
wait "$BR_PID" 2>/dev/null || true
rm -f "$WORK/reports.sock"
BR_PID="$CLOSED_PID"
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -S "$closed" ] && break
  sleep 0.1
done
[ -S "$closed" ] || fail "끊긴 대상의 소켓이 없음"
python3 - "$closed" <<'PY'
import socket, sys
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(sys.argv[1])
s.sendall(b"GET /reports/login HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n")
data = b""
while True:
    chunk = s.recv(65536)
    if not chunk:
        break
    data += chunk
if b"HTTP/1.1 502" not in data or "보고서를 지금 열 수 없습니다".encode() not in data:
    sys.stderr.write(data.decode(errors="replace") + "\n")
    raise SystemExit("502")
PY
kill "$CLOSED_PID" 2>/dev/null || true
wait "$CLOSED_PID" 2>/dev/null || true
ok "기존 보고서가 없으면 /reports 는 502"

# 끄고 다시 켜도 같은 소켓으로 쿼리가 전달된다.
kill "$BR_PID" 2>/dev/null || true
wait "$BR_PID" 2>/dev/null || true
BR_PID=""
REPORTS_BRIDGE_TARGET="127.0.0.1:$port" REPORTS_BRIDGE_SOCKET="$WORK/reports.sock" \
  REPORTS_BRIDGE_SOCKET_MODE=600 python3 "$OPS/reports/bridge.py" &
BR_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -S "$WORK/reports.sock" ] && break
  sleep 0.1
done
python3 - "$WORK/reports.sock" <<'PY'
import socket, sys
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(sys.argv[1])
s.sendall(b"GET /reports/?kind=&id=fake:r2 HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n")
data = b""
while True:
    chunk = s.recv(65536)
    if not chunk:
        break
    data += chunk
if b"/reports/?kind=&id=fake:r2" not in data:
    raise SystemExit("restart")
PY
mode="$(stat -c '%a' "$WORK/reports.sock")"
[ "$mode" = 600 ] || fail "다시 켠 소켓 권한이 $mode"
ok "브리지를 다시 켜도 쿼리 전달·소켓 600"

# 켜기/끄기 스크립트: .env의 다른 줄은 유지, 토큰은 없고, 표시 파일만으로 REPORTS가 켜졌다 꺼진다.
UNIT="dental-reports-bridge.service"
OPT="$WORK/opt/dental"
ETC="$WORK/etc/dental"
SYS="$WORK/systemd"
mkdir -p "$OPT/ops" "$ETC"
printf 'DENTAL_VERSION=1.2.3\nLAN_CIDRS=10.1.0.0/16\nSERVER_IP=10.1.0.5\n' >"$OPT/.env"
cp "$OPS/compose.reports-bridge.yml" "$OPT/ops/"
DENTAL_ETC="$ETC" DENTAL_OPT="$OPT" SYSTEMD_DIR="$SYS" REPORTS_BRIDGE_RUN="$WORK/run" \
  REPORTS_CADDY_UID=0 REPORTS_BRIDGE_SKIP_DOCKER=1 \
  "$OPS/reports/reports-bridge.sh" enable >/dev/null
grep -qx 'REPORTS=on' "$OPT/.env" || fail "REPORTS=on 이 없음"
grep -qx 'LAN_CIDRS=10.1.0.0/16' "$OPT/.env" || fail "켜면서 다른 설정을 지움"
grep -qx 'DENTAL_VERSION=1.2.3' "$OPT/.env" || fail "판 번호가 바뀜"
[ -f "$ETC/reports-bridge.on" ] || fail "켜기 표시 없음"
grep -q 'REPORTS_BRIDGE_TARGET=127.0.0.1:5088' "$SYS/$UNIT.d/socket.conf" || fail "대상이 기존 루프백이 아님"
dropin="$SYS/dentweb-lab-dashboard.service.d/assertion.conf"
grep -q 'SupplementaryGroups=dental-assert' "$dropin" || fail "덴트웹 그룹 drop-in 없음"
grep -q "Environment=DENTAL_REPORTS_ASSERTION_KEY_FILE=$ETC/reports-assertion.key" "$dropin" || fail "열쇠 경로 drop-in 없음"
if grep -E '^[0-9a-f]{64}$|REPORTS_ASSERTION_KEY=' "$dropin"; then fail "drop-in 에 열쇠 값이 있음"; fi
if grep -E 'TOKEN=|set_owner_password|/opt/dentweb' "$SYS/$UNIT.d/socket.conf" "$ETC/reports-bridge.on"; then
  fail "켜기 결과에 토큰·비밀번호·설치 경로"
fi
[ "$(id -u)" -eq 0 ] || fail "열쇠 폴더 시험은 root로 실행해야 합니다"
etc_mode() { stat -c '%a %U:%G' "$1"; }
[ "$(etc_mode "$ETC")" = "710 root:dental-assert" ] || fail "enable 뒤 폴더 권한 $(etc_mode "$ETC")"
DENTAL_ETC="$ETC" DENTAL_OPT="$OPT" SYSTEMD_DIR="$SYS" REPORTS_BRIDGE_RUN="$WORK/run" \
  REPORTS_CADDY_UID=0 REPORTS_BRIDGE_SKIP_DOCKER=1 REPORTS_BRIDGE_SKIP_SYSTEMD=1 \
  "$OPS/reports/reports-bridge.sh" enable >/dev/null
[ "$(etc_mode "$ETC")" = "710 root:dental-assert" ] || fail "enable 다시 실행 뒤 폴더 권한 $(etc_mode "$ETC")"
FRESH="$WORK/fresh/dental"
DENTAL_ETC="$FRESH" DENTAL_OPT="$OPT" SYSTEMD_DIR="$SYS" REPORTS_BRIDGE_RUN="$WORK/run" \
  REPORTS_CADDY_UID=0 REPORTS_BRIDGE_SKIP_DOCKER=1 REPORTS_BRIDGE_SKIP_SYSTEMD=1 \
  "$OPS/reports/reports-bridge.sh" enable >/dev/null
[ "$(etc_mode "$FRESH")" = "710 root:dental-assert" ] || fail "없을 때 만든 폴더 권한 $(etc_mode "$FRESH")"
DENTAL_ETC="$FRESH" DENTAL_OPT="$OPT" SYSTEMD_DIR="$SYS" REPORTS_BRIDGE_RUN="$WORK/run" \
  REPORTS_CADDY_UID=0 REPORTS_BRIDGE_SKIP_DOCKER=1 REPORTS_BRIDGE_SKIP_SYSTEMD=1 \
  "$OPS/reports/reports-bridge.sh" enable >/dev/null
[ "$(etc_mode "$FRESH")" = "710 root:dental-assert" ] || fail "없는 폴더를 다시 enable 한 뒤 권한 $(etc_mode "$FRESH")"
DENTAL_ETC="$ETC" DENTAL_OPT="$OPT" SYSTEMD_DIR="$SYS" REPORTS_BRIDGE_SKIP_DOCKER=1 \
  "$OPS/reports/reports-bridge.sh" disable >/dev/null
[ ! -f "$ETC/reports-bridge.on" ] || fail "끄기 표시가 남음"
if grep -q '^REPORTS=' "$OPT/.env"; then fail "끈 뒤에도 REPORTS가 남음"; fi
grep -qx 'LAN_CIDRS=10.1.0.0/16' "$OPT/.env" || fail "끄면서 다른 설정을 지움"
ok "enable/disable: 다른 설정 유지, 토큰 없음, 끄면 REPORTS 줄 삭제"

# 판을 다시 활성화해도 표시 파일이 있으면 REPORTS=on, 없으면 예전 .env와 같다.
REL="$WORK/rel/1.0.0"
mkdir -p "$REL" "$WORK/root/opt" "$WORK/root/etc/dental"
printf '1.0.0\n' >"$REL/VERSION"
printf 'SERVER_IP=10.1.0.5\nSERVER_NAME=dental.test\nLAN_CIDRS=10.1.0.0/16\n' >"$WORK/root/etc/dental/install.env"
(
  cd "$OPS"
  INSTALL_ROOT="$WORK/root" DENTAL_ETC="$WORK/root/etc/dental" DENTAL_OPT="$WORK/root/opt/dental" \
    DENTAL_RELEASES="$WORK/root/opt/dental-releases" \
    bash -c '
      set -euo pipefail
      # shellcheck disable=SC1091
      . lib/keys.sh
      # shellcheck disable=SC1091
      . lib/common.sh
      # shellcheck disable=SC1091
      . lib/install.sh
      inst_answers_load
      inst_activate_release "'"$REL"'"
    '
)
base_env="$(cat "$WORK/root/opt/dental/.env")"
printf '%s' "$base_env" | grep -q '^REPORTS=' && fail "표시 없이 REPORTS가 생김"
printf 'on\n' >"$WORK/root/etc/dental/reports-bridge.on"
(
  cd "$OPS"
  INSTALL_ROOT="$WORK/root" DENTAL_ETC="$WORK/root/etc/dental" DENTAL_OPT="$WORK/root/opt/dental" \
    DENTAL_RELEASES="$WORK/root/opt/dental-releases" \
    bash -c '
      set -euo pipefail
      . lib/keys.sh
      . lib/common.sh
      . lib/install.sh
      inst_answers_load
      inst_activate_release "'"$REL"'"
    '
)
grep -qx 'REPORTS=on' "$WORK/root/opt/dental/.env" || fail "표시가 있는데 새 판 .env에 REPORTS=on 이 없음"
grep -qx 'LAN_CIDRS=10.1.0.0/16' "$WORK/root/opt/dental/.env" || fail "새 판 .env가 업무망을 잃음"
rm -f "$WORK/root/etc/dental/reports-bridge.on"
(
  cd "$OPS"
  INSTALL_ROOT="$WORK/root" DENTAL_ETC="$WORK/root/etc/dental" DENTAL_OPT="$WORK/root/opt/dental" \
    DENTAL_RELEASES="$WORK/root/opt/dental-releases" \
    bash -c '
      set -euo pipefail
      . lib/keys.sh
      . lib/common.sh
      . lib/install.sh
      inst_answers_load
      inst_activate_release "'"$REL"'"
    '
)
printf '%s' "$(cat "$WORK/root/opt/dental/.env")" | grep -q '^REPORTS=' && fail "표시를 지운 뒤 활성화했는데 REPORTS가 남음"
[ "$(cat "$WORK/root/opt/dental/.env")" = "$base_env" ] || fail "표시를 지운 뒤 .env가 처음과 다름"
ok "판 활성화: 켜기 표시만 REPORTS=on, 없으면 예전 .env 그대로"

if [ "$(id -u)" -eq 0 ]; then
  # r38 비밀값(단언 열쇠 없음)에서 두 번 갱신: 열쇠는 한 번만 붙고, 기존 값은 그대로, 출력에 값이 없다.
  UP="$WORK/upgrade"
  mkdir -p "$UP/etc" "$UP/opt/cur" "$UP/var" "$UP/root"
  printf '1.0.0\n' >"$UP/opt/cur/VERSION"
  {
    printf 'POSTGRES_PASSWORD=%s\n' 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    printf 'DB_PASSWORD=%s\n' 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    printf 'DB_PW_MIGRATOR=%s\n' 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
    printf 'DB_PW_OPS_WRITER=%s\n' 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd'
    printf 'DB_PW_BACKUP_READER=%s\n' 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
    printf 'DB_PW_MESSENGER_APP=%s\n' 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
    printf 'SESSION_SECRET=%s\n' '1111111111111111111111111111111111111111111111111111111111111111'
    printf 'DEVICE_TOKEN_KEY=%s\n' '2222222222222222222222222222222222222222222222222222222222222222'
  } >"$UP/etc/secrets.env"
  chmod 600 "$UP/etc/secrets.env"
  cp "$UP/etc/secrets.env" "$UP/before"
  out="$(
    cd "$OPS" && DENTAL_ETC="$UP/etc" DENTAL_OPT="$UP/opt/cur" DENTAL_VAR="$UP/var" INSTALL_ROOT="$UP/root" \
      bash -c 'set -euo pipefail; . lib/keys.sh; . lib/install.sh; keys_ensure_secrets; inst_render_runtime'
  )"
  key1="$(sed -n 's/^REPORTS_ASSERTION_KEY=//p' "$UP/etc/secrets.env" | head -n 1)"
  printf '%s' "$key1" | grep -Eq '^[0-9a-f]{64}$' || fail "업데이트 단언 열쇠 형식"
  printf '%s' "$out" | grep -qF "$key1" && fail "업데이트 출력에 단언 열쇠가 찍힘"
  grep -q REPORTS_ASSERTION "$UP/etc/runtime/app-secrets.env" && fail "앱 비밀값 묶음에 단언 열쇠"
  for k in POSTGRES_PASSWORD DB_PASSWORD DB_PW_MIGRATOR DB_PW_OPS_WRITER DB_PW_BACKUP_READER DB_PW_MESSENGER_APP SESSION_SECRET DEVICE_TOKEN_KEY; do
    [ "$(sed -n "s/^$k=//p" "$UP/etc/secrets.env" | head -n 1)" = "$(sed -n "s/^$k=//p" "$UP/before" | head -n 1)" ] || fail "업데이트 중 $k 가 바뀜"
  done
  [ "$(stat -c '%a %U:%G' "$UP/etc")" = "710 root:dental-assert" ] || fail "업데이트 후 폴더 통과 권한 $(stat -c '%a %U:%G' "$UP/etc")"
  [ "$(stat -c '%a %U:%G' "$UP/etc/reports-assertion.key")" = "640 root:dental-assert" ] || fail "덴트웹 열쇠 권한"
  [ "$(stat -c '%a %u' "$UP/etc/runtime/reports-assertion.key")" = "600 1500" ] || fail "포털 열쇠 권한"
  printf '%s\n' "$key1" | cmp -s - "$UP/etc/reports-assertion.key" || fail "덴트웹 열쇠 내용"
  printf '%s\n' "$key1" | cmp -s - "$UP/etc/runtime/reports-assertion.key" || fail "포털 열쇠 내용"
  [ "$(wc -l <"$UP/etc/reports-assertion.key" | tr -d ' ')" = 1 ] || fail "열쇠 파일이 여러 줄"
  out2="$(
    cd "$OPS" && DENTAL_ETC="$UP/etc" DENTAL_OPT="$UP/opt/cur" DENTAL_VAR="$UP/var" INSTALL_ROOT="$UP/root" \
      bash -c 'set -euo pipefail; . lib/keys.sh; . lib/install.sh; keys_ensure_secrets; inst_render_runtime'
  )"
  key2="$(sed -n 's/^REPORTS_ASSERTION_KEY=//p' "$UP/etc/secrets.env" | head -n 1)"
  [ "$key1" = "$key2" ] || fail "두 번째 업데이트에서 단언 열쇠가 바뀜"
  printf '%s' "$out2" | grep -qF "$key1" && fail "두 번째 업데이트 출력에 단언 열쇠"
  printf '%s\n' "$key1" | cmp -s - "$UP/etc/reports-assertion.key" || fail "두 번째 업데이트 뒤 열쇠 파일"
  ok "r38 업데이트: 단언 열쇠는 한 번만 붙고, 통과 권한·640, 다시 해도 값이 그대로"
  # 임시 폴더가 700이면 Caddy uid가 소켓까지 내려가지 못한다.
  chmod 0755 "$WORK"
  perm="$WORK/perm"
  mkdir -p "$perm"
  chown root:1000 "$perm"
  chmod 0750 "$perm"
  REPORTS_BRIDGE_TARGET="127.0.0.1:$port" REPORTS_BRIDGE_SOCKET="$perm/reports.sock" \
    REPORTS_BRIDGE_SOCKET_MODE=660 REPORTS_BRIDGE_SOCKET_GID=1000 python3 "$OPS/reports/bridge.py" &
  PERM_PID=$!
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    [ -S "$perm/reports.sock" ] && break
    sleep 0.1
  done
  [ "$(stat -c '%a %u %g' "$perm/reports.sock")" = "660 0 1000" ] || fail "Caddy uid 소켓 권한 $(stat -c '%a %u %g' "$perm/reports.sock")"
  python3 - "$perm/reports.sock" 1000 <<'PY'
import os, socket, sys
sock, uid = sys.argv[1], int(sys.argv[2])
if os.fork() == 0:
    os.setgid(uid)
    os.setuid(uid)
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(sock)
    raise SystemExit(0)
pid, status = os.wait()
raise SystemExit(0 if os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0 else 1)
PY
  python3 - "$perm/reports.sock" <<'PY'
import os, socket, sys
sock = sys.argv[1]
if os.fork() == 0:
    os.setgid(65534)
    os.setuid(65534)
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.connect(sock)
    except OSError:
        raise SystemExit(0)
    raise SystemExit(1)
pid, status = os.wait()
raise SystemExit(0 if os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0 else 1)
PY
  kill "$PERM_PID" 2>/dev/null || true
  ok "Caddy와 같은 uid 1000만 소켓에 연결, 다른 uid는 거부"
fi

echo "결과: ${passed}개 통과"
