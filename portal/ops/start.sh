#!/usr/bin/env bash
# 서버 켜기(dental.service의 ExecStart): 포털(DB·앱·Caddy)을 켜고 healthy까지 기다림 → 실패하면 실패.
# 원내 메신저는 그다음 기다리지 않고 켬 — 메신저가 안 떠도 포털·dental.service·기동 점검은 그대로(selfcheck가 따로 알림).
#   sudo /opt/dental/ops/start.sh            (COMPOSE_FILE·WAIT_TIMEOUT으로 바꿀 수 있음 — 시험용)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR source=lib/keys.sh
. "$HERE/lib/keys.sh"
# shellcheck source-path=SCRIPTDIR source=lib/common.sh
. "$HERE/lib/common.sh"
# shellcheck source-path=SCRIPTDIR source=lib/install.sh
. "$HERE/lib/install.sh"
inst_compose_up "${COMPOSE_FILE:-$DENTAL_OPT/compose.yml}" --wait --wait-timeout "${WAIT_TIMEOUT:-300}"
