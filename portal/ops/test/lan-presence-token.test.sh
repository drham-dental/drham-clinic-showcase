#!/usr/bin/env bash
# dental-presence 는 /etc/dental(700·710)을 통과하지 못한다.
# 토큰을 /var/lib/dental/lan-presence/ 로 옮긴 뒤 그 계정으로 실제로 읽는지 확인한다.
#   sudo ops/test/lan-presence-token.test.sh
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$(mktemp -d)"
# 박스 러너 여러 대가 같은 /etc/passwd를 쓴다 → 실행 번호(CI가 넘김)·무작위 수로 겹치지 않게(32자 이하, 끝나면 지움)
U="dpres${GITHUB_RUN_ID:-$$}${RANDOM}"
cleanup() {
  if id "$U" >/dev/null 2>&1; then userdel "$U" >/dev/null 2>&1 || true; fi
  if getent group "$U" >/dev/null 2>&1; then groupdel "$U" >/dev/null 2>&1 || true; fi
  rm -rf "$W"
}
trap cleanup EXIT

fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }
ok() { printf '  통과  %s\n' "$1"; }
[ "$(id -u)" -eq 0 ] || fail "root로 실행해야 합니다(sudo)"

echo "자동 출석 토큰 읽기"

if grep -nE 'dentweb/secrets' "$OPS/lib/install.sh" "$OPS/update.sh" "$OPS/lan-presence.py" "$OPS/install.sh" | grep -v ':[[:space:]]*#'; then
  fail "/etc/dentweb/secrets.env 를 쓰는 줄이 있음"
fi
ok "코드는 /etc/dentweb/secrets.env 를 쓰지 않음"

groupadd --system "$U"
useradd --system --gid "$U" --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$U"

export INSTALL_ROOT="$W/root"
export DENTAL_ETC="$INSTALL_ROOT/etc/dental"
export DENTAL_VAR="$INSTALL_ROOT/var/lib/dental"
export LAN_CIDRS="192.0.2.0/24"
mkdir -p "$DENTAL_ETC" "$W/etc/dentweb"
# mktemp 폴더는 700이라 계정이 못 들어간다. /var·/var/lib 처럼 상위만 통과되게 연다.
chmod 755 "$W" "$INSTALL_ROOT"
mkdir -p "$INSTALL_ROOT/var/lib"
chmod 755 "$INSTALL_ROOT/var" "$INSTALL_ROOT/var/lib"
chmod 700 "$DENTAL_ETC"
printf 'old-token-value\n' >"$DENTAL_ETC/lan-presence.token"
chmod 600 "$DENTAL_ETC/lan-presence.token"
chown root:root "$DENTAL_ETC/lan-presence.token"
printf 'DO-NOT-TOUCH\n' >"$DENTAL_ETC/secrets.env"
printf 'DO-NOT-TOUCH\n' >"$W/etc/dentweb/secrets.env"
chmod 600 "$DENTAL_ETC/secrets.env" "$W/etc/dentweb/secrets.env"

if runuser -u "$U" -- cat "$DENTAL_ETC/lan-presence.token" >/dev/null 2>&1; then
  fail "700인 /etc/dental 안의 토큰을 $U 가 읽음"
fi
ok "/etc/dental(700) 안 토큰은 계정이 읽지 못함"

# shellcheck source-path=SCRIPTDIR source=../lib/keys.sh
. "$OPS/lib/keys.sh"
# shellcheck source-path=SCRIPTDIR source=../lib/common.sh
. "$OPS/lib/common.sh"
# shellcheck source-path=SCRIPTDIR source=../lib/install.sh
. "$OPS/lib/install.sh"
LAN_PRESENCE_USER=$U

inst_ensure_lan_presence
inst_lan_presence_verify

tok="$DENTAL_VAR/lan-presence/lan-presence.token"
envf="$DENTAL_VAR/lan-presence/lan-presence.env"
[ ! -e "$DENTAL_ETC/lan-presence.token" ] || fail "예전 토큰이 /etc/dental 에 남음"
[ "$(runuser -u "$U" -- cat "$tok")" = "old-token-value" ] || fail "옮긴 토큰 내용이 다름"
runuser -u "$U" -- cat "$envf" >/dev/null || fail "설정을 읽지 못함"
[ "$(stat -c '%a %U:%G' "$DENTAL_VAR/lan-presence")" = "750 $U:$U" ] || fail "폴더 권한 $(stat -c '%a %U:%G' "$DENTAL_VAR/lan-presence")"
[ "$(stat -c '%a %U:%G' "$tok")" = "600 $U:$U" ] || fail "토큰 권한 $(stat -c '%a %U:%G' "$tok")"
[ "$(stat -c '%a %U:%G' "$envf")" = "640 $U:$U" ] || fail "설정 권한 $(stat -c '%a %U:%G' "$envf")"
[ "$(stat -c '%a' "$DENTAL_VAR")" = "755" ] || fail "var/lib/dental 이 통과되지 않음"
ok "토큰을 옮긴 뒤 dental-presence 가 토큰·설정을 읽음(폴더 750, 토큰 600)"

sum1="$(sha256sum "$tok")"
inst_ensure_lan_presence
[ "$(sha256sum "$tok")" = "$sum1" ] || fail "다시 실행하면서 토큰이 바뀜"
[ "$(cat "$DENTAL_ETC/secrets.env")" = "DO-NOT-TOUCH" ] || fail "secrets.env 가 바뀜"
[ "$(cat "$W/etc/dentweb/secrets.env")" = "DO-NOT-TOUCH" ] || fail "/etc/dentweb/secrets.env 가 바뀜"
ok "다시 실행해도 토큰은 그대로, secrets.env 는 그대로"
