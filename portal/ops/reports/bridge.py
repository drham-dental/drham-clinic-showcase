#!/usr/bin/env python3
"""호스트 유닉스 소켓을 이미 떠 있는 덴트웹 보고서(127.0.0.1:5088)로만 넘긴다.

5088을 새로 열지 않고, dentweb-lab-dashboard 를 끄거나 바꾸지 않는다.
Caddy 컨테이너의 루프백은 호스트 루프백이 아니므로, Caddy는 이 소켓만 본다.
"""
from __future__ import annotations

import os
import select
import socket
import sys
import threading

def parse_target(raw: str) -> tuple[str, int]:
    text = raw.strip()
    if text.startswith("["):
        end = text.find("]")
        if end < 0 or not text[end:].startswith("]:"):
            raise ValueError(f"보고서 브리지는 호스트 루프백만 연결합니다: {raw}")
        host = text[1:end]
        port_s = text[end + 2 :]
    else:
        host, sep, port_s = text.rpartition(":")
        if sep != ":":
            raise ValueError(f"보고서 브리지는 호스트 루프백만 연결합니다: {raw}")
    if host not in ("127.0.0.1", "::1"):
        raise ValueError(f"보고서 브리지는 호스트 루프백만 연결합니다: {raw}")
    try:
        port = int(port_s)
    except ValueError as exc:
        raise ValueError(f"포트가 올바르지 않습니다: {raw}") from exc
    if port < 1 or port > 65535:
        raise ValueError(f"포트가 올바르지 않습니다: {raw}")
    return host, port


def socket_path(raw: str) -> str:
    if not raw.startswith("/") or ".." in raw or not raw.endswith(".sock"):
        raise ValueError("소켓 경로는 / 로 시작하고 .sock 으로 끝나야 합니다.")
    return raw


def _pump(client: socket.socket, upstream: socket.socket) -> None:
    pair = [client, upstream]
    try:
        while pair:
            ready, _, _ = select.select(pair, [], [], 60)
            if not ready:
                break
            for src in ready:
                dst = upstream if src is client else client
                try:
                    data = src.recv(65536)
                except OSError:
                    data = b""
                if not data:
                    if src in pair:
                        pair.remove(src)
                    try:
                        dst.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass
                    continue
                try:
                    dst.sendall(data)
                except OSError:
                    return
    finally:
        for sock in (client, upstream):
            try:
                sock.close()
            except OSError:
                pass


def _unavailable(client: socket.socket) -> None:
    # 요청을 읽지 않고 닫으면 커널이 RST를 보내 502 본문이 사라진다.
    client.settimeout(0.5)
    try:
        client.recv(65536)
    except OSError:
        pass
    body = "보고서를 지금 열 수 없습니다.\n".encode()
    raw = (
        "HTTP/1.1 502 Bad Gateway\r\n"
        "content-type: text/plain; charset=utf-8\r\n"
        f"content-length: {len(body)}\r\n"
        "connection: close\r\n"
        "\r\n"
    ).encode() + body
    try:
        client.sendall(raw)
        client.shutdown(socket.SHUT_WR)
    except OSError:
        pass
    client.close()


def _apply_socket_mode(path: str) -> None:
    mode = int(os.environ.get("REPORTS_BRIDGE_SOCKET_MODE", "600"), 8)
    gid_s = os.environ.get("REPORTS_BRIDGE_SOCKET_GID", "")
    if gid_s:
        os.chown(path, 0, int(gid_s))
    os.chmod(path, mode)


def serve(path: str, host: str, port: int) -> None:
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    if os.path.exists(path):
        os.unlink(path)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(path)
    _apply_socket_mode(path)
    server.listen(64)
    try:
        while True:
            client, _ = server.accept()
            try:
                upstream = socket.create_connection((host, port), timeout=5)
            except OSError:
                _unavailable(client)
                continue
            threading.Thread(target=_pump, args=(client, upstream), daemon=True).start()
    finally:
        server.close()
        try:
            os.unlink(path)
        except OSError:
            pass


def main() -> int:
    try:
        path = socket_path(os.environ.get("REPORTS_BRIDGE_SOCKET", "/run/dental/reports.sock"))
        host, port = parse_target(os.environ.get("REPORTS_BRIDGE_TARGET", "127.0.0.1:5088"))
    except ValueError as exc:
        print(exc, file=sys.stderr)
        return 1
    serve(path, host, port)
    return 0


if __name__ == "__main__":
    sys.exit(main())
