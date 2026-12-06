#!/usr/bin/env bash
# 호스트 감시(ops-agent.sh)·명령 대기열 실행기(command-runner.sh) 시험 (ToDo 6.1·6.6, O5).
# 가짜 /proc·/sys·NAS 설정으로 수집값을 확인하고, 미리보기 DB(dental_preview)에 ops_writer로 실제 기록해 본다.
#   pnpm db:up && pnpm db:preview --reset && ops/test/agent.test.sh
# 환경: OPS_DB_URL(ops_writer), MIGRATOR_URL(확인용) — 기본은 개발용 DB(127.0.0.1:55432)
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
listener=""
cleanup() {
  [ -n "$listener" ] && kill "$listener" 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT
export OPS_DB_URL="${OPS_DB_URL:-postgres://ops_writer:dev-only-ops-writer@127.0.0.1:55432/dental_preview}"
MIGRATOR_URL="${MIGRATOR_URL:-postgres://migrator:dev-only-migrator@127.0.0.1:55432/dental_preview}"
export DENTAL_ETC="$WORK/etc" PROC_ROOT="$WORK/proc" SYS_ROOT="$WORK/sys" DATA_PATH="$WORK" CPU_SAMPLE_SECONDS=0
export NAS_SPACE_FILE="$WORK/nas-space" REBOOT_FILE="$WORK/reboot-required" COMPOSE_FILE="$WORK/none.yml" LOCK_FILE="$WORK/runner.lock"
export OPS_AGENT_STATE_FILE="$WORK/last-state" OPS_AGENT_TRIGGER_DIR="$WORK/agent-trigger" OPS_AGENT_LOCK="$WORK/agent.lock"
export COMMAND_TRIGGER_DIR="$WORK/commands" KEEPALIVE_SECONDS=999999
mkdir -p "$OPS_AGENT_TRIGGER_DIR" "$COMMAND_TRIGGER_DIR"

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }
sqlm() { psql "$MIGRATOR_URL" -X -q -At -v ON_ERROR_STOP=1 -c "$1"; }
jget() { python3 -c 'import json,sys; d=json.loads(sys.argv[1]); [d:=d[k] if d is not None else None for k in sys.argv[2].split(".")]; print(json.dumps(d))' "$1" "$2"; }

echo "호스트 감시·명령 실행기 시험"

# 가짜 /proc·/sys
mkdir -p "$PROC_ROOT" "$SYS_ROOT/class/thermal/thermal_zone0" "$SYS_ROOT/class/thermal/thermal_zone1" "$DENTAL_ETC"
printf 'cpu  100 0 100 800 0 0 0 0 0 0\n' >"$PROC_ROOT/stat"
printf 'MemTotal:       16000000 kB\nMemFree:         1000000 kB\nMemAvailable:   10000000 kB\n' >"$PROC_ROOT/meminfo"
printf '273600.55 1000.00\n' >"$PROC_ROOT/uptime"
printf '45000\n' >"$SYS_ROOT/class/thermal/thermal_zone0/temp"
printf '51600\n' >"$SYS_ROOT/class/thermal/thermal_zone1/temp"

# 1. 수집값(--dry-run): JSON, 메모리·켜진 시간·온도(가장 높은 값)·디스크
out="$("$OPS/ops-agent.sh" --dry-run)"
python3 -c 'import json,sys; json.loads(sys.argv[1])' "$out" || fail "JSON이 아님: $out"
[ "$(jget "$out" memory.percent)" = "38" ] || fail "메모리 % $(jget "$out" memory.percent)"
[ "$(jget "$out" memory.total_bytes)" = "16384000000" ] || fail "메모리 전체 $(jget "$out" memory.total_bytes)"
[ "$(jget "$out" uptime_seconds)" = "273600" ] || fail "켜진 시간"
[ "$(jget "$out" temp.celsius)" = "52" ] || fail "온도 $(jget "$out" temp.celsius)"
[[ "$(jget "$out" disk.percent)" =~ ^[0-9]+$ ]] || fail "디스크 %"
[[ "$(jget "$out" boot_at)" =~ ^\"[0-9]{4}-[0-9]{2}-[0-9]{2}T ]] || fail "기동 시각"
ok "수집값: 메모리 38%·켜진 시간·CPU 온도(가장 높은 것 52°C)·디스크·기동 시각, JSON 형식"

# 2. 값을 못 얻는 항목은 null(NAS 설정 없음·인증서 없음·컨테이너 없음), 재부팅 필요 표시
[ "$(jget "$out" nas.connected)" = "null" ] || fail "NAS 설정이 없는데 값이 있음"
[ "$(jget "$out" containers.running)" = "null" ] || fail "컨테이너 값"
[ "$(jget "$out" updates.reboot_required)" = "false" ] || fail "재부팅 필요 기본값"
touch "$REBOOT_FILE"
[ "$(jget "$("$OPS/ops-agent.sh" --dry-run)" updates.reboot_required)" = "true" ] || fail "재부팅 필요 감지"
rm -f "$REBOOT_FILE"
ok "못 얻은 값은 null(화면에 '기록 없음'), 재부팅 필요 파일 감지"

# 3. NAS: 설치 때 입력한 주소·포트에 닿으면 연결됨, 안 닿으면 끊김. 여유 공간은 backup.sh가 남긴 파일
port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"
python3 -c 'import socket,sys,time; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1",int(sys.argv[1]))); s.listen(5); time.sleep(120)' "$port" &
listener=$!
sleep 0.5
printf 'NAS_TYPE=smb\nNAS_HOST=127.0.0.1\nNAS_PORT=%s\n' "$port" >"$DENTAL_ETC/backup-nas.env"
printf '%s %s\n' $((900 * 2 ** 30)) $((2 * 2 ** 40)) >"$NAS_SPACE_FILE"
out="$("$OPS/ops-agent.sh" --dry-run)"
[ "$(jget "$out" nas.connected)" = "true" ] || fail "NAS 연결됨으로 안 나옴: $out"
[ "$(jget "$out" nas.free_bytes)" = "$((900 * 2 ** 30))" ] || fail "NAS 여유 공간"
kill "$listener"
wait "$listener" 2>/dev/null || true
listener=""
[ "$(jget "$("$OPS/ops-agent.sh" --dry-run)" nas.connected)" = "false" ] || fail "NAS를 끊었는데 연결됨"
ok "NAS 연결됨/끊김(설치 때 입력한 주소·포트), 여유 공간"

# 4. DB 기록: ops_writer로 한 줄, DB 크기는 DB가 더함 → 대시보드의 NAS 연결 함수가 '끊김'을 읽음
before="$(sqlm "SELECT count(*) FROM ops.health_snapshot")"
"$OPS/ops-agent.sh"
[ "$(sqlm "SELECT count(*) FROM ops.health_snapshot")" -eq $((before + 1)) ] || fail "기록이 늘지 않음"
[ "$(sqlm "SELECT (metrics ->> 'db_bytes')::bigint > 0 FROM ops.health_snapshot ORDER BY id DESC LIMIT 1")" = "t" ] || fail "DB 크기 없음"
[ "$(sqlm "SELECT ops.nas_connected()")" = "f" ] || fail "ops.nas_connected()가 끊김을 못 읽음"
[ "$(sqlm "SELECT metrics ->> 'agent' FROM ops.health_snapshot ORDER BY id DESC LIMIT 1")" = "ops-agent" ] || fail "기록 출처"
ok "ops_writer로 ops.health_snapshot에 기록(DB 크기 포함) → NAS 끊김을 대시보드 함수가 읽음"

# 4b. 상태가 같으면 다시 쓰지 않고, 화면 알림(force)이나 상태가 바뀌면 한 줄 더
same="$(sqlm "SELECT count(*) FROM ops.health_snapshot")"
"$OPS/ops-agent.sh"
[ "$(sqlm "SELECT count(*) FROM ops.health_snapshot")" = "$same" ] || fail "같은 상태를 또 기록"
printf '1\n' >"$OPS_AGENT_TRIGGER_DIR/force-test"
"$OPS/ops-agent.sh"
[ "$(sqlm "SELECT count(*) FROM ops.health_snapshot")" = "$((same + 1))" ] || fail "화면 알림인데 기록하지 않음"
[ -z "$(find "$OPS_AGENT_TRIGGER_DIR" -mindepth 1 -print -quit)" ] || fail "화면 알림 파일이 남음"
touch "$REBOOT_FILE"
"$OPS/ops-agent.sh"
[ "$(sqlm "SELECT count(*) FROM ops.health_snapshot")" = "$((same + 2))" ] || fail "재부팅 필요가 바뀌었는데 기록하지 않음"
[ "$(sqlm "SELECT metrics -> 'updates' ->> 'reboot_required' FROM ops.health_snapshot ORDER BY id DESC LIMIT 1")" = "true" ] || fail "재부팅 필요 기록"
rm -f "$REBOOT_FILE"
ok "같은 상태는 다시 쓰지 않고, 화면 알림·상태 변화만 한 줄"

# 5. 명령 실행기: 허용 목록 스크립트만, 결과 기록(O5)
scripts="$WORK/scripts" && mkdir -p "$scripts"
printf '#!/bin/sh\necho "준비 중"\necho "NAS 백업 완료 42MB(가짜)"\n' >"$scripts/backup.sh"
chmod +x "$scripts/backup.sh"
export OPS_SCRIPTS_DIR="$scripts"
id1="$(sqlm "INSERT INTO ops.command_queue (command) VALUES ('backup_now') RETURNING id")"
id2="$(sqlm "INSERT INTO ops.command_queue (command) VALUES ('restore_test_now') RETURNING id")"
"$OPS/command-runner.sh"
[ "$(sqlm "SELECT ok || '|' || message FROM ops.command_queue WHERE id = $id1")" = "true|NAS 백업 완료 42MB(가짜)" ] || fail "지금 백업 결과: $(sqlm "SELECT ok, message FROM ops.command_queue WHERE id = $id1")"
[[ "$(sqlm "SELECT ok || '|' || message FROM ops.command_queue WHERE id = $id2")" == "false|아직 준비되지 않은 명령입니다(restore-test.sh"* ]] || fail "없는 스크립트 처리"
[ "$(sqlm "SELECT count(*) FROM ops.command_queue WHERE id IN ($id1, $id2) AND picked_at IS NOT NULL AND finished_at IS NOT NULL")" = "2" ] || fail "꺼냄·끝 시각"
ok "지금 백업 → 허용 스크립트 실행·마지막 줄 기록, 스크립트가 없으면 '준비되지 않음'으로 실패 기록"

# 6. 실패한 스크립트는 끝 상태와 함께 실패 기록, 다시 돌려도 이미 처리한 명령은 다시 실행하지 않음
printf '#!/bin/sh\necho "NAS 연결 실패(가짜)" >&2\nexit 3\n' >"$scripts/backup.sh"
id3="$(sqlm "INSERT INTO ops.command_queue (command) VALUES ('backup_now') RETURNING id")"
"$OPS/command-runner.sh"
[ "$(sqlm "SELECT ok || '|' || message FROM ops.command_queue WHERE id = $id3")" = "false|실패(끝 상태 3): NAS 연결 실패(가짜)" ] || fail "실패 기록"
"$OPS/command-runner.sh"
[ "$(sqlm "SELECT count(*) FROM ops.command_queue WHERE id = $id1 AND message = 'NAS 백업 완료 42MB(가짜)'")" = "1" ] || fail "다시 실행됨"
ok "스크립트 실패 → 실패·끝 상태 기록, 처리한 명령은 다시 실행하지 않음"

# 7. 허용 목록 밖 명령: DB가 받지 않고, 실행기도 스크립트로 바꿔 주지 않음(O5)
if sqlm "INSERT INTO ops.command_queue (command) VALUES ('rm -rf /')" >/dev/null 2>&1; then fail "DB가 허용 목록 밖 명령을 받음"; fi
# shellcheck disable=SC2016
if bash -c 'OPS_SCRIPTS_DIR=/x; eval "$(sed -n "/^allowed_script()/,/^}/p" "$1")"; allowed_script shutdown' _ "$OPS/command-runner.sh" >/dev/null 2>&1; then fail "실행기 허용 목록에 shutdown"; fi
ok "허용 목록 밖 명령은 DB가 거부하고 실행기 허용 목록에도 없음(O5)"

# 8. 실행 중에 들어온 명령도 같은 실행에서 처리하고, 알림 파일은 대기열이 빈 뒤에 지운다
cat >"$scripts/backup.sh" <<EOF
#!/bin/sh
psql "$MIGRATOR_URL" -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO ops.command_queue (command) VALUES ('restore_test_now')"
echo started
sleep 0.2
echo "NAS 백업 완료 중첩"
EOF
chmod +x "$scripts/backup.sh"
printf 'x\n' >"$COMMAND_TRIGGER_DIR/q-during"
id4="$(sqlm "INSERT INTO ops.command_queue (command) VALUES ('backup_now') RETURNING id")"
"$OPS/command-runner.sh"
[ "$(sqlm "SELECT ok || '|' || message FROM ops.command_queue WHERE id = $id4")" = "true|NAS 백업 완료 중첩" ] || fail "중첩 백업 결과"
[ "$(sqlm "SELECT count(*) FROM ops.command_queue WHERE id > $id4 AND command = 'restore_test_now' AND finished_at IS NOT NULL")" = 1 ] || fail "실행 중 넣은 명령을 빠뜨림"
[ -z "$(find "$COMMAND_TRIGGER_DIR" -mindepth 1 -print -quit)" ] || fail "대기열이 비었는데 알림 파일이 남음"
ok "실행 중에 들어온 명령도 처리하고, 알림 파일은 빈 뒤에 지움"

# 9. 이미 돌고 있으면 두 번째 실행은 스크립트를 또 부르지 않는다
cat >"$scripts/backup.sh" <<EOF
#!/bin/sh
echo x >>"$WORK/count"
sleep 0.5
echo ok
EOF
chmod +x "$scripts/backup.sh"
: >"$WORK/count"
sqlm "INSERT INTO ops.command_queue (command) VALUES ('backup_now')" >/dev/null
"$OPS/command-runner.sh" &
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -s "$WORK/count" ] && break
  sleep 0.05
done
[ -s "$WORK/count" ] || fail "첫 실행이 스크립트에 들어가지 않음"
"$OPS/command-runner.sh"
wait
[ "$(wc -l <"$WORK/count")" = 1 ] || fail "겹쳐 실행되어 스크립트가 $(wc -l <"$WORK/count")번"
ok "이미 실행 중이면 나중 호출은 바로 끝나고 명령은 한 번만"

echo "결과: ${passed}개 통과"
