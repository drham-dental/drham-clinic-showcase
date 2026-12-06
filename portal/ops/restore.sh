#!/usr/bin/env bash
# 복원 도구 (ToDo 8.4, 시험 O11·O12·O13). 원장이 직접 쓴다 — 질문에 답하면서 진행.
#
#   sudo ops/restore.sh               대화형: 어떤 백업? → 열쇠(서버 파일 또는 종이 열쇠 입력) → 확인 → 복원
#   sudo ops/restore.sh --dry-run     실제 DB는 건드리지 않고 임시 DB에만 복원해 확인표 대조
#   sudo ops/restore.sh --list        NAS의 백업 목록만 보기
#   sudo ops/restore.sh --drop-old    복원 전 DB(dental_before_…)를 지우기(복원 결과를 확인한 뒤)
#
# 실제 복원 순서: 복호화 → 체크섬 → **현재 상태를 먼저 자동 백업** → 새 DB에 복원 → 확인표 대조(다르면 여기서 멈춤, 아무것도 안 바뀜)
#                → 앱 멈춤 → DB 이름 바꾸기(지금 DB는 dental_before_<시각>으로 남김) → 앱 켜기 → 결과 요약
# 새 서버에 복원할 때(--with-config 또는 질문에 '예'): 설정 묶음(비밀값·인증서 루트 열쇠)도 되살리고 DB 비밀번호를 맞춘다.
# 메신저 중계 개인키는 백업에 없다 → 오프라인 보관 장소의 종이 복구 코드로  sudo ops/relay-key.sh restore
#
# 자동화·시험용 옵션: --from latest|latest:<종류>|<파일 경로>  --key-file <열쇠 파일>  --yes(확인 질문 생략)  --no-pre-backup
# 환경: DENTAL_ETC, NAS_ENV, WORK_BASE, COMPOSE_FILE, DB_NAME, APP_STOP_CMD·APP_START_CMD(시험), 시험용 DB_TEST_HOST
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR source=lib/keys.sh
. "$HERE/lib/keys.sh"
# shellcheck source-path=SCRIPTDIR source=lib/common.sh
. "$HERE/lib/common.sh"
# shellcheck source-path=SCRIPTDIR source=lib/db.sh
. "$HERE/lib/db.sh"
# shellcheck source-path=SCRIPTDIR source=lib/nas.sh
. "$HERE/lib/nas.sh"
# shellcheck source-path=SCRIPTDIR source=lib/restore.sh
. "$HERE/lib/restore.sh"

APP_STOP_CMD="${APP_STOP_CMD:-docker compose -f $COMPOSE_FILE stop app}"
APP_START_CMD="${APP_START_CMD:-docker compose -f $COMPOSE_FILE up -d --wait app}"
export TZ=Asia/Seoul

from="" key_file="" yes=0 dry_run=0 pre_backup=1 with_config="" action=restore
while [ $# -gt 0 ]; do
  case "$1" in
    --from) from="${2:-}"; shift 2 ;;
    --key-file) key_file="${2:-}"; shift 2 ;;
    --yes) yes=1; shift ;;
    --dry-run) dry_run=1; shift ;;
    --no-pre-backup) pre_backup=0; shift ;;
    --with-config) with_config=1; shift ;;
    --list) action=list; shift ;;
    --drop-old) action=drop_old; shift ;;
    *)
      echo "사용법: sudo ops/restore.sh [--dry-run] [--list] [--drop-old] [--from latest|파일] [--key-file 파일] [--with-config] [--yes] [--no-pre-backup]" >&2
      exit 2
      ;;
  esac
done

ask() {
  local prompt="$1" answer
  printf '%s' "$prompt" >&2
  IFS= read -r answer || answer=""
  printf '%s' "$answer"
}
confirm_word() {
  local word="$1" prompt="$2"
  [ "$yes" -eq 1 ] && return 0
  [ "$(ask "$prompt")" = "$word" ]
}

cleanup() {
  clean_workdir
  nas_umount
}
trap cleanup EXIT

# ── 목록·정리 ─────────────────────────────────────────────
if [ "$action" = list ]; then
  nas_mount
  for d in daily monthly yearly; do
    echo "[$d]"
    nas_list "$d" | sed 's/^/  /'
  done
  exit 0
fi
if [ "$action" = drop_old ]; then
  mapfile -t old < <(printf '%s\n' "SELECT datname FROM pg_database WHERE datname LIKE :'p' ORDER BY 1;" | db_psql "$DB_SUPERUSER" postgres -v p="${DB_NAME}_before_%")
  [ "${#old[@]}" -gt 0 ] || { echo "지울 이전 DB가 없습니다."; exit 0; }
  printf '  %s\n' "${old[@]}"
  confirm_word "삭제" "위 이전 DB를 지웁니다. 복원 결과를 확인했으면 '삭제'를 입력하세요: " || { echo "취소했습니다."; exit 1; }
  for d in "${old[@]}"; do db_drop "$d"; done
  echo "이전 DB ${#old[@]}개를 지웠습니다."
  exit 0
fi

ops_lock
make_workdir

# ── 1. 어떤 백업으로? ──────────────────────────────────────
if [ -z "$from" ]; then
  echo "어떤 백업으로 복원할까요?"
  echo "  1) NAS의 가장 최근 백업"
  echo "  2) NAS 목록에서 고르기"
  echo "  3) USB 등에 있는 파일(경로 입력)"
  case "$(ask "번호를 입력하세요: ")" in
    1) from=latest ;;
    2) from=pick ;;
    3) from="$(ask "백업 파일 경로(…tar.age): ")" ;;
    *) die "1·2·3 중 하나를 입력해 주세요." ;;
  esac
fi
if [[ "$from" == latest:* ]]; then
  # 종류별 가장 최근(예: latest:pre_update — update.sh가 되돌릴 때 업데이트 직전 백업)
  nas_mount
  pick="$(nas_list daily | grep -- "-${from#latest:}\.tar\.age$" | tail -n 1 || true)"
  [ -n "$pick" ] || die "NAS에 '${from#latest:}' 백업이 없습니다."
  src="$NAS_DIR/daily/$pick"
elif [ "$from" = latest ] || [ "$from" = pick ]; then
  nas_mount
  mapfile -t choices < <(for d in daily monthly yearly; do nas_list "$d" | sed "s|^|$d/|"; done)
  [ "${#choices[@]}" -gt 0 ] || die "NAS에 백업 파일이 없습니다."
  if [ "$from" = latest ]; then
    pick="daily/$(nas_list daily | tail -n 1)"
    [ "$pick" != "daily/" ] || pick="${choices[-1]}"
  else
    for i in "${!choices[@]}"; do printf '  %3d) %s\n' "$((i + 1))" "${choices[$i]}"; done
    n="$(ask "번호를 입력하세요: ")"
    { [[ "$n" =~ ^[0-9]+$ ]] && [ "$n" -ge 1 ] && [ "$n" -le "${#choices[@]}" ]; } || die "목록에 있는 번호를 입력해 주세요."
    pick="${choices[$((n - 1))]}"
  fi
  src="$NAS_DIR/$pick"
else
  src="$from"
fi
[ -f "$src" ] || die "백업 파일이 없습니다: $src"
echo "선택한 백업: $src"

# ── 2. 체크섬 ───────────────────────────────────────────
set +e
restore_verify_sum "$src"
sum_ok=$?
set -e
case "$sum_ok" in
  0) echo "체크섬 확인: 이상 없음" ;;
  2) echo "체크섬 파일(.sha256)이 옆에 없어 확인을 건너뜁니다(USB로 옮긴 파일이면 함께 옮겨 주세요)." ;;
  *) die "백업 파일이 손상되었습니다(체크섬 불일치). 다른 백업을 골라 주세요." ;;
esac
cp "$src" "$WORK/backup.age"
nas_umount

# ── 3. 열쇠: 서버 파일 → 없거나 안 맞으면 종이 열쇠 입력 ─────────────
unpack_with() {
  restore_unpack "$WORK/backup.age" "$1" "$WORK/x" 2>/dev/null
}
# 종이 열쇠를 손으로 입력받아 메모리 디스크의 임시 열쇠 파일($WORK/paper.key)로
paper_key() {
  local typed norm
  typed="$(ask "오프라인 보관 장소의 종이 열쇠에 적힌 AGE-SECRET-KEY-1… 문자열을 입력하세요(띄어쓰기·대소문자 상관없음): ")"
  norm="$(restore_normalize_age_key "$typed")" || die "종이 열쇠 형식이 아닙니다(AGE-SECRET-KEY-1로 시작해야 함)."
  (umask 077 && printf '%s\n' "$norm" >"$WORK/paper.key")
}
if [ -n "$key_file" ]; then
  unpack_with "$key_file" || die "열쇠가 맞지 않습니다. 아무것도 바꾸지 않고 멈춥니다(종이 열쇠를 다시 확인해 주세요)."
elif [ -r "$BACKUP_AGE_KEY" ] && unpack_with "$BACKUP_AGE_KEY"; then
  echo "서버의 백업 열쇠로 풀었습니다."
else
  [ -r "$BACKUP_AGE_KEY" ] && echo "서버의 열쇠로는 풀리지 않습니다(다른 서버의 백업이거나 열쇠가 바뀜)."
  paper_key
  unpack_with "$WORK/paper.key" || die "열쇠가 맞지 않습니다. 아무것도 바꾸지 않고 멈춥니다(종이 열쇠를 다시 확인해 주세요)."
  echo "종이 열쇠로 풀었습니다."
fi
shred -u "$WORK/backup.age"
echo "백업 시각: $(restore_manifest "$WORK/x" created_at) · 종류 $(restore_manifest "$WORK/x" kind) · 앱 $(restore_manifest "$WORK/x" app_version) · DB 버전 $(restore_manifest "$WORK/x" db_version)"

# ── 4. 시험 복원(--dry-run) ─────────────────────────────────
if [ "$dry_run" -eq 1 ]; then
  tmp="${DB_NAME}_restore_dry"
  db_restore_into "$WORK/x/db.dump" "$tmp" >"$WORK/restore.log" 2>&1 || { db_drop "$tmp"; die "임시 DB에 복원하지 못했습니다: $(tail -n 1 "$WORK/restore.log")"; }
  if mismatch="$(restore_compare "$WORK/x/checks.tsv" "$tmp")"; then
    db_drop "$tmp"
    echo "시험 복원 통과: 표 $(restore_manifest "$WORK/x" tables)개 행 수·잔여 합계가 백업 때와 같습니다. 실제 DB는 그대로입니다."
    exit 0
  fi
  db_drop "$tmp"
  die "시험 복원 결과가 백업 때와 다릅니다: $mismatch"
fi

# ── 5. 실제 복원 ────────────────────────────────────────────
confirm_word "복원" "지금 DB를 이 백업 시점으로 되돌립니다(그 뒤에 입력한 내용은 사라짐). 계속하려면 '복원'을 입력하세요: " ||
  die "취소했습니다. 아무것도 바꾸지 않았습니다."

if [ "$pre_backup" -eq 1 ]; then
  echo "현재 상태를 먼저 NAS에 백업합니다…"
  if ! OPS_LOCK_FILE="$WORK/pre-backup.lock" "$HERE/backup.sh" --kind manual; then
    confirm_word "계속" "현재 상태 백업에 실패했습니다(DB가 망가졌을 수 있음). 그래도 복원하려면 '계속'을 입력하세요: " ||
      die "취소했습니다. 아무것도 바꾸지 않았습니다."
  fi
fi

new_db="${DB_NAME}_restoring"
echo "새 DB에 복원 중…"
db_restore_into "$WORK/x/db.dump" "$new_db" >"$WORK/restore.log" 2>&1 || { db_drop "$new_db"; die "복원하지 못했습니다(지금 DB는 그대로): $(tail -n 1 "$WORK/restore.log")"; }
if ! mismatch="$(restore_compare "$WORK/x/checks.tsv" "$new_db")"; then
  db_drop "$new_db"
  die "복원한 내용이 백업 때와 달라 멈춥니다(지금 DB는 그대로): $mismatch"
fi
echo "확인표 대조: 표 $(restore_manifest "$WORK/x" tables)개 행 수·직원별 잔여 합계 일치"

if [ -z "$with_config" ] && [ "$yes" -eq 0 ]; then
  [ "$(ask "새 서버에 복원하는 중입니까? 예라면 '예'(비밀값·인증서 루트 열쇠도 되살림), 같은 서버면 Enter: ")" = "예" ] && with_config=1
fi

old_db="${DB_NAME}_before_$(date +%Y%m%d%H%M%S)"
echo "앱을 잠시 멈추고 DB를 바꿉니다…"
$APP_STOP_CMD
swapped=0
for _ in 1 2 3; do
  if db_exists "$DB_NAME"; then
    db_psql "$DB_SUPERUSER" postgres -v db="$DB_NAME" -v old="$old_db" -v new="$new_db" >/dev/null 2>&1 <<'SQL' && { swapped=1; break; }
ALTER DATABASE :"db" WITH ALLOW_CONNECTIONS false;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = :'db' AND pid <> pg_backend_pid();
ALTER DATABASE :"db" RENAME TO :"old";
ALTER DATABASE :"new" RENAME TO :"db";
SQL
  else
    # 새 서버: 지금 DB가 없으면 이름만 바꾼다
    printf '%s\n' 'ALTER DATABASE :"new" RENAME TO :"db";' | db_psql "$DB_SUPERUSER" postgres -v db="$DB_NAME" -v new="$new_db" >/dev/null && { swapped=1; old_db=""; break; }
  fi
  sleep 2
done
if [ "$swapped" -ne 1 ]; then
  $APP_START_CMD || true
  die "DB를 바꾸지 못했습니다(접속이 남아 있음). 지금 DB는 그대로입니다. 잠시 뒤 다시 실행해 주세요."
fi

if [ "$with_config" = 1 ]; then
  echo "설정 묶음(비밀값·인증서 루트 열쇠)을 되살립니다…"
  if [ -s "$WORK/x/config.tar" ]; then
    tar -x -C / --same-owner --no-overwrite-dir -f "$WORK/x/config.tar"
    keys_ensure_dir
    [ -f "$SECRETS_ENV" ] && chown root:root "$SECRETS_ENV" && chmod 600 "$SECRETS_ENV" && db_set_role_passwords "$SECRETS_ENV"
  else
    echo "  백업에 설정 묶음이 비어 있습니다."
  fi
fi

$APP_START_CMD || echo "앱을 켜지 못했습니다. sudo systemctl restart dental 을 실행해 보세요." >&2

echo "------------------------------------------------------------------------"
echo "복원 완료: $(restore_manifest "$WORK/x" created_at) 시점으로 되돌렸습니다."
[ -n "$old_db" ] && echo "복원 전 DB는 '$old_db' 이름으로 남겨 두었습니다. 확인이 끝나면  sudo ops/restore.sh --drop-old"
echo "메신저 중계 개인키는 백업에 없습니다. 새 서버라면 오프라인 보관 장소의 종이 복구 코드로  sudo ops/relay-key.sh restore"
echo "원장 홈에서 직원 수·잔여 연차가 맞는지 확인해 주세요."
