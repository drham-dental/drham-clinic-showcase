#!/usr/bin/env bash
# 호스트 감시 (ToDo 6.1). 켠 뒤 한 번, 그 다음 30분마다, 그리고 원장이 서버 상태 화면을 열 때 실행한다.
# 디스크·NAS·컨테이너 등 상태가 직전 기록과 같고 마지막 기록이 60분 안이면 DB에 줄을 넣지 않는다.
# 대시보드 서버 상태 카드(6.2)와 경고(6.7)는 이 기록을 읽는다(apps/api/src/services/health.ts).
#
#   sudo ops/ops-agent.sh             수집 → 상태가 바뀌었거나 60분이 지났거나 화면에서 깨웠으면 DB에 기록
#   sudo ops/ops-agent.sh --dry-run   수집한 값(JSON)만 화면에 출력
#
# 수집: CPU·메모리·서버 디스크 사용률, CPU 온도, 켜진 시간·마지막 기동 시각, 시간 동기화, 디스크 SMART,
#       원내 NAS 연결(·여유 공간), 컨테이너 수, 내부 인증서 남은 날, 보안 업데이트 대기·재부팅 필요, DB 크기(기록할 때 DB가 계산).
# 값을 못 얻은 항목은 null로 남긴다(화면에 '기록 없음'). 정전 뒤 기동 점검 결과는 boot-check.sh가 따로 남긴다.
# SSD가 NVMe든 SATA든 같은 방법: 디스크 이름을 고정하지 않고 '/'가 올라간 실제 디스크를 찾는다.
#
# 환경(시험할 때 바꿈): DENTAL_ETC, PROC_ROOT(/proc), SYS_ROOT(/sys), DATA_PATH(/var/lib/dental), CPU_SAMPLE_SECONDS(1),
#   NAS_SPACE_FILE(backup.sh가 남기는 'free total' 바이트), CERT_FILE(내부 인증서), REBOOT_FILE, COMPOSE_FILE,
#   OPS_DB_URL(있으면 psql로 직접, 없으면 docker compose의 db 컨테이너에서 ops_writer로)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR source=lib/keys.sh
. "$HERE/lib/keys.sh"

PROC_ROOT="${PROC_ROOT:-/proc}"
SYS_ROOT="${SYS_ROOT:-/sys}"
DATA_PATH="${DATA_PATH:-/var/lib/dental}"
CPU_SAMPLE_SECONDS="${CPU_SAMPLE_SECONDS:-1}"
NAS_ENV="${NAS_ENV:-$DENTAL_ETC/backup-nas.env}"
NAS_SPACE_FILE="${NAS_SPACE_FILE:-/var/lib/dental/nas-space}"
CERT_FILE="${CERT_FILE:-}"
REBOOT_FILE="${REBOOT_FILE:-/var/run/reboot-required}"
COMPOSE_FILE="${COMPOSE_FILE:-/opt/dental/compose.yml}"
# 직전 상태(비교용). DB의 health_snapshot 은 ops_writer 가 읽지 못하므로 호스트 파일로 둔다.
OPS_AGENT_STATE_FILE="${OPS_AGENT_STATE_FILE:-/var/lib/dental/ops-agent/last-state}"
OPS_AGENT_TRIGGER_DIR="${OPS_AGENT_TRIGGER_DIR:-/var/lib/dental/ops-agent/trigger}"
OPS_AGENT_LOCK="${OPS_AGENT_LOCK:-/run/dental-ops-agent.lock}"
# 상태가 같아도 이 초가 지나면 한 줄은 넣는다(ops.nas_connected 창 120분·감시 멈춤 90분).
KEEPALIVE_SECONDS="${KEEPALIVE_SECONDS:-3600}"

# 숫자·참거짓이면 그대로, 아니면 null(JSON)
num() { [[ "${1:-}" =~ ^-?[0-9]+(\.[0-9]+)?$ ]] && printf '%s' "$1" || printf 'null'; }
flag() { case "${1:-}" in true | false) printf '%s' "$1" ;; *) printf 'null' ;; esac; }

cpu_percent() {
  local a b
  read -r _ a1 a2 a3 a4 a5 a6 a7 a8 _ <"$PROC_ROOT/stat" || return 0
  a="$((a1 + a2 + a3 + a4 + a5 + a6 + a7 + a8)) $((a4 + a5))"
  sleep "$CPU_SAMPLE_SECONDS"
  read -r _ b1 b2 b3 b4 b5 b6 b7 b8 _ <"$PROC_ROOT/stat" || return 0
  b="$((b1 + b2 + b3 + b4 + b5 + b6 + b7 + b8)) $((b4 + b5))"
  # shellcheck disable=SC2086
  set -- $a $b
  local total=$(($3 - $1)) idle=$(($4 - $2))
  [ "$total" -gt 0 ] && printf '%s' $(((100 * (total - idle) + total / 2) / total))
}

mem_percent() {
  awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {if (t > 0) printf "%d %d", (100*(t-a)+t/2)/t, t*1024}' "$PROC_ROOT/meminfo" 2>/dev/null
}

disk_usage() {
  local path="$DATA_PATH"
  [ -e "$path" ] || path=/
  df -P -B1 "$path" 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5, $4}'
}

temp_celsius() {
  local max="" t f
  for f in "$SYS_ROOT"/class/thermal/thermal_zone*/temp; do
    [ -r "$f" ] || continue
    t="$(cat "$f")"
    [[ "$t" =~ ^[0-9]+$ ]] || continue
    if [ -z "$max" ] || [ "$t" -gt "$max" ]; then max="$t"; fi
  done
  [ -n "$max" ] && printf '%s' $(((max + 500) / 1000))
}

uptime_seconds() { awk '{printf "%d", $1}' "$PROC_ROOT/uptime" 2>/dev/null; }

time_sync() {
  case "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" in
    yes) printf true ;;
    no) printf false ;;
  esac
}

# '/'가 올라간 실제 디스크(LUKS·LVM 아래까지) → smartctl -H. NVMe·SATA 모두 같은 명령
smart_passed() {
  command -v smartctl >/dev/null || return 0
  local disk out
  disk="$(lsblk -lsno NAME,TYPE "$(findmnt -no SOURCE /)" 2>/dev/null | awk '$2 == "disk" {print $1; exit}')"
  [ -n "$disk" ] || return 0
  out="$(smartctl -H "/dev/$disk" 2>/dev/null || true)"
  if grep -qE 'PASSED|: OK' <<<"$out"; then printf true; elif grep -q 'FAILED' <<<"$out"; then printf false; fi
}

# 원내 NAS: 설치 때 입력한 주소의 SMB(445)·NFS(2049) 포트에 3초 안에 닿는지. 설정 파일이 없으면 null
nas_connected() {
  [ -r "$NAS_ENV" ] || return 0
  local NAS_HOST="" NAS_TYPE="" NAS_PORT=""
  # shellcheck disable=SC1090
  . "$NAS_ENV"
  [ -n "$NAS_HOST" ] || return 0
  local port="${NAS_PORT:-$([ "$NAS_TYPE" = nfs ] && echo 2049 || echo 445)}"
  if timeout 3 bash -c ": </dev/tcp/$NAS_HOST/$port" 2>/dev/null; then printf true; else printf false; fi
}

containers() {
  [ -r "$COMPOSE_FILE" ] && command -v docker >/dev/null || return 0
  local expected running
  expected="$(docker compose -f "$COMPOSE_FILE" config --services 2>/dev/null | wc -l)"
  running="$(docker compose -f "$COMPOSE_FILE" ps --status running -q 2>/dev/null | wc -l)"
  printf '%s %s' "$running" "$expected"
}

cert_days_left() {
  [ -n "$CERT_FILE" ] && [ -r "$CERT_FILE" ] || return 0
  local end
  end="$(openssl x509 -enddate -noout -in "$CERT_FILE" 2>/dev/null | cut -d= -f2)"
  [ -n "$end" ] && printf '%s' $((($(date -d "$end" +%s) - $(date +%s)) / 86400))
}

security_updates() {
  [ -x /usr/lib/update-notifier/apt-check ] || return 0
  /usr/lib/update-notifier/apt-check 2>&1 | awk -F';' 'NF == 2 {print $2}'
}

collect() {
  local cpu mem mem_total disk disk_free temp up boot_at sync smart nas nas_free="" nas_total="" run="" exp="" cert sec reboot
  cpu="$(cpu_percent || true)"
  read -r mem mem_total <<<"$(mem_percent || true)" || true
  read -r disk disk_free <<<"$(disk_usage || true)" || true
  temp="$(temp_celsius || true)"
  up="$(uptime_seconds || true)"
  boot_at=""
  [[ "$up" =~ ^[0-9]+$ ]] && boot_at="$(date -u -d "@$(($(date +%s) - up))" '+%Y-%m-%dT%H:%M:%SZ')"
  sync="$(time_sync || true)"
  smart="$(smart_passed || true)"
  nas="$(nas_connected || true)"
  [ -r "$NAS_SPACE_FILE" ] && read -r nas_free nas_total <"$NAS_SPACE_FILE"
  read -r run exp <<<"$(containers || true)" || true
  cert="$(cert_days_left || true)"
  sec="$(security_updates || true)"
  reboot=false
  [ -e "$REBOOT_FILE" ] && reboot=true
  printf '{"agent":"ops-agent","cpu":{"percent":%s},"memory":{"percent":%s,"total_bytes":%s},"disk":{"percent":%s,"free_bytes":%s},' \
    "$(num "$cpu")" "$(num "$mem")" "$(num "$mem_total")" "$(num "$disk")" "$(num "$disk_free")"
  printf '"temp":{"celsius":%s},"uptime_seconds":%s,"boot_at":%s,"time_sync":{"synchronized":%s},"smart":{"passed":%s},' \
    "$(num "$temp")" "$(num "$up")" "$([ -n "$boot_at" ] && printf '"%s"' "$boot_at" || printf null)" "$(flag "$sync")" "$(flag "$smart")"
  printf '"nas":{"connected":%s,"free_bytes":%s,"total_bytes":%s},"containers":{"running":%s,"expected":%s},' \
    "$(flag "$nas")" "$(num "$nas_free")" "$(num "$nas_total")" "$(num "$run")" "$(num "$exp")"
  printf '"cert":{"days_left":%s},"updates":{"security":%s,"reboot_required":%s}}\n' "$(num "$cert")" "$(num "$sec")" "$reboot"
}

# ops_writer로 기록. DB 크기는 DB가 직접 더한다
ops_psql() {
  if [ -n "${OPS_DB_URL:-}" ]; then
    psql "$OPS_DB_URL" -X -q -v ON_ERROR_STOP=1 "$@"
  else
    docker compose -f "$COMPOSE_FILE" exec -T db psql -X -q -v ON_ERROR_STOP=1 -U ops_writer -d "${DB_NAME:-dental}" "$@"
  fi
}

# 경고에 쓰는 상태만. CPU·켜진 시간·바이트 잔량은 매번 달라서 비교에서 뺀다.
state_key() {
  STATE_JSON="$1" python3 - <<'PY'
import json, os
m = json.loads(os.environ["STATE_JSON"])

def g(d, *ks):
    for k in ks:
        if not isinstance(d, dict):
            return None
        d = d.get(k)
    return d

nas = g(m, "nas") or {}
free, total = nas.get("free_bytes"), nas.get("total_bytes")
nas_space = None
if isinstance(free, (int, float)) and isinstance(total, (int, float)) and not isinstance(free, bool) and total > 0:
    nas_space = "low" if free / total < 0.1 else "ok"
temp = g(m, "temp", "celsius")
mem = g(m, "memory", "percent")
up = m.get("uptime_seconds")
# 켜진 시각은 초마다 흔들리지 않게 시간 단위만. 재부팅이면 0으로 떨어져 상태가 바뀐다.
uptime_hour = None if not isinstance(up, (int, float)) or isinstance(up, bool) else int(up // 3600)
key = {
    "disk": g(m, "disk", "percent"),
    "smart": g(m, "smart", "passed"),
    "nas": nas.get("connected"),
    "nas_space": nas_space,
    "containers": [g(m, "containers", "running"), g(m, "containers", "expected")],
    "time_sync": g(m, "time_sync", "synchronized"),
    "cert": g(m, "cert", "days_left"),
    "security": g(m, "updates", "security"),
    "reboot": g(m, "updates", "reboot_required"),
    "uptime_hour": uptime_hour,
    "temp_hot": None if not isinstance(temp, (int, float)) or isinstance(temp, bool) else temp > 85,
    "memory_high": None if not isinstance(mem, (int, float)) or isinstance(mem, bool) else mem > 90,
}
print(json.dumps(key, sort_keys=True, separators=(",", ":")))
PY
}

trigger_pending() {
  [ -d "$OPS_AGENT_TRIGGER_DIR" ] || return 1
  find "$OPS_AGENT_TRIGGER_DIR" -mindepth 1 -maxdepth 1 -type f -print -quit | grep -q .
}

list_triggers() {
  [ -d "$OPS_AGENT_TRIGGER_DIR" ] || return 0
  find "$OPS_AGENT_TRIGGER_DIR" -mindepth 1 -maxdepth 1 -type f -print
}

save_state() {
  local dir tmp
  dir="$(dirname "$OPS_AGENT_STATE_FILE")"
  mkdir -p "$dir"
  tmp="$(mktemp "$dir/.state.XXXXXX")"
  printf '%s\n' "$1" >"$tmp"
  mv -f "$tmp" "$OPS_AGENT_STATE_FILE"
}

insert_snapshot() {
  printf '%s\n' "INSERT INTO ops.health_snapshot (metrics) SELECT :'m'::jsonb || jsonb_build_object('db_bytes', pg_database_size(current_database()));" |
    ops_psql -v m="$1"
}

json="$(collect)"
if [ "${1:-}" = "--dry-run" ]; then
  printf '%s\n' "$json"
  exit 0
fi

mkdir -p "$(dirname "$OPS_AGENT_LOCK")"
exec 8>"$OPS_AGENT_LOCK"
flock -n 8 || exit 0

key="$(state_key "$json")"
prev=""
[ -f "$OPS_AGENT_STATE_FILE" ] && prev="$(cat "$OPS_AGENT_STATE_FILE")"
stale=1
if [ -f "$OPS_AGENT_STATE_FILE" ]; then
  age="$(($(date +%s) - $(stat -c %Y "$OPS_AGENT_STATE_FILE")))"
  [ "$age" -lt "$KEEPALIVE_SECONDS" ] && stale=0
fi
need=0
[ "$key" != "$prev" ] && need=1
[ "$stale" = 1 ] && need=1
rounds=0
while [ "$rounds" -lt 3 ]; do
  rounds=$((rounds + 1))
  files="$(list_triggers || true)"
  [ -n "$files" ] && need=1
  if [ "$need" = 1 ]; then
    insert_snapshot "$json"
    save_state "$key"
    need=0
    prev="$key"
  fi
  if [ -n "$files" ]; then
    # shellcheck disable=SC2013 # 알림 파일 이름에는 공백이 없다
    for f in $files; do
      rm -f "$f"
    done
  fi
  if trigger_pending; then
    need=1
    continue
  fi
  break
done
