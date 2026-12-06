#!/usr/bin/env bash
# NAS 백업·복원 시험 (ToDo 8.1~8.5, 시험 P10·P17·O11·O12·O13·8.0 ①~④). root로 실행(서버와 같게 — 파일 소유자·설정 되살리기).
# 미리보기 DB(dental_preview)를 복사한 시험용 DB(dental_bk_t)에 실제 pg_dump·pg_restore(PostgreSQL 18)·age를 쓴다.
# NAS는 임시 폴더(NAS_TYPE=dir), 연결 끊김은 닫힌 포트(NAS_TYPE=smb)로 흉내 낸다. 실제 SMB·NFS 붙이기는 ToDo 10(실서버).
#   pnpm db:up && pnpm db:preview --reset && sudo -E env "PATH=$PATH" ops/test/backup.test.sh
# 필요: psql, age, docker(서버보다 낮은 pg_dump만 있으면 postgres:18 이미지를 씀)
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK_T="$(mktemp -d)"
export DB_TEST_HOST="${DB_TEST_HOST:-127.0.0.1}" DB_TEST_PORT="${DB_TEST_PORT:-55432}" DB_NAME=dental_bk_t
export DENTAL_ETC="$WORK_T/etc" NAS_SPACE_FILE="$WORK_T/nas-space" WORK_BASE="$WORK_T/mem" OPS_LOCK_FILE="$WORK_T/ops.lock"
export BACKUP_CONFIG_LIST="$WORK_T/config-files.conf" APP_VERSION_FILE="$WORK_T/VERSION" APP_STOP_CMD=":" APP_START_CMD=":"
NAS="$WORK_T/nas"
# shellcheck source-path=SCRIPTDIR source=../lib/common.sh
. "$OPS/lib/common.sh"
# shellcheck source-path=SCRIPTDIR source=../lib/db.sh
. "$OPS/lib/db.sh"

cleanup() {
  for d in dental_bk_t dental_bk_t_restore_test dental_bk_t_restore_dry dental_bk_t_restoring; do db_drop "$d" >/dev/null 2>&1 || true; done
  for d in $(sqla "SELECT datname FROM pg_database WHERE datname LIKE 'dental_bk_t_before_%'" 2>/dev/null); do db_drop "$d" >/dev/null 2>&1 || true; done
  rm -rf "$WORK_T"
}
trap cleanup EXIT

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }
sqla() { printf '%s\n' "$1" | db_psql "$DB_SUPERUSER" postgres; }
sqlt() { printf '%s\n' "$1" | db_psql "$DB_SUPERUSER" "$DB_NAME"; }
latest() { find "$NAS/daily" -maxdepth 1 -name 'dental-*.tar.age' -printf '%f\n' | sort | tail -n 1; }
checks_now() { db_checks "$DB_SUPERUSER" "$DB_NAME" | sort; }
nas_dir() { printf 'NAS_TYPE=dir\nNAS_PATH=%s\n' "$NAS" >"$DENTAL_ETC/backup-nas.env"; }

[ "$(id -u)" -eq 0 ] || fail "root로 실행해야 합니다: sudo -E env \"PATH=\$PATH\" ops/test/backup.test.sh"
echo "NAS 백업·복원 시험"

# 준비: 미리보기 DB를 복사한 시험 DB, 열쇠·NAS 설정, 설정 묶음 목록
db_drop "$DB_NAME" >/dev/null
sqla "CREATE DATABASE $DB_NAME TEMPLATE dental_preview" >/dev/null
db_apply_database_settings "$DB_NAME"
mkdir -p "$DENTAL_ETC" "$NAS" "$WORK_BASE" "$WORK_T/caddy/pki/authorities/local"
chmod 700 "$DENTAL_ETC"
age-keygen -o "$DENTAL_ETC/backup-age.key" 2>/dev/null
age-keygen -y "$DENTAL_ETC/backup-age.key" >"$DENTAL_ETC/backup-age.pub"
openssl genpkey -algorithm X25519 -out "$DENTAL_ETC/messenger-relay.key" 2>/dev/null
printf 'DB_PASSWORD=dev-only-app-login\nSESSION_SECRET=%s\n' "$(openssl rand -hex 32)" >"$DENTAL_ETC/secrets.env"
chmod 600 "$DENTAL_ETC"/*.key "$DENTAL_ETC/secrets.env"
printf -- '-----BEGIN 가짜 루트 인증서-----\n' >"$WORK_T/caddy/pki/authorities/local/root.crt"
printf '@DENTAL_ETC@/secrets.env\n@DENTAL_ETC@/backup-age.pub\n%s/caddy/pki/authorities/local\n' "$WORK_T" >"$BACKUP_CONFIG_LIST"
echo "1.0.0-test" >"$APP_VERSION_FILE"
nas_dir
original="$(checks_now)"

# 1. 매일 백업: NAS daily·monthly·yearly에 암호화본 + 체크섬, ops.backup_run 성공 기록, 평문이 남지 않음
out="$("$OPS/backup.sh" --kind daily 2>&1)" || fail "백업 실패: $out"
[[ "$(printf '%s' "$out" | tail -n 1)" == "NAS 백업 완료 "*"(daily, 표 "* ]] || fail "요약 줄: $out"
f="$(latest)"
[[ "$f" =~ ^dental-[0-9]{8}-[0-9]{6}-daily\.tar\.age$ ]] || fail "파일 이름: $f"
(cd "$NAS/daily" && sha256sum -c --quiet "$f.sha256") || fail "체크섬 파일 불일치"
{ [ -f "$NAS/monthly/dental-$(TZ=Asia/Seoul date +%Y%m).tar.age" ] && [ -f "$NAS/yearly/dental-$(TZ=Asia/Seoul date +%Y).tar.age" ]; } || fail "월·연 사본 없음"
row="$(sqlt "SELECT kind || '|' || target || '|' || ok || '|' || checksum || '|' || byte_size FROM ops.backup_run ORDER BY id DESC LIMIT 1")"
[ "$row" = "daily|nas|true|$(cut -d' ' -f1 "$NAS/daily/$f.sha256")|$(stat -c %s "$NAS/daily/$f")" ] || fail "ops.backup_run 기록: $row"
[ -z "$(ls -A "$WORK_BASE")" ] || fail "메모리 디스크에 평문이 남음: $(ls -A "$WORK_BASE")"
{ read -r free total <"$NAS_SPACE_FILE" && [ "$free" -gt 0 ] && [ "$total" -ge "$free" ]; } || fail "NAS 여유 공간 파일"
ok "매일 백업 → NAS daily·monthly·yearly(체크섬 짝), ops.backup_run 성공(크기·체크섬), 평문 안 남음, NAS 여유 공간 기록"

# 2. P17: 열쇠 없이는 읽을 수 없음, 이름 같은 평문이 파일에 없음. 열쇠로 풀면 확인표·설정 묶음(금지 열쇠 없음)
if age -d -i <(age-keygen 2>/dev/null) "$NAS/daily/$f" >/dev/null 2>&1; then fail "다른 열쇠로 풀림"; fi
if grep -q '김하늘' "$NAS/daily/$f"; then fail "암호화본에 평문 이름"; fi
mkdir "$WORK_T/x"
age -d -i "$DENTAL_ETC/backup-age.key" "$NAS/daily/$f" | tar -x -C "$WORK_T/x"
[ "$(sort "$WORK_T/x/checks.tsv")" = "$original" ] || fail "확인표가 DB와 다름"
{ grep -qx 'kind=daily' "$WORK_T/x/manifest.txt" && grep -qx 'app_version=1.0.0-test' "$WORK_T/x/manifest.txt"; } || fail "manifest"
listing="$(tar -tf "$WORK_T/x/config.tar")"
{ grep -q <<<"$listing" 'secrets.env$' && grep -q <<<"$listing" 'root.crt$'; } || fail "설정 묶음 내용: $listing"
if grep -qE <<<"$listing" 'backup-age.key|messenger-relay.key|backup-nas.env'; then fail "설정 묶음에 금지 파일"; fi
toc="$(db_run "$DB_SUPERUSER" postgres pg_restore -l <"$WORK_T/x/db.dump")"
if grep -qE <<<"$toc" 'TABLE DATA (photo|patient) |TABLE DATA messenger (queue_entry|notice|notice_ack|reception_item|round_item|todo_phrase_day|todo_word_day|todo_word_hidden) '; then fail "사진·환자·대기 순번·공지 데이터가 백업에 들어감"; fi
grep -q <<<"$toc" 'TABLE DATA core staff ' || fail "직원 데이터가 백업에 없음"
ok "P17: 열쇠 없이 못 엶·평문 없음, 확인표 = DB, 설정 묶음에 백업 열쇠·메신저 개인키·NAS 계정 없음, 사진·대기 순번 데이터 없음"

# 3. 금지 열쇠가 설정 목록에 적히면 백업 실패(기록 남김)
cp "$BACKUP_CONFIG_LIST" "$WORK_T/list.bak"
echo '@DENTAL_ETC@/messenger-relay.key' >>"$BACKUP_CONFIG_LIST"
if out="$("$OPS/backup.sh" 2>&1)"; then fail "금지 열쇠가 있는데 백업됨"; fi
cp "$WORK_T/list.bak" "$BACKUP_CONFIG_LIST"
[[ "$(sqlt "SELECT ok || '|' || message FROM ops.backup_run ORDER BY id DESC LIMIT 1")" == "false|NAS 백업 실패(열쇠 확인)"* ]] || fail "금지 열쇠 실패 기록"
ok "설정 목록에 메신저 중계 개인키가 적히면 백업하지 않고 실패 기록"

# 4. P9: NAS 연결 끊김(닫힌 포트) → 바로 실패 기록 → 경고, 다시 연결되면 경고 사라짐
port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"
printf 'NAS_TYPE=smb\nNAS_HOST=127.0.0.1\nNAS_PORT=%s\nNAS_SHARE=x\n' "$port" >"$DENTAL_ETC/backup-nas.env"
if out="$("$OPS/backup.sh" --kind daily 2>&1)"; then fail "NAS가 끊겼는데 성공"; fi
[[ "$(printf '%s' "$out" | tail -n 1)" == "NAS 백업 실패(NAS 연결): NAS에 연결할 수 없습니다(주소 127.0.0.1, 포트 $port)"* ]] || fail "끊김 문구: $out"
[ "$(sqlt "SELECT last_ok FROM ops.backup_status()")" = "f" ] || fail "마지막 실행 실패가 상태에 안 보임"
[[ "$(sqlt "SELECT ok || '|' || message FROM ops.backup_warning()")" == "false|NAS 백업 실패"* ]] || fail "끊김 경고 없음: $(sqlt "SELECT message FROM ops.backup_warning()")"
# NAS에 쓸 수 없음(폴더 자리가 파일) → 실패
printf 'NAS_TYPE=dir\nNAS_PATH=%s\n' "$WORK_T/nas-file/x" >"$DENTAL_ETC/backup-nas.env"
: >"$WORK_T/nas-file"
if "$OPS/backup.sh" >/dev/null 2>&1; then fail "쓸 수 없는 NAS인데 성공"; fi
[[ "$(sqlt "SELECT message FROM ops.backup_run ORDER BY id DESC LIMIT 1")" == *"NAS 폴더에 쓸 수 없습니다"* ]] || fail "쓰기 실패 문구"
nas_dir
# 호스트 감시(ops-agent.sh)도 1분 안에 '연결됨'을 기록한다(앞선 시험이 남긴 '끊김' 기록과 상관없이)
printf '%s\n' "INSERT INTO ops.health_snapshot (metrics) VALUES ('{\"agent\": \"ops-agent\", \"nas\": {\"connected\": true}}')" | db_psql ops_writer "$DB_NAME" >/dev/null
"$OPS/backup.sh" >/dev/null 2>&1 || fail "다시 연결 뒤 백업 실패"
[ "$(sqlt "SELECT last_ok FROM ops.backup_status()")" = "t" ] || fail "다시 성공했는데 상태가 실패"
[ "$(sqlt "SELECT ok || '|' || message FROM ops.backup_warning()")" = "true|백업 정상" ] || fail "다시 성공했는데 경고가 남음: $(sqlt "SELECT message FROM ops.backup_warning()")"
ok "P9: NAS 끊김·쓰기 불가 → 실패 기록·빨간 경고, 다시 연결 후 성공하면 경고 사라짐"

# 5. 보관 규칙(8.2): daily 30일(최근 3개는 남김), monthly 12개, yearly 3년. 날짜는 오늘(서울) 기준으로 만든다
today="$(TZ=Asia/Seoul date +%Y%m%d)"
ago() { date -d "${today:0:4}-${today:4:2}-${today:6:2} -$1 days" +%Y%m%d; }
month_ago() { date -d "${today:0:4}-${today:4:2}-15 -$1 months" +%Y%m; }
touch_fake() { printf 'x' >"$NAS/$1/$2" && printf 'x  %s\n' "$2" >"$NAS/$1/$2.sha256"; }
for n in 300 32 30 29 12; do touch_fake daily "dental-$(ago "$n")-020000-daily.tar.age"; done
for n in $(seq 1 13); do touch_fake monthly "dental-$(month_ago "$n").tar.age"; done
for n in 1 2 3 4; do touch_fake yearly "dental-$((${today:0:4} - n)).tar.age"; done
BACKUP_TODAY="$today" "$OPS/backup.sh" --kind daily >/dev/null 2>&1 || fail "보관 규칙 시험 백업 실패"
daily="$(find "$NAS/daily" -name '*.tar.age' -printf '%f\n' | sort | cut -c8-15 | uniq | paste -sd' ' -)"
[ "$daily" = "$(ago 29) $(ago 12) $today" ] || fail "daily 보관(30일): $daily"
[ "$(find "$NAS/monthly" -name '*.tar.age' | wc -l)" -eq 12 ] || fail "monthly 12개 아님: $(find "$NAS/monthly" -name '*.tar.age' | wc -l)"
{ [ ! -e "$NAS/monthly/dental-$(month_ago 12).tar.age" ] && [ ! -e "$NAS/monthly/dental-$(month_ago 12).tar.age.sha256" ] && [ -e "$NAS/monthly/dental-$(month_ago 11).tar.age" ]; } || fail "monthly: 오래된 것부터 지워지지 않음"
yearly="$(find "$NAS/yearly" -name '*.tar.age' -printf '%f\n' | sort | cut -c8-11 | paste -sd' ' -)"
[ "$yearly" = "$((${today:0:4} - 2)) $((${today:0:4} - 1)) ${today:0:4}" ] || fail "yearly 보관(3년): $yearly"
# 최근 3개는 날짜가 오래돼도 남긴다(백업이 오래 실패했을 때 마지막 사본을 지우지 않게)
mkdir -p "$WORK_T/nas3/daily" "$WORK_T/nas3/monthly" "$WORK_T/nas3/yearly"
(
  # shellcheck source-path=SCRIPTDIR source=../lib/nas.sh
  . "$OPS/lib/nas.sh"
  NAS_DIR="$WORK_T/nas3"
  for n in 400 399 398 397; do printf 'x' >"$NAS_DIR/daily/dental-$(ago "$n")-020000-daily.tar.age"; done
  nas_prune "$today" >/dev/null
  [ "$(nas_list daily | cut -c8-15 | paste -sd' ' -)" = "$(ago 399) $(ago 398) $(ago 397)" ]
) || fail "최근 3개 보존"
ok "보관 규칙: daily 최근 30일, monthly 12개, yearly 3년(올해 포함), 백업이 오래 끊겨도 최근 3개는 남김"
# 가짜 daily 정리(뒤 시험은 진짜 최신 파일을 쓴다)
find "$NAS/daily" -name "dental-$(ago 29)-*" -delete
find "$NAS/daily" -name "dental-$(ago 12)-*" -delete

# 6. P10: 월 1회 복원 시험 → 임시 DB 복원·확인표 일치·임시 DB 삭제·기록
out="$("$OPS/restore-test.sh" 2>&1)" || fail "복원 시험 실패: $out"
[[ "$(printf '%s' "$out" | tail -n 1)" == "복원 시험 통과: daily/$(latest) — 표 "*"개 행 수·잔여 합계 일치"* ]] || fail "복원 시험 요약: $out"
[ "$(sqlt "SELECT ok || '|' || source || '|' || (details ->> 'file') FROM ops.restore_test ORDER BY id DESC LIMIT 1")" = "true|nas|daily/$(latest)" ] || fail "복원 시험 기록"
db_exists dental_bk_t_restore_test && fail "임시 DB가 남음"
ok "P10: NAS 최신본을 임시 DB에 복원 → 확인표(표별 행 수·잔여 합계) 일치 → 임시 DB 삭제 → ops.restore_test 성공"

# 7. 손상된 백업 → 복원 시험 실패 경고(체크섬), 체크섬까지 맞춘 변조 → 복호화 실패, 확인표 불일치 → 실패
f="$(latest)"
cp "$NAS/daily/$f" "$WORK_T/good.age"
# 200번째 바이트를 반드시 다른 값으로(원래 값과 XOR — 같은 값을 덮어써 '손상'이 안 되는 일이 없게)
python3 -c 'import sys; p=sys.argv[1]; b=bytearray(open(p,"rb").read()); b[200]^=0xFF; open(p,"wb").write(b)' "$NAS/daily/$f"
cmp -s "$NAS/daily/$f" "$WORK_T/good.age" && fail "손상 만들기 실패"
if out="$("$OPS/restore-test.sh" 2>&1)"; then fail "손상 파일인데 통과"; fi
[[ "$(sqlt "SELECT ok || '|' || (details ->> 'message') FROM ops.restore_test ORDER BY id DESC LIMIT 1")" == "false|복원 시험 실패(체크섬): 백업 파일이 손상되었습니다"* ]] || fail "손상 기록"
(cd "$NAS/daily" && sha256sum "$f" >"$f.sha256")
if "$OPS/restore-test.sh" >/dev/null 2>&1; then fail "변조 파일인데 통과"; fi
[[ "$(sqlt "SELECT details ->> 'message' FROM ops.restore_test ORDER BY id DESC LIMIT 1")" == "복원 시험 실패(복호화)"* ]] || fail "변조 기록"
# 확인표가 다른 백업(풀어서 한 줄 바꾸고 다시 암호화)
mkdir "$WORK_T/y" && age -d -i "$DENTAL_ETC/backup-age.key" "$WORK_T/good.age" | tar -x -C "$WORK_T/y"
sed -i 's/^\(rows:core.staff\t\).*/\1999/' "$WORK_T/y/checks.tsv"
tar -C "$WORK_T/y" -cf - manifest.txt checks.tsv db.dump config.tar | age -R "$DENTAL_ETC/backup-age.pub" -o "$NAS/daily/$f"
(cd "$NAS/daily" && sha256sum "$f" >"$f.sha256")
if "$OPS/restore-test.sh" >/dev/null 2>&1; then fail "확인표가 다른데 통과"; fi
[[ "$(sqlt "SELECT details ->> 'mismatch' FROM ops.restore_test ORDER BY id DESC LIMIT 1")" == *"rows:core.staff: 백업 999"* ]] || fail "불일치 내용 기록"
cp "$WORK_T/good.age" "$NAS/daily/$f" && (cd "$NAS/daily" && sha256sum "$f" >"$f.sha256")
"$OPS/restore-test.sh" >/dev/null 2>&1 || fail "되돌린 뒤 복원 시험 실패"
ok "P10: 손상(체크섬)·변조(복호화)·확인표 불일치 → 복원 시험 실패 기록(경고), 되돌리면 통과"

# 8. O12: 틀린 열쇠 → 아무것도 바꾸지 않고 중단
age-keygen -o "$WORK_T/wrong.key" 2>/dev/null
dbs_before="$(sqla "SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database")"
checks_before="$(checks_now)"
if out="$("$OPS/restore.sh" --from latest --key-file "$WORK_T/wrong.key" --yes 2>&1)"; then fail "틀린 열쇠로 복원됨"; fi
grep -q <<<"$out" '열쇠가 맞지 않습니다. 아무것도 바꾸지 않고 멈춥니다' || fail "틀린 열쇠 문구: $out"
{ [ "$(checks_now)" = "$checks_before" ] && [ "$dbs_before" = "$(sqla "SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database")" ]; } || fail "틀린 열쇠인데 DB가 바뀜"
ok "O12: 틀린 열쇠 → 중단, DB·DB 목록 그대로"

# 9. O13: 서버에 열쇠 파일이 없을 때 종이 열쇠를 손으로 입력(소문자·띄어쓰기 섞어도) → 시험 복원 통과
paper="$(grep '^AGE-SECRET-KEY-' "$DENTAL_ETC/backup-age.key")"
typed="$(printf '%s' "$paper" | tr '[:upper:]' '[:lower:]' | sed 's/.\{8\}/& /g')"
mv "$DENTAL_ETC/backup-age.key" "$WORK_T/key.away"
out="$(printf '%s\n' "$typed" | "$OPS/restore.sh" --from latest --dry-run 2>&1)" || fail "종이 열쇠 시험 복원 실패: $out"
{ grep -q <<<"$out" '종이 열쇠로 풀었습니다' && grep -q <<<"$out" '시험 복원 통과'; } || fail "종이 열쇠 문구: $out"
if printf 'AGE-SECRET-KEY-1WRONG\n' | "$OPS/restore.sh" --from latest --dry-run >/dev/null 2>&1; then fail "틀린 종이 열쇠로 통과"; fi
mv "$WORK_T/key.away" "$DENTAL_ETC/backup-age.key"
db_exists dental_bk_t_restore_dry && fail "시험 복원 임시 DB가 남음"
ok "O13: 종이 열쇠 손 입력(소문자·띄어쓰기 허용)으로 시험 복원 통과, 틀린 종이 열쇠는 거부, 실제 DB 그대로"

# 10. O11: 직원 1명을 지우고(가짜 데이터) 이름 하나를 바꾼 뒤 복원 → 원래대로, 복원 전 현재 상태도 먼저 백업
victim="$(sqlt "SELECT id FROM core.staff ORDER BY hire_date LIMIT 1")"
sqlt "SET session_replication_role = replica; DELETE FROM leave.ledger WHERE staff_id = '$victim'; DELETE FROM core.staff WHERE id = '$victim'; UPDATE core.staff SET name = '바뀐이름' WHERE id = (SELECT id FROM core.staff ORDER BY id LIMIT 1)" >/dev/null
[ "$(checks_now)" != "$original" ] || fail "훼손이 확인표에 안 보임"
src="$NAS/daily/$(latest)"
out="$("$OPS/restore.sh" --from "$src" --yes 2>&1)" || fail "복원 실패: $out"
grep -q <<<"$out" '복원 완료' || fail "복원 문구: $out"
[ "$(sqlt "SELECT count(*) FROM core.staff WHERE id = '$victim'")" = "1" ] || fail "지운 직원이 돌아오지 않음"
[ "$(sqlt "SELECT count(*) FROM core.staff WHERE name = '바뀐이름'")" = "0" ] || fail "바뀐 이름이 그대로"
# 복원한 DB의 확인표 = 그 백업의 확인표(복원 직전 백업·복원 시험 기록 행만큼 ops 표는 다를 수 있어 백업 파일 기준으로 본다)
mkdir "$WORK_T/z" && age -d -i "$DENTAL_ETC/backup-age.key" "$src" | tar -x -C "$WORK_T/z"
[ "$(sort "$WORK_T/z/checks.tsv")" = "$(checks_now)" ] || fail "복원 뒤 확인표가 백업과 다름"
old="$(sqla "SELECT datname FROM pg_database WHERE datname LIKE 'dental_bk_t_before_%'")"
[ -n "$old" ] || fail "복원 전 DB가 남지 않음"
[ "$(sqla "SELECT has_database_privilege('app_login', '$DB_NAME', 'CONNECT') AND NOT has_database_privilege('public', '$DB_NAME', 'CONNECT')")" = "t" ] || fail "복원 DB 접속 권한"
[ "$(printf '%s\n' "SHOW timezone" | db_psql app_login "$DB_NAME")" = "Asia/Seoul" ] || fail "복원 DB 시간대"
# 메신저 역할: 자기 표 + 대기실 TV 경로(SET ROLE r_display → v_queue_display). core 권한은 없음(0018)
printf '%s\n' "SELECT count(*) FROM messenger.queue_entry" | db_psql messenger_app "$DB_NAME" >/dev/null || fail "복원 뒤 메신저 역할 권한"
printf '%s\n' "SET ROLE r_display; SELECT count(*) FROM messenger.v_queue_display" | db_psql messenger_app "$DB_NAME" >/dev/null || fail "복원 뒤 메신저 대기실 TV 경로(r_display)"
if printf '%s\n' "SELECT count(*) FROM core.v_staff_directory" | db_psql messenger_app "$DB_NAME" >/dev/null 2>&1; then fail "복원 뒤 메신저가 core를 읽음(0018에서 거둠)"; fi
# 메신저 자리 목록(0020): 복원 뒤에도 뷰로 읽히고, 가짜 시드 자리(체어 1~3·진료실 1~2·상담실·데스크·원장실)와 고유 색인이 그대로
[ "$(printf '%s\n' "SELECT count(*) FROM messenger.v_place_directory" | db_psql messenger_app "$DB_NAME")" -ge 8 ] || fail "복원 뒤 메신저 자리 목록(v_place_directory)"
[ "$(sqlt "SELECT count(*) FROM pg_indexes WHERE schemaname = 'core' AND indexname = 'device_place_location_unique'")" = "1" ] || fail "복원 뒤 자리 위치 고유 색인"
# 메신저 M2(0021): 기본 채널 4개와 사람 목록 뷰가 복원 뒤에도 메신저 역할로 읽힘
[ "$(printf '%s\n' "SELECT count(*) FROM messenger.channel" | db_psql messenger_app "$DB_NAME")" = "4" ] || fail "복원 뒤 메신저 기본 채널"
printf '%s\n' "SELECT count(*) FROM messenger.v_person_directory" | db_psql messenger_app "$DB_NAME" >/dev/null || fail "복원 뒤 메신저 사람 목록(v_person_directory)"
pre="$(find "$NAS/daily" -name '*-manual.tar.age' -newer "$src" | wc -l)"
[ "$pre" -ge 1 ] || fail "복원 전 현재 상태 백업이 없음"
ok "O11: 직원 삭제·이름 변경 → 복원 → 원래대로(확인표 = 백업), 복원 전 자동 백업, 이전 DB 보존, 접속 권한·시간대 그대로"

# 11. 이전 DB 지우기, 새 서버 복원(--with-config): 비밀값·인증서 루트 되살리고 DB 비밀번호 맞춤
"$OPS/restore.sh" --drop-old --yes >/dev/null || fail "--drop-old 실패"
[ -z "$(sqla "SELECT datname FROM pg_database WHERE datname LIKE 'dental_bk_t_before_%'")" ] || fail "이전 DB가 남음"
cp "$DENTAL_ETC/secrets.env" "$WORK_T/secrets.orig"
rm -f "$DENTAL_ETC/secrets.env" "$WORK_T/caddy/pki/authorities/local/root.crt"
"$OPS/restore.sh" --from "$src" --key-file "$DENTAL_ETC/backup-age.key" --with-config --no-pre-backup --yes >/dev/null 2>&1 || fail "--with-config 복원 실패"
cmp -s "$DENTAL_ETC/secrets.env" "$WORK_T/secrets.orig" || fail "비밀값이 되살아나지 않음"
[ "$(stat -c '%a %U' "$DENTAL_ETC/secrets.env")" = "600 root" ] || fail "되살린 비밀값 권한"
[ -f "$WORK_T/caddy/pki/authorities/local/root.crt" ] || fail "인증서 루트가 되살아나지 않음"
printf '%s\n' "SELECT 1" | db_psql app_login "$DB_NAME" >/dev/null || fail "되살린 비밀번호로 app_login 접속 안 됨"
"$OPS/restore.sh" --drop-old --yes >/dev/null
ok "새 서버 복원: 설정 묶음(비밀값 600 root·인증서 루트) 되살림 + DB 비밀번호 맞춤, 메신저 개인키는 종이 복구 코드로(백업에 없음)"

# 12. 대시보드 '지금 백업'·'지금 복원 시험' → 명령 대기열 실행기가 진짜 스크립트를 실행
export OPS_DB_URL="postgres://ops_writer:dev-only-ops-writer@$DB_TEST_HOST:$DB_TEST_PORT/$DB_NAME"
id1="$(sqlt "INSERT INTO ops.command_queue (command) VALUES ('backup_now') RETURNING id")"
id2="$(sqlt "INSERT INTO ops.command_queue (command) VALUES ('restore_test_now') RETURNING id")"
LOCK_FILE="$WORK_T/runner.lock" "$OPS/command-runner.sh"
[[ "$(sqlt "SELECT ok || '|' || message FROM ops.command_queue WHERE id = $id1")" == "true|NAS 백업 완료 "*"(manual,"* ]] || fail "지금 백업: $(sqlt "SELECT message FROM ops.command_queue WHERE id = $id1")"
[[ "$(sqlt "SELECT ok || '|' || message FROM ops.command_queue WHERE id = $id2")" == "true|복원 시험 통과: "* ]] || fail "지금 복원 시험: $(sqlt "SELECT message FROM ops.command_queue WHERE id = $id2")"
ok "대시보드 '지금 백업'·'지금 복원 시험' → 실행기가 backup.sh·restore-test.sh 실행, 결과 한 줄 기록"

echo "결과: ${passed}개 통과"
