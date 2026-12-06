#!/usr/bin/env bash
# 월 1회 자동 복원 시험 (ToDo 8.5·8.0 ④, 시험 P10). systemd 타이머 dental-restore-test.timer(매월 1일 03:30, 꺼져 있었으면 켜질 때).
# 대시보드 '지금 복원 시험'도 이것.
#
#   sudo ops/restore-test.sh
#
# NAS의 **가장 최근 백업**을 임시 DB에 복원 → 백업 때 확인표(표별 행 수·직원별 잔여 합계 해시)와 대조 → 임시 DB 삭제 →
# ops.restore_test에 기록(성공·실패 모두). 실제 DB는 건드리지 않는다. 복호화 열쇠는 서버의 root 전용 파일을 쓴다.
# 실패하면 원장 홈·대시보드에 경고(35일 넘게 성공 기록이 없어도 경고).
#
# 환경: DENTAL_ETC, NAS_ENV, WORK_BASE, COMPOSE_FILE, DB_NAME, 시험용 DB_TEST_HOST(lib/db.sh)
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

TEMP_DB="${DB_NAME}_restore_test"
t0="$(date +%s)"
stage="준비"
recorded=0
file=""
backup_at=""
tables=""
mismatch=""

record() {
  local ok="$1" message="$2"
  recorded=1
  db_psql ops_writer "$DB_NAME" -v ok="$ok" -v secs="$(($(date +%s) - t0))" -v file="$file" -v backup_at="$backup_at" \
    -v tables="$tables" -v mismatch="$mismatch" -v msg="$message" >/dev/null <<'SQL' ||
INSERT INTO ops.restore_test (source, ok, duration_seconds, details)
VALUES ('nas', :'ok'::boolean, :'secs'::integer, jsonb_strip_nulls(jsonb_build_object(
  'file', nullif(:'file', ''), 'backup_at', nullif(:'backup_at', ''), 'tables', nullif(:'tables', '')::integer,
  'mismatch', nullif(left(:'mismatch', 500), ''), 'message', left(:'msg', 300))));
SQL
    echo "경고: 복원 시험 결과를 DB에 기록하지 못했습니다." >&2
}

finish() {
  local code=$?
  db_drop "$TEMP_DB" >/dev/null 2>&1 || true
  clean_workdir
  nas_umount
  if [ "$code" -ne 0 ] && [ "$recorded" -eq 0 ]; then
    local why="${FAIL_MESSAGE:-$stage 단계에서 멈췄습니다(자세한 내용: journalctl -u dental-restore-test)}"
    record false "복원 시험 실패($stage): $why"
    echo "복원 시험 실패($stage): $why"
  fi
  exit "$code"
}
trap finish EXIT

ops_lock

stage="열쇠 확인"
[ -r "$BACKUP_AGE_KEY" ] || die "서버에 백업 복호화 열쇠($BACKUP_AGE_KEY)가 없습니다. 오프라인 보관 장소의 종이 열쇠로 되살려 주세요(sudo ops/restore.sh 안내)."

stage="NAS 연결"
make_workdir
nas_mount
latest="$(nas_list daily | tail -n 1)"
[ -n "$latest" ] || die "NAS에 백업 파일이 없습니다. 먼저 백업이 되는지 확인해 주세요(sudo ops/backup.sh)."
file="daily/$latest"

stage="체크섬"
set +e
restore_verify_sum "$NAS_DIR/$file"
sum_ok=$?
set -e
[ "$sum_ok" -ne 2 ] || die "체크섬 파일($file.sha256)이 없습니다."
[ "$sum_ok" -eq 0 ] || die "백업 파일이 손상되었습니다(체크섬 불일치: $file). 다음 백업 회차를 확인하고, 계속되면 NAS 디스크를 점검해 주세요."

stage="복호화"
cp "$NAS_DIR/$file" "$WORK/backup.age"
restore_unpack "$WORK/backup.age" "$BACKUP_AGE_KEY" "$WORK/x" 2>/dev/null ||
  die "백업 파일을 풀지 못했습니다(열쇠가 맞지 않거나 파일 손상: $file)."
shred -u "$WORK/backup.age"
backup_at="$(restore_manifest "$WORK/x" created_at)"
tables="$(restore_manifest "$WORK/x" tables)"

stage="임시 DB에 복원"
db_restore_into "$WORK/x/db.dump" "$TEMP_DB" >"$WORK/restore.log" 2>&1 ||
  die "임시 DB에 복원하지 못했습니다: $(tail -n 1 "$WORK/restore.log")"

stage="확인표 대조"
if ! mismatch="$(restore_compare "$WORK/x/checks.tsv" "$TEMP_DB")"; then
  die "복원한 내용이 백업 때와 다릅니다: $(printf '%s' "$mismatch" | head -n 3 | paste -sd';' -)"
fi

stage="기록"
summary="복원 시험 통과: $file — 표 ${tables}개 행 수·잔여 합계 일치 ($(($(date +%s) - t0))초)"
record true "$summary"
echo "$summary"
