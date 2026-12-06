#!/usr/bin/env bash
# 직원 명부 파일 폴더(docs/staff-roster.md). root. 진짜 권한으로 확인한다(setpriv):
#   앱(uid 1500)은 임시 파일 → rename 으로 쓰고, 읽는 그룹(기공장부의 dentweb)은 읽기만, 그 밖은 못 읽는다.
#   그룹: STAFF_ROSTER_GID(숫자·이름·none, 남김) → 남긴 값 → 호스트 dentweb 그룹 → 없으면 경고(앱만).
#   sudo ops/test/staff-roster-dir.test.sh
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$(mktemp -d)"
# 박스 러너 여러 대가 같은 /etc/group 을 쓴다 → 실행 번호·무작위 수로 겹치지 않게(끝나면 지움)
G="dwroster${GITHUB_RUN_ID:-$$}${RANDOM}"
cleanup() {
  if getent group "$G" >/dev/null 2>&1; then groupdel "$G" >/dev/null 2>&1 || true; fi
  rm -rf "$W"
}
trap cleanup EXIT

fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }
ok() { printf '  통과  %s\n' "$1"; }
[ "$(id -u)" -eq 0 ] || fail "root로 실행해야 합니다(sudo)"
command -v setpriv >/dev/null || fail "setpriv(util-linux)가 필요합니다"

echo "직원 명부 파일 폴더"

export INSTALL_ROOT="$W/root"
export DENTAL_ETC="$INSTALL_ROOT/etc/dental"
export DENTAL_VAR="$INSTALL_ROOT/var/lib/dental"
mkdir -p "$DENTAL_ETC" "$DENTAL_VAR"
chmod 700 "$DENTAL_ETC"
# mktemp 폴더는 700이라 다른 계정이 못 들어간다. /var/lib/dental 처럼 상위만 통과되게 연다(설치도 755).
chmod 755 "$W" "$INSTALL_ROOT" "$INSTALL_ROOT/var" "$INSTALL_ROOT/var/lib" "$DENTAL_VAR"
D="$DENTAL_VAR/staff-roster"
F="$D/staff-roster.json"
CONF="$DENTAL_ETC/staff-roster.env"

# 이 시험에서는 호스트 그룹 이름을 바꿔 쓴다(진짜 dentweb 그룹을 건드리지 않게). 처음에는 없다.
export STAFF_ROSTER_DEFAULT_GROUP="$G"
# shellcheck disable=SC2016 # 아래 bash -c 안의 $1 은 그 셸이 푼다
ensure() { bash -c 'set -euo pipefail; . "$1/lib/keys.sh"; . "$1/lib/common.sh"; . "$1/lib/install.sh"; inst_ensure_staff_roster_dir' _ "$OPS"; }
st() { stat -c '%a %u:%g' "$1"; }

# 앱(uid·gid 1500, 보조 그룹 없음 = 컨테이너와 같음)이 쓰는 방식 그대로: 같은 폴더 임시 파일 0640 → rename
app_write() {
  # shellcheck disable=SC2016 # 아래 bash -c 안의 $1·$2·$$ 는 그 셸이 푼다
  setpriv --reuid=1500 --regid=1500 --clear-groups bash -c '
    set -euo pipefail
    umask 027
    tmp="$1/.staff-roster.json.$$.tmp"
    printf "%s\n" "$2" >"$tmp"
    chmod 640 "$tmp"
    mv -f "$tmp" "$1/staff-roster.json"' _ "$D" "$1"
}
# 읽는 쪽: 기공장부 계정(가짜 uid 4320)이 그룹에 든 모양
as_reader() { setpriv --reuid=4320 --regid="$1" --clear-groups "${@:2}"; }
# 그 밖 계정(가짜 uid·gid 4399)
as_other() { setpriv --reuid=4399 --regid=4399 --clear-groups "$@"; }

# 1. 호스트 그룹이 없으면: 경고하고 앱만(0700). 기동을 멈추지 않는다.
out="$(ensure 2>&1)" || fail "그룹 없을 때 멈춤: $out"
grep -qF "호스트 그룹 $G 이 없어" <<<"$out" || fail "그룹 없음 경고 없음: $out"
[ "$(st "$D")" = "700 1500:1500" ] || fail "그룹 없을 때 폴더 $(st "$D")"
[ ! -e "$CONF" ] || fail "준 값이 없는데 설정 파일을 남김"
app_write '{"version":1,"generated_at":"2026-11-19T09:30:00.000+09:00","rows":[]}' || fail "앱이 쓰지 못함(그룹 없음)"
as_other cat "$F" >/dev/null 2>&1 && fail "그룹 없을 때 다른 계정이 읽음"
ok "호스트 그룹이 없으면 경고만 하고 앱만 쓰고 읽음(폴더 700 1500:1500), 기동은 그대로"

# 2. 호스트 그룹(기본 이름)이 생기면 그 gid: 폴더 2750 1500:<gid>, 이미 있던 파일도 0640 <gid>
groupadd --system "$G"
GID="$(getent group "$G" | cut -d: -f3)"
out="$(ensure 2>&1)" || fail "그룹 있을 때 멈춤: $out"
[ -z "$out" ] || fail "그룹이 있는데 경고: $out"
[ "$(st "$D")" = "2750 1500:$GID" ] || fail "폴더 $(st "$D") (기대 2750 1500:$GID)"
[ "$(st "$F")" = "640 1500:$GID" ] || fail "이미 있던 파일 $(st "$F")"
ok "호스트 그룹($G = dentweb 자리)이 있으면 폴더 2750 1500:$GID, 이미 있던 파일도 640 같은 그룹"

# 3. 앱이 새로 쓴 파일은 그룹을 물려받고(앱은 그 그룹에 없음), 읽는 쪽은 읽기만
body='{"version":1,"generated_at":"2026-11-19T10:00:00.000+09:00","rows":[{"id":"0190a000-0000-7000-8000-00000000000a","name":"가짜기공","status":"active","job_title":"치과기공사"}]}'
app_write "$body" || fail "앱이 쓰지 못함(그룹 있음)"
[ "$(st "$F")" = "640 1500:$GID" ] || fail "앱이 쓴 파일 $(st "$F")"
[ "$(as_reader "$GID" cat "$F")" = "$body" ] || fail "읽는 그룹이 읽지 못함"
as_reader "$GID" ls "$D" >/dev/null || fail "읽는 그룹이 폴더 목록을 못 봄"
as_reader "$GID" sh -c ": >>\"\$1\"" _ "$F" 2>/dev/null && fail "읽는 그룹이 파일에 씀"
as_reader "$GID" sh -c ": >\"\$1/x.json\"" _ "$D" 2>/dev/null && fail "읽는 그룹이 폴더에 새 파일을 만듦"
as_reader "$GID" rm -f "$F" 2>/dev/null && [ ! -e "$F" ] && fail "읽는 그룹이 파일을 지움"
as_reader "$GID" mv "$F" "$D/moved.json" 2>/dev/null && fail "읽는 그룹이 파일 이름을 바꿈"
as_reader "$GID" chmod 666 "$F" 2>/dev/null && fail "읽는 그룹이 권한을 바꿈"
[ "$(cat "$F")" = "$body" ] || fail "읽는 그룹 시도 뒤 내용이 바뀜"
as_other cat "$F" >/dev/null 2>&1 && fail "그룹 밖 계정이 읽음"
as_other ls "$D" >/dev/null 2>&1 && fail "그룹 밖 계정이 폴더 목록을 봄"
ok "앱이 쓴 파일은 640 1500:$GID(setgid), 읽는 그룹은 읽기·목록만(쓰기·만들기·지우기·이름 바꾸기·권한 바꾸기 안 됨), 그 밖 계정은 못 읽음"

# 4. 설치 때 준 값(STAFF_ROSTER_GID)이 이긴다. 숫자 gid 를 남겨 다음 기동(환경 없음)도 같게
STAFF_ROSTER_GID=4321 ensure >/dev/null 2>&1 || fail "STAFF_ROSTER_GID=4321"
[ "$(st "$D")" = "2750 1500:4321" ] || fail "준 gid 폴더 $(st "$D")"
[ "$(st "$F")" = "640 1500:4321" ] || fail "준 gid 파일 $(st "$F")"
[ "$(cat "$CONF")" = "STAFF_ROSTER_GID=4321" ] || fail "남긴 값 $(cat "$CONF")"
[ "$(stat -c '%a %u' "$CONF")" = "600 0" ] || fail "설정 파일 권한 $(stat -c '%a %u' "$CONF")"
ensure >/dev/null 2>&1 || fail "다시 기동"
[ "$(st "$D")" = "2750 1500:4321" ] || fail "다음 기동에서 남긴 값을 쓰지 않음 $(st "$D")"
[ "$(as_reader 4321 cat "$F")" = "$body" ] || fail "준 gid 로 못 읽음"
as_reader "$GID" cat "$F" >/dev/null 2>&1 && fail "예전 그룹이 아직 읽음"
STAFF_ROSTER_GID="$G" ensure >/dev/null 2>&1 || fail "그룹 이름으로"
[ "$(cat "$CONF")" = "STAFF_ROSTER_GID=$GID" ] || fail "그룹 이름을 숫자로 남기지 않음: $(cat "$CONF")"
[ "$(st "$D")" = "2750 1500:$GID" ] || fail "그룹 이름 폴더 $(st "$D")"
ok "STAFF_ROSTER_GID(숫자·그룹 이름)가 이기고 /etc/dental/staff-roster.env(root 600)에 숫자로 남아 다음 기동도 같음, 그룹을 바꾸면 예전 그룹은 못 읽음"

# 5. 틀린 값(root 0·없는 이름·형식 오류)은 경고하고 무시(남긴 값 그대로), 기동은 멈추지 않음
for bad in 0 00 'no-such-group-x' 'Bad!' '-1'; do
  out="$(STAFF_ROSTER_GID="$bad" ensure 2>&1)" || fail "틀린 값($bad)에서 멈춤"
  grep -qF 'STAFF_ROSTER_GID 값이' <<<"$out" || fail "틀린 값($bad) 경고 없음: $out"
  [ "$(st "$D")" = "2750 1500:$GID" ] || fail "틀린 값($bad) 뒤 폴더 $(st "$D")"
  [ "$(cat "$CONF")" = "STAFF_ROSTER_GID=$GID" ] || fail "틀린 값($bad)을 남김"
done
ok "틀린 값(0·없는 그룹·형식 오류)은 경고만 하고 남긴 값 그대로, root 그룹(0)은 받지 않음"

# 6. none 이면 끈다(남김): 폴더 700, 이미 있던 파일도 그룹을 빼고 600 → 기공장부도 못 읽음
out="$(STAFF_ROSTER_GID=none ensure 2>&1)" || fail "none"
grep -qF 'STAFF_ROSTER_GID=none' <<<"$out" || fail "none 경고 없음: $out"
[ "$(st "$D")" = "700 1500:1500" ] || fail "none 폴더 $(st "$D")"
[ "$(st "$F")" = "600 1500:1500" ] || fail "none 파일 $(st "$F")"
[ "$(cat "$CONF")" = "STAFF_ROSTER_GID=none" ] || fail "none 을 남기지 않음"
as_reader "$GID" cat "$F" >/dev/null 2>&1 && fail "none 인데 그룹이 읽음"
ensure >/dev/null 2>&1 || fail "none 을 남긴 뒤 다시 기동"
[ "$(st "$D")" = "700 1500:1500" ] || fail "none 을 남겼는데 다음 기동에서 그룹을 다시 붙임"
app_write "$body" || fail "none 일 때 앱이 쓰지 못함"
ok "STAFF_ROSTER_GID=none: 폴더 700·파일 600(앱만), 남겨서 다음 기동도 같음, 앱은 계속 씀"

# 7. 파일 자리가 링크면 따라가지 않는다(root 가 다른 파일 권한을 바꾸지 않게)
rm -f "$CONF"
echo secret >"$W/target" && chmod 600 "$W/target"
rm -f "$F" && ln -s "$W/target" "$F"
ensure >/dev/null 2>&1 || fail "링크"
[ "$(stat -c '%a %u:%g' "$W/target")" = "600 0:0" ] || fail "링크를 따라가 다른 파일 권한을 바꿈"
rm -f "$F"
ok "파일 자리가 심볼릭 링크면 따라가지 않음"

# 8. 설치·기동이 이 폴더를 만들고, compose 가 앱에 같은 경로로 연결한다(읽기 전용 아님 — 앱이 쓴다)
grep -q 'inst_ensure_staff_roster_dir' "$OPS/install.sh" || fail "--runtime-only 가 폴더를 만들지 않음"
grep -A40 '^inst_make_dirs()' "$OPS/lib/install.sh" | grep -q 'inst_ensure_staff_roster_dir' || fail "설치(inst_make_dirs)가 폴더를 만들지 않음"
grep -qE '^      - /var/lib/dental/staff-roster:/var/lib/dental/staff-roster$' "$OPS/compose.yml" || fail "compose 마운트 없음"
grep -qE '^      STAFF_ROSTER_DIR: /var/lib/dental/staff-roster$' "$OPS/compose.yml" || fail "compose STAFF_ROSTER_DIR 없음"
ok "install.sh(설치·--runtime-only)가 폴더를 만들고, compose 가 앱에 /var/lib/dental/staff-roster 를 연결"

echo "모두 통과"
