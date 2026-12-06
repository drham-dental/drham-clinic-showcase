#!/usr/bin/env bash
# 보고서 문: Caddy가 포털 문 뒤에만 업스트림으로 넘기는지, 가짜 업스트림이 단언 없이 내용을 주지 않는지.
# 5088을 열지 않고, 덴트웹 앱 파일을 만들지 않는다. 세션 만료·로그아웃은 API 시험(reports-gate.test.ts)이 본다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OPS="$ROOT/ops"
WORK="$(mktemp -d)"
GATE_PID=""
CADDY_PID=""
BR_PID=""
# 같은 dockerd를 쓰는 다른 실행(다른 PID 공간이면 $$가 같을 수 있음)과 이름이 겹치지 않게 무작위 수를 더함
CADDY_NAME="dental-reports-gate-$$-$RANDOM"
cleanup() {
  if [ -n "$GATE_PID" ]; then kill "$GATE_PID" 2>/dev/null || true; fi
  if [ -n "$BR_PID" ]; then kill "$BR_PID" 2>/dev/null || true; fi
  if [ -n "$CADDY_PID" ]; then kill "$CADDY_PID" 2>/dev/null || true; fi
  if command -v docker >/dev/null 2>&1; then docker rm -f "$CADDY_NAME" >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }

echo "보고서 문 시험(가짜 포털 문·가짜 업스트림)"

adapt_real() {
  local routes="$1"
  if command -v caddy >/dev/null 2>&1; then
    SERVER_HOSTS=127.0.0.1 SERVER_IP=127.0.0.1 REPORTS_ROUTES="$routes" MESSENGER_ROUTES="$OPS/caddy/messenger-off.caddy" \
      caddy adapt --config "$OPS/caddy/Caddyfile" --adapter caddyfile >/dev/null
  else
    docker run --rm \
      -e SERVER_HOSTS=127.0.0.1 \
      -e SERVER_IP=127.0.0.1 \
      -e "REPORTS_ROUTES=/etc/caddy/$(basename "$routes")" \
      -e MESSENGER_ROUTES=/etc/caddy/messenger-off.caddy \
      -v "$OPS/caddy:/etc/caddy:ro" \
      caddy:2.11.7-alpine caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  fi
}
adapt_real "$OPS/caddy/reports-off.caddy"
adapt_real "$OPS/caddy/reports-on.caddy"
ok "Caddyfile 문법(보고서 꺼짐·켜짐)"

python3 -c 'import werkzeug.serving' >/dev/null 2>&1 || python3 -m pip install -q 'werkzeug==3.1.3'
KEY="00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
printf '%s\n' "$KEY" >"$WORK/key"
chmod 600 "$WORK/key"

python3 - <<PY
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
with open("$WORK/caddy.port", "w", encoding="utf-8") as fh:
    fh.write(str(s.getsockname()[1]))
s.close()
PY
CADDY_PORT="$(cat "$WORK/caddy.port")"

python3 - "$OPS/reports/verify_assertion.py" "$WORK" <<'PY' &
import importlib.util
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

spec = importlib.util.spec_from_file_location("verify_assertion", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
work, key_file = sys.argv[2], sys.argv[2] + "/key"
key = mod.read_key(key_file)
seen_path = work + "/seen.log"
lock = threading.Lock()
SUB = "11111111-1111-4111-8111-111111111111"
SID = "22222222-2222-4222-8222-222222222222"

def cookie_role(cookie: str) -> str | None:
    for part in cookie.split(";"):
        item = part.strip()
        if item.startswith("role="):
            return item[5:]
    return None

class Gate(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        self._go()

    def do_POST(self):
        self._go()

    def do_HEAD(self):
        self._go()

    def log_message(self, fmt, *args):
        return

    def _go(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n:
            self.rfile.read(n)
        cookie = self.headers.get("Cookie") or ""
        method = self.headers.get("X-Dental-Reports-Method")
        path = self.headers.get("X-Dental-Reports-Path")
        with lock:
            with open(work + "/gate.log", "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"url": self.path, "method": method, "path": path}, ensure_ascii=False) + "\n")
        import time
        role = cookie_role(cookie)
        target = mod.reports_target(method or "", path or "")
        on_gate = self.path.split("?", 1)[0] == "/api/reports/gate"
        if role == "owner":
            if target is None or not on_gate:
                body = b"bad-target"
                self.send_response(400)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            token = mod.issue(key, SUB, SID, target[0], target[1], int(time.time()))
            self.send_response(204)
            self.send_header("X-Dental-Reports-Assertion", token)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if role in ("lab", "desk", "staff") and on_gate and target is not None and mod.lab_ledger_fixture_post(target[0], target[1]):
            token = mod.issue(key, SUB, SID, target[0], target[1], int(time.time()), role)
            self.send_response(204)
            self.send_header("X-Dental-Reports-Assertion", token)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if role in ("lab", "desk", "staff", "patient", "unknown"):
            body = b"forbidden"
            self.send_response(403)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if mod.lab_ledger_fixture_post(method or "", path or ""):
            body = b"login"
            self.send_response(401)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(302)
        self.send_header("Location", "/admin/login?next=/reports/")
        self.send_header("Content-Length", "0")
        self.end_headers()

def read_key_file():
    try:
        text = open(key_file, encoding="utf-8").read()
    except OSError:
        return None
    if text.count("\n") > 1 or "\n" in text.strip("\n") or len(text.strip()) < 32:
        return None
    return text.strip()

def app(environ, start_response):
    import time
    raw = environ.get("RAW_URI") or ""
    method = environ.get("REQUEST_METHOD") or ""
    try:
        n = int(environ.get("CONTENT_LENGTH") or 0)
    except ValueError:
        n = 0
    req_body = environ["wsgi.input"].read(n) if n else b""
    token = environ.get("HTTP_X_DENTAL_REPORTS_ASSERTION") or ""
    role = environ.get("HTTP_X_DENTAL_ROLE")
    host = environ.get("HTTP_HOST")
    name = raw.split("?", 1)[0].rsplit("/", 1)[-1]
    public = name.endswith((".js", ".css", ".woff", ".woff2", ".ttf"))
    key_now = read_key_file()
    ok = False
    if raw and key_now and token and not public:
        ok, _reason = mod.verify(key_now, token, method, raw, int(time.time()))
    if public:
        out = b"static-public"
        code = "200 OK"
    elif ok and not role and raw:
        out = b"report-body"
        code = "200 OK"
    else:
        out = b"locked"
        code = "503 Service Unavailable"
    row = {"method": method, "path": raw, "host": host, "assertion": token, "role": role, "ok": ok, "public": public, "body": req_body.decode("utf-8", "replace")}
    with lock:
        with open(seen_path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    headers = [("Content-Type", "text/plain"), ("Content-Length", str(len(out)))]
    start_response(code, headers)
    return [out]

def serve_gate():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Gate)
    with open(work + "/gate.port", "w", encoding="utf-8") as fh:
        fh.write(str(httpd.server_address[1]))
    httpd.serve_forever()

def serve_up():
    from werkzeug.serving import make_server
    httpd = make_server("127.0.0.1", 0, app, threaded=True)
    with open(work + "/up.port", "w", encoding="utf-8") as fh:
        fh.write(str(httpd.server_port))
    httpd.serve_forever()

threading.Thread(target=serve_gate, daemon=True).start()
threading.Thread(target=serve_up, daemon=True).start()
threading.Event().wait()
PY
GATE_PID=$!
for _ in $(seq 1 50); do
  if [ -s "$WORK/gate.port" ] && [ -s "$WORK/up.port" ]; then break; fi
  sleep 0.1
done
if [ ! -s "$WORK/gate.port" ] || [ ! -s "$WORK/up.port" ]; then
  fail "가짜 문·업스트림이 열리지 않음"
fi
GATE_PORT="$(cat "$WORK/gate.port")"
UP_PORT="$(cat "$WORK/up.port")"
[ "$UP_PORT" != "5088" ] || fail "가짜 업스트림이 5088을 씀"
ok "Werkzeug 업스트림(5088 아님)과 포털 문"

REPORTS_BRIDGE_TARGET="127.0.0.1:${UP_PORT}" REPORTS_BRIDGE_SOCKET="$WORK/reports.sock" \
  REPORTS_BRIDGE_SOCKET_MODE=666 python3 "$OPS/reports/bridge.py" >/dev/null 2>&1 &
BR_PID=$!
for _ in $(seq 1 50); do
  [ -S "$WORK/reports.sock" ] && break
  sleep 0.05
done
[ -S "$WORK/reports.sock" ] || fail "브리지 소켓이 없음"

sed \
  -e "s|forward_auth app-proxy:3000|forward_auth 127.0.0.1:${GATE_PORT}|" \
  -e "s|reverse_proxy unix//run/dental/reports.sock|reverse_proxy unix/${WORK}/reports.sock|" \
  "$OPS/caddy/reports-on.caddy" >"$WORK/snippet.caddy"
grep -q 'header_up Host 127.0.0.1:5088' "$WORK/snippet.caddy" || fail "시험 Caddy가 Host 를 빼 먹음"

if command -v caddy >/dev/null 2>&1; then
  IMPORT="$WORK/snippet.caddy"
else
  IMPORT="$WORK/snippet.caddy"
  docker image inspect caddy:2.11.7-alpine >/dev/null 2>&1 || docker pull caddy:2.11.7-alpine >/dev/null
fi
cat >"$WORK/Caddyfile" <<EOF
{
	admin off
	auto_https off
}
http://127.0.0.1:${CADDY_PORT} {
	import ${IMPORT}
	handle {
		respond "portal-ok" 200
	}
}
EOF

if command -v caddy >/dev/null 2>&1; then
  caddy run --config "$WORK/Caddyfile" --adapter caddyfile >"$WORK/caddy.log" 2>&1 &
  CADDY_PID=$!
else
  docker run --name "$CADDY_NAME" --network host --rm -v "$WORK:$WORK:ro" caddy:2.11.7-alpine caddy run --config "$WORK/Caddyfile" --adapter caddyfile >"$WORK/caddy.log" 2>&1 &
  CADDY_PID=$!
fi

ready=0
for _ in $(seq 1 50); do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 "http://127.0.0.1:${CADDY_PORT}/health" || true)" = "200" ]; then
    ready=1
    break
  fi
  sleep 0.1
done
[ "$ready" = 1 ] || { printf '%s\n' "$(cat "$WORK/caddy.log")" >&2; fail "Caddy가 뜨지 않음"; }
ok "Caddy: /health 는 포털"

curl_rep() {
  curl -sS -D "$WORK/hdr" -o "$WORK/body" --max-time 5 "$@" || true
}

# 1. 원장. 위조 단언·신원 헤더는 지워지고, 내용이 나오며, 단언은 브라우저로 안 나간다.
curl_rep -H 'Cookie: role=owner' -H 'X-Dental-Reports-Assertion: v1.forged.forged' -H 'X-Dental-Role: owner' \
  "http://127.0.0.1:${CADDY_PORT}/reports/?kind=lab&id=fake:r2"
[ "$(cat "$WORK/body")" = "report-body" ] || fail "원장 보고서 본문: $(cat "$WORK/body")"
if grep -qi '^x-dental-reports-assertion:' "$WORK/hdr"; then fail "단언이 브라우저 응답에 있음"; fi
if grep -qi '^set-cookie:' "$WORK/hdr"; then fail "보고서 응답에 로그인 쿠키"; fi
python3 - "$WORK/seen.log" "$KEY" <<'PY' || fail "업스트림이 포털 단언을 받지 못함"
import json, sys
sys.path[:0] = []
rows = [json.loads(l) for l in open(sys.argv[1], encoding="utf-8") if l.strip()]
row = rows[-1]
assert row["ok"] is True, row
assert row["assertion"] != "v1.forged.forged"
assert "," not in row["assertion"]
assert row["role"] is None
assert row["path"] == "/reports/?kind=lab&id=fake:r2"
assert row["host"] == "127.0.0.1:5088"
assert "00112233445566778899aabbccddeeff" not in row["assertion"]
gate = [json.loads(line) for line in open(sys.argv[1].replace("seen.log", "gate.log"), encoding="utf-8") if line.strip()][-1]
assert gate["url"].split("?", 1)[0] == "/api/reports/gate"
assert gate["path"] == "/reports/?kind=lab&id=fake:r2"
assert gate["method"] == "GET"
with open(sys.argv[1] + ".token", "w", encoding="utf-8") as fh:
    fh.write(row["assertion"] + "\n")
PY
ok "원장: 위조 단언·신원 헤더를 버리고 내용만 통과, 단언은 브라우저에 없음"

seen_n() { wc -l <"$WORK/seen.log" | tr -d ' '; }
before="$(seen_n)"

# 2. 직원·데스크·쿼리 토큰
for role in staff desk; do
  code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -H "Cookie: role=$role" \
    "http://127.0.0.1:${CADDY_PORT}/reports/?token=owner&kind=lab&id=fake:r2")"
  [ "$code" = "403" ] || fail "$role 가 $code"
  [ "$(cat "$WORK/body")" != "report-body" ] || fail "$role 에게 보고서 내용"
done
[ "$(seen_n)" = "$before" ] || fail "직원 요청이 업스트림에 닿음"
ok "직원·데스크·쿼리 토큰: 403, 업스트림에 닿지 않음"

# 3. 로그인 없음
code="$(curl -sS -D "$WORK/hdr" -o "$WORK/body" -w '%{http_code}' --max-time 5 "http://127.0.0.1:${CADDY_PORT}/reports/")"
[ "$code" = "302" ] || fail "익명 $code"
grep -qi '^location: /admin/login?next=/reports/' "$WORK/hdr" || fail "로그인 리다이렉트 없음: $(cat "$WORK/hdr")"
[ "$(cat "$WORK/body")" != "report-body" ] || fail "익명에게 보고서 내용"
[ "$(seen_n)" = "$before" ] || fail "익명 요청이 업스트림에 닿음"
ok "익명: 원장 로그인으로 보내고 업스트림에 닿지 않음"

# 4. 루프백 직접(단언 없음·변조·다른 경로)
direct="$(curl -sS --max-time 5 "http://127.0.0.1:${UP_PORT}/reports/?kind=lab&id=fake:r2")"
[ "$direct" = "locked" ] || fail "단언 없는 직접 요청이 내용을 줌: $direct"
token="$(cat "$WORK/seen.log.token")"
# MAC 마지막 글자는 안 쓰는 비트가 있어 한 글자만 바꿔도 같은 바이트가 된다. 가운데 글자를 바꾼다.
tampered="$(python3 -c '
import sys
token = sys.argv[1]
head, payload, mac = token.split(".")
i = len(mac) // 2
swap = "B" if mac[i] == "A" else "A"
print(f"{head}.{payload}.{mac[:i]}{swap}{mac[i+1:]}", end="")
' "$token")"
[ "$tampered" != "$token" ] || fail "변조가 원문과 같음"
bad="$(curl -sS --max-time 5 -H "X-Dental-Reports-Assertion: $tampered" "http://127.0.0.1:${UP_PORT}/reports/?kind=lab&id=fake:r2")"
[ "$bad" = "locked" ] || fail "변조 단언이 내용을 줌"
other="$(curl -sS --max-time 5 -H "X-Dental-Reports-Assertion: $token" "http://127.0.0.1:${UP_PORT}/reports/api/open")"
[ "$other" = "locked" ] || fail "다른 경로의 단언이 내용을 줌"
same="$(curl -sS --max-time 5 -H "X-Dental-Reports-Assertion: $token" "http://127.0.0.1:${UP_PORT}/reports/?kind=lab&id=fake:r2")"
[ "$same" = "report-body" ] || fail "같은 경로의 단언이 거부됨: $same"
again="$(curl -sS --max-time 5 -H "X-Dental-Reports-Assertion: $token" "http://127.0.0.1:${UP_PORT}/reports/?kind=lab&id=fake:r2")"
[ "$again" = "report-body" ] || fail "같은 단언의 두 번째 전달이 거부됨"
head_replay="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 -X HEAD -H "X-Dental-Reports-Assertion: $token" "http://127.0.0.1:${UP_PORT}/reports/?kind=lab&id=fake:r2" || true)"
[ "$head_replay" = "503" ] || fail "GET 단언으로 HEAD 가 열림 ($head_replay)"
qmis="$(curl -sS --max-time 5 -H "X-Dental-Reports-Assertion: $token" "http://127.0.0.1:${UP_PORT}/reports/?kind=lab&id=fake:r2&x=1")"
[ "$qmis" = "locked" ] || fail "쿼리가 다른 단언이 내용을 줌"
ok "직접 주소: 단언 없음·변조·다른 경로·HEAD·쿼리 불일치는 잠금, 같은 단언은 60초 안에 다시 허용"

# 5. POST API·정적 경로도 같은 문
curl_rep -H 'Cookie: role=owner' -H 'Content-Type: application/x-www-form-urlencoded' \
  --data 'id=chair:r12' "http://127.0.0.1:${CADDY_PORT}/reports/api/open"
[ "$(cat "$WORK/body")" = "report-body" ] || fail "API 본문: $(cat "$WORK/body")"
python3 - "$WORK/seen.log" <<'PY' || fail "API 요청 본문이 업스트림에 없음"
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1], encoding="utf-8") if l.strip()]
row = rows[-1]
assert row["method"] == "POST" and row["path"] == "/reports/api/open" and row["body"] == "id=chair:r12" and row["ok"] is True, row
PY
code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -H 'Cookie: role=staff' "http://127.0.0.1:${CADDY_PORT}/reports/static/secret.txt")"
[ "$code" = "403" ] || fail "정적 경로 직원 $code"
[ "$(cat "$WORK/body")" != "report-body" ] || fail "직원에게 정적 보고서"
curl_rep -H 'Cookie: role=owner' "http://127.0.0.1:${CADDY_PORT}/reports/static/secret.txt"
[ "$(cat "$WORK/body")" = "report-body" ] || fail "원장 정적 경로: $(cat "$WORK/body")"
ok "API·정적 경로도 같은 문"

# 5b. 원문 경로·다운로드·정적·중복 단언·열쇠 파일·60초
for path in /reports /reports/ /reports/download/file.bin; do
  curl_rep -H 'Cookie: role=owner' "http://127.0.0.1:${CADDY_PORT}${path}"
  [ "$(cat "$WORK/body")" = "report-body" ] || fail "원장 $path 본문: $(cat "$WORK/body")"
done
python3 - "$WORK/seen.log" <<'PY' || fail "원문 경로가 문 주소로 바뀜"
import json, sys
rows = [json.loads(line) for line in open(sys.argv[1], encoding="utf-8") if line.strip()]
got = [row["path"] for row in rows[-3:]]
assert got == ["/reports", "/reports/", "/reports/download/file.bin"], got
assert all(row["host"] == "127.0.0.1:5088" and row["method"] == "GET" for row in rows[-3:])
PY
curl_rep --path-as-is -H 'Cookie: role=owner' "http://127.0.0.1:${CADDY_PORT}/reports/?id=fake%3Ar2"
[ "$(cat "$WORK/body")" = "report-body" ] || fail "퍼센트 인코딩 경로: $(cat "$WORK/body")"
python3 - "$WORK/seen.log" <<'PY' || fail "퍼센트 인코딩이 풀림"
import json, sys
row = [json.loads(line) for line in open(sys.argv[1], encoding="utf-8") if line.strip()][-1]
assert row["path"] == "/reports/?id=fake%3Ar2", row["path"]
assert row["ok"] is True
PY
before="$(seen_n)"
code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -H 'Cookie: role=staff' "http://127.0.0.1:${CADDY_PORT}/reports/download/file.bin")"
[ "$code" = "403" ] || fail "다운로드 직원 $code"
[ "$(cat "$WORK/body")" != "report-body" ] || fail "직원 다운로드 내용"
code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -X POST --data 'id=1' "http://127.0.0.1:${CADDY_PORT}/reports/api/open")"
[ "$code" = "302" ] || fail "익명 POST $code"
[ "$(cat "$WORK/body")" != "report-body" ] || fail "익명 POST 내용"
[ "$(seen_n)" = "$before" ] || fail "직원·익명이 업스트림에 닿음"
curl_rep -H 'Cookie: role=owner' -H 'X-Dental-Reports-Assertion: v1.aaa.bbb' -H 'X-Dental-Reports-Assertion: v1.ccc.ddd' \
  "http://127.0.0.1:${CADDY_PORT}/reports/download/file.bin"
[ "$(cat "$WORK/body")" = "report-body" ] || fail "중복 단언: $(cat "$WORK/body")"
python3 - "$WORK/seen.log" <<'PY' || fail "위조 단언이 업스트림에 남음"
import json, sys
row = [json.loads(line) for line in open(sys.argv[1], encoding="utf-8") if line.strip()][-1]
assert row["ok"] is True and "aaa" not in row["assertion"] and "," not in row["assertion"], row
PY
direct_js="$(curl -sS --max-time 5 "http://127.0.0.1:${UP_PORT}/reports/static/app.js")"
[ "$direct_js" = "static-public" ] || fail "정적 JS 가 잠김: $direct_js"
code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 "http://127.0.0.1:${CADDY_PORT}/reports/static/app.js")"
[ "$code" = "302" ] || fail "포털 경유 익명 정적 $code"
[ "$(cat "$WORK/body")" != "report-body" ] || fail "익명 정적 내용"
printf 'short\n' >"$WORK/key"
short="$(curl -sS --max-time 5 -H "X-Dental-Reports-Assertion: $token" "http://127.0.0.1:${UP_PORT}/reports/?kind=lab&id=fake:r2")"
[ "$short" = "locked" ] || fail "짧은 열쇠가 열림"
printf '%s\nextra\n' "$KEY" >"$WORK/key"
multi="$(curl -sS --max-time 5 -H "X-Dental-Reports-Assertion: $token" "http://127.0.0.1:${UP_PORT}/reports/?kind=lab&id=fake:r2")"
[ "$multi" = "locked" ] || fail "여러 줄 열쇠가 열림"
printf '%s\n' "$KEY" >"$WORK/key"
restored="$(curl -sS --max-time 5 -H "X-Dental-Reports-Assertion: $token" "http://127.0.0.1:${UP_PORT}/reports/?kind=lab&id=fake:r2")"
[ "$restored" = "report-body" ] || fail "열쇠를 되돌린 뒤 같은 단언이 거부됨"
python3 - "$OPS/reports/verify_assertion.py" "$WORK/key" <<'PY' || fail "발급 60초 경계"
import importlib.util, sys
spec = importlib.util.spec_from_file_location("verify_assertion", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
key = mod.read_key(sys.argv[2])
sub = "11111111-1111-4111-8111-111111111111"
sid = "22222222-2222-4222-8222-222222222222"
now = 1700000000
token = mod.issue(key, sub, sid, "GET", "/reports/?id=fake%3Ar2", now)
ok, _ = mod.verify(key, token, "GET", "/reports/?id=fake%3Ar2", now + 59)
assert ok
ok, reason = mod.verify(key, token, "GET", "/reports/?id=fake%3Ar2", now + 60)
assert not ok and reason == "expired", reason
ok, reason = mod.verify(key, token, "GET", "/reports/?id=fake:r2", now)
assert not ok and reason == "path", reason
ok, reason = mod.verify(key, token, "HEAD", "/reports/?id=fake%3Ar2", now)
assert not ok and reason == "method", reason
PY
if [ "$(curl -sS --max-time 5 "http://127.0.0.1:${CADDY_PORT}/health")" != "portal-ok" ]; then fail "/health 가 포털이 아님"; fi
if [ "$(curl -sS --max-time 5 "http://127.0.0.1:${CADDY_PORT}/login")" != "portal-ok" ]; then fail "/login 이 보고서에 먹힘"; fi
ok "원문 경로·다운로드·퍼센트·중복 헤더·정적·열쇠·60초, /health·/login 유지"

# 5c. 픽스처 POST 만 원장·기공·데스크·직원이 업스트림 200. 환자·알 수 없음·로그아웃은 401/403. 내보내기는 원장만.
before="$(seen_n)"
for role in owner lab desk staff; do
  code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -X POST -H "Cookie: role=$role" \
    -H 'Content-Type: application/x-www-form-urlencoded' --data 'id=fake-fixture' \
    "http://127.0.0.1:${CADDY_PORT}/reports/api/lab-ledger/fixture")"
  [ "$code" = "200" ] || fail "$role 픽스처 POST $code"
  [ "$(cat "$WORK/body")" = "report-body" ] || fail "$role 픽스처 본문: $(cat "$WORK/body")"
  code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -X POST -H "Cookie: role=$role" \
    --data 'id=fake-record' "http://127.0.0.1:${CADDY_PORT}/reports/api/lab-ledger/fixture/record")"
  [ "$code" = "200" ] || fail "$role 픽스처 하위 $code"
  [ "$(cat "$WORK/body")" = "report-body" ] || fail "$role 픽스처 하위 본문"
done
python3 - "$WORK/seen.log" <<'PY' || fail "픽스처가 업스트림에 역할과 함께 안 닿음"
import base64, json, sys
rows = [json.loads(line) for line in open(sys.argv[1], encoding="utf-8") if line.strip()]
got = rows[-8:]
assert len(got) == 8, len(got)
assert [row["path"] for row in got] == ["/reports/api/lab-ledger/fixture", "/reports/api/lab-ledger/fixture/record"] * 4, [row["path"] for row in got]
assert all(row["ok"] is True and row["method"] == "POST" for row in got), got
assert got[0]["body"] == "id=fake-fixture" and got[1]["body"] == "id=fake-record"

def role_of(token: str) -> str:
    mid = token.split(".")[1]
    pad = "=" * (-len(mid) % 4)
    return json.loads(base64.urlsafe_b64decode(mid + pad))["role"]

assert [role_of(row["assertion"]) for row in got] == ["owner", "owner", "lab", "lab", "desk", "desk", "staff", "staff"], got
PY
for role in patient unknown; do
  code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -X POST -H "Cookie: role=$role" \
    --data 'id=fake-fixture' "http://127.0.0.1:${CADDY_PORT}/reports/api/lab-ledger/fixture")"
  [ "$code" = "401" ] || [ "$code" = "403" ] || fail "$role 픽스처 $code"
  [ "$(cat "$WORK/body")" != "report-body" ] || fail "$role 에게 픽스처 내용"
done
code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -X POST --data 'id=fake-fixture' \
  "http://127.0.0.1:${CADDY_PORT}/reports/api/lab-ledger/fixture")"
[ "$code" = "401" ] || [ "$code" = "403" ] || fail "로그아웃 픽스처 $code"
[ "$(cat "$WORK/body")" != "report-body" ] || fail "로그아웃에게 픽스처 내용"
code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -H 'Cookie: role=staff' \
  "http://127.0.0.1:${CADDY_PORT}/reports/api/lab-ledger/fixture")"
[ "$code" = "403" ] || fail "직원 GET 픽스처 $code"
[ "$(cat "$WORK/body")" != "report-body" ] || fail "직원 GET 픽스처 내용"
for role in lab desk staff patient unknown; do
  for method in GET POST; do
    code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -X "$method" -H "Cookie: role=$role" \
      --data 'id=fake-export' "http://127.0.0.1:${CADDY_PORT}/reports/api/lab-ledger/export")"
    [ "$code" = "401" ] || [ "$code" = "403" ] || fail "$role $method 내보내기 $code"
    [ "$(cat "$WORK/body")" != "report-body" ] || fail "$role $method 내보내기 내용"
  done
done
for method in GET POST; do
  code="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 5 -X "$method" -H 'Cookie: role=owner' \
    --data 'id=fake-export' "http://127.0.0.1:${CADDY_PORT}/reports/api/lab-ledger/export")"
  [ "$code" = "200" ] || fail "원장 $method 내보내기 $code"
  [ "$(cat "$WORK/body")" = "report-body" ] || fail "원장 내보내기 본문: $(cat "$WORK/body")"
done
python3 - "$WORK/seen.log" "$before" <<'PY' || fail "거부된 픽스처·내보내기가 업스트림에 닿음"
import json, sys
rows = [json.loads(line) for line in open(sys.argv[1], encoding="utf-8") if line.strip()]
before = int(sys.argv[2])
added = rows[before:]
exports = [row for row in added if row["path"] == "/reports/api/lab-ledger/export"]
assert len(added) == 10, [row["path"] for row in added]
assert len(exports) == 2 and all(row["ok"] is True and row["method"] in ("GET", "POST") for row in exports), exports
assert all(row["ok"] is True for row in added), [row["path"] for row in added if not row["ok"]]
PY
ok "픽스처 POST: 원장·기공·데스크·직원은 업스트림 200, 환자·알 수 없음·로그아웃은 401/403, 내보내기는 원장만"

# 6. 문을 끊어도 포털 주소는 살아 있고, 보고서는 내용을 주지 않는다
kill "$GATE_PID" 2>/dev/null || true
GATE_PID=""
sleep 0.2
if [ "$(curl -sS --max-time 5 "http://127.0.0.1:${CADDY_PORT}/health" || true)" != "portal-ok" ]; then
  fail "문을 끊은 뒤 /health"
fi
down="$(curl -sS --max-time 5 -H 'Cookie: role=owner' "http://127.0.0.1:${CADDY_PORT}/reports/" || true)"
[ "$down" != "report-body" ] || fail "문이 죽었는데 보고서 내용"
ok "포털 /health 는 유지되고, 문이 없으면 보고서 내용은 없다"

printf '보고서 문 시험 통과 %s\n' "$passed"
