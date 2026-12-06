#!/usr/bin/env bash
# NAS 백업용 pg_dump 인자 출력 (ToDo 8.1에서 backup.sh가 씀). 백업 범위 표(ops.backup_scope)가 정한 대로:
#   NAS 대상이 아닌 스키마(사진·환자)는 --exclude-schema, 구조만 남길 표(대기 순번 messenger.queue_entry)는 --exclude-table-data.
# 규칙을 스크립트에 따로 적지 않고 DB 함수 ops.pg_dump_args() 한 곳에서만 정한다.
#
#   ops/backup-dump-args.sh            한 줄에 인자 하나
# 환경: BACKUP_DB_URL(backup_reader 접속, 없으면 docker compose의 db 컨테이너에서 backup_reader로)
set -euo pipefail

COMPOSE_FILE="${COMPOSE_FILE:-/opt/dental/compose.yml}"
sql='SELECT * FROM ops.pg_dump_args()'
if [ -n "${BACKUP_DB_URL:-}" ]; then
  psql "$BACKUP_DB_URL" -X -q -At -v ON_ERROR_STOP=1 -c "$sql"
else
  docker compose -f "$COMPOSE_FILE" exec -T db psql -X -q -At -v ON_ERROR_STOP=1 -U backup_reader -d "${DB_NAME:-dental}" -c "$sql"
fi
