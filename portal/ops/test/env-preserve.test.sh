#!/usr/bin/env bash
# 업데이트·--runtime-only가 .env를 다시 쓸 때, 릴리스가 관리하지 않는 줄은 남긴다.
# DENTWEB_LEAVE_SYNC 와 그 밖 운영자 칸. 값은 출력·실패 문구에 내지 않는다.
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT

ok() { printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }

ROOT="$W/root"
OLD="$W/rel/0.9.0"
NEW="$W/rel/1.0.0"
mkdir -p "$OLD" "$NEW" "$ROOT/etc/dental" "$ROOT/opt"
printf '0.9.0\n' >"$OLD/VERSION"
printf '1.0.0\n' >"$NEW/VERSION"
printf 'SERVER_IP=10.1.0.5\nSERVER_NAME=dental.test\nLAN_CIDRS=10.1.0.0/16\n' >"$ROOT/etc/dental/install.env"
# 지금 켜진 판. 관리 칸은 옛 값, 운영자 칸은 남겨야 한다. REPORTS는 릴리스 칸이라 표시 파일이 없으면 빠진다.
secret='sync-token-keep-9f3a'
cat >"$OLD/.env" <<EOF
DENTAL_VERSION=0.9.0
LAN_CIDRS=10.0.0.0/8
SERVER_IP=10.0.0.1
SERVER_HOSTS=10.0.0.1 old.test
PUBLISH_IP=10.0.0.1
MESSENGER=off
MESSENGER_VERSION=
COMPOSE_PROFILES=
REPORTS=on
# 운영자 메모
DENTWEB_LEAVE_SYNC=on
DENTWEB_LEAVE_SYNC_DIR=/var/lib/dental/leave-sync
CLINIC_OPERATOR=$secret
DENTWEB_LEAVE_SYNC=on
EOF
ln -sfn "$OLD" "$ROOT/opt/dental"

run_activate() {
  local dir="$1"
  (
    cd "$OPS"
    INSTALL_ROOT="$ROOT" DENTAL_ETC="$ROOT/etc/dental" DENTAL_OPT="$ROOT/opt/dental" \
      DENTAL_RELEASES="$ROOT/opt/dental-releases" \
      bash -c '
        set -euo pipefail
        # shellcheck disable=SC1091
        . lib/keys.sh
        # shellcheck disable=SC1091
        . lib/common.sh
        # shellcheck disable=SC1091
        . lib/install.sh
        inst_answers_load
        inst_activate_release "$1"
      ' _ "$dir"
  )
}

out="$(run_activate "$NEW" 2>&1)" || fail "새 판 활성화 실패"
if printf '%s' "$out" | grep -qF "$secret"; then
  fail "활성화 출력에 운영자 설정 값이 찍힘"
fi
envf="$ROOT/opt/dental/.env"
[ "$(readlink -f "$ROOT/opt/dental")" = "$NEW" ] || fail "연결이 새 판이 아님"
grep -qx 'DENTAL_VERSION=1.0.0' "$envf" || fail "판 번호가 새 판이 아님"
grep -qx 'LAN_CIDRS=10.1.0.0/16' "$envf" || fail "업무망을 설치 값이 아니라 옛 .env에서 가져옴"
grep -qx 'SERVER_IP=10.1.0.5' "$envf" || fail "서버 주소가 갱신되지 않음"
if grep -q '^REPORTS=' "$envf"; then fail "표시 없는 REPORTS가 운영자 줄처럼 남음"; fi
[ "$(grep -c '^DENTWEB_LEAVE_SYNC=' "$envf")" = 1 ] || fail "DENTWEB_LEAVE_SYNC 줄 수가 1이 아님"
grep -qx 'DENTWEB_LEAVE_SYNC=on' "$envf" || fail "DENTWEB_LEAVE_SYNC 가 사라짐"
grep -qx 'DENTWEB_LEAVE_SYNC_DIR=/var/lib/dental/leave-sync' "$envf" || fail "연차 표시 폴더 설정이 사라짐"
grep -qx "CLINIC_OPERATOR=$secret" "$envf" || fail "릴리스가 관리하지 않는 칸이 사라짐"
# 값은 시험 로그에도 풀로 내지 않는다. 실패 문구는 위에서 값 없이 끝낸다.
ok "새 판 .env: 판·업무망·주소는 다시 쓰고, DENTWEB_LEAVE_SYNC와 그 밖 운영자 칸은 남김"

# 같은 판을 다시 활성화(켤 때 --runtime-only와 같음). 방금 넣은 운영자 줄도 남고, 업무망만 바뀐다.
printf 'EXTRA_OPERATOR=kept\n' >>"$envf"
sed -i 's/^LAN_CIDRS=.*/LAN_CIDRS=10.2.0.0\/16/' "$ROOT/etc/dental/install.env"
out="$(run_activate "$NEW" 2>&1)" || fail "같은 판 다시 활성화 실패"
if printf '%s' "$out" | grep -qF "$secret"; then
  fail "다시 활성화 출력에 운영자 설정 값이 찍힘"
fi
grep -qx 'LAN_CIDRS=10.2.0.0/16' "$envf" || fail "다시 활성화에서 업무망이 안 바뀜"
grep -qx 'DENTWEB_LEAVE_SYNC=on' "$envf" || fail "다시 활성화에서 DENTWEB_LEAVE_SYNC 가 사라짐"
grep -qx "CLINIC_OPERATOR=$secret" "$envf" || fail "다시 활성화에서 운영자 칸이 사라짐"
grep -qx 'EXTRA_OPERATOR=kept' "$envf" || fail "다시 활성화에서 덧붙인 운영자 칸이 사라짐"
[ "$(grep -c '^DENTWEB_LEAVE_SYNC=' "$envf")" = 1 ] || fail "DENTWEB_LEAVE_SYNC 가 겹침"
ok "같은 판을 다시 활성화해도 운영자 칸은 남고, 릴리스 칸만 갱신"

# 운영자 칸이 없으면 다시 써도 파일이 같다(보고서 표시를 지운 뒤 활성화와 같음).
PLAIN="$W/rel/plain"
mkdir -p "$PLAIN" "$W/plainroot/etc/dental" "$W/plainroot/opt"
printf '1.0.0\n' >"$PLAIN/VERSION"
printf 'SERVER_IP=10.1.0.5\nSERVER_NAME=dental.test\nLAN_CIDRS=10.1.0.0/16\n' >"$W/plainroot/etc/dental/install.env"
(
  cd "$OPS"
  INSTALL_ROOT="$W/plainroot" DENTAL_ETC="$W/plainroot/etc/dental" DENTAL_OPT="$W/plainroot/opt/dental" \
    DENTAL_RELEASES="$W/plainroot/opt/dental-releases" \
    bash -c '
      set -euo pipefail
      # shellcheck disable=SC1091
      . lib/keys.sh
      # shellcheck disable=SC1091
      . lib/common.sh
      # shellcheck disable=SC1091
      . lib/install.sh
      inst_answers_load
      inst_activate_release "$1"
    ' _ "$PLAIN"
)
plain_once="$(cat "$W/plainroot/opt/dental/.env")"
(
  cd "$OPS"
  INSTALL_ROOT="$W/plainroot" DENTAL_ETC="$W/plainroot/etc/dental" DENTAL_OPT="$W/plainroot/opt/dental" \
    DENTAL_RELEASES="$W/plainroot/opt/dental-releases" \
    bash -c '
      set -euo pipefail
      # shellcheck disable=SC1091
      . lib/keys.sh
      # shellcheck disable=SC1091
      . lib/common.sh
      # shellcheck disable=SC1091
      . lib/install.sh
      inst_answers_load
      inst_activate_release "$1"
    ' _ "$PLAIN"
)
[ "$(cat "$W/plainroot/opt/dental/.env")" = "$plain_once" ] || fail "운영자 칸이 없는데 .env가 달라짐"
ok "운영자 칸이 없으면 .env는 다시 써도 같다"

# 새 판 스크립트로 갈아타는 조건. 이미 새 판이거나 같은 파일이면 갈아타지 않는다.
(
  cd "$OPS"
  # shellcheck disable=SC1091
  . lib/release.sh
  printf 'x\n' >"$W/next-update.sh"
  update_should_hand_off "$W/next-update.sh" "$W/self.sh" || fail "다른 스크립트인데 갈아타지 않음"
  if DENTAL_UPDATE_SELF=1 update_should_hand_off "$W/next-update.sh" "$W/self.sh"; then
    fail "이미 새 판인데 또 갈아탐"
  fi
  if update_should_hand_off "$W/next-update.sh" "$W/next-update.sh"; then
    fail "같은 파일인데 갈아탐"
  fi
  if update_should_hand_off "$W/missing-update.sh" "$W/self.sh"; then
    fail "없는 스크립트로 갈아탐"
  fi
)
# 갈아타기 호출이 .env를 쓰는 활성화보다 앞이다
awk '
  /update_should_hand_off/ && !seen { seen = NR }
  /inst_activate_release/ && !act { act = NR }
  END { if (!(seen && act && seen < act)) exit 1 }
' "$OPS/update.sh" || fail "update.sh 가 .env를 쓰기 전에 새 스크립트로 갈아타지 않음"
ok "업데이트는 .env를 쓰기 전에 새 판 스크립트로 갈아타고, 이미 새 판이면 한 번만"

printf 'env-preserve: 통과\n'
