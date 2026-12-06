#!/usr/bin/env bash
# 명령 대기열 실행기 (ToDo 6.6, 시험 O5). 포털이 명령을 넣으면 경로 단위가 바로 이 스크립트를 부른다.
# 원장이 대시보드에서 누른 '지금 백업'·'지금 복원 시험'(ops.command_queue)을 꺼내 **허용 목록의 스크립트만** 실행하고
# 결과(성공/실패, 마지막 한 줄)를 같은 줄에 기록한다. 허용 목록 밖 명령은 실행하지 않고 '무시'로 기록한다
# (DB도 허용 목록 밖 명령을 받지 않지만, 여기서 한 번 더 막는다).
# 겹쳐 실행되면 나중에 온 쪽은 바로 끝난다. 실행 중에 들어온 명령은 나가기 전에 한 번 더 보고, 알림 파일은 대기열이 빈 뒤에 지운다.
#
#   sudo ops/command-runner.sh
#
# 환경: OPS_DB_URL(있으면 psql로 직접), OPS_SCRIPTS_DIR(기본 이 폴더), COMMAND_TIMEOUT(초, 기본 7200), LOCK_FILE,
#       COMMAND_TRIGGER_DIR(포털이 알림 파일을 두는 폴더)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPS_SCRIPTS_DIR="${OPS_SCRIPTS_DIR:-$HERE}"
COMMAND_TIMEOUT="${COMMAND_TIMEOUT:-7200}"
LOCK_FILE="${LOCK_FILE:-/run/dental-command-runner.lock}"
COMMAND_TRIGGER_DIR="${COMMAND_TRIGGER_DIR:-/var/lib/dental/command-queue}"
COMPOSE_FILE="${COMPOSE_FILE:-/opt/dental/compose.yml}"

# 허용 목록: 명령 이름 → 실행할 스크립트(이 두 개뿐)
allowed_script() {
  case "$1" in
    backup_now) printf '%s' "$OPS_SCRIPTS_DIR/backup.sh" ;;
    restore_test_now) printf '%s' "$OPS_SCRIPTS_DIR/restore-test.sh" ;;
    *) return 1 ;;
  esac
}

ops_psql() {
  if [ -n "${OPS_DB_URL:-}" ]; then
    psql "$OPS_DB_URL" -X -q -At -v ON_ERROR_STOP=1 "$@"
  else
    docker compose -f "$COMPOSE_FILE" exec -T db psql -X -q -At -v ON_ERROR_STOP=1 -U ops_writer -d "${DB_NAME:-dental}" "$@"
  fi
}

finish() {
  local id="$1" ok="$2" message="$3"
  printf '%s\n' "UPDATE ops.command_queue SET finished_at = now(), ok = :'ok'::boolean, message = left(:'msg', 300) WHERE id = :'id'::bigint;" |
    ops_psql -v id="$id" -v ok="$ok" -v msg="$message" >/dev/null
}

run_one() {
  local row id command script out code
  # 가장 오래된 대기 명령 하나를 '꺼냄' 표시와 함께 가져온다(동시에 두 번 실행되지 않게)
  row="$(printf '%s\n' "UPDATE ops.command_queue SET picked_at = now() WHERE id = (SELECT id FROM ops.command_queue WHERE picked_at IS NULL ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id || '|' || command;" | ops_psql)"
  [ -n "$row" ] || return 1
  id="${row%%|*}"
  command="${row#*|}"
  if ! script="$(allowed_script "$command")"; then
    finish "$id" false "허용 목록 밖 명령이라 실행하지 않았습니다: $command"
    return 0
  fi
  if [ ! -x "$script" ]; then
    finish "$id" false "아직 준비되지 않은 명령입니다($(basename "$script") — ToDo 8장)."
    return 0
  fi
  set +e
  out="$(timeout "$COMMAND_TIMEOUT" "$script" 2>&1)"
  code=$?
  set -e
  if [ "$code" -eq 0 ]; then
    finish "$id" true "$(printf '%s\n' "$out" | tail -n 1)"
  elif [ "$code" -eq 124 ]; then
    finish "$id" false "시간 초과(${COMMAND_TIMEOUT}초)로 멈췄습니다."
  else
    finish "$id" false "실패(끝 상태 $code): $(printf '%s\n' "$out" | tail -n 1)"
  fi
}

clear_triggers() {
  [ -d "$COMMAND_TRIGGER_DIR" ] || return 0
  find "$COMMAND_TRIGGER_DIR" -mindepth 1 -maxdepth 1 -type f -delete
}

# 겹치면 한 번에 하나만. 이미 돌고 있으면 그 쪽이 나가기 전에 대기열을 다시 본다.
exec 9>"$LOCK_FILE"
flock -n 9 || exit 0
rounds=0
while [ "$rounds" -lt 30 ]; do
  rounds=$((rounds + 1))
  n=0
  while run_one; do
    n=$((n + 1))
    [ "$n" -lt 40 ] || break
  done
  # 방금 비었다고 본 뒤에 들어온 명령(경로 알림은 서비스가 도는 동안 한 번만 올 수 있다)
  if run_one; then
    continue
  fi
  clear_triggers
  if run_one; then
    continue
  fi
  break
done
