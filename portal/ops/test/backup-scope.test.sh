#!/usr/bin/env bash
# NAS 백업 범위 시험(2026-10-22): 대기 순번(messenger.queue_entry)은 구조만, 사진·환자 스키마는 통째로 제외.
# 메신저 공지·공지 확인(0023)도 구조만(원장 2026-10-27: 내린 공지는 백업하지 않음).
# 메신저 메시지(0021)는 운영 기록이라 데이터까지 NAS 백업에 들어감(0010 messenger nas=true).
# 미리보기 DB에 가짜 환자 이름을 넣고 실제 pg_dump(backup_reader)로 떠서 확인한다.
#   pnpm db:up && pnpm db:preview --reset && ops/test/backup-scope.test.sh
# 환경: BACKUP_DB_URL(backup_reader), MIGRATOR_URL, MESSENGER_URL — 기본은 개발용 DB(127.0.0.1:55432)
#       PG_DUMP: 서버(PostgreSQL 18)보다 낮은 pg_dump만 있으면 postgres:18 이미지의 pg_dump를 쓴다
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export BACKUP_DB_URL="${BACKUP_DB_URL:-postgres://backup_reader:dev-only-backup-reader@127.0.0.1:55432/dental_preview}"
MIGRATOR_URL="${MIGRATOR_URL:-postgres://migrator:dev-only-migrator@127.0.0.1:55432/dental_preview}"
MESSENGER_URL="${MESSENGER_URL:-postgres://messenger_app:dev-only-messenger-app@127.0.0.1:55432/dental_preview}"
WORK="$(mktemp -d)"
ADMIN_URL="${DATABASE_ADMIN_URL:-postgres://postgres:devonly@127.0.0.1:55432/postgres}"
REST_DB="dental_scope_r$$"
cleanup() {
  rm -rf "$WORK"
  psql "$ADMIN_URL" -X -q -c "DROP DATABASE IF EXISTS \"$REST_DB\"" >/dev/null 2>&1 || true
}
trap cleanup EXIT

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }

if [ -z "${PG_DUMP:-}" ]; then
  major="$(pg_dump --version 2>/dev/null | grep -oE '[0-9]+' | head -n1 || echo 0)"
  if [ "${major:-0}" -ge 18 ]; then PG_DUMP=pg_dump; else PG_DUMP="docker run --rm --network host postgres:18 pg_dump"; fi
fi

echo "NAS 백업 범위 시험(pg_dump: $PG_DUMP)"

mapfile -t args < <("$OPS/backup-dump-args.sh")
[ "${args[*]}" = "--exclude-schema=patient --exclude-schema=photo --exclude-table-data=messenger.notice --exclude-table-data=messenger.notice_ack --exclude-table-data=messenger.queue_entry --exclude-table-data=messenger.reception_item --exclude-table-data=messenger.round_item --exclude-table-data=messenger.system_notice --exclude-table-data=messenger.todo_phrase_day --exclude-table-data=messenger.todo_word_day --exclude-table-data=messenger.todo_word_hidden" ] || fail "인자: ${args[*]}"
printf '%s\n' "${args[@]}" | grep -qx -- '--exclude-table-data=messenger.system_notice' || fail "ops.pg_dump_args()에 --exclude-table-data=messenger.system_notice 없음"
ok "백업 인자는 DB 한 곳(ops.pg_dump_args)에서: 사진·환자 스키마 제외, 대기 순번·공지·시스템 알림 데이터 제외"

marker="가짜환자$RANDOM"
psql "$MESSENGER_URL" -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO messenger.queue_entry (patient_name) VALUES ('$marker')"
notice_marker="가짜공지$RANDOM"
# 게시 중 하나·내린 하나 + 확인 한 건(주인 migrator로 — 작성자 칸은 기록용이라 외래키 없음)
psql "$MIGRATOR_URL" -X -q -v ON_ERROR_STOP=1 <<SQL
INSERT INTO messenger.notice (title, body, author_device_id, author_person_id, author_account_id, author_label)
  VALUES ('$notice_marker', '가짜 게시 중', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '가짜'),
         ('$notice_marker', '가짜 내린 것', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '가짜');
UPDATE messenger.notice SET archived_at = now(), archived_by_account_id = gen_random_uuid() WHERE title = '$notice_marker' AND body = '가짜 내린 것';
INSERT INTO messenger.notice_ack (notice_id, device_id) SELECT n.id, d.id FROM messenger.notice n, (SELECT id FROM core.device LIMIT 1) d WHERE n.title = '$notice_marker';
SQL
notice_body="가짜보고서본문$RANDOM"
psql "$MESSENGER_URL" -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO messenger.system_notice (source, external_id, kind, title, body, target_type, target_value) VALUES ('reports', 'fake-$RANDOM', 'report', '가짜 알림', '$notice_body', 'role', '[\"owner\"]')"
msg_marker="가짜메시지$RANDOM"
psql "$MESSENGER_URL" -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO messenger.message (conversation_id, sender_kind, sender_label, body) SELECT c.id, 'system', '가짜 시스템', '$msg_marker' FROM messenger.conversation c JOIN messenger.channel ch ON ch.id = c.channel_id WHERE ch.key = 'desk'"
# shellcheck disable=SC2086
$PG_DUMP "$BACKUP_DB_URL" --no-owner "${args[@]}" >"$WORK/dump.sql"
grep -q 'CREATE TABLE messenger.queue_entry' "$WORK/dump.sql" || fail "대기 순번 표 구조가 백업에 없음"
if grep -q "$marker" "$WORK/dump.sql"; then fail "대기 순번 환자 이름이 백업에 들어감"; fi
ok "대기 순번: 표 구조(CREATE TABLE)는 있고 환자 이름(데이터)은 없음"

grep -q 'CREATE TABLE messenger.notice ' "$WORK/dump.sql" || fail "공지 표 구조가 백업에 없음"
grep -q 'CREATE TABLE messenger.notice_ack ' "$WORK/dump.sql" || fail "공지 확인 표 구조가 백업에 없음"
if grep -qE "$notice_marker|^COPY messenger\.notice(_ack)? " "$WORK/dump.sql"; then fail "공지·공지 확인 데이터가 백업에 들어감"; fi
ok "공지·공지 확인(0023): 표 구조는 있고 데이터(게시 중·내린 공지 모두)는 없음"

grep -q 'CREATE TABLE messenger.system_notice' "$WORK/dump.sql" || fail "시스템 알림 표 구조가 백업에 없음"
if grep -q "$notice_body" "$WORK/dump.sql"; then fail "시스템 알림 본문(보고서 문구)이 백업에 들어감"; fi
if grep -qE '^COPY messenger\.system_notice ' "$WORK/dump.sql"; then fail "시스템 알림 데이터 복사(COPY)가 백업에 들어감"; fi
psql "$MESSENGER_URL" -X -q -tAc "SELECT body FROM messenger.system_notice WHERE body = '$notice_body'" | grep -q "$notice_body" || fail "백업 범위만 바꿨는데 서버의 알림 행이 지워짐"
# 확인표는 구조만인 표를 행 수에서 빼므로, '확인표 일치'는 이 본문이 백업됐다는 뜻이 아니다.
checks="$(psql "$MIGRATOR_URL" -X -q -tAc "SELECT item FROM ops.backup_checks() WHERE item = 'rows:messenger.system_notice'" | tr -d '[:space:]')" || fail "확인표 조회 실패"
[ -z "$checks" ] || fail "확인표가 시스템 알림 행 수를 백업된 것처럼 셈"
if psql "$ADMIN_URL" -X -q -tAc "SELECT column_name FROM information_schema.columns WHERE table_schema = 'ops' AND table_name = 'backup_scope' AND column_name = 'cloud'" | grep -q cloud; then
  fail "백업 범위에 클라우드 칸이 있음"
fi
if grep -E 'curl |aws |rclone |s3://' "$OPS/backup.sh"; then fail "backup.sh 가 클라우드로 보냄"; fi
ok "시스템 알림(0035): 덤프에 본문 없음, 서버 행은 남음, 클라우드로 보내지 않음"

# 운영과 같은 사용자 지정 형식 덤프를 빈 DB에 복원하면 빠진 행은 되살아나지 않는다.
if [ -z "${PG_RESTORE:-}" ]; then
  case "$PG_DUMP" in
    docker*) PG_RESTORE="docker run --rm -i --network host postgres:18 pg_restore" ;;
    *) PG_RESTORE="pg_restore" ;;
  esac
fi
# shellcheck disable=SC2086
$PG_DUMP "$BACKUP_DB_URL" --format=custom --no-owner "${args[@]}" >"$WORK/scope.dump"
psql "$ADMIN_URL" -X -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$REST_DB\""
psql "$ADMIN_URL" -X -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$REST_DB\" OWNER migrator ENCODING 'UTF8' TEMPLATE template0"
restore_url="${ADMIN_URL%/*}/$REST_DB"
# shellcheck disable=SC2086
$PG_RESTORE --no-owner --exit-on-error --no-comments -d "$restore_url" <"$WORK/scope.dump"
rest_notices="$(psql "$restore_url" -X -q -tAc "SELECT count(*) FROM messenger.system_notice" | tr -d '[:space:]')"
[ "$rest_notices" = "0" ] || fail "복원된 시스템 알림 행이 0이 아님 ($rest_notices). 빠진 본문이 되살아남"
rest_board="$(psql "$restore_url" -X -q -tAc "SELECT count(*) FROM messenger.notice" | tr -d '[:space:]')"
[ "$rest_board" = "0" ] || fail "공지 복원이 구조만이 아님 ($rest_board)"
psql "$restore_url" -X -q -tAc "SELECT to_regclass('messenger.system_notice') IS NOT NULL" | grep -q t || fail "복원된 DB에 시스템 알림 표 구조가 없음"
psql "$restore_url" -X -q -tAc "SELECT body FROM messenger.message WHERE body = '$msg_marker'" | grep -q "$msg_marker" || fail "메신저 메시지 본문이 복원되지 않음"
psql "$restore_url" -X -q -tAc "SELECT name FROM core.staff WHERE name = '김하늘'" | grep -q '김하늘' || fail "직원 자료가 복원되지 않음"
psql "$MESSENGER_URL" -X -q -tAc "SELECT body FROM messenger.system_notice WHERE body = '$notice_body'" | grep -q "$notice_body" || fail "복원 시험이 운영 DB의 알림 행을 지움"
ok "복원: 새 백업의 시스템 알림·공지는 빈 표, 메시지·직원은 돌아오고, 원래 DB의 알림 행은 그대로"

grep -q 'COPY core.staff ' "$WORK/dump.sql" || fail "직원 표 데이터가 백업에 없음"
grep -q '김하늘' "$WORK/dump.sql" || fail "가짜 직원 데이터가 백업에 없음"
if grep -qE 'CREATE TABLE photo\.|COPY photo\.' "$WORK/dump.sql"; then fail "사진 스키마가 백업에 들어감"; fi
ok "다른 데이터(직원 등)는 그대로 백업, 사진 스키마는 없음"

grep -q 'COPY messenger.message ' "$WORK/dump.sql" || fail "메신저 메시지 표 데이터가 백업에 없음"
grep -q "$msg_marker" "$WORK/dump.sql" || fail "메신저 메시지 본문이 백업에 없음"
grep -q '진료실' "$WORK/dump.sql" || fail "메신저 기본 채널이 백업에 없음"
ok "메신저 채널·메시지(0021)는 데이터까지 NAS 백업에"

psql "$MIGRATOR_URL" -X -q -c "DELETE FROM messenger.queue_entry WHERE patient_name = '$marker'" >/dev/null
psql "$MIGRATOR_URL" -X -q -c "DELETE FROM messenger.message WHERE body = '$msg_marker'" >/dev/null
psql "$MIGRATOR_URL" -X -q -c "DELETE FROM messenger.notice WHERE title = '$notice_marker'" >/dev/null
psql "$MESSENGER_URL" -X -q -c "DELETE FROM messenger.system_notice WHERE body = '$notice_body'" >/dev/null
echo "결과: ${passed}개 통과"
