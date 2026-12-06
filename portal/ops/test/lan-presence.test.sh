#!/usr/bin/env bash
# 자동 출석 도우미: 겹치면 짧은 간격, 범위 밖·사이 시각에는 ping·curl 을 부르지 않는다.
set -euo pipefail
OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }
ok() { printf '  통과  %s\n' "$1"; }

python3 - "$OPS/lan-presence.py" <<'PY'
import importlib.util, sys
spec = importlib.util.spec_from_file_location("lp", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
doc = {"enabled": True, "ranges": {
    "1": [{"start": "08:30", "end": "10:00"}, {"start": "12:30", "end": "14:30"}, {"start": "18:00", "end": "20:00"}],
    "10": [{"start": "09:30", "end": "19:30"}],
}}
assert m.active_interval(doc["ranges"], 9 * 60 + 45) == 1
assert m.active_interval(doc["ranges"], 11 * 60) == 10
assert m.is_due(doc, 9 * 60 + 45) is True
assert m.is_due(doc, 11 * 60) is True
assert m.is_due(doc, 11 * 60 + 5) is False
assert m.is_due(doc, 7 * 60) is False
assert m.is_due(doc, 8 * 60 + 29) is False
assert m.is_due(doc, 20 * 60) is False
assert m.is_due({**doc, "enabled": False}, 9 * 60) is False
# 대역을 훑는 반복이 없다
text = open(sys.argv[1], encoding="utf-8").read()
for bad in ("arp-scan", "nmap", "range(1, 255)", "range(0, 256)", "seq 1 254"):
    if bad in text:
        raise SystemExit(bad)
PY
ok "겹치면 1분, 사이는 10분마다, 범위 밖·꺼짐은 아님, 대역 스캔 없음"

printf '%s\n' '{"enabled":true,"ranges":{"1":[{"start":"08:30","end":"10:00"}],"10":[{"start":"09:30","end":"19:30"}]}}' >"$W/schedule.json"
mkdir -p "$W/bin"
for cmd in ping curl ip; do
  cat >"$W/bin/$cmd" <<EOF
#!/bin/sh
echo "\$0" >>"$W/calls"
exit 0
EOF
  chmod +x "$W/bin/$cmd"
done
: >"$W/calls"
LAN_PRESENCE_TEST=1 LAN_PRESENCE_NOW_MINUTE=420 LAN_PRESENCE_SCHEDULE="$W/schedule.json" \
  LAN_PRESENCE_TOKEN="$W/token" LAN_PRESENCE_SOCK="$W/sock" LAN_PRESENCE_STATE="$W/state.json" \
  PATH="$W/bin:$PATH" python3 "$OPS/lan-presence.py"
if [ -s "$W/calls" ]; then fail "07:00(범위 밖)에 명령을 부름: $(cat "$W/calls")"; fi
ok "범위 밖에는 ping·ip·curl 없이 바로 끝남"

: >"$W/calls"
LAN_PRESENCE_TEST=1 LAN_PRESENCE_NOW_MINUTE=665 LAN_PRESENCE_SCHEDULE="$W/schedule.json" \
  PATH="$W/bin:$PATH" python3 "$OPS/lan-presence.py"
if [ -s "$W/calls" ]; then fail "11:05(10분 사이)에 명령을 부름: $(cat "$W/calls")"; fi
ok "10분 간격의 사이 시각에도 바로 끝남"
