#!/usr/bin/env bash
# 자동 출석. systemd 1분 타이머가 부른다. 확인할 시각이 아니면 파이썬이 바로 끝난다.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 "$HERE/lan-presence.py"
