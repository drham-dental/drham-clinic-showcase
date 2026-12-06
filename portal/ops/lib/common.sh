# shellcheck shell=bash
# 백업·복원·설치 스크립트가 함께 쓰는 작은 함수들 (ToDo 7·8장).
#
#   die "문구"          쉬운 한국어 문구를 남기고 끝(끝 상태 1). 문구는 FAIL_MESSAGE에도 남아 기록용으로 쓴다
#   ops_lock            백업·복원 시험·복원·업데이트가 동시에 돌지 않게 잠금(기본 10분까지 기다림)
#   make_workdir        평문을 다룰 작업 폴더를 **메모리 디스크**(/dev/shm)에 700으로 만든다. 끝나면 shred로 지운다
#   human_bytes 12345   12.1KB 처럼 읽기 쉬운 크기
#
# 환경: OPS_LOCK_FILE(기본 /run/dental-ops.lock), OPS_LOCK_WAIT(초), WORK_BASE(기본 /dev/shm)

# shellcheck disable=SC2034 # 불러 쓰는 스크립트의 종료 처리(finish)가 읽는다
FAIL_MESSAGE=""
WORK=""

say() { printf '%s\n' "$*"; }

die() {
  # shellcheck disable=SC2034
  FAIL_MESSAGE="$*"
  printf '%s\n' "$*" >&2
  exit 1
}

ops_lock() {
  local file="${OPS_LOCK_FILE:-/run/dental-ops.lock}"
  exec 8>"$file"
  flock -w "${OPS_LOCK_WAIT:-600}" 8 || die "다른 백업·복원·업데이트 작업이 끝나지 않았습니다. 잠시 뒤 다시 실행해 주세요."
}

make_workdir() {
  local base="${WORK_BASE:-/dev/shm}"
  [ -d "$base" ] || die "메모리 디스크($base)가 없습니다."
  WORK="$(mktemp -d "$base/dental-work.XXXXXX")"
  chmod 700 "$WORK"
}

# 작업 폴더를 덮어써서 지운다(평문 백업이 남지 않게)
clean_workdir() {
  [ -n "$WORK" ] && [ -d "$WORK" ] || return 0
  find "$WORK" -type f -exec shred -u {} + 2>/dev/null || true
  rm -rf "$WORK"
  WORK=""
}

# 메모리 디스크 여유가 필요한 바이트보다 적으면 멈춘다
need_work_space() {
  local need="$1" free
  free="$(df -B1 --output=avail "$WORK" | tail -n 1 | tr -d ' ')"
  if [ "$free" -lt "$need" ]; then
    die "메모리 디스크 여유가 부족합니다(필요 $(human_bytes "$need"), 여유 $(human_bytes "$free")). 서버 메모리를 확인해 주세요."
  fi
}

human_bytes() {
  awk -v b="$1" 'BEGIN { split("B KB MB GB TB", u, " "); i = 1; while (b >= 1024 && i < 5) { b /= 1024; i++ } printf (i == 1 ? "%d%s" : "%.1f%s"), b, u[i] }'
}

sha256_of() { sha256sum "$1" | cut -d' ' -f1; }
