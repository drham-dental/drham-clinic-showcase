# shellcheck shell=bash
# DB 접속 공통 (backup.sh·restore-test.sh·restore.sh·update.sh·selfcheck.sh, ToDo 7·8장).
#
# 운영: docker compose exec -T db <도구> -U <역할> -d <DB>
#       DB 컨테이너 안의 로컬 소켓으로 접속한다(서버에서 docker를 쓸 수 있는 사람 = root뿐). 비밀번호를 파일에 두지 않는다.
# 시험: DB_TEST_HOST가 있으면 그 주소로 직접 접속한다. 비밀번호는 DB_PW_<역할>(없으면 개발용 dev-only-… 고정값),
#       서버(PostgreSQL 18)보다 낮은 pg_dump만 있으면 postgres:18 이미지의 도구를 쓴다(DB_TOOL_PREFIX로 바꿀 수 있음).
#
#   db_run <역할> <DB> <도구> [인자…]     표준 입출력을 그대로 잇는다(pg_dump > 파일, pg_restore < 파일)
#   db_psql <역할> <DB> [psql 인자…]       SQL은 표준 입력으로(:'변수'로 값 넘기기 — 따옴표 문제 없음)
#
# 환경: COMPOSE_FILE(기본 /opt/dental/compose.yml), DB_NAME(기본 dental), DB_SUPERUSER(기본 postgres)

COMPOSE_FILE="${COMPOSE_FILE:-/opt/dental/compose.yml}"
DB_NAME="${DB_NAME:-dental}"
DB_SUPERUSER="${DB_SUPERUSER:-postgres}"
# 앱·스크립트가 접속하는 로그인 역할(db/src/bootstrap.ts의 LOGIN_ROLES와 같음)
DB_LOGIN_ROLES=(migrator app_login ops_writer backup_reader messenger_app)

db_test_password() {
  local role="$1" var
  var="DB_PW_$(printf '%s' "$role" | tr '[:lower:]' '[:upper:]')"
  if [ -n "${!var:-}" ]; then
    printf '%s' "${!var}"
  elif [ "$role" = "$DB_SUPERUSER" ]; then
    printf 'devonly'
  else
    printf 'dev-only-%s' "${role//_/-}"
  fi
}

DB_PREFIX_CACHE=""
db_tool_prefix() {
  if [ -n "${DB_TOOL_PREFIX+x}" ]; then
    printf '%s' "$DB_TOOL_PREFIX"
    return
  fi
  if [ -z "$DB_PREFIX_CACHE" ]; then
    local major
    major="$(pg_dump --version 2>/dev/null | grep -oE '[0-9]+' | head -n1 || true)"
    if [ "${major:-0}" -ge 18 ]; then DB_PREFIX_CACHE="-"; else DB_PREFIX_CACHE="docker run --rm -i --network host -e PGPASSWORD postgres:18"; fi
  fi
  [ "$DB_PREFIX_CACHE" = "-" ] || printf '%s' "$DB_PREFIX_CACHE"
}

db_run() {
  local role="$1" dbname="$2" tool="$3"
  shift 3
  if [ -n "${DB_TEST_HOST:-}" ]; then
    local prefix
    prefix="$(db_tool_prefix)"
    # shellcheck disable=SC2086 # prefix는 여러 낱말(docker run …)
    PGPASSWORD="$(db_test_password "$role")" $prefix "$tool" -h "$DB_TEST_HOST" -p "${DB_TEST_PORT:-5432}" -U "$role" -d "$dbname" "$@"
  else
    docker compose -f "$COMPOSE_FILE" exec -T db "$tool" -U "$role" -d "$dbname" "$@"
  fi
}

db_psql() {
  local role="$1" dbname="$2"
  shift 2
  db_run "$role" "$dbname" psql -X -q -At -v ON_ERROR_STOP=1 "$@"
}

# DB 하나에만 붙는 설정(pg_dump는 --create 없이 이걸 담지 않는다) — db/src/bootstrap.ts와 같게 유지
db_apply_database_settings() {
  local dbname="$1"
  db_psql "$DB_SUPERUSER" postgres -v db="$dbname" >/dev/null <<'SQL'
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO app_login, ops_writer, backup_reader, messenger_app;
ALTER DATABASE :"db" SET timezone TO 'Asia/Seoul';
SQL
}

db_exists() {
  [ "$(printf '%s\n' "SELECT count(*) FROM pg_database WHERE datname = :'db';" | db_psql "$DB_SUPERUSER" postgres -v db="$1")" = "1" ]
}

db_drop() {
  db_psql "$DB_SUPERUSER" postgres -v db="$1" >/dev/null <<'SQL'
SET client_min_messages = warning;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = :'db' AND pid <> pg_backend_pid();
DROP DATABASE IF EXISTS :"db";
SQL
}

# 빈 DB를 만들어 백업 파일(pg_dump 사용자 지정 형식)을 그대로 복원한다. 같은 이름이 있으면 지우고 새로
db_restore_into() {
  local dump="$1" dbname="$2"
  db_drop "$dbname"
  printf '%s\n' "CREATE DATABASE :\"db\" OWNER migrator ENCODING 'UTF8' TEMPLATE template0;" | db_psql "$DB_SUPERUSER" postgres -v db="$dbname" >/dev/null
  db_apply_database_settings "$dbname"
  db_run "$DB_SUPERUSER" "$dbname" pg_restore --exit-on-error --no-comments <"$dump"
}

# 확인표(ops.backup_checks)를 '항목<탭>값' 줄로
db_checks() {
  local role="$1" dbname="$2"
  printf '%s\n' "SELECT item || E'\\t' || value FROM ops.backup_checks();" | db_psql "$role" "$dbname"
}

# secrets.env의 DB 비밀번호를 DB 역할에 맞춘다(새 서버에 설정 묶음을 되살린 뒤, 설치 때)
db_set_role_passwords() {
  local secrets="$1" role key pw
  for role in "${DB_LOGIN_ROLES[@]}"; do
    if [ "$role" = app_login ]; then key=DB_PASSWORD; else key="DB_PW_$(printf '%s' "$role" | tr '[:lower:]' '[:upper:]')"; fi
    pw="$(grep -m1 "^$key=" "$secrets" | cut -d= -f2- || true)"
    [ -n "$pw" ] || continue
    printf '%s\n' "ALTER ROLE :\"role\" PASSWORD :'pw';" | db_psql "$DB_SUPERUSER" postgres -v role="$role" -v pw="$pw" >/dev/null
  done
}
