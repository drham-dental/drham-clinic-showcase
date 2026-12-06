#!/usr/bin/env python3
"""덴트웹이 포털 원장 단언을 검사할 때 쓰는 기준 구현.

계약은 ops/reports/ASSERTION.md. 열쇠 파일 내용을 출력하지 않는다.
  verify_assertion.py issue --key-file FILE --sub UUID --sid UUID --method GET --path /reports/ --now EPOCH
  verify_assertion.py check --key-file FILE --method GET --path /reports/ --now EPOCH
check 는 토큰을 표준 입력으로 받는다. 맞으면 ok, 아니면 deny 이유.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import re
import sys
import time

AUD = "dentweb-reports"
TTL = 60
MAX_TTL = 120
SKEW = 5
METHODS = {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"}
ROLES = {"owner", "lab", "desk", "staff"}
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64url_decode(text: str) -> bytes | None:
    if not text or not re.fullmatch(r"[A-Za-z0-9_-]+", text):
        return None
    pad = "=" * (-len(text) % 4)
    try:
        raw = base64.urlsafe_b64decode(text + pad)
    except (ValueError, TypeError):
        return None
    # 32바이트 MAC의 마지막 글자는 안 쓰는 비트가 있다. 그 비트만 다른 표기는 같은 바이트로 풀리므로 거부한다.
    if b64url(raw) != text:
        return None
    return raw


def read_key(path: str) -> str:
    with open(path, encoding="utf-8") as fh:
        text = fh.read().strip()
    if not text:
        raise SystemExit(2)
    return text


def reports_target(method: str, path: str) -> tuple[str, str] | None:
    method = method.upper()
    if method not in METHODS:
        return None
    if len(path) < len("/reports") or len(path) > 2048:
        return None
    if path != "/reports" and not path.startswith("/reports/") and not path.startswith("/reports?"):
        return None
    if ".." in path or "\\" in path or "//" in path:
        return None
    if any(ord(ch) <= 0x20 or ord(ch) == 0x7F or ch == '"' for ch in path):
        return None
    return method, path


def surgery_allowed(method: str, path: str) -> bool:
    """수술일정. 쿼리는 떼고 비교한다."""
    pathname = path.split("?", 1)[0]
    method = method.upper()
    if pathname == "/reports/surgery":
        return True
    if method == "GET" and pathname == "/reports/api/surgery":
        return True
    if method == "POST" and pathname == "/reports/api/surgery/check":
        return True
    return pathname.startswith("/reports/static/") and len(pathname) > len("/reports/static/")


FIXTURE = "/reports/api/lab-ledger/fixture"


def lab_ledger_fixture_post(method: str, path: str) -> bool:
    """픽스처 기록 저장. POST /fixture 와 그 아래만. 쿼리는 떼고 비교한다."""
    pathname = path.split("?", 1)[0]
    if method.upper() != "POST":
        return False
    if pathname != FIXTURE and not pathname.startswith(FIXTURE + "/"):
        return False
    if ".." in pathname or "//" in pathname or "\\" in pathname:
        return False
    lowered = pathname.lower()
    return "%2e" not in lowered and "%2f" not in lowered and "%5c" not in lowered


def lab_ledger_allowed(method: str, path: str) -> bool:
    """기공장부. GET 두 주소, 제작완료·메모·픽스처 POST, 정적 파일만. 쿼리는 떼고 비교한다."""
    pathname = path.split("?", 1)[0]
    method = method.upper()
    if method == "GET" and pathname in ("/reports/lab-ledger", "/reports/api/lab-ledger"):
        return True
    if method == "POST" and pathname in ("/reports/api/lab-ledger/check", "/reports/api/lab-ledger/note"):
        return True
    if lab_ledger_fixture_post(method, pathname):
        return True
    return pathname.startswith("/reports/static/") and len(pathname) > len("/reports/static/")


def today_appointments_allowed(method: str, path: str) -> bool:
    """오늘 예약. GET 한 주소만. 쿼리는 떼고 비교한다. 끝 슬래시·대소문자·인코딩은 풀지 않는다."""
    pathname = path.split("?", 1)[0]
    return method.upper() == "GET" and pathname == "/reports/api/today-appointments"


def non_owner_allowed(method: str, path: str, role: str | None = None) -> bool:
    """원장이 아닌 역할은 수술일정·기공장부, 또는 데스크·직원의 오늘 예약 GET. lab 는 오늘 예약이 없다."""
    if surgery_allowed(method, path) or lab_ledger_allowed(method, path):
        return True
    return role in ("desk", "staff") and today_appointments_allowed(method, path)


def sign(key: str, payload: dict) -> str:
    mid = b64url(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    mac = hmac.new(key.encode("utf-8"), mid.encode("ascii"), hashlib.sha256).digest()
    return f"v1.{mid}.{b64url(mac)}"


def issue(key: str, sub: str, sid: str, method: str, path: str, now: int, role: str = "owner") -> str:
    target = reports_target(method, path)
    if target is None:
        raise SystemExit(2)
    method, path = target
    if role not in ROLES:
        raise SystemExit(2)
    if role != "owner" and not non_owner_allowed(method, path, role):
        raise SystemExit(2)
    return sign(
        key,
        {
            "v": 1,
            "aud": AUD,
            "sub": sub,
            "sid": sid,
            "role": role,
            "iat": now,
            "exp": now + TTL,
            "method": method,
            "path": path,
        },
    )


def verify(key: str, token: str, method: str, path: str, now: int) -> tuple[bool, str]:
    parts = token.split(".")
    if len(parts) != 3 or parts[0] != "v1" or not parts[1] or not parts[2]:
        return False, "malformed"
    mac = b64url_decode(parts[2])
    if mac is None:
        return False, "malformed"
    expect = hmac.new(key.encode("utf-8"), parts[1].encode("ascii"), hashlib.sha256).digest()
    if not hmac.compare_digest(mac, expect):
        return False, "mac"
    raw = b64url_decode(parts[1])
    if raw is None:
        return False, "malformed"
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError):
        return False, "claims"
    if not isinstance(payload, dict) or payload.get("v") != 1:
        return False, "claims"
    if payload.get("aud") != AUD:
        return False, "audience"
    role = payload.get("role")
    if role not in ROLES:
        return False, "role"
    if role != "owner" and not non_owner_allowed(method, path, role):
        return False, "role"
    if not isinstance(payload.get("sub"), str) or not UUID.fullmatch(payload["sub"]):
        return False, "claims"
    if not isinstance(payload.get("sid"), str) or not UUID.fullmatch(payload["sid"]):
        return False, "claims"
    iat, exp = payload.get("iat"), payload.get("exp")
    if type(iat) is not int or type(exp) is not int:
        return False, "claims"
    life = exp - iat
    if life < 1 or life > MAX_TTL:
        return False, "lifetime"
    if now + SKEW < iat or now >= exp:
        return False, "expired"
    if payload.get("method") != method.upper():
        return False, "method"
    if payload.get("path") != path:
        return False, "path"
    return True, "ok"


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="포털 원장 보고서 단언")
    sub = parser.add_subparsers(dest="cmd", required=True)
    for name in ("issue", "check"):
        cmd = sub.add_parser(name)
        cmd.add_argument("--key-file", required=True)
        cmd.add_argument("--method", required=True)
        cmd.add_argument("--path", required=True)
        cmd.add_argument("--now", type=int)
        if name == "issue":
            cmd.add_argument("--sub", required=True)
            cmd.add_argument("--sid", required=True)
    args = parser.parse_args(argv)
    key = read_key(args.key_file)
    now = args.now if args.now is not None else int(time.time())
    if args.cmd == "issue":
        sys.stdout.write(issue(key, args.sub, args.sid, args.method, args.path, now) + "\n")
        return 0
    token = sys.stdin.read().strip()
    ok, reason = verify(key, token, args.method, args.path, now)
    if ok:
        sys.stdout.write("ok\n")
        return 0
    sys.stdout.write(f"deny {reason}\n")
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
