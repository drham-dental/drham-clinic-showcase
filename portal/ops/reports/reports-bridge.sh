#!/usr/bin/env bash
# 기존 덴트웹 보고서(127.0.0.1:5088)로 넘기는 브리지를 켜거나 끈다.
# 보고서 앱을 새로 만들지 않고, 비밀번호·토큰을 만들지 않는다.
#   sudo /opt/dental/ops/reports/reports-bridge.sh enable
#   sudo /opt/dental/ops/reports/reports-bridge.sh disable
#   sudo /opt/dental/ops/reports/reports-bridge.sh status
#
# 켜기 표시는 /etc/dental/reports-bridge.on (판 폴더 밖). 업데이트·되돌리기가 .env를 다시 써도
# 이 파일이 있으면 REPORTS=on 이 유지되고, 없으면 포털만(보고서 꺼짐)으로 켜진다.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DENTAL_ETC="${DENTAL_ETC:-/etc/dental}"
DENTAL_OPT="${DENTAL_OPT:-/opt/dental}"
SYSTEMD_DIR="${SYSTEMD_DIR:-/etc/systemd/system}"
RUN_DIR="${REPORTS_BRIDGE_RUN:-/run/dental}"
SOCKET="$RUN_DIR/reports.sock"
TARGET="127.0.0.1:5088"
UNIT="dental-reports-bridge.service"
MARK="$DENTAL_ETC/reports-bridge.on"
CADDY_IMAGE="${CADDY_IMAGE:-caddy:2.11.7-alpine}"

say() { printf '[보고서 브리지] %s\n' "$*"; }

reports_caddy_ids() {
  if [ -n "${REPORTS_CADDY_UID:-}" ]; then
    printf '%s %s\n' "$REPORTS_CADDY_UID" "${REPORTS_CADDY_GID:-$REPORTS_CADDY_UID}"
    return 0
  fi
  local uid gid user
  if uid="$(docker exec dental-caddy-1 id -u 2>/dev/null)" && gid="$(docker exec dental-caddy-1 id -g 2>/dev/null)"; then
    printf '%s %s\n' "$uid" "$gid"
    return 0
  fi
  user="$(docker image inspect --format '{{.Config.User}}' "$CADDY_IMAGE" 2>/dev/null || true)"
  case "$user" in
    ''|root|0|0:0) printf '0 0\n' ;;
    *:*) printf '%s %s\n' "${user%%:*}" "${user##*:}" ;;
    *) printf '%s %s\n' "$(id -u "$user")" "$(id -g "$user")" ;;
  esac
}

reports_env_drop() {
  local file="$1" key="$2" tmp
  [ -f "$file" ] || return 0
  tmp="$(mktemp)"
  grep -v "^${key}=" "$file" >"$tmp" || true
  cat "$tmp" >"$file"
  rm -f "$tmp"
}

reports_env_set() {
  local file="$1" key="$2" value="$3"
  reports_env_drop "$file" "$key"
  printf '%s=%s\n' "$key" "$value" >>"$file"
}

reports_reload_caddy() {
  local base="$DENTAL_OPT/compose.yml" extra="$DENTAL_OPT/ops/compose.reports-bridge.yml"
  [ -f "$base" ] || return 0
  if [ "${REPORTS_BRIDGE_SKIP_DOCKER:-}" = 1 ]; then
    printf 'skip-docker\n'
    return 0
  fi
  if [ -f "$MARK" ] && [ -f "$extra" ]; then
    docker compose -f "$base" -f "$extra" up -d --no-deps --force-recreate caddy
  else
    docker compose -f "$base" up -d --no-deps --force-recreate caddy
  fi
}

reports_dentweb_access() {
  # 그룹 → 폴더 통과 → 이미 있는 열쇠의 권한만. 열쇠 값은 만들지도 바꾸지도 않는다.
  if [ "$(id -u)" -eq 0 ]; then
    # shellcheck disable=SC1091
    DENTAL_ETC="$DENTAL_ETC" . "$HERE/../lib/keys.sh"
    # 없을 때만 만든다. 0755로 만들거나 이미 있는 0710을 0755로 풀지 않는다.
    if [ ! -d "$DENTAL_ETC" ]; then
      mkdir -p "$DENTAL_ETC"
      chown root:root "$DENTAL_ETC"
      chmod 700 "$DENTAL_ETC"
    fi
    keys_reports_dir_access
    if [ -f "$DENTAL_ETC/reports-assertion.key" ] && getent group dental-assert >/dev/null 2>&1; then
      chown root:dental-assert "$DENTAL_ETC/reports-assertion.key"
      chmod 640 "$DENTAL_ETC/reports-assertion.key"
    fi
  fi
  install -d -m 0755 "$SYSTEMD_DIR/dentweb-lab-dashboard.service.d"
  umask 022
  cat >"$SYSTEMD_DIR/dentweb-lab-dashboard.service.d/assertion.conf" <<EOF
[Service]
SupplementaryGroups=dental-assert
Environment=DENTAL_REPORTS_ASSERTION_KEY_FILE=$DENTAL_ETC/reports-assertion.key
EOF
}

cmd_enable() {
  local uid gid mode
  reports_dentweb_access
  read -r uid gid < <(reports_caddy_ids)
  if [ "$uid" = 0 ]; then mode=600; gid=""; else mode=660; fi
  # DENTAL_ETC 는 위에서 0710 root:dental-assert 로 둔다. install -d -m 0755 는 그 폴더를 0755로 푼다.
  install -d -m 0755 "$SYSTEMD_DIR" "$RUN_DIR"
  if [ ! -d "$DENTAL_ETC" ]; then
    mkdir -p "$DENTAL_ETC"
  fi
  # uid 0 은 root Caddy. root가 아니면 디렉터리 소유만 건너뛴다(시험). 다른 uid는 root가 맞춰야 한다.
  if [ "$(id -u)" -ne 0 ] && [ "$uid" != 0 ] && [ "$uid" != "$(id -u)" ]; then
    echo "Caddy 사용자($uid)에 맞게 소켓 권한을 맞추려면 root로 실행하세요." >&2
    exit 1
  fi
  if [ "$(id -u)" -eq 0 ]; then
    if [ "$uid" = 0 ]; then
      chown root:root "$RUN_DIR"
    else
      chown root:"$gid" "$RUN_DIR"
    fi
  fi
  chmod 0750 "$RUN_DIR"
  install -m 644 "$HERE/$UNIT" "$SYSTEMD_DIR/$UNIT"
  install -d -m 0755 "$SYSTEMD_DIR/$UNIT.d"
  umask 022
  cat >"$SYSTEMD_DIR/$UNIT.d/socket.conf" <<EOF
[Service]
Environment=REPORTS_BRIDGE_SOCKET=$SOCKET
Environment=REPORTS_BRIDGE_TARGET=$TARGET
Environment=REPORTS_BRIDGE_SOCKET_MODE=$mode
Environment=REPORTS_BRIDGE_SOCKET_GID=$gid
ExecStartPre=/bin/mkdir -p $RUN_DIR
EOF
  if [ "$uid" != 0 ]; then
    printf 'ExecStartPre=/bin/chgrp %s %s\nExecStartPre=/bin/chmod 0750 %s\n' "$gid" "$RUN_DIR" "$RUN_DIR" >>"$SYSTEMD_DIR/$UNIT.d/socket.conf"
  fi
  printf 'on\nsocket=%s\ntarget=%s\n' "$SOCKET" "$TARGET" >"$MARK"
  chmod 644 "$MARK"
  if [ "$SYSTEMD_DIR" = /etc/systemd/system ] && [ "${REPORTS_BRIDGE_SKIP_SYSTEMD:-}" != 1 ]; then
    systemctl daemon-reload
    systemctl enable --now "$UNIT"
    if systemctl cat dentweb-lab-dashboard.service >/dev/null 2>&1; then
      systemctl restart dentweb-lab-dashboard.service
    fi
  fi
  if [ -f "$DENTAL_OPT/.env" ]; then
    reports_env_set "$DENTAL_OPT/.env" REPORTS on
  fi
  reports_reload_caddy >/dev/null || say "Caddy를 다시 만들지 못했습니다. 포털이 켜진 뒤 이 명령을 다시 실행하세요."
  say "켰습니다. 소켓 $SOCKET → $TARGET (Caddy uid $uid). 비밀번호 파일은 만들지 않습니다."
  say "기존 보고서가 비밀번호 없이 503이면 그 응답이 그대로 전달됩니다."
}

cmd_disable() {
  rm -f "$MARK"
  if [ -f "$DENTAL_OPT/.env" ]; then
    reports_env_drop "$DENTAL_OPT/.env" REPORTS
  fi
  reports_reload_caddy >/dev/null || true
  if [ "$SYSTEMD_DIR" = /etc/systemd/system ] && [ "${REPORTS_BRIDGE_SKIP_SYSTEMD:-}" != 1 ]; then
    systemctl disable --now "$UNIT" >/dev/null 2>&1 || true
  fi
  say "껐습니다. 포털만 남고 /reports 는 404입니다. 기존 보고서 서비스는 끄지 않았습니다."
}

cmd_status() {
  if [ -f "$MARK" ]; then
    say "켜짐 ($(tr '\n' ' ' <"$MARK"))"
  else
    say "꺼짐 (포털만, /reports 는 404)"
  fi
}

case "${1:-}" in
  enable) cmd_enable ;;
  disable) cmd_disable ;;
  status) cmd_status ;;
  *) echo "사용법: sudo $0 enable|disable|status" >&2; exit 2 ;;
esac
