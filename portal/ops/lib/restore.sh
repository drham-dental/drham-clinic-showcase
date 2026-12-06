# shellcheck shell=bash
# 백업 파일 풀기·확인 공통 (restore-test.sh·restore.sh, ToDo 8.4·8.5). lib/common.sh·db.sh·nas.sh 다음에 불러 쓴다.
#
#   restore_verify_sum <파일>           옆의 .sha256과 대조(없으면 2, 다르면 1)
#   restore_unpack <파일> <열쇠> <폴더>   age 복호화 → 풀기 → 내용 확인(열쇠가 틀리면 1)
#   restore_compare <확인표> <DB>        복원한 DB의 확인표와 백업 때 확인표 비교. 다른 줄을 출력하고 1

restore_verify_sum() {
  local file="$1" side="$1.sha256" want
  [ -f "$side" ] || return 2
  want="$(cut -d' ' -f1 <"$side")"
  [ "$(sha256_of "$file")" = "$want" ]
}

restore_unpack() {
  local file="$1" key="$2" dest="$3" err
  mkdir -p "$dest"
  chmod 700 "$dest"
  if ! err="$(age -d -i "$key" "$file" 2>&1 >"$dest/backup.tar")"; then
    shred -u "$dest/backup.tar" 2>/dev/null || true
    printf '%s' "$err" >&2
    return 1
  fi
  tar -x -C "$dest" --no-same-owner -f "$dest/backup.tar"
  shred -u "$dest/backup.tar"
  [ -f "$dest/manifest.txt" ] && [ -f "$dest/checks.tsv" ] && [ -f "$dest/db.dump" ] && grep -qx 'format=1' "$dest/manifest.txt"
}

restore_manifest() {
  grep -m1 "^$2=" "$1/manifest.txt" | cut -d= -f2-
}

restore_compare() {
  local want="$1" dbname="$2"
  diff <(sort "$want") <(db_checks "$DB_SUPERUSER" "$dbname" | sort) |
    sed -n 's/^< \(.*\)\t\(.*\)$/\1: 백업 \2/p; s/^> \(.*\)\t\(.*\)$/\1: 복원 \2/p'
  [ "${PIPESTATUS[0]}" -eq 0 ]
}

# 종이 열쇠 손 입력 정리: 띄어쓰기·하이픈 없이 대문자. AGE-SECRET-KEY-1로 시작해야 함
restore_normalize_age_key() {
  local raw
  raw="$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]' | tr -d ' \t\r\n')"
  case "$raw" in
    AGE-SECRET-KEY-1*) printf '%s' "$raw" ;;
    AGESECRETKEY1*) printf 'AGE-SECRET-KEY-1%s' "${raw#AGESECRETKEY1}" ;;
    *) return 1 ;;
  esac
}
