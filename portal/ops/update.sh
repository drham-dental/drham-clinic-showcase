#!/usr/bin/env bash
# 업데이트 (ToDo 7.9, 시험 P13). 원장이 새 꾸러미를 USB로 옮겨  sudo /opt/dental/ops/update.sh /media/usb/dental-1.1.0.tar
#
#   1. 꾸러미 풀기 → **이 서버에 고정된 서명 열쇠**로 서명·체크섬 확인(꾸러미 안의 열쇠는 믿지 않음). 하나라도 다르면 아무것도 안 바꿈
#   2. **사전 백업**(NAS, 종류 pre_update) — 실패하면 업데이트하지 않음
#   3. 새 이미지 불러오기 → 새 판으로 바꾸기(/opt/dental 연결) → DB 역할 맞추기(bootstrap) → 마이그레이션 → 켜기 → 헬스체크(최대 5분)
#   4. 실패하면 자동으로 되돌림: 이전 판으로 연결 → 사전 백업으로 DB 복원 → 켜기 → 헬스체크 → "이전 판으로 되돌렸습니다"
#
#   sudo /opt/dental/ops/update.sh [--skip-pre-backup] [--allow-messenger-downgrade] 꾸러미.tar
#      --allow-messenger-downgrade: 꾸러미의 메신저 판이 지금 돌고 있는 판보다 낮아도 진행(없으면 멈추고 안내, 리뷰 수정 1차 PR-6)
#   sudo /opt/dental/ops/update.sh --skip-pre-backup 꾸러미.tar
#      시범 운영(가짜 자료만, /etc/dental/trial-phase) 중 NAS가 아직 없을 때만 — 사전 백업 없이 업데이트.
#      실패하면 이전 판으로만 되돌리고 DB는 되돌리지 않는다(가짜 자료라 괜찮음). 시범 운영이 끝나면 쓸 수 없다.
#
# 환경: DENTAL_ETC, UPDATE_WORK(꾸러미 푸는 곳, 기본 /var/lib/dental/updates), HEALTH_TRIES(2초 간격 횟수, 기본 150)
set -euo pipefail

# 실제 폴더(-P): 업데이트 중 /opt/dental 연결이 새 판으로 바뀌어도 되돌리기는 지금 판의 스크립트로
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source-path=SCRIPTDIR source=lib/keys.sh
. "$HERE/lib/keys.sh"
# shellcheck source-path=SCRIPTDIR source=lib/common.sh
. "$HERE/lib/common.sh"
# shellcheck source-path=SCRIPTDIR source=lib/db.sh
. "$HERE/lib/db.sh"
# shellcheck source-path=SCRIPTDIR source=lib/nas.sh
. "$HERE/lib/nas.sh"
# shellcheck source-path=SCRIPTDIR source=lib/install.sh
. "$HERE/lib/install.sh"
# shellcheck source-path=SCRIPTDIR source=lib/release.sh
. "$HERE/lib/release.sh"

UPDATE_WORK="${UPDATE_WORK:-$DENTAL_VAR/updates}"
HEALTH_TRIES="${HEALTH_TRIES:-150}"
say() { printf '[업데이트] %s\n' "$*"; }

# 갈아타며 남은 풀기 폴더. 지금 스크립트가 들어 있는 폴더는 남긴다(실행 중).
cleanup_old_unpacks() {
  local mine d
  mine="$(readlink -f "$0")"
  [ -d "$UPDATE_WORK" ] || return 0
  find "$UPDATE_WORK" -mindepth 1 -maxdepth 1 -type d -name 'unpack.*' -print0 2>/dev/null |
    while IFS= read -r -d '' d; do
      case "$mine" in
        "$(readlink -f "$d")"/*) ;;
        *) rm -rf "$d" ;;
      esac
    done
}

[ "$(id -u)" -eq 0 ] || { echo "관리자 권한이 필요합니다:  sudo /opt/dental/ops/update.sh 꾸러미.tar" >&2; exit 1; }
skip_pre_backup=0
if [ "${1:-}" = --skip-pre-backup ]; then skip_pre_backup=1; shift; fi
# 메신저 판 낮추기는 이 플래그가 있을 때만(lib/install.sh inst_messenger_downgrade_guard)
if [ "${1:-}" = --allow-messenger-downgrade ]; then export MESSENGER_ALLOW_DOWNGRADE=1; shift; fi
bundle="${1:-}"
[ -f "$bundle" ] || { echo "사용법: sudo /opt/dental/ops/update.sh /media/usb/dental-<판>.tar" >&2; exit 2; }
[ -f "$RELEASE_PUB" ] || die "이 서버에 고정된 서명 열쇠($RELEASE_PUB)가 없습니다. 처음 설치를 꾸러미의 ./install로 했는지 확인해 주세요."
inst_answers_load || die "설치 정보($INSTALL_ENV)가 없습니다."
if [ "$skip_pre_backup" = 1 ] && [ ! -e "$TRIAL_MARK" ]; then
  die "--skip-pre-backup은 시범 운영(가짜 자료만) 중에만 쓸 수 있습니다. 진짜 자료가 있으면 사전 백업이 꼭 필요합니다."
fi

ops_lock
mkdir -p "$UPDATE_WORK"
chmod 700 "$UPDATE_WORK"
cleanup_old_unpacks
unpack="$(mktemp -d "$UPDATE_WORK/unpack.XXXXXX")"
trap 'rm -rf "$unpack"' EXIT

# ── 1. 확인 ───────────────────────────────────────────────
say "꾸러미 확인 중…(서명·체크섬)"
tar -x -C "$unpack" --no-same-owner -f "$bundle" || die "꾸러미를 풀지 못했습니다(손상). 다시 받아 주세요."
new_dir="$(find "$unpack" -mindepth 1 -maxdepth 1 -type d -name 'dental-*' | head -n 1)"
{ [ -n "$new_dir" ] && [ -f "$new_dir/VERSION" ]; } || die "꾸러미 모양이 아닙니다(dental-<판> 폴더가 없음)."
if ! why="$(release_verify "$new_dir" "$RELEASE_PUB")"; then die "업데이트를 멈춥니다 — $why. 아무것도 바꾸지 않았습니다."; fi
new_version="$(cat "$new_dir/VERSION")"
old_dir="$(readlink -f "$DENTAL_OPT")"
old_version="$(cat "$old_dir/VERSION")"
[ "$new_version" != "$old_version" ] || die "이미 판 $old_version 이 설치되어 있습니다."
say "판 $old_version → $new_version (서명 확인 완료, 지문 $(release_fingerprint "$RELEASE_PUB"))"

# 예전 판의 update.sh 가 .env를 먼저 다시 쓰면 운영자 칸(DENTWEB_LEAVE_SYNC 등)이 사라질 수 있다.
# 서명만 확인한 뒤, .env·백업·활성화 전에 새 판의 이 스크립트로 갈아탄다.
if update_should_hand_off "$new_dir/ops/update.sh" "$0"; then
  say "새 판의 업데이트 스크립트로 이어갑니다. 지금 판은 .env를 바꾸지 않습니다."
  trap - EXIT
  export DENTAL_UPDATE_SELF=1
  if [ "$skip_pre_backup" = 1 ]; then
    exec bash "$new_dir/ops/update.sh" --skip-pre-backup "$bundle"
  fi
  exec bash "$new_dir/ops/update.sh" "$bundle"
fi

# ── 2. 사전 백업 ──────────────────────────────────────────
if [ "$skip_pre_backup" = 1 ]; then
  say "⚠ 시범 운영 중이라 사전 백업을 건너뜁니다(실패하면 판만 되돌리고 DB는 되돌리지 않음)."
else
  say "사전 백업 중(NAS)…"
  OPS_LOCK_FILE="$UPDATE_WORK/pre-backup.lock" "$HERE/backup.sh" --kind pre_update | tail -n 1 | sed 's/^/          /' ||
    die "사전 백업에 실패해 업데이트하지 않습니다. 백업 문제를 먼저 해결해 주세요(대시보드·sudo /opt/dental/ops/backup.sh)."
fi

# ── 3. 새 판 ─────────────────────────────────────────────
if [ -f "$new_dir/images.tar" ]; then
  say "새 이미지 불러오는 중…"
  docker load -q -i "$new_dir/images.tar" >/dev/null || die "이미지를 불러오지 못했습니다. 아무것도 바꾸지 않았습니다."
fi
docker image inspect "dental-app:$new_version" >/dev/null 2>&1 || die "꾸러미에 앱 이미지(dental-app:$new_version)가 없습니다. 아무것도 바꾸지 않았습니다."
# 원내 메신저 이미지(꾸러미에 있을 때만 — 없으면 메신저는 꺼진 채). 켜고 끄는 것은 새 판의 install.sh --runtime-only가 정함
why="$(inst_messenger_load "$new_dir")" || die "$why. 아무것도 바꾸지 않았습니다."

compose_in() { docker compose -f "$DENTAL_OPT/compose.yml" "$@"; }
health() {
  local i
  for i in $(seq 1 "$HEALTH_TRIES"); do
    [ "$i" -gt 1 ] && sleep 2
    curl --noproxy "*" -fsS --max-time 5 --cacert "$DENTAL_VAR/caddy/pki/authorities/local/root.crt" "https://$SERVER_IP/health" 2>/dev/null |
      grep -q "\"status\":\"ok\"" && return 0
  done
  return 1
}
# 판의 .env·컨테이너 비밀값을 그 판의 install.sh로 다시 만든다(새 판이 .env에 새 값을 넣어도 맞게).
# 릴리스가 관리하지 않는 줄(DENTWEB_LEAVE_SYNC 등)은 지금 켜진 .env에서 남긴다. 값은 로그에 내지 않는다.
activate() {
  inst_activate_release "$1"
  if [ -x "$1/ops/install.sh" ]; then
    DENTAL_ETC="$DENTAL_ETC" "$1/ops/install.sh" --runtime-only || return 1
  fi
}
switch_to() {
  activate "$1" || return 1
  # 역할 멤버십(클러스터 단위)은 마이그레이션이 못 바꾸므로 새 판의 bootstrap을 먼저(다시 실행해도 안전, 0018)
  inst_db_bootstrap "$DENTAL_OPT/compose.yml" | sed 's/^/          /' || return 1
  DATABASE_MIGRATOR_URL="postgres://migrator:$(keys_secret DB_PW_MIGRATOR)@db:5432/dental" \
    compose_in run --rm --no-deps -T -e DATABASE_MIGRATOR_URL app node db/src/cli.ts migrate | sed 's/^/          /' || return 1
  inst_compose_up "$DENTAL_OPT/compose.yml" >/dev/null 2>&1 || return 1
  health
}

dir="$(inst_place_release "$new_dir")"
say "판 $new_version 로 바꾸는 중…(마이그레이션 → 켜기 → 헬스체크, 최대 5분)"
if switch_to "$dir"; then
  inst_sync_event_units || true
  systemctl enable --now dental-ops-agent.timer dental-ops-agent.path dental-command-runner.path >/dev/null 2>&1 || true
  systemctl daemon-reload 2>/dev/null || true
  inst_answers_load || true
  inst_ensure_lan_presence
  inst_lan_presence_verify
  # 공휴일 받아 오기만 켠다. dental-lan-presence.timer는 운영자가 끈 상태 그대로 둔다.
  inst_render_tinyproxy_filter | inst_put "${INSTALL_ROOT}/etc/tinyproxy/dental-allow" 644 || true
  systemctl try-restart tinyproxy >/dev/null 2>&1 || true
  systemctl enable --now dental-holiday-fetch.timer >/dev/null 2>&1 || true
  rm -f "$new_dir/images.tar"
  # 메신저는 포털 되돌리기 조건이 아니다(포털이 정상이면 판은 유지) — 안 뜨면 알리기만
  if ! inst_messenger_wait 60; then
    say "⚠ 원내 메신저가 정상(healthy)이 되지 않았습니다. 포털은 정상입니다:  docker compose -f $DENTAL_OPT/compose.yml logs messenger"
  fi
  say "완료: 판 $new_version 이 정상 동작합니다. 이전 판 폴더($old_dir)는 되돌리기용으로 남겨 둡니다."
  exit 0
fi

# ── 4. 되돌리기 ───────────────────────────────────────────
say "새 판이 정상 동작하지 않습니다. 이전 판 $old_version 으로 되돌립니다…"
compose_in stop app >/dev/null 2>&1 || true
activate "$old_dir" || inst_activate_release "$old_dir"
if [ "$skip_pre_backup" = 1 ]; then
  say "사전 백업이 없어(시범 운영) DB는 되돌리지 않습니다."
else
say "업데이트 직전 백업으로 DB를 되돌리는 중…"
if ! APP_STOP_CMD=":" APP_START_CMD=":" OPS_LOCK_FILE="$UPDATE_WORK/rollback.lock" \
  "$HERE/restore.sh" --from latest:pre_update --key-file "$BACKUP_AGE_KEY" --yes --no-pre-backup >"$UPDATE_WORK/rollback.log" 2>&1; then
  die "DB를 되돌리지 못했습니다($UPDATE_WORK/rollback.log). 장애 복구 절차서의 '업데이트 실패'를 따라 주세요."
fi
fi
inst_compose_up "$DENTAL_OPT/compose.yml" >/dev/null 2>&1 || true
if health; then
  say "되돌리기 완료: 판 $old_version, 데이터는 업데이트 직전 상태입니다. 업데이트 실패를 개발 담당자에게 알려 주세요."
  exit 3
fi
die "되돌린 뒤에도 서버가 응답하지 않습니다. 장애 복구 절차서의 '업데이트 실패'를 따라 주세요."
