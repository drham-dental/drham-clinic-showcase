#!/usr/bin/env bash
# dental-prune-releases: 가짜 폴더로 정리 규칙을 확인한다.
# 지금 판 + 이전 판 + 가장 최근 되돌리기 폴더만 남긴다.
# 메신저 이전 판은 이전 포털 판의 messenger.pin 이다.
# DentWeb·/etc/dental·SQLite 는 그대로다.
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }

pin() {
  local dir="$1" ver="$2"
  mkdir -p "$dir/ops/release" "$dir/messenger"
  printf '%s\n' "# 2026-11-15 고정: 메신저 v0.2.15. 주석이지 이전 판이 아니다." "MESSENGER_VERSION=$ver" >"$dir/ops/release/messenger.pin"
  printf '%s' "$ver" >"$dir/messenger/VERSION"
}

echo "오래된 판 정리 시험"

REL="$W/opt/dental-releases"
RB="$W/var/backups/dental"
mkdir -p "$REL" "$RB" \
  "$W/var/backups/dentweb/patch-2026" \
  "$W/var/lib/dentweb" \
  "$W/etc/dentweb" \
  "$W/etc/dental" \
  "$W/var/lib/dental"

pin "$REL/0.1.0-r55" 0.2.15
pin "$REL/0.1.0-r56" 0.2.21
pin "$REL/0.1.0-r57" 0.2.22
# 이전 판은 pin 만 보고, 주석의 0.2.15 를 이전 판으로 읽지 않는지 지금 판 주석에 남겨 둔다.
printf '%s\n' "# v0.2.15 와 같은 칸" >>"$REL/0.1.0-r57/ops/release/messenger.pin"
ln -s "$REL/0.1.0-r57" "$W/opt/dental"

mkdir -p "$RB/0.1.0-r56-20261116T090617" "$RB/pr49-r57-20261116T131400"
echo old >"$RB/0.1.0-r56-20261116T090617/marker"
echo new >"$RB/pr49-r57-20261116T131400/marker"
touch -d '2026-11-16 09:06:17' "$RB/0.1.0-r56-20261116T090617"
touch -d '2026-11-16 13:14:00' "$RB/pr49-r57-20261116T131400"
# DB 백업 파일과 SQLite 는 폴더가 아니어도 남는다.
echo age >"$RB/daily.age"
echo stray >"$RB/stray.sqlite"

echo patch >"$W/var/backups/dentweb/patch-2026/clinic.sqlite"
echo lib >"$W/var/lib/dentweb/dentweb.sqlite"
echo cfg >"$W/etc/dentweb/dentweb.env"
echo secret >"$W/etc/dental/secrets.env"
echo portal >"$W/var/lib/dental/data"

DOCKER_LOG="$W/docker.log"
cat >"$W/docker" <<EOF
#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = images ]; then
  printf '%s\n' \\
    'dental-messenger-app:0.2.15' \\
    'dental-messenger-app:0.2.21' \\
    'dental-messenger-app:0.2.22' \\
    'dental-messenger-app:0.2.23' \\
    'dental-app:0.1.0-r55' \\
    'dental-app:0.1.0-r56' \\
    'dental-app:0.1.0-r57' \\
    'postgres:18'
  exit 0
fi
if [ "\${1:-}" = ps ]; then
  # 지금 돌고 있는 컨테이너: 메신저는 pin(0.2.22)과 다른 0.2.23 을 수동으로 올려 둔 상태
  printf '%s\n' 'dental-messenger-app:0.2.23' 'dental-app:0.1.0-r57' 'postgres:18'
  exit 0
fi
if [ "\${1:-}" = rmi ]; then
  printf 'rmi %s\n' "\$2" >>'$DOCKER_LOG'
  exit 0
fi
exit 1
EOF
chmod +x "$W/docker"

export DENTAL_OPT="$W/opt/dental" DENTAL_RELEASES="$REL" ROLLBACK_DIR="$RB" DOCKER="$W/docker"

out="$("$OPS/dental-prune-releases.sh" --dry-run)"
printf '%s\n' "$out" | grep -F "남김  지금 판  $REL/0.1.0-r57" >/dev/null || fail "지금 판을 남기지 않음: $out"
printf '%s\n' "$out" | grep -F "남김  이전 판  $REL/0.1.0-r56" >/dev/null || fail "이전 판을 남기지 않음: $out"
printf '%s\n' "$out" | grep -F "지움  판  $REL/0.1.0-r55" >/dev/null || fail "옛 판을 지우지 않음: $out"
printf '%s\n' "$out" | grep -F "남김  되돌리기  $RB/pr49-r57-20261116T131400" >/dev/null || fail "이번 배포 되돌리기를 남기지 않음: $out"
printf '%s\n' "$out" | grep -F "지움  되돌리기  $RB/0.1.0-r56-20261116T090617" >/dev/null || fail "옛 되돌리기를 지우지 않음: $out"
printf '%s\n' "$out" | grep -F "메신저  이전  0.2.21" >/dev/null || fail "이전 메신저가 0.2.21 이 아님: $out"
printf '%s\n' "$out" | grep -F "메신저  지금  0.2.22" >/dev/null || fail "지금 메신저가 0.2.22 이 아님: $out"
printf '%s\n' "$out" | grep -F "지움  이미지  dental-messenger-app:0.2.15" >/dev/null || fail "0.2.15 이미지를 지우지 않음: $out"
printf '%s\n' "$out" | grep -F "남김  메신저 이미지  dental-messenger-app:0.2.21" >/dev/null || fail "0.2.21 이미지를 남기지 않음: $out"
printf '%s\n' "$out" | grep -F "남김  메신저 이미지  dental-messenger-app:0.2.22" >/dev/null || fail "0.2.22 이미지를 남기지 않음: $out"
printf '%s\n' "$out" | grep -F "남김  메신저 이미지(실행 중)  dental-messenger-app:0.2.23" >/dev/null || fail "실행 중 0.2.23 을 남기지 않음: $out"
if printf '%s\n' "$out" | grep -F "지움  이미지  dental-messenger-app:0.2.23" >/dev/null; then fail "dry-run 목록에 실행 중 이미지가 있음: $out"; fi
if printf '%s\n' "$out" | grep -E 'dentweb|/etc/dental|sqlite' >/dev/null; then
  fail "금지 경로를 정리 목록에 넣음: $out"
fi
[ -d "$REL/0.1.0-r55" ] || fail "연습 실행이 옛 판을 지움"
[ -d "$W/var/backups/dentweb/patch-2026" ] || fail "연습 실행이 DentWeb 백업을 지움"
ok "연습 실행: 이번 되돌리기(pr49-r57)와 이전 메신저 0.2.21 을 남기고, DentWeb 은 목록에 없음"

"$OPS/dental-prune-releases.sh" >/dev/null
if [ ! -d "$REL/0.1.0-r57" ] || [ ! -d "$REL/0.1.0-r56" ]; then fail "지금·이전 판이 사라짐"; fi
[ ! -d "$REL/0.1.0-r55" ] || fail "옛 판이 남음"
[ -f "$RB/pr49-r57-20261116T131400/marker" ] || fail "이번 배포 되돌리기 폴더가 사라짐"
[ ! -d "$RB/0.1.0-r56-20261116T090617" ] || fail "이전 판 이름 되돌리기 폴더가 남음"
if [ ! -f "$RB/daily.age" ] || [ ! -f "$RB/stray.sqlite" ]; then fail "DB 백업 또는 SQLite 파일을 지움"; fi
[ -f "$W/var/backups/dentweb/patch-2026/clinic.sqlite" ] || fail "DentWeb 패치 백업을 지움"
[ -f "$W/var/lib/dentweb/dentweb.sqlite" ] || fail "/var/lib/dentweb 을 지움"
[ -f "$W/etc/dentweb/dentweb.env" ] || fail "/etc/dentweb 을 지움"
[ -f "$W/etc/dental/secrets.env" ] || fail "/etc/dental 을 지움"
[ -f "$W/var/lib/dental/data" ] || fail "포털 자료를 지움"
sqlite_list="$(find "$W" -name '*.sqlite' -o -name '*.sqlite3' | sort)"
printf '%s\n' "$sqlite_list" | grep -F "$W/var/backups/dentweb/patch-2026/clinic.sqlite" >/dev/null || fail "DentWeb SQLite 가 옮겨짐"
printf '%s\n' "$sqlite_list" | grep -F "$W/var/lib/dentweb/dentweb.sqlite" >/dev/null || fail "lib SQLite 가 옮겨짐"
printf '%s\n' "$sqlite_list" | grep -F "$RB/stray.sqlite" >/dev/null || fail "되돌리기 옆 SQLite 가 옮겨짐"
grep -F 'rmi dental-messenger-app:0.2.15' "$DOCKER_LOG" >/dev/null || fail "0.2.15 이미지를 지우지 않음"
grep -F 'rmi dental-app:0.1.0-r55' "$DOCKER_LOG" >/dev/null || fail "옛 앱 이미지를 지우지 않음"
if grep -E 'rmi dental-messenger-app:0\.2\.2[123]|rmi dental-app:0\.1\.0-r5[67]|rmi postgres' "$DOCKER_LOG" >/dev/null; then
  fail "남겨야 할 이미지를 지움: $(cat "$DOCKER_LOG")"
fi
ok "실행: 옛 판·옛 되돌리기·0.2.15 만 지우고 DentWeb·SQLite·/etc/dental 은 그대로"

# 이전 판에 pin 이 없고 messenger/VERSION 만 있는 서버(이미 깔린 r56)도 0.2.21 을 읽는다.
rm -rf "$W"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
REL="$W/opt/dental-releases"
RB="$W/var/backups/dental"
mkdir -p "$REL/0.1.0-r56/messenger" "$REL/0.1.0-r57/ops/release" "$RB/only"
printf '0.2.21' >"$REL/0.1.0-r56/messenger/VERSION"
printf '%s\n' "# v0.2.15" "MESSENGER_VERSION=0.2.22" >"$REL/0.1.0-r57/ops/release/messenger.pin"
ln -s "$REL/0.1.0-r57" "$W/opt/dental"
echo x >"$RB/only/marker"
DOCKER_LOG="$W/docker.log"
cat >"$W/docker" <<EOF
#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = images ]; then
  printf '%s\n' 'dental-messenger-app:0.2.15' 'dental-messenger-app:0.2.21' 'dental-messenger-app:0.2.22'
  exit 0
fi
if [ "\${1:-}" = ps ]; then
  exit 0
fi
if [ "\${1:-}" = rmi ]; then
  printf 'rmi %s\n' "\$2" >>'$DOCKER_LOG'
  exit 0
fi
exit 1
EOF
chmod +x "$W/docker"
export DENTAL_OPT="$W/opt/dental" DENTAL_RELEASES="$REL" ROLLBACK_DIR="$RB" DOCKER="$W/docker"
out="$("$OPS/dental-prune-releases.sh")"
printf '%s\n' "$out" | grep -F "메신저  이전  0.2.21" >/dev/null || fail "VERSION 만 있는 이전 판을 0.2.21 로 읽지 않음: $out"
grep -F 'rmi dental-messenger-app:0.2.15' "$DOCKER_LOG" >/dev/null || fail "VERSION 경로에서 0.2.15 를 지우지 않음"
if grep -F 'rmi dental-messenger-app:0.2.21' "$DOCKER_LOG" >/dev/null; then
  fail "VERSION 의 0.2.21 을 지움"
fi
[ -d "$RB/only" ] || fail "되돌리기 폴더가 하나뿐인데 지움"
ok "이전 판 messenger/VERSION 0.2.21 을 이전 메신저로 남김"

# docker ps 를 못 읽으면 이미지는 하나도 지우지 않는다(실행 중인 것을 모르면 안전 쪽)
cat >"$W/docker" <<EOF
#!/usr/bin/env bash
if [ "\${1:-}" = images ]; then printf '%s\n' 'dental-messenger-app:0.2.15'; exit 0; fi
if [ "\${1:-}" = rmi ]; then printf 'rmi %s\n' "\$2" >>'$DOCKER_LOG'; exit 0; fi
exit 1
EOF
: >"$DOCKER_LOG"
out="$("$OPS/dental-prune-releases.sh")"
printf '%s\n' "$out" | grep -F "실행 중 컨테이너 목록을 읽지 못했습니다" >/dev/null || fail "ps 실패 안내 없음: $out"
[ ! -s "$DOCKER_LOG" ] || fail "실행 중 목록을 모르는데 이미지를 지움: $(cat "$DOCKER_LOG")"
ok "실행 중 이미지는 pin 과 달라도 남기고, 실행 목록을 못 읽으면 이미지를 지우지 않음"

echo "결과: ${passed}개 통과"
