#!/usr/bin/env bash
# 오래된 포털 판·되돌리기 폴더·메신저 이미지를 정리한다.
#
# 남기는 것
#   - 지금 판(/opt/dental 이 가리키는 폴더)
#   - 바로 이전 판(릴리스 번호가 지금보다 작은 것 중 가장 큰 것)
#   - 되돌리기 폴더 중 가장 최근 하나(이름과 상관없이, 이번 배포가 만든 폴더)
# 메신저 이미지는 지금 판과 이전 판의 messenger.pin(없으면 messenger/VERSION)에 적힌 판만 남긴다.
# 지금 돌고 있는 컨테이너의 이미지는 pin 과 달라도 지우지 않는다(리뷰 수정 1차 PR-6 — 수동으로 올린 판을 지워 되돌릴 수 없게 되는 것을 막음).
# 주석에 적힌 옛 판 번호는 쓰지 않는다.
#
# 건드리지 않는 것
#   - NAS DB 백업
#   - /var/backups/dentweb  /var/lib/dentweb  /etc/dentweb  /etc/dental
#   - SQLite 파일(옮기지도 지우지도 않음)
#
#   sudo ops/dental-prune-releases.sh --dry-run
#   sudo ops/dental-prune-releases.sh
#
# 환경(시험): DENTAL_OPT DENTAL_RELEASES ROLLBACK_DIR DOCKER
set -euo pipefail

DENTAL_OPT="${DENTAL_OPT:-/opt/dental}"
DENTAL_RELEASES="${DENTAL_RELEASES:-/opt/dental-releases}"
ROLLBACK_DIR="${ROLLBACK_DIR:-/var/backups/dental}"
DOCKER="${DOCKER:-docker}"

dry=0
if [ "${1:-}" = --dry-run ]; then
  dry=1
elif [ -n "${1:-}" ]; then
  echo "사용법: sudo ops/dental-prune-releases.sh [--dry-run]" >&2
  exit 2
fi

say() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }

# 금지 경로면 0. 심볼릭 링크가 그 안을 가리켜도 같다.
forbidden() {
  local p="$1" b
  case "$p" in
    /var/backups/dentweb | /var/backups/dentweb/*) return 0 ;;
    /var/lib/dentweb | /var/lib/dentweb/*) return 0 ;;
    /etc/dentweb | /etc/dentweb/*) return 0 ;;
    /etc/dental | /etc/dental/*) return 0 ;;
  esac
  b="$(basename "$p")"
  case "$b" in
    *.sqlite | *.sqlite3 | *.sqlite-journal | *.db) return 0 ;;
  esac
  return 1
}

# parent 바로 아래의 실제 폴더면 0. 부모 자체·밖으로 나가는 링크는 1.
inside() {
  local child="$1" parent="$2"
  [ -d "$child" ] || return 1
  case "$child" in
    "$parent"/*) ;;
    *) return 1 ;;
  esac
  forbidden "$child" && return 1
  return 0
}

# 0.1.0-r57 → 57. 번호가 없으면 0.
release_rank() {
  local n
  n="$(printf '%s' "$1" | sed -n 's/.*-r\([0-9][0-9]*\)$/\1/p')"
  printf '%s' "${n:-0}"
}

# 지금 판·이전 판의 메신저 판. 주석이 아니라 MESSENGER_VERSION= 한 줄만 읽는다.
messenger_version_of() {
  local dir="$1" pin line
  pin="$dir/ops/release/messenger.pin"
  if [ -f "$pin" ]; then
    line="$(sed -n 's/^MESSENGER_VERSION=//p' "$pin" | head -n1 | tr -d '[:space:]')"
    if [ -n "$line" ]; then
      printf '%s' "$line"
      return 0
    fi
  fi
  if [ -f "$dir/messenger/VERSION" ]; then
    tr -d '[:space:]' <"$dir/messenger/VERSION"
    return 0
  fi
  return 1
}

remove_dir() {
  local path="$1" label="$2"
  if forbidden "$path"; then
    say "건너뜀  $label  $path"
    return 0
  fi
  if [ "$dry" -eq 1 ]; then
    say "지움  $label  $path"
    return 0
  fi
  rm -rf -- "$path"
  say "지움  $label  $path"
}

remove_image() {
  local ref="$1"
  case "$ref" in
    *'<none>'* | *:none) return 0 ;;
  esac
  if [ "$dry" -eq 1 ]; then
    say "지움  이미지  $ref"
    return 0
  fi
  if "$DOCKER" rmi "$ref" >/dev/null; then
    say "지움  이미지  $ref"
  else
    say "건너뜀  이미지  $ref"
  fi
}

[ -d "$DENTAL_RELEASES" ] || die "판 폴더가 없습니다: $DENTAL_RELEASES"
[ -e "$DENTAL_OPT" ] || die "지금 판 연결이 없습니다: $DENTAL_OPT"
current="$(readlink -f "$DENTAL_OPT")"
inside "$current" "$DENTAL_RELEASES" || die "지금 판이 판 폴더 안에 없습니다: $current"
current_rank="$(release_rank "$(basename "$current")")"

previous=""
previous_rank=-1
while IFS= read -r dir; do
  [ -n "$dir" ] || continue
  inside "$dir" "$DENTAL_RELEASES" || continue
  [ "$dir" = "$current" ] && continue
  rank="$(release_rank "$(basename "$dir")")"
  if [ "$rank" -gt 0 ] && [ "$rank" -lt "$current_rank" ] && [ "$rank" -gt "$previous_rank" ]; then
    previous="$dir"
    previous_rank="$rank"
  fi
done < <(find "$DENTAL_RELEASES" -mindepth 1 -maxdepth 1 -type d -print | sort)

say "남김  지금 판  $current"
if [ -n "$previous" ]; then
  say "남김  이전 판  $previous"
else
  say "남김  이전 판  없음"
fi

while IFS= read -r dir; do
  [ -n "$dir" ] || continue
  inside "$dir" "$DENTAL_RELEASES" || continue
  [ "$dir" = "$current" ] && continue
  [ -n "$previous" ] && [ "$dir" = "$previous" ] && continue
  remove_dir "$dir" "판"
done < <(find "$DENTAL_RELEASES" -mindepth 1 -maxdepth 1 -type d -print | sort)

# 되돌리기: 이름과 상관없이 수정 시각이 가장 최근인 폴더 하나만 남긴다.
if [ -d "$ROLLBACK_DIR" ] && ! forbidden "$(readlink -f "$ROLLBACK_DIR")"; then
  newest=""
  newest_time=-1
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    inside "$dir" "$ROLLBACK_DIR" || continue
    mtime="$(stat -c %Y "$dir")"
    if [ "$mtime" -gt "$newest_time" ]; then
      newest="$dir"
      newest_time="$mtime"
    fi
  done < <(find "$ROLLBACK_DIR" -mindepth 1 -maxdepth 1 -type d -print | sort)
  if [ -n "$newest" ]; then
    say "남김  되돌리기  $newest"
  fi
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    inside "$dir" "$ROLLBACK_DIR" || continue
    [ "$dir" = "$newest" ] && continue
    remove_dir "$dir" "되돌리기"
  done < <(find "$ROLLBACK_DIR" -mindepth 1 -maxdepth 1 -type d -print | sort)
fi

current_msg="$(messenger_version_of "$current" || true)"
previous_msg=""
if [ -n "$previous" ]; then
  previous_msg="$(messenger_version_of "$previous" || true)"
fi
say "메신저  지금  ${current_msg:-없음}"
say "메신저  이전  ${previous_msg:-없음}"

images="$(mktemp)"
running="$(mktemp)"
trap 'rm -f "$images" "$running"' EXIT
# 지금 돌고 있는 컨테이너의 이미지(이름:판). 목록을 못 읽으면 이미지는 하나도 지우지 않는다(안전 쪽)
if ! "$DOCKER" ps --format '{{.Image}}' >"$running" 2>/dev/null; then
  say "건너뜀  이미지  실행 중 컨테이너 목록을 읽지 못했습니다"
  exit 0
fi
is_running() { grep -qxF -- "$1" "$running"; }
if "$DOCKER" images --format '{{.Repository}}:{{.Tag}}' >"$images" 2>/dev/null; then
  while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    repo="${ref%%:*}"
    tag="${ref#*:}"
    case "$repo" in
      dental-messenger-app)
        if is_running "$ref"; then
          say "남김  메신저 이미지(실행 중)  $ref"
        elif [ -n "$current_msg" ] && [ "$tag" = "$current_msg" ]; then
          say "남김  메신저 이미지  $ref"
        elif [ -n "$previous_msg" ] && [ "$tag" = "$previous_msg" ]; then
          say "남김  메신저 이미지  $ref"
        else
          remove_image "$ref"
        fi
        ;;
      dental-app)
        if is_running "$ref"; then
          say "남김  앱 이미지(실행 중)  $ref"
        elif [ "$tag" = "$(basename "$current")" ] || { [ -n "$previous" ] && [ "$tag" = "$(basename "$previous")" ]; }; then
          say "남김  앱 이미지  $ref"
        else
          remove_image "$ref"
        fi
        ;;
    esac
  done <"$images"
else
  say "건너뜀  이미지  docker 목록을 읽지 못했습니다"
fi
