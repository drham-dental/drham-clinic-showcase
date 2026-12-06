#!/usr/bin/env python3
# 자동 출석 호스트 도우미. 1분 타이머가 부르지만, 확인할 시각이 아니면 바로 끝난다.
# 등록된 MAC만 ip neigh 로 보고, 마지막으로 아는 주소에 ping 을 한 번만 보낸다.
# 대역 전체를 훑지 않는다. 앱에는 직원 id와 보인 시각만 보낸다.
from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.error
from datetime import datetime
from ipaddress import ip_address, ip_network
from pathlib import Path
from zoneinfo import ZoneInfo

SCHEDULE = os.environ.get("LAN_PRESENCE_SCHEDULE", "/run/dental/lan-presence/schedule.json")
SOCK = os.environ.get("LAN_PRESENCE_SOCK", "/run/dental/lan-presence/api.sock")
TOKEN = os.environ.get("LAN_PRESENCE_TOKEN", "/var/lib/dental/lan-presence/lan-presence.token")
STATE = os.environ.get("LAN_PRESENCE_STATE", "/var/lib/dental/lan-presence/last-ip.json")
ENV_FILE = os.environ.get("LAN_PRESENCE_ENV", "/var/lib/dental/lan-presence/lan-presence.env")


def minute_of(hhmm: str) -> int:
    hour, minute = hhmm.split(":")
    return int(hour) * 60 + int(minute)


def active_interval(ranges: dict, minute: int) -> int | None:
    best = None
    for key, items in ranges.items():
        interval = int(key)
        for item in items:
            start, end = minute_of(item["start"]), minute_of(item["end"])
            if start <= minute < end and (best is None or interval < best):
                best = interval
    return best


def is_due(doc: dict, minute: int) -> bool:
    if not doc.get("enabled"):
        return False
    interval = active_interval(doc.get("ranges") or {}, minute)
    if interval is None:
        return False
    if interval == 1:
        return True
    return minute % interval == 0


def seoul_minute() -> int:
    if os.environ.get("LAN_PRESENCE_TEST") == "1" and os.environ.get("LAN_PRESENCE_NOW_MINUTE"):
        return int(os.environ["LAN_PRESENCE_NOW_MINUTE"])
    now = datetime.now(ZoneInfo("Asia/Seoul"))
    return now.hour * 60 + now.minute


def seoul_stamp() -> str:
    if os.environ.get("LAN_PRESENCE_TEST") == "1" and os.environ.get("LAN_PRESENCE_NOW"):
        return os.environ["LAN_PRESENCE_NOW"]
    return datetime.now(ZoneInfo("Asia/Seoul")).isoformat(timespec="seconds")


def load_json(path: str, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def read_env_file(path: str) -> dict:
    out = {}
    try:
        for line in Path(path).read_text(encoding="utf-8").splitlines():
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            out[key.strip()] = value.strip()
    except OSError:
        pass
    return out


def lan_networks():
    raw = os.environ.get("LAN_CIDRS") or read_env_file(ENV_FILE).get("LAN_CIDRS") or "192.0.2.0/24"
    return [ip_network(part.strip(), strict=False) for part in raw.split(",") if part.strip()]


def in_lan(ip: str, nets) -> bool:
    try:
        addr = ip_address(ip)
    except ValueError:
        return False
    return any(addr in net for net in nets)


def iface() -> str:
    name = os.environ.get("LAN_IFACE") or read_env_file(ENV_FILE).get("LAN_IFACE") or "enp1s0"
    return name if name.replace(".", "").replace("-", "").replace("_", "").isalnum() else "enp1s0"


def run(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, check=False, capture_output=True, text=True)


def parse_neigh(text: str) -> list[dict]:
    rows = []
    for line in text.splitlines():
        parts = line.split()
        if len(parts) < 4 or parts[0].count(".") != 3:
            continue
        if "lladdr" not in parts:
            continue
        mac = parts[parts.index("lladdr") + 1].lower()
        rows.append({"ip": parts[0], "mac": mac, "state": parts[-1]})
    return rows


def probe(mac: str, last_ip: str | None, nets) -> tuple[bool, str | None]:
    """등록 MAC 하나만. 아는 주소가 없으면 ping 하지 않는다."""
    mac = mac.lower()
    table = [row for row in parse_neigh(run(["ip", "-4", "neigh", "show"]).stdout) if row["mac"] == mac and in_lan(row["ip"], nets)]
    ip = table[0]["ip"] if table else (last_ip if last_ip and in_lan(last_ip, nets) else None)
    if not ip:
        return False, None
    ping = ["ping", "-c", "1", "-W", "1", "-I", iface(), ip]
    ok = run(ping).returncode == 0
    again = [row for row in parse_neigh(run(["ip", "-4", "neigh", "show", ip]).stdout) if row["mac"] == mac]
    if (ok and again) or (again and again[0]["state"] in ("REACHABLE", "DELAY")):
        return True, ip
    return False, ip


def api(method: str, path: str, token: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode()
    # 표준 라이브러리 urllib 은 유닉스 소켓을 모른다. curl 한 번.
    cmd = [
        "curl", "--silent", "--show-error", "--fail-with-body",
        "--unix-socket", SOCK,
        "-H", "Authorization: Bearer " + token,
        "-H", "Content-Type: application/json",
        "-X", method,
    ]
    if data is not None:
        cmd += ["--data-binary", data.decode()]
    cmd.append("http://localhost" + path)
    done = run(cmd)
    if done.returncode != 0:
        raise OSError(done.stderr.strip() or "curl")
    return json.loads(done.stdout or "{}")


def main() -> int:
    doc = load_json(SCHEDULE, {})
    if not is_due(doc, seoul_minute()):
        return 0
    try:
        token = Path(TOKEN).read_text(encoding="utf-8").strip()
    except OSError:
        return 0
    if len(token) < 16:
        return 0
    try:
        devices = api("GET", "/internal/lan-presence/devices", token).get("devices") or []
    except (OSError, json.JSONDecodeError, urllib.error.URLError):
        return 0
    if not devices:
        return 0
    nets = lan_networks()
    state = load_json(STATE, {})
    if not isinstance(state, dict):
        state = {}
    wanted = {item["staffId"] for item in devices if item.get("staffId") and item.get("mac")}
    state = {key: value for key, value in state.items() if key in wanted}
    seen = []
    for item in devices:
        staff_id, mac = item.get("staffId"), item.get("mac")
        if not staff_id or not mac:
            continue
        present, ip = probe(mac, state.get(staff_id), nets)
        if ip:
            state[staff_id] = ip
        if present:
            seen.append({"staffId": staff_id, "seenAt": seoul_stamp()})
    Path(STATE).parent.mkdir(parents=True, exist_ok=True)
    Path(STATE).write_text(json.dumps(state), encoding="utf-8")
    os.chmod(STATE, 0o600)
    if seen:
        try:
            api("POST", "/internal/lan-presence/observations", token, {"observations": seen})
        except (OSError, json.JSONDecodeError, urllib.error.URLError):
            return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
