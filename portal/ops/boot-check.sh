#!/usr/bin/env bash
# 기동 점검 (ToDo 7.7, ADR 005): UPS가 없어 정전으로 갑자기 꺼졌다가 켜질 수 있다.
# 서버가 켜질 때마다(dental.service 다음) DB가 안전하게 다시 올라왔는지 확인하고 결과를 ops.health_snapshot에 남긴다.
#   1) DB 준비 대기(최대 5분)  2) pg_amcheck로 표·색인 무결성 검사  3) 접속 기록 해시 사슬 검사
# 이상이 있으면 원장 홈·대시보드에 빨간 경고(metrics.boot_check.ok=false)가 뜬다.
#
# 사용: sudo ops/boot-check.sh        (install.sh가 systemd dental-boot-check.service로 등록)
# 환경: COMPOSE_FILE(기본 /opt/dental/compose.yml), DB 서비스 이름 db, DB 이름 dental
set -euo pipefail

COMPOSE_FILE="${COMPOSE_FILE:-/opt/dental/compose.yml}"
DB_NAME="${DB_NAME:-dental}"
WAIT_SECONDS="${WAIT_SECONDS:-300}"

say() { printf '[기동 점검] %s\n' "$*"; }
db() { docker compose -f "$COMPOSE_FILE" exec -T db "$@"; }
psql_db() { db psql -X -v ON_ERROR_STOP=1 -U postgres -d "$DB_NAME" -At "$@"; }

started="$(date --iso-8601=seconds)"
ok=true
problems=()

say "DB 준비를 기다립니다(최대 ${WAIT_SECONDS}초)…"
waited=0
until db pg_isready -q -U postgres -d "$DB_NAME"; do
  sleep 5
  waited=$((waited + 5))
  if [ "$waited" -ge "$WAIT_SECONDS" ]; then
    say "DB가 ${WAIT_SECONDS}초 안에 준비되지 않았습니다. 장애 복구 절차서를 보세요."
    exit 2
  fi
done
say "DB 준비 완료(${waited}초). 정전 뒤라면 PostgreSQL이 변경 일지(WAL)로 스스로 복구한 상태입니다."

say "표·색인 무결성 검사(pg_amcheck)…"
if ! amcheck_out="$(db pg_amcheck -U postgres -d "$DB_NAME" --install-missing --heapallindexed 2>&1)"; then
  ok=false
  problems+=("pg_amcheck 이상")
  say "무결성 검사에서 이상을 찾았습니다:"
  printf '%s\n' "$amcheck_out" | head -n 20
else
  say "무결성 이상 없음."
fi

say "접속 기록 해시 사슬 검사…"
chain="$(psql_db -c "SELECT ok FROM ops.verify_access_log_chain()" || echo f)"
if [ "$chain" != "t" ]; then
  ok=false
  problems+=("접속 기록 사슬 끊김")
  say "접속 기록 사슬이 끊겼습니다."
else
  say "접속 기록 사슬 이상 없음."
fi

detail="$(printf '%s;' "${problems[@]+"${problems[@]}"}")"
psql_db -c "INSERT INTO ops.health_snapshot (metrics) VALUES (jsonb_build_object('boot_check', jsonb_build_object(
  'ok', ${ok}, 'started_at', '${started}', 'waited_seconds', ${waited}, 'problems', '${detail}')))" >/dev/null

if [ "$ok" = true ]; then
  say "통과. 마지막 정상 백업 시각은 원장 홈에서 확인하세요."
else
  say "확인 필요: ${detail} — 원장 홈의 빨간 경고와 장애 복구 절차서를 따르세요(마지막 NAS 백업으로 복원)."
  exit 1
fi
