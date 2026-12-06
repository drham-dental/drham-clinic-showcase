#!/usr/bin/env bash
# NAS 백업 (ToDo 8.1·8.2, 결정 B-2·B-3·C-2·C-3). 백업은 원내 NAS에만 — 클라우드로 보내지 않는다.
#
#   sudo ops/backup.sh                   지금 백업(대시보드 '지금 백업'도 이것 — kind manual)
#   sudo ops/backup.sh --kind daily      systemd 타이머(dental-backup.timer: 12:30·19:30·02:00, 꺼져 있던 회차는 켜질 때)
#   sudo ops/backup.sh --kind pre_update update.sh가 업데이트 직전에
#
# 순서
#   1. NAS 연결 확인(설치 때 입력한 주소·계정) — 안 닿으면 바로 실패 기록
#   2. DB를 한 시점(스냅숏)에서: 확인표(ops.backup_checks — 표별 행 수·직원별 잔여 합계 해시) + pg_dump(사용자 지정 형식)
#      제외 인자는 ops.pg_dump_args() 한 곳에서(사진·환자 스키마 통째로, 대기 순번은 데이터만)
#   3. 설정 묶음(ops/backup-config-files.conf에 적힌 파일만 — 백업 열쇠·메신저 중계 개인키·NAS 계정은 넣지 않음)
#   4. 하나로 묶어 age로 암호화(공개 열쇠만 씀) → 체크섬. 평문은 메모리 디스크에서만 만들고 바로 shred
#   5. NAS daily/에 임시 이름으로 복사 → NAS에서 다시 읽은 체크섬 대조 → 이름 바꾸기. monthly/·yearly/도 같은 방법, 보관 규칙 정리
#   6. 결과를 ops.backup_run에 기록(성공·실패 모두) → 대시보드·원장 홈 경고(ops.backup_warning)
# 마지막 줄은 한 줄 요약(명령 대기열 실행기가 대시보드에 그대로 보여 줌).
#
# 환경: DENTAL_ETC, NAS_ENV, BACKUP_CONFIG_LIST, NAS_SPACE_FILE, WORK_BASE, COMPOSE_FILE, DB_NAME, APP_VERSION_FILE
#       시험: DB_TEST_HOST·DB_TEST_PORT(lib/db.sh), BACKUP_TODAY(보관 규칙의 '오늘')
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

BACKUP_CONFIG_LIST="${BACKUP_CONFIG_LIST:-$HERE/backup-config-files.conf}"
NAS_SPACE_FILE="${NAS_SPACE_FILE:-/var/lib/dental/nas-space}"
APP_VERSION_FILE="${APP_VERSION_FILE:-/opt/dental/VERSION}"
export TZ=Asia/Seoul

kind=manual
while [ $# -gt 0 ]; do
  case "$1" in
    --kind)
      kind="${2:-}"
      shift 2
      ;;
    *)
      echo "사용법: sudo ops/backup.sh [--kind daily|manual|pre_update]" >&2
      exit 2
      ;;
  esac
done
case "$kind" in daily | manual | pre_update) ;; *) die "백업 종류는 daily·manual·pre_update 중 하나입니다: $kind" ;; esac

started_at="$(date --iso-8601=seconds)"
stage="준비"
recorded=0
byte_size=""
checksum=""

record() {
  local ok="$1" message="$2"
  recorded=1
  db_psql ops_writer "$DB_NAME" -v started="$started_at" -v kind="$kind" -v ok="$ok" -v size="$byte_size" -v sum="$checksum" -v msg="$message" >/dev/null <<'SQL' ||
INSERT INTO ops.backup_run (started_at, finished_at, kind, target, ok, byte_size, checksum, message)
VALUES (:'started'::timestamptz, now(), :'kind', 'nas', :'ok'::boolean, nullif(:'size', '')::bigint, nullif(:'sum', ''), left(:'msg', 300));
SQL
    echo "경고: 백업 결과를 DB에 기록하지 못했습니다(DB가 멈췄을 수 있음). 대시보드 경고가 늦게 뜰 수 있습니다." >&2
}

finish() {
  local code=$?
  clean_workdir
  nas_umount
  if [ "$code" -ne 0 ] && [ "$recorded" -eq 0 ]; then
    local why="${FAIL_MESSAGE:-$stage 단계에서 멈췄습니다(자세한 내용: journalctl -u dental-backup)}"
    record false "NAS 백업 실패($stage): $why"
    echo "NAS 백업 실패($stage): $why"
  fi
  exit "$code"
}
trap finish EXIT

ops_lock

stage="열쇠 확인"
[ -r "$BACKUP_AGE_PUB" ] || die "백업 공개 열쇠($BACKUP_AGE_PUB)가 없습니다. install.sh를 다시 실행해 주세요."
# 금지 열쇠가 목록에 있으면 여기서 멈춘다(keys_backup_config_files가 실패)
config_files="$(keys_backup_config_files "$BACKUP_CONFIG_LIST")" || die "백업 설정 목록($BACKUP_CONFIG_LIST)에 넣으면 안 되는 열쇠가 있습니다."

stage="NAS 연결"
make_workdir
nas_mount

stage="DB 백업"
db_size="$(printf '%s\n' "SELECT pg_database_size(current_database());" | db_psql backup_reader "$DB_NAME")" ||
  die "DB에 접속하지 못했습니다. 서버 상태를 확인해 주세요(sudo systemctl status dental)."
# 덤프(압축) + 암호화본이 함께 놓이므로 DB 크기만큼 여유를 본다
need_work_space "$((db_size + 64 * 1024 * 1024))"
mapfile -t dump_args < <(printf '%s\n' "SELECT * FROM ops.pg_dump_args();" | db_psql backup_reader "$DB_NAME")

# 같은 시점(스냅숏): 한 세션에서 스냅숏을 내보내고, 그 안에서 확인표를 계산한 뒤, pg_dump가 같은 스냅숏을 쓴다
coproc SNAP { db_psql backup_reader "$DB_NAME" 2>&1; }
printf '%s\n' "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY;" "SELECT pg_export_snapshot();" >&"${SNAP[1]}"
IFS= read -r -t 60 snapshot <&"${SNAP[0]}" || die "DB 스냅숏을 만들지 못했습니다."
[[ "$snapshot" =~ ^[0-9A-F]+-[0-9A-F]+-[0-9]+$ ]] || die "DB 스냅숏을 만들지 못했습니다: $snapshot"
printf '%s\n' "SELECT item || E'\\t' || value FROM ops.backup_checks();" "SELECT '-- 끝 --';" >&"${SNAP[1]}"
: >"$WORK/checks.tsv"
while true; do
  IFS= read -r -t 600 line <&"${SNAP[0]}" || die "확인표를 계산하지 못했습니다."
  [ "$line" = "-- 끝 --" ] && break
  [[ "$line" == *$'\t'* ]] || die "확인표를 계산하지 못했습니다: $line"
  printf '%s\n' "$line" >>"$WORK/checks.tsv"
done
db_run backup_reader "$DB_NAME" pg_dump --format=custom --compress=6 --snapshot="$snapshot" "${dump_args[@]}" >"$WORK/db.dump" ||
  die "pg_dump가 실패했습니다."
printf '%s\n' "COMMIT;" '\q' >&"${SNAP[1]}"
wait "$SNAP_PID" 2>/dev/null || true
tables="$(grep -c '^rows:' "$WORK/checks.tsv")"

stage="설정 묶음"
present=()
missing=()
while IFS= read -r path; do
  [ -n "$path" ] || continue
  if [ -e "$path" ]; then present+=("${path#/}"); else missing+=("$path"); fi
done <<<"$config_files"
if [ "${#present[@]}" -gt 0 ]; then
  tar -C / -cf "$WORK/config.tar" "${present[@]}"
else
  tar -cf "$WORK/config.tar" -T /dev/null
fi

app_version="$(cat "$APP_VERSION_FILE" 2>/dev/null || echo '알 수 없음')"
db_version="$(printf '%s\n' "SELECT coalesce(max(version), 0) FROM meta.schema_migrations;" | db_psql backup_reader "$DB_NAME")"
{
  echo "format=1"
  echo "created_at=$(date --iso-8601=seconds)"
  echo "kind=$kind"
  echo "host=$(hostname)"
  echo "app_version=$app_version"
  echo "db_version=$db_version"
  echo "db_name=$DB_NAME"
  echo "pg_dump_args=${dump_args[*]}"
  echo "tables=$tables"
  echo "config_files=${present[*]}"
  echo "config_missing=${missing[*]}"
} >"$WORK/manifest.txt"

stage="암호화"
name="dental-$(date +%Y%m%d-%H%M%S)-$kind.tar.age"
tar -C "$WORK" -cf - manifest.txt checks.tsv db.dump config.tar | age -R "$BACKUP_AGE_PUB" -o "$WORK/$name" ||
  die "암호화(age)에 실패했습니다."
# 평문은 바로 지운다(암호화본만 남김)
shred -u "$WORK/db.dump" "$WORK/checks.tsv" "$WORK/config.tar" "$WORK/manifest.txt"
checksum="$(sha256_of "$WORK/$name")"
byte_size="$(stat -c %s "$WORK/$name")"

stage="NAS 복사"
read -r nas_free _ < <(nas_space)
[ "$nas_free" -gt $((byte_size * 3)) ] || die "NAS 여유 공간이 부족합니다(여유 $(human_bytes "$nas_free"), 이번 백업 $(human_bytes "$byte_size")). NAS의 오래된 파일을 정리해 주세요."
nas_put "$WORK/$name" daily "$name" "$checksum"
nas_put "$WORK/$name" monthly "dental-$(date +%Y%m).tar.age" "$checksum"
nas_put "$WORK/$name" yearly "dental-$(date +%Y).tar.age" "$checksum"
removed="$(nas_prune "${BACKUP_TODAY:-$(date +%Y%m%d)}")"
mkdir -p "$(dirname "$NAS_SPACE_FILE")"
nas_space >"$NAS_SPACE_FILE" || true

stage="기록"
summary="NAS 백업 완료 $(human_bytes "$byte_size") ($kind, 표 ${tables}개, 오래된 사본 ${removed}개 정리)"
[ "${#missing[@]}" -eq 0 ] || summary="$summary — 설정 파일 없음: ${missing[*]}"
record true "$summary"
echo "$summary"
