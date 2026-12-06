#!/usr/bin/env bash
# 서버 설치 (ToDo 7.2). 원장이 꾸러미를 USB로 서버에 옮겨 풀고  sudo ./install  한 줄로 실행한다.
# (꾸러미의 ./install이 서명·체크섬을 확인한 뒤 이 스크립트를 부른다 — 7.1, ops/release/launch.sh)
# 단계마다 "[3/8] … 완료"를 보여 주고, 다시 실행해도 안전하다(멱등 — 열쇠·비밀값·DB·답한 값은 그대로).
#
#   [1/8] 사전 점검 + 서버 주소·업무망 확인      [5/8] 이미지 불러오기 → DB 준비(역할·마이그레이션·첫 원장 계정) → 켜기 → 헬스체크
#   [2/8] Ubuntu 패키지 설치                     [6/8] 방화벽·HTTPS·자동 시작·정전 점검·백업/감시 타이머·보안 업데이트·시간·SSH·디스크 암호화
#   [3/8] 비밀값(무작위)                         [7/8] 종이 열쇠 인쇄(백업 열쇠 + 메신저 복구 코드 + 디스크 복구 암호) → 오프라인 보관 장소
#   [4/8] 백업 열쇠·NAS 입력·쓰기 시험·메신저 키   [8/8] 접속 주소·일회용 설치 코드·루트 인증서
#
# 이미 Ubuntu·Docker·Tailscale(SSH)이 준비된 서버에 원격으로 나눠 설치할 때(docs/원격설치_런북.md):
#   sudo ./install --remote             봇이 Tailscale SSH로: 1~6단계(TPM·종이 열쇠·설치 코드 빼고), NAS가 없으면 건너뜀,
#                                       방화벽·Tailscale 프록시는 15분 안전장치(다시 접속 못 하면 자동으로 되돌림)와 함께
#   sudo ops/install.sh --confirm-network   다시 접속된 것을 확인한 뒤 안전장치 예약 취소
#   sudo ops/install.sh --rollback-network  방화벽·Tailscale 프록시를 지금 설치 전으로 되돌림
#   sudo ops/install.sh --onsite        원장이 서버 앞에서: NAS 입력(아직 없으면 '나중에')·TPM 디스크 암호·종이 열쇠·원장 설치 코드
#                                       (다시 실행해도 안전 — TPM 설정이 실패했을 때도 이것으로 다시. 자세한 오류: /var/log/dental-onsite.log)
#   sudo ops/install.sh --end-trial     NAS 백업·복원 시험 통과를 확인하고 시범 운영(가짜 자료만) 표시를 끝냄
#
# 관리용:
#   sudo ops/install.sh --keys-only     열쇠 단계(3·4 열쇠·7)만
#   sudo ops/install.sh --nas           NAS 주소·계정 다시 입력(NAS 비밀번호를 바꿨을 때) → 방화벽에 NAS 규칙 → 쓰기 시험
#   sudo ops/install.sh --only 5,6      몇 단계만 다시
#   ops/install.sh --runtime-only       (dental.service가 켤 때마다) 컨테이너용 비밀값 파일을 secrets.env에서 다시 만듦
#   ops/install.sh --sync-units         명령 경로 단위·30분 감시를 깔고 1분 명령 타이머를 지움(.env는 그대로)
#
# 환경: DENTAL_ETC, INSTALL_ROOT(시험), BUNDLE_DIR(꾸러미 폴더 — 런처가 넘김), PAPER_DIR, DENTAL_ALLOW_ANY_OS(시험),
#       SSH_MODE(tailscale|openssh — 없으면 openssh-server가 깔려 있을 때만 openssh), NET_GUARD_MINUTES(기본 15)
#       STAFF_ROSTER_GID(직원 명부 파일을 읽을 호스트 그룹: 숫자 gid·그룹 이름·none. 없으면 dentweb 그룹 — /etc/dental/staff-roster.env에 남김)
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
# shellcheck source-path=SCRIPTDIR source=lib/install.sh
. "$HERE/lib/install.sh"

PAPER_DIR="${PAPER_DIR:-/run/dental-paper}"
PACKAGES=(docker.io docker-compose-v2 nftables tinyproxy chrony age openssl curl python3 smartmontools unattended-upgrades
  cifs-utils nfs-common clevis clevis-luks clevis-tpm2 clevis-initramfs cryptsetup cryptsetup-initramfs tailscale)
# cryptsetup-initramfs: clevis-initramfs가 dracut을 initramfs-tools로 바꾸면(26.04) 이것 없이는 initrd에 cryptroot가 없어 LUKS 디스크를 열지 못해 부팅이 멈춘다(2026-10-26 clinic-server)
# openssh-server는 SSH_MODE=openssh일 때만(clinic-server는 Tailscale SSH만 — 열 SSH 서버를 새로 깔지 않음)
TOTAL=8
LUKS_RECOVERY=""
step() { printf '[%s/%s] %s\n' "$1" "$TOTAL" "$2"; }
done_() { printf '      완료%s\n' "${1:+ — $1}"; }
warn() { printf '      ⚠ %s\n' "$*"; }
# 현장 단계의 자세한 오류(root만 읽음 600). 암호·열쇠는 절대 넘기지 않는다
ONSITE_LOG="${ONSITE_LOG:-$INSTALL_ROOT/var/log/dental-onsite.log}"
onsite_log() {
  (umask 077 && mkdir -p "$(dirname "$ONSITE_LOG")" && printf '%s %s\n' "$(date '+%F %T')" "$*" >>"$ONSITE_LOG") 2>/dev/null || true
  chmod 600 "$ONSITE_LOG" 2>/dev/null || true
}

# ── 옵션 ──────────────────────────────────────────────────
only="" mode=full
case "${1:-}" in
  "") ;;
  --keys-only) mode=keys; only="3,4,7" ;;
  --nas) mode=nas ;;
  --runtime-only) mode=runtime ;;
  --sync-units) mode=sync_units ;;
  --remote)
    mode=remote only="1,2,3,4,5,6"
    # 시험용: --remote --only 1,2,3,4,6 (5단계 Docker 없이)
    if [ "${2:-}" = --only ]; then
      only="${3:-}"
      [[ "$only" =~ ^[1-6](,[1-6])*$ ]] || { echo "사용법: sudo ./install --remote [--only 1,2,3]" >&2; exit 2; }
    fi
    ;;
  --onsite) mode=onsite ;;
  --confirm-network) mode=confirm_net ;;
  --rollback-network) mode=rollback_net ;;
  --end-trial) mode=end_trial ;;
  --only)
    only="${2:-}"
    [[ "$only" =~ ^[1-8](,[1-8])*$ ]] || { echo "사용법: sudo ops/install.sh --only 5,6 처럼 단계 번호" >&2; exit 2; }
    ;;
  *)
    echo "사용법: sudo ./install [--remote] | sudo ops/install.sh [--onsite | --confirm-network | --rollback-network | --end-trial | --keys-only | --nas | --only 5,6 | --runtime-only | --sync-units]" >&2
    exit 2
    ;;
esac
want() { [ -z "$only" ] || [[ ",$only," == *",$1,"* ]]; }

if [ "$(id -u)" -ne 0 ]; then
  echo "관리자 권한이 필요합니다. 앞에 sudo를 붙여  sudo ./install  로 실행해 주세요." >&2
  exit 1
fi

# 단위만. .env·비밀값·자동 출석 타이머는 건드리지 않는다.
if [ "$mode" = sync_units ]; then
  inst_sync_event_units
  exit 0
fi

# 꾸러미 폴더: 런처가 넘긴 BUNDLE_DIR, 아니면 이미 설치된 /opt/dental(다시 실행할 때)
release_src() {
  if [ -n "${BUNDLE_DIR:-}" ]; then printf '%s' "$BUNDLE_DIR"
  elif [ -f "$DENTAL_OPT/VERSION" ]; then readlink -f "$DENTAL_OPT"
  else return 1
  fi
}
if { [ "$mode" = full ] && [ -z "$only" ] || [ "$mode" = remote ]; } && [ -z "${BUNDLE_DIR:-}" ] && [ ! -f "$DENTAL_OPT/VERSION" ]; then
  cat >&2 <<'EOF'
처음 설치는 서명을 확인한 설치 꾸러미에서 해야 합니다:
  USB의 dental-<판>.tar를 풀고 그 폴더에서  sudo ./install
(열쇠 단계만 시험하려면  sudo ops/install.sh --keys-only)
EOF
  exit 2
fi

# ── 컨테이너용 비밀값만(dental.service ExecStartPre) ─────────────────
if [ "$mode" = runtime ]; then
  inst_answers_load || die "설치 정보($INSTALL_ENV)가 없습니다. sudo ./install 을 먼저 실행해 주세요."
  inst_ensure_exports_dir  # 메신저 엑셀 폴더만(업데이트·기동). 사진 data 폴더는 건드리지 않음
  inst_ensure_holiday_dir  # 공휴일 파일 폴더(앱은 읽기 전용 마운트). 없으면 compose가 빈 폴더를 만든다
  inst_ensure_leave_sync_dir  # 덴트웹 연차 표시. 앱이 쓸 수 있게 미리 만든다(root 빈 폴더면 쓰기가 실패함)
  inst_ensure_staff_roster_dir  # 직원 명부 파일(기공장부가 그룹으로 읽기만). 그룹 없으면 경고만, 기동은 그대로
  inst_ensure_host_trigger_dirs
  had_old_timer=0
  [ -f "$SYSTEMD_DIR/dental-command-runner.timer" ] && had_old_timer=1
  # 이미 있는 비밀값은 그대로 두고, 이 판에서 늘어난 보고서 단언 열쇠만 덧붙인다(값은 내지 않음).
  if [ -f "$SECRETS_ENV" ] && ! grep -q '^REPORTS_ASSERTION_KEY=' "$SECRETS_ENV"; then
    keys_ensure_secrets >/dev/null
  fi
  inst_render_runtime
  inst_activate_release "$(readlink -f "$DENTAL_OPT")"
  inst_messenger_reconcile "$DENTAL_OPT"
  # 예전 update.sh 가 이 다음에 1분 타이머 파일을 다시 덮어쓸 수 있다. 성공한 판에서만 잠시 뒤 한 번 더 지운다.
  if [ "$had_old_timer" = 1 ]; then
    inst_schedule_unit_resync || true
  fi
  exit 0
fi

compose() { docker compose -f "$DENTAL_OPT/compose.yml" "$@"; }
SSH_MODE="$(inst_ssh_mode)"

# ── 1. 사전 점검 ───────────────────────────────────────────
step1() {
  step 1 "사전 점검 중…"
  [ "$(uname -m)" = x86_64 ] || die "이 서버는 x86_64가 아닙니다($(uname -m)). 설치를 멈춥니다."
  if [ "${DENTAL_ALLOW_ANY_OS:-0}" != 1 ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    { [ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = "26.04" ]; } ||
      die "Ubuntu Server 26.04에서만 설치합니다(지금: ${PRETTY_NAME:-알 수 없음}). 설치 설명서 3·4단계를 확인해 주세요."
  fi
  local mem_kb disk_gb
  mem_kb="$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo)"
  [ "$mem_kb" -ge 3900000 ] || die "메모리가 너무 적습니다($((mem_kb / 1024))MB, 4GB 이상 필요)."
  [ "$mem_kb" -ge 7500000 ] || warn "메모리 $((mem_kb / 1024 / 1024))GB — 8GB 이상을 권합니다."
  disk_gb="$(df -BG --output=avail / | tail -n 1 | tr -dc '0-9')"
  [ "$disk_gb" -ge "${INSTALL_MIN_DISK_GB:-40}" ] || die "디스크 여유가 부족합니다(${disk_gb}GB, ${INSTALL_MIN_DISK_GB:-40}GB 이상 필요)."
  if grep -rqs 'dhcp4: *\(true\|yes\)' "$INSTALL_ROOT/etc/netplan/" 2>/dev/null; then
    warn "서버 주소를 DHCP로 받고 있습니다. 공유기에서 이 서버의 주소를 고정(DHCP 예약)했는지 확인해 주세요(설치 설명서)."
  fi
  if [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo no)" != yes ]; then
    warn "서버 시간이 아직 맞춰지지 않았습니다. 6단계에서 시간 동기화를 켭니다(출퇴근 시각의 기준)."
  fi
  local tz
  tz="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
  [ "$tz" = Asia/Seoul ] || warn "서버 시간대가 Asia/Seoul이 아닙니다(${tz:-알 수 없음}).  sudo timedatectl set-timezone Asia/Seoul"
  if inst_answers_load; then
    echo "      서버 주소 $SERVER_IP, 업무망 $LAN_CIDRS (지난 설치 때 답한 값)"
  else
    inst_answers_ask
    keys_ensure_dir
    inst_answers_save
  fi
  done_
}

# ── 2. 패키지 ─────────────────────────────────────────────
step2() {
  step 2 "Ubuntu 패키지 설치 중…(인터넷 필요, 몇 분 걸림)"
  local missing=() p pkgs=("${PACKAGES[@]}") daemon="$INSTALL_ROOT/etc/docker/daemon.json" tmp
  [ "$SSH_MODE" = openssh ] && pkgs+=(openssh-server)
  echo "      SSH: $([ "$SSH_MODE" = openssh ] && echo "openssh(열쇠 로그인)" || echo "Tailscale SSH만(openssh 서버는 깔지 않음)")"
  for p in "${pkgs[@]}"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
  if [ "${#missing[@]}" -gt 0 ]; then
    # Tailscale(원격 접속)은 Ubuntu 기본 저장소에 없어 공식 저장소를 먼저 등록
    if [[ " ${missing[*]} " == *" tailscale "* ]]; then
      inst_tailscale_repo || die "Tailscale 저장소 열쇠를 받지 못했습니다(인터넷 연결 확인)."
    fi
    # 6단계 뒤(다시 실행)에는 apt가 허용 목록 프록시(security.ubuntu.com·Tailscale만)로 나가 기본 저장소 목록이 일부 실패할 수 있다
    apt-get update -q || warn "패키지 목록 일부를 받지 못했습니다(인터넷 또는 허용 목록 프록시). 설치를 이어서 시도합니다."
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q "${missing[@]}" ||
      die "패키지 설치에 실패했습니다: ${missing[*]} — 방화벽을 켠 뒤라면 허용 목록에 archive.ubuntu.com이 없어서입니다(docs/원격설치_런북.md '막힐 때')."
  fi
  # Docker 로그 크기 제한(디스크가 가득 차지 않게). 원래 있던 다른 설정은 .before-dental로 남긴다.
  # 바뀌었을 때만, 그리고 돌고 있는 컨테이너가 없을 때만 Docker를 다시 시작(있으면 다음 재부팅 때 적용)
  if [ -f "$daemon" ] && [ ! -e "$daemon.before-dental" ] && ! inst_render_docker_daemon | cmp -s - "$daemon"; then
    cp -p "$daemon" "$daemon.before-dental"
    warn "원래 있던 Docker 설정을 $daemon.before-dental 로 남기고 바꿉니다."
  fi
  if inst_render_docker_daemon | inst_put "$daemon" 644; then
    tmp="$(docker ps -q 2>/dev/null || true)"
    if [ -z "$tmp" ]; then systemctl restart docker
    else warn "돌고 있는 컨테이너가 있어 Docker를 지금 다시 시작하지 않습니다(로그 크기 제한은 다음 재부팅부터)."
    fi
  fi
  systemctl enable --now docker >/dev/null
  done_ "${#missing[@]}개 새로 설치"
}

# ── 3. 비밀값 ──────────────────────────────────────────────
step3() {
  step 3 "비밀값 만드는 중…"
  keys_ensure_dir
  keys_ensure_secrets | sed 's/^/      /'
  keys_ensure_notice_clients | sed 's/^/      /'
  keys_ensure_introspect_client | sed 's/^/      /'
  done_
}

# ── 4. 백업 열쇠·NAS·메신저 키 ──────────────────────────────────
step4() {
  step 4 "백업 열쇠(age) 만드는 중…"
  keys_ensure_backup_age | sed 's/^/      /'
  done_
  if [ "$mode" != keys ]; then
    step 4 "(이어서) NAS 백업 공유 폴더 설정…"
    if [ -f "$NAS_ENV" ]; then
      echo "      지난번에 입력한 NAS 설정을 씁니다(바꾸려면 sudo ops/install.sh --nas)."
      nas_check_loop
    elif [ "$mode" = remote ]; then
      # NAS 계정·비밀번호는 원장이 서버 앞에서 직접 입력(봇은 보지 않음) — --onsite
      warn "NAS 설정이 아직 없어 건너뜁니다. 원장이 서버 앞에서  sudo /opt/dental/ops/install.sh --onsite  로 입력합니다."
    else
      nas_ask_and_check
    fi
  fi
  step 4 "(이어서) 메신저 중계 수신함 개인키(X25519) 만드는 중…"
  keys_ensure_relay | sed 's/^/      /'
  done_ "공개키: $RELAY_PUB (중계 수신함에 등록), 개인키는 NAS 백업에서 제외"
}

# NAS 입력('나중에'면 건너뜀) → 쓰기 시험
nas_ask_and_check() {
  local rc=0
  inst_nas_ask || rc=$?
  if [ "$rc" -eq 2 ]; then
    warn "NAS는 나중에 설정합니다. 그때까지 백업이 '실패'로 보이고, 진짜 자료는 넣지 않습니다(시범 운영).  sudo ops/install.sh --nas"
    return 0
  fi
  [ "$rc" -eq 0 ] || return "$rc"
  nas_check_loop
}

nas_check_loop() {
  local try
  for try in 1 2 3; do
    nas_firewall_open
    if inst_nas_write_test; then
      done_ "NAS 쓰기 시험 통과"
      return 0
    fi
    warn "NAS에 쓰지 못했습니다(위 안내 참고). 주소·공유 폴더·계정을 다시 입력해 주세요(남은 기회 $((3 - try))번)."
    if [ "$try" -lt 3 ]; then inst_nas_ask || return 0; fi
  done
  warn "NAS 설정을 마치지 못했습니다. 백업이 실패 상태로 표시됩니다. 나중에  sudo ops/install.sh --nas"
}

# 방화벽(6단계 뒤)은 나가는 길을 기본으로 막는다 → 쓰기 시험 전에 지금 입력한 NAS(주소·포트) 규칙을 넣고 다시 올린다.
# 방화벽 파일이 아직 없으면(처음 설치 4단계) 아무것도 하지 않는다 — 6단계가 NAS 규칙까지 넣어 만든다.
nas_firewall_open() {
  local fw="$DENTAL_ETC/firewall.nft" tmp
  [ -f "$fw" ] || return 0
  inst_answers_load || return 0
  tmp="$(mktemp)"
  inst_render_firewall >"$tmp"
  if ! nft -c -f "$tmp" >/dev/null 2>&1; then
    rm -f "$tmp"
    warn "NAS 주소로 방화벽 규칙을 만들지 못했습니다(입력한 주소 확인)."
    return 0
  fi
  if ! cmp -s "$tmp" "$fw"; then
    keys_write_secret "$fw" <"$tmp"
    systemctl restart dental-firewall.service 2>/dev/null || warn "방화벽을 다시 올리지 못했습니다:  sudo systemctl status dental-firewall"
  fi
  rm -f "$tmp"
}

# ── 5. 이미지·DB·켜기 ────────────────────────────────────────
step5() {
  step 5 "이미지 불러오기·DB 준비 중…"
  local src dir
  src="$(release_src)" || die "설치 꾸러미 폴더를 찾을 수 없습니다."
  if [ -f "$src/images.tar" ]; then
    docker load -q -i "$src/images.tar" >/dev/null || die "이미지를 불러오지 못했습니다(꾸러미 손상?)."
  fi
  local why
  why="$(inst_messenger_load "$src")" || die "$why(꾸러미 손상?)."
  inst_answers_load || die "설치 정보가 없습니다. 1단계부터 다시 실행해 주세요."
  dir="$(inst_place_release "$src")"
  inst_ensure_app_user
  inst_make_dirs
  inst_render_runtime
  inst_activate_release "$dir"
  inst_messenger_reconcile "$dir"
  docker image inspect "dental-app:$(cat "$dir/VERSION")" >/dev/null 2>&1 || die "앱 이미지(dental-app:$(cat "$dir/VERSION"))가 없습니다."

  compose up -d --wait --wait-timeout 180 db >/dev/null || die "DB를 켜지 못했습니다:  docker compose -f $DENTAL_OPT/compose.yml logs db"
  # 역할·DB 만들기(비밀번호는 secrets.env에 맞춤 — 다시 실행해도 안전) → 마이그레이션(앞으로만) → 첫 원장 계정(없을 때만)
  inst_db_bootstrap "$DENTAL_OPT/compose.yml" | sed 's/^/      /'
  DATABASE_MIGRATOR_URL="postgres://migrator:$(keys_secret DB_PW_MIGRATOR)@db:5432/dental" \
    compose run --rm --no-deps -T -e DATABASE_MIGRATOR_URL app sh -c 'node db/src/cli.ts migrate && node db/src/cli.ts first-admin' | sed 's/^/      /'
  inst_compose_up "$DENTAL_OPT/compose.yml" --wait --wait-timeout 300 >/dev/null || die "서버를 켜지 못했습니다:  docker compose -f $DENTAL_OPT/compose.yml logs"
  inst_health || die "헬스체크에 실패했습니다(https://$SERVER_IP/health). docker compose -f $DENTAL_OPT/compose.yml logs app caddy"
  if grep -qx 'MESSENGER=on' "$DENTAL_OPT/.env"; then
    say "      원내 메신저 켜짐(dental-messenger-app:$(sed -n 's/^MESSENGER_VERSION=//p' "$DENTAL_OPT/.env"), https://$SERVER_IP/messenger)"
  fi
  # 처음 설치는 시범 운영(가짜 자료만)으로 시작 — NAS 백업·복원 시험을 통과한 뒤  --end-trial
  if [ ! -e "$TRIAL_ENDED" ] && [ ! -e "$TRIAL_MARK" ]; then
    printf '%s 설치 — 가짜 자료만. NAS 백업·복원 시험 통과 뒤 sudo /opt/dental/ops/install.sh --end-trial\n' "$(date '+%F')" |
      inst_put "$TRIAL_MARK" 644 || true
  fi
  done_ "판 $(cat "$dir/VERSION"), https://$SERVER_IP 응답 확인"
}

# Caddy(HTTPS) → 앱 /health. 루트 인증서로 확인(경고 무시하지 않음). Caddy는 서버 업무망 주소에만 열려 있다(PUBLISH_IP)
inst_health() {
  local ca="$DENTAL_VAR/caddy/pki/authorities/local/root.crt" i
  for i in $(seq 1 30); do
    if [ -f "$ca" ] && curl --noproxy "*" -fsS --max-time 5 --cacert "$ca" "https://$SERVER_IP/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# ── 6. 시스템 설정 ──────────────────────────────────────────
# 원격(--remote)으로 할 때: 방화벽·Tailscale 프록시가 바뀌면 먼저 되돌리기 안전장치를 예약하고(NET_GUARD_MINUTES분),
# tailscaled 다시 시작은 잠시 뒤 따로 한다(지금 Tailscale SSH 연결이 끊겨도 설치는 끝까지 감).
step6() {
  step 6 "방화벽·HTTPS·자동 시작·정전 점검·백업 타이머·보안 업데이트 설정 중…"
  inst_answers_load || die "설치 정보가 없습니다."
  inst_ensure_lan_presence
  inst_lan_presence_verify
  local fw="$DENTAL_ETC/firewall.nft" tmp net_changed=0 ts_changed=0
  tmp="$(mktemp)"
  inst_render_firewall >"$tmp"
  nft -c -f "$tmp" || { rm -f "$tmp"; die "방화벽 규칙을 만들지 못했습니다(입력한 주소를 확인해 주세요)."; }
  cmp -s "$tmp" "$fw" 2>/dev/null || net_changed=1
  keys_write_secret "$fw" <"$tmp"
  rm -f "$tmp"
  echo "      방화벽: 업무망($LAN_CIDRS) → 80·443만, SSH는 Tailscale${ADMIN_SSH_IP:+ + 원내 $ADMIN_SSH_IP}만, 바깥은 허용 목록만"

  inst_render_tinyproxy_conf | inst_put "$INSTALL_ROOT/etc/tinyproxy/tinyproxy.conf" 644 || true
  inst_render_tinyproxy_filter | inst_put "$INSTALL_ROOT/etc/tinyproxy/dental-allow" 644 || true
  # Ubuntu 26.04의 tinyproxy AppArmor 프로필은 tinyproxy.conf만 읽게 함 → 허용 목록 파일을 local/에 더하고 프로필을 다시 읽힘
  inst_render_tinyproxy_apparmor | inst_put "$INSTALL_ROOT/etc/apparmor.d/local/tinyproxy" 644 || true
  if [ -f "$INSTALL_ROOT/etc/apparmor.d/tinyproxy" ] && command -v apparmor_parser >/dev/null 2>&1; then
    apparmor_parser -r "$INSTALL_ROOT/etc/apparmor.d/tinyproxy" || warn "tinyproxy AppArmor 프로필을 다시 읽지 못했습니다."
  fi
  inst_render_apt_proxy | inst_put "$APT_PROXY_CONF" 644 || true
  inst_render_unattended | inst_put "$INSTALL_ROOT/etc/apt/apt.conf.d/52dental-unattended" 644 || true
  inst_render_chrony | inst_put "$INSTALL_ROOT/etc/chrony/sources.d/dental.sources" 644 || true
  inst_disable_ubuntu_nts
  # openssh 서버가 있으면(꺼 두더라도) 잠근 설정을 넣어 둔다 — 나중에 누가 켜도 비밀번호 로그인은 꺼진 채
  if [ "$SSH_MODE" = openssh ] || command -v sshd >/dev/null 2>&1; then
    inst_render_sshd | inst_put "$INSTALL_ROOT/etc/ssh/sshd_config.d/50-dental.conf" 644 || true
  fi
  if inst_render_tailscaled_proxy | inst_put "$TAILSCALED_DROPIN" 644; then ts_changed=1; fi
  inst_ufw_active && net_changed=1
  [ "$ts_changed" = 1 ] && net_changed=1
  inst_sync_event_units || true
  inst_ensure_bot_user
  systemctl daemon-reload
  if [ "$mode" = remote ] && [ "$net_changed" = 1 ]; then
    inst_net_guard_arm
    echo "      안전장치: ${NET_GUARD_MINUTES:-15}분 안에  sudo /opt/dental/ops/install.sh --confirm-network  가 없으면 방화벽·Tailscale 프록시를 되돌립니다."
  fi
  systemctl enable "${ENABLE_UNITS[@]}" >/dev/null 2>&1
  inst_rpcbind_off
  systemctl enable --now unattended-upgrades.service >/dev/null 2>&1 || warn "자동 보안 업데이트(unattended-upgrades)를 켜지 못했습니다."
  systemctl restart dental-firewall.service tinyproxy chrony
  # tailscaled를 프록시로 다시 시작하기 전에 프록시가 실제로 Tailscale까지 닿는지 본다(안 되면 원격 접속이 끊긴 채 15분)
  if [ -z "$INSTALL_ROOT" ] && ! inst_proxy_ok; then
    if [ "$mode" = remote ] && inst_net_guard_armed; then
      systemctl stop "$NET_GUARD_UNIT.timer" >/dev/null 2>&1 || true
      systemd-run --quiet --unit=dental-net-rollback-now --on-active=5s /bin/bash "$NET_ROLLBACK" || /bin/bash "$NET_ROLLBACK"
      warn "허용 목록 프록시가 Tailscale에 닿지 않아 방화벽·Tailscale 프록시를 5초 뒤 설치 전으로 되돌립니다."
    fi
    die "허용 목록 프록시(tinyproxy 127.0.0.1:$PROXY_PORT)가 controlplane.tailscale.com에 닿지 않습니다:  sudo journalctl -u tinyproxy -n 50"
  fi
  step6_ufw
  step6_ssh
  systemctl enable tailscaled >/dev/null 2>&1 || true
  if [ "$ts_changed" = 1 ] || [ "$(systemctl is-active tailscaled 2>/dev/null)" != active ]; then
    if inst_tailscaled_restart_later; then
      echo "      tailscaled를 ${TAILSCALED_RESTART_DELAY:-20s} 뒤 프록시 설정으로 다시 시작합니다 — Tailscale SSH 연결이 잠깐 끊깁니다(다시 접속하세요)."
    else
      systemctl restart tailscaled 2>/dev/null || true
    fi
  fi
  step6_tailscale
  systemctl start dental-backup.timer dental-restore-test.timer dental-ops-agent.timer dental-ops-agent.path dental-command-runner.path dental-queue-purge.timer
  echo "      자동 시작(dental.service)·기동 점검·백업(12:30·19:30·02:00)·월간 복원 시험·감시(30분·화면을 열 때)·명령(요청이 들어오면)·대기 순번 지우기(매일 23:59) 켬"

  # HTTPS 루트 인증서: 기기마다 설치(scp, http(s)://서버주소/dental-root.crt 또는 USB로)
  mkdir -p "$DENTAL_VAR/public"
  [ -f "$DENTAL_VAR/caddy/pki/authorities/local/root.crt" ] && install -m 644 "$DENTAL_VAR/caddy/pki/authorities/local/root.crt" "$DENTAL_VAR/public/dental-root.crt"

  if [ "$mode" = remote ]; then
    echo "      디스크 암호 TPM 자동 해제는 원장이 서버 앞에서(--onsite) 합니다."
  else
    step6_disk_encryption
  fi
  done_
}

# ufw가 켜져 있으면(예: VPN 인터페이스만 열어 둔 서버) 우리 방화벽 표가 올라간 것을 확인한 뒤 끈다.
# 방화벽 둘이 겹치면 Docker 공개 포트·바깥 허용 목록이 예상과 다르게 된다(결정 D7). 되돌리기 안전장치는 다시 켠다.
step6_ufw() {
  inst_ufw_active || return 0
  if ! nft list table inet dental >/dev/null 2>&1; then
    warn "우리 방화벽 표가 올라가지 않아 ufw를 그대로 둡니다 — 개발 담당자에게 알려 주세요."
    return 0
  fi
  : >"$UFW_WAS_ACTIVE"
  ufw --force disable >/dev/null
  systemctl disable ufw >/dev/null 2>&1 || true
  echo "      ufw를 껐습니다(방화벽은 'inet dental' 표 하나만). 되돌리기:  sudo /opt/dental/ops/install.sh --rollback-network"
}

# SSH 들어오는 길: openssh(열쇠 로그인) 또는 Tailscale SSH만
step6_ssh() {
  if [ "$SSH_MODE" = openssh ]; then
    # 설치 전에 SSH를 꺼 두었어도 여기서 잠근 설정으로 다시 켠다(설정 검사에 실패하면 켜지 않음)
    if sshd -t 2>/dev/null; then
      systemctl enable --now ssh >/dev/null 2>&1 || true
      systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true
    else
      warn "SSH 설정 검사(sshd -t)에 실패해 SSH를 켜지 않았습니다 — 개발 담당자에게 알려 주세요."
    fi
    [ -s "$INSTALL_ROOT/home/$OWNER_USER/.ssh/authorized_keys" ] ||
      warn "원장 계정($OWNER_USER)에 SSH 열쇠가 없습니다. 원격 접속하려면 설치 설명서 '원격 접속'의 열쇠 등록부터(비밀번호 로그인은 꺼져 있음)."
    return 0
  fi
  if inst_tailscale_ssh_on; then
    echo "      SSH: Tailscale SSH만(openssh 서버 없음). 누가 들어올 수 있는지는 Tailscale 관리 화면의 접근 규칙(ACL)이 정합니다."
  else
    warn "Tailscale SSH가 꺼져 있습니다. 원격 관리를 하려면  sudo tailscale set --ssh  (원장 결정)"
  fi
}

# 원격 접속: 아직 로그인 안 했으면 tailscale up — 화면에 나온 주소를 휴대폰·PC로 열어 원장 계정으로 로그인(인증 키는 쓰지 않음)
step6_tailscale() {
  if inst_tailscale_running; then
    echo "      Tailscale 연결됨($(tailscale ip -4 2>/dev/null | head -n 1)) — 원격 SSH는 이 주소로만"
    return 0
  fi
  echo "      Tailscale 로그인: 아래에 나오는 https://login.tailscale.com/… 주소를 휴대폰이나 PC에서 열어 원장 계정으로 로그인하세요(10분 안에)."
  local ssh_flag=()
  [ "$SSH_MODE" = tailscale ] && ssh_flag=(--ssh)
  if tailscale up --hostname="$TS_HOSTNAME" --accept-dns=false --timeout=10m --reset "${ssh_flag[@]}" </dev/null; then
    echo "      Tailscale 연결됨 — 관리 화면에서 이 서버의 '키 만료'를 끄세요(설치 설명서)."
  else
    warn "Tailscale 로그인을 마치지 못했습니다. 나중에  sudo /opt/dental/ops/remote-access.sh login"
  fi
}

# 7.6 디스크 암호화 무인 해제: 루트가 LUKS면 TPM에 묶고(키보드 없이 재부팅), 종이용 복구 암호 칸을 하나 더 만든다
step6_disk_encryption() {
  local dev pass
  dev="$(inst_luks_device)"
  if [ -z "$dev" ]; then
    warn "디스크가 암호화되어 있지 않습니다. 서버를 도난당하면 자료가 노출될 수 있습니다(설치 설명서 4단계: 디스크 암호화를 켜고 다시 설치 권장)."
    return 0
  fi
  if ! command -v clevis >/dev/null || [ ! -e /dev/tpmrm0 ]; then
    warn "TPM이 없어 디스크 암호를 자동으로 풀 수 없습니다. 정전 뒤에는 모니터·키보드를 연결해 디스크 암호를 직접 입력해야 합니다(장애 복구 절차서)."
    return 0
  fi
  if clevis luks list -d "$dev" 2>/dev/null | grep -q tpm2; then
    echo "      디스크 암호: TPM 자동 해제가 이미 설정되어 있습니다."
    return 0
  fi
  printf '      Ubuntu 설치 때 정한 디스크 암호를 입력하세요(화면에 보이지 않음): '
  IFS= read -rs pass || pass=""
  echo
  # PCR 뱅크는 sha256으로 정해 준다: clevis 기본(sha1)은 sha256 뱅크만 켜진 TPM에서
  # "Unable to validate combination of PCR bank 'sha1' and PCR IDs '7'"로 실패한다(2026-10-26 clinic-server)
  local err
  if ! err="$(printf '%s' "$pass" | clevis luks bind -y -k - -d "$dev" tpm2 '{"pcr_bank":"sha256","pcr_ids":"7"}' 2>&1 >/dev/null)"; then
    # 오류 원문은 root만 읽는 기록에 남긴다(암호는 기록하지 않음 — 혹시 섞여 나와도 가림)
    [ -n "$pass" ] && err="${err//"$pass"/***}"
    onsite_log "clevis luks bind 실패($dev): $err"
    warn "TPM 설정에 실패했습니다(암호가 틀렸거나 BIOS에서 TPM이 꺼짐). 오류 내용: sudo tail $ONSITE_LOG"
    warn "확인한 뒤 다시(여러 번 해도 안전):  sudo /opt/dental/ops/install.sh --onsite"
    pass=""
    return 0
  fi
  LUKS_RECOVERY="$(openssl rand -hex 15 | fold -w5 | paste -sd- -)"
  if ! cryptsetup luksAddKey --batch-mode --key-file <(printf '%s' "$pass") "$dev" <(printf '%s' "$LUKS_RECOVERY") >/dev/null 2>&1; then
    LUKS_RECOVERY=""
    warn "종이용 복구 암호 칸을 만들지 못했습니다. 설치 때 정한 디스크 암호를 종이 열쇠 [3] 칸에 손으로 적어 두세요."
  fi
  update-initramfs -u >/dev/null 2>&1 || true
  echo "      디스크 암호: TPM 자동 해제 설정(키보드 없이 재부팅). 복구 암호는 종이 열쇠에 인쇄합니다."
}

# ── 7. 종이 열쇠 ────────────────────────────────────────────
paper_sheet() {
  local code
  code="$(keys_relay_recovery_code)"
  cat <<EOF
==============================================================
  치과 서버 종이 열쇠  ($(date '+%Y-%m-%d') 설치, 서버 $(hostname))
  ※ 오프라인 보관 장소에만 보관. 사진 찍기·스캔·메신저 전송 금지. 이 종이가 있으면 백업을 열 수 있습니다.
==============================================================

[1] NAS 백업 복호화 열쇠(age) — 서버가 고장 나 새 서버에 복원할 때 입력( sudo ops/restore.sh )
    $(keys_backup_age_secret_line)

[2] 원내 메신저 중계 수신함 복구 코드(X25519 개인키) — NAS 백업에 들어 있지 않음
    새 서버에서  sudo ops/relay-key.sh restore  를 실행하고 아래 56자를 입력
    $(printf '%s' "$code" | cut -d- -f1-7)
    $(printf '%s' "$code" | cut -d- -f8-14)
    (대·소문자 구분 없음, 숫자 0·1·8은 글자 O·I·B로 읽음)

[3] 디스크 암호(LUKS) 복구 암호 — TPM이 고장 나거나 메인보드를 바꿨을 때 부팅 화면에서 입력
    ${LUKS_RECOVERY:-(이번에 새로 만들지 않음 — 처음 설치 때 인쇄한 종이 또는 설치 때 정한 디스크 암호)}

[4] 원장 비상 복구 코드 10개 — 첫 로그인 보안 설정 화면에서 따로 인쇄한 종이를
    이 종이와 함께 같은 오프라인 보관 장소에 보관

보관 확인: 날짜 ______________  서명 ______________
EOF
}

step7() {
  step 7 "종이 열쇠 인쇄…"
  mkdir -p "$PAPER_DIR"
  chmod 700 "$PAPER_DIR"
  local sheet="$PAPER_DIR/paper-keys.txt" answer=""
  (umask 077 && paper_sheet >"$sheet")
  if command -v lp >/dev/null && lpstat -d >/dev/null 2>&1; then
    lp "$sheet" >/dev/null
    echo "      기본 프린터로 인쇄했습니다."
  else
    echo "      연결된 프린터가 없어 화면에 보여 드립니다. 설치 설명서의 빈 양식에 그대로 옮겨 적어 주세요."
    echo
    cat "$sheet"
    echo
  fi
  echo "      백업 열쇠 인쇄본과 메신저 복구 코드는 한 장에 있습니다. 같은 오프라인 보관 장소에 보관해 주세요."
  # 서버 화면(콘솔)에서는 한글을 칠 수 없을 때가 많다 → ok·y도 받는다
  while ! [[ "$answer" =~ ^(확인|[Oo][Kk]|[Yy])$ ]]; do
    printf "      인쇄(또는 옮겨 적기) 후 오프라인 보관을 마쳤으면 '확인'을 입력하세요(한글이 안 되면 ok 또는 y): "
    if ! IFS= read -r answer; then
      echo
      echo "      입력이 끊겼습니다. 종이 열쇠 파일을 지우고 멈춥니다. 다시 실행하면 같은 열쇠로 다시 인쇄합니다." >&2
      shred -u "$sheet" 2>/dev/null || rm -f "$sheet"
      exit 3
    fi
  done
  shred -u "$sheet" 2>/dev/null || rm -f "$sheet"
  done_ "종이 열쇠 파일은 서버에서 지웠습니다."
}

# ── 8. 마지막 화면 ───────────────────────────────────────────
# 원장 설치 코드(owner 기기 등록)는 원장이 서버 앞에 있을 때만 화면에 낸다(--onsite·보통 설치). --remote는 내지 않음
step8() {
  step 8 "설치를 마쳤습니다."
  inst_answers_load || true
  local code scp_host="$SERVER_IP" scp_note=""
  # Tailscale SSH만 쓰는 서버(clinic-server)는 원내 주소로 SSH가 열려 있지 않다 → Tailscale 주소로
  if [ "$SSH_MODE" = tailscale ]; then
    scp_host="$(tailscale ip -4 2>/dev/null | head -n 1)"; scp_host="${scp_host:-<서버 Tailscale 주소>}"
    scp_note="(원장 PC도 Tailscale에 로그인)"
  fi
  code="$(compose exec -T app node apps/api/src/cli.ts enroll-code --purpose owner --hours 72 2>/dev/null | sed -n 's/.*: //p' | head -n 1 || true)"
  cat <<EOF
------------------------------------------------------------------------
  접속 주소        https://$SERVER_IP${SERVER_NAME:+   (또는 https://$SERVER_NAME)}
  루트 인증서       기기마다 한 번 설치(설치 설명서 6장 1번). 원장 PC는 PowerShell에서${scp_note}:
                     scp $OWNER_USER@$scp_host:$DENTAL_VAR/public/dental-root.crt .
                     start .\dental-root.crt
                   또는 브라우저로 https://$SERVER_IP/dental-root.crt
                     ('안전하지 않음' 경고가 한 번 나오면 고급 → 계속. http:// 주소도 됨)
                   설치(Windows): 인증서 설치 → 로컬 컴퓨터 → '모든 인증서를 다음 저장소에 저장' →
                     찾아보기 → 신뢰할 수 있는 루트 인증 기관 → 확인 → 다음 → 마침
  원장 기기 설치 코드 ${code:-(만들지 못함 — sudo docker compose -f $DENTAL_OPT/compose.yml exec app node apps/api/src/cli.ts enroll-code --purpose owner)}
                   (72시간 안에 원장 PC에서 한 번만 사용)
  첫 로그인        admin / 12345 → 원장이 직접 새 비밀번호 → OTP 등록 → 복구 코드 인쇄(같은 오프라인 보관 장소)
------------------------------------------------------------------------
다음 할 일: 1) 원장 PC에 루트 인증서 설치 → 접속 → 설치 코드 입력
           2) sudo /opt/dental/ops/selfcheck.sh 로 점검표 확인·보관
           3) sudo /opt/dental/ops/backup.sh 로 첫 백업을 지금 한 번(NAS 설정 뒤)
EOF
  trial_notice
}

trial_notice() {
  [ -e "$TRIAL_MARK" ] || return 0
  cat <<'EOF'
※ 시범 운영 중: 진짜 직원·환자 자료는 넣지 마세요(가짜 자료만). NAS 백업과 복원 시험이 통과하면
   sudo /opt/dental/ops/install.sh --end-trial  로 시범 운영을 끝냅니다.
EOF
}

remote_finish() {
  inst_answers_load || true
  step 8 "원격 설치를 마쳤습니다(원장 현장 단계는 남아 있음)."
  cat <<EOF
------------------------------------------------------------------------
  접속 주소        https://$SERVER_IP${SERVER_NAME:+   (또는 https://$SERVER_NAME)}  — 원내 업무망에서만
  원장 설치 코드   만들지 않았습니다(원장이 서버 앞에서  sudo /opt/dental/ops/install.sh --onsite)
------------------------------------------------------------------------
봇: Tailscale SSH로 다시 접속해  sudo /opt/dental/ops/install.sh --confirm-network
    (${NET_GUARD_MINUTES:-15}분 안에 하지 않으면 방화벽·Tailscale 프록시가 설치 전으로 되돌아갑니다)
원장(서버 앞에서): sudo /opt/dental/ops/install.sh --onsite
    — NAS 계정 입력(아직 없으면 '나중에') · TPM 디스크 암호 · 종이 열쇠 · 원장 설치 코드와 첫 비밀번호
EOF
  trial_notice
}

# ── NAS 다시 입력 ───────────────────────────────────────────
# (방화벽의 NAS 규칙은 쓰기 시험 전에 nas_check_loop가 넣는다)
nas_reconfigure() {
  keys_ensure_dir
  nas_ask_and_check
}

case "$mode" in
  nas)
    nas_reconfigure
    echo "NAS 설정을 바꿨습니다. 확인:  sudo /opt/dental/ops/backup.sh"
    exit 0
    ;;
  confirm_net)
    systemctl stop "$NET_GUARD_UNIT.timer" >/dev/null 2>&1 || true
    systemctl reset-failed "$NET_GUARD_UNIT.timer" "$NET_GUARD_UNIT.service" >/dev/null 2>&1 || true
    echo "안전장치 예약을 취소했습니다. 방화벽: $(nft list table inet dental >/dev/null 2>&1 && echo 켜짐 || echo 꺼짐), Tailscale: $(inst_tailscale_running && echo 연결됨 || echo 안 됨)"
    exit 0
    ;;
  rollback_net)
    # 늘 새로 만든다(예전 판의 되돌리기 스크립트는 apt 프록시를 남겼음)
    inst_render_net_rollback | inst_put "$NET_ROLLBACK" 700 || true
    systemctl stop "$NET_GUARD_UNIT.timer" >/dev/null 2>&1 || true
    /bin/bash "$NET_ROLLBACK"
    echo "방화벽·Tailscale·apt 프록시를 설치 전으로 되돌렸습니다. 다시 켜기:  sudo /opt/dental/ops/install.sh --only 6"
    exit 0
    ;;
  end_trial)
    [ -e "$TRIAL_MARK" ] || { echo "시범 운영 표시가 없습니다(이미 끝남)."; exit 0; }
    ok="$(printf '%s\n' "SELECT (SELECT coalesce(last_ok, false) FROM ops.backup_status()) AND EXISTS (SELECT 1 FROM ops.restore_test WHERE ok AND at > now() - interval '35 days')" |
      db_psql "$DB_SUPERUSER" "$DB_NAME" 2>/dev/null | tr -d ' ' || true)"
    if [ "$ok" != t ]; then
      echo "아직 끝낼 수 없습니다: 최근 NAS 백업 성공과 복원 시험 통과가 둘 다 있어야 합니다." >&2
      echo "  sudo /opt/dental/ops/backup.sh  →  sudo /opt/dental/ops/restore-test.sh  →  다시 --end-trial" >&2
      exit 1
    fi
    mv -f "$TRIAL_MARK" "$TRIAL_ENDED"
    echo "시범 운영을 끝냈습니다. 이제 진짜 자료를 넣어도 됩니다(백업이 매일 NAS로 갑니다)."
    exit 0
    ;;
  onsite)
    # 원장이 서버 앞(모니터·키보드)에서: 봇이 보면 안 되는 값만 여기서 입력·인쇄한다
    inst_answers_load || die "원격 설치(--remote)가 아직 끝나지 않았습니다."
    step 4 "NAS 백업 공유 폴더(원장이 직접 입력 — 아직 없으면 '나중에')"
    if [ -f "$NAS_ENV" ]; then
      echo "      이미 입력한 NAS 설정을 씁니다(바꾸려면 sudo ops/install.sh --nas)."
      nas_check_loop
    else
      nas_reconfigure
    fi
    step 6 "디스크 암호 TPM 자동 해제…"
    step6_disk_encryption
    done_
    step7
    step8
    exit 0
    ;;
esac

for n in 1 2 3 4 5 6 7 8; do
  if want "$n"; then "step$n"; fi
done
if [ "$mode" = remote ]; then remote_finish; fi
