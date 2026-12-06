# shellcheck shell=bash
# shellcheck disable=SC2034 # 여기 정한 값(ENABLE_UNITS·RELEASE_PUB 등)은 불러 쓰는 install.sh·update.sh·selfcheck.sh가 쓴다
# 설치 꾸러미가 쓰는 설정 파일 만들기 (install.sh·update.sh, ToDo 7.2~7.8). lib/keys.sh·common.sh 다음에 불러 쓴다.
#
# 모든 시스템 경로 앞에 INSTALL_ROOT를 붙인다(시험에서 임시 폴더에 그대로 만들어 보기 위해). 운영은 비어 있음.
#   /etc/dental/install.env          설치 때 답한 값(서버 주소·업무망 대역·SSH 허용 PC·메신저 중계 주소 등, root 600)
#                                    DENTWEB_DB_HOST=<dentweb-host>(IPv4) DENTWEB_DB_PORT=<port>  덴트웹 PC DB(읽기 전용 열람)로
#                                    서버만 나가는 길 — 묻지 않음, 원장 승인 뒤 손으로 넣고 sudo ops/install.sh --only 6.
#                                    비어 있으면 규칙 없음(컨테이너 쪽은 열지 않음)
#   /etc/dental/messenger.env        원내 메신저 설정(root 600, 없으면 install.sh가 만듦 — DB_PASSWORD는 secrets.env의
#                                    DB_PW_MESSENGER_APP과 늘 같게 맞춤). /etc/dental/messenger-off 가 있으면 메신저를 켜지 않음
#   /etc/dental/runtime/             컨테이너에 넘기는 비밀값 파일(secrets.env에서 다시 만듦 — dental.service가 켤 때마다)
#   /etc/dental/firewall.nft         방화벽('inet dental' 표 하나만)
#   /opt/dental → /opt/dental-releases/<판>   지금 쓰는 판(업데이트·되돌리기는 이 연결만 바꿈)
#   /var/lib/dental/                 DB(pgdata)·사진(data)·Caddy 인증서(caddy)·메신저 엑셀(exports)
#   /etc/dental/trial-phase          시범 운영 표시(가짜 자료만 — NAS 백업·복원 확인 전). install.sh --end-trial로 끝냄
#   /etc/dental/net-rollback.sh      원격 설치 안전장치: 방화벽·Tailscale 프록시를 설치 전으로 되돌림(install.sh --remote가 15분 예약)

INSTALL_ROOT="${INSTALL_ROOT:-}"
DENTAL_OPT="${DENTAL_OPT:-$INSTALL_ROOT/opt/dental}"
DENTAL_RELEASES="${DENTAL_RELEASES:-$INSTALL_ROOT/opt/dental-releases}"
DENTAL_VAR="${DENTAL_VAR:-$INSTALL_ROOT/var/lib/dental}"
SYSTEMD_DIR="${SYSTEMD_DIR:-$INSTALL_ROOT/etc/systemd/system}"
INSTALL_ENV="$DENTAL_ETC/install.env"
RUNTIME_DIR="$DENTAL_ETC/runtime"
RELEASE_PUB="$DENTAL_ETC/release-signing.pub"
# 앱 컨테이너는 서버의 전용 계정 dental-app(uid·gid 1500)으로 돈다(compose.yml user:). 출퇴근 사진 폴더
# /var/lib/dental/data 는 이 계정만 열 수 있다(700·600) — 원장 admin·봇 bot 계정은 이 그룹에 넣지 않는다(동의서: 원장만 열람).
APP_USER=dental-app
APP_UID=1500
OWNER_USER="${OWNER_USER:-admin}"      # 원장 관리자 계정(Ubuntu 설치 때 만든 계정, sudo)
BOT_USER="${BOT_USER:-bot}"      # 봇 관리자 계정(따로 만들어 원장이 언제든 끊을 수 있게)
TS_HOSTNAME="${TS_HOSTNAME:-clinic-server}"   # Tailscale에 보이는 서버 이름
PG_UID=999        # postgres 이미지의 postgres 사용자
MESSENGER_UID=1000  # 메신저 컨테이너(node:26 이미지 USER node)
PROXY_PORT=8888   # 도메인 허용 목록 프록시(tinyproxy, 127.0.0.1만)
DOCKER_NETS="172.30.0.0/16"   # compose.yml의 internal·edge·loopback·proxy (172.30.0.0/24·.1.0/24·.2.0/24·.3.0/28)
TRIAL_MARK="$DENTAL_ETC/trial-phase"
MESSENGER_ENV="$DENTAL_ETC/messenger.env"
MESSENGER_OFF_MARK="$DENTAL_ETC/messenger-off"
TRIAL_ENDED="$DENTAL_ETC/trial-ended"
BOT_OFF_MARK="$DENTAL_ETC/bot-off"
NET_ROLLBACK="$DENTAL_ETC/net-rollback.sh"
NET_GUARD_UNIT="dental-net-rollback"
UFW_WAS_ACTIVE="$DENTAL_ETC/ufw-was-active"
TAILSCALED_DROPIN="$INSTALL_ROOT/etc/systemd/system/tailscaled.service.d/50-dental-proxy.conf"
APT_PROXY_CONF="$INSTALL_ROOT/etc/apt/apt.conf.d/95dental-proxy"

INSTALL_KEYS=(SERVER_IP SERVER_NAME LAN_CIDRS GATEWAY DNS_SERVERS ADMIN_SSH_IP MESSENGER_RELAY_HOST DENTWEB_DB_HOST DENTWEB_DB_PORT)

# ── 설치 때 답한 값 ─────────────────────────────────────────
inst_answers_load() {
  local key value
  for key in "${INSTALL_KEYS[@]}"; do printf -v "$key" '%s' ""; done
  [ -r "$INSTALL_ENV" ] || return 1
  while IFS='=' read -r key value || [ -n "$key" ]; do
    for k in "${INSTALL_KEYS[@]}"; do [ "$key" = "$k" ] && printf -v "$key" '%s' "$value"; done
  done <"$INSTALL_ENV"
  [ -n "$SERVER_IP" ] && [ -n "$LAN_CIDRS" ]
}

inst_answers_save() {
  local key
  for key in "${INSTALL_KEYS[@]}"; do printf '%s=%s\n' "$key" "${!key}"; done | keys_write_secret "$INSTALL_ENV"
}

# 지금 서버의 주소·대역·공유기·DNS를 찾는다(물을 때 기본값)
inst_detect_network() {
  local dev cidr
  SERVER_IP="${SERVER_IP:-$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit } }')}"
  GATEWAY="${GATEWAY:-$(ip -4 route show default 2>/dev/null | awk '{ print $3; exit }')}"
  dev="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit } }')"
  if [ -z "$LAN_CIDRS" ] && [ -n "$dev" ]; then
    cidr="$(ip -4 -o addr show dev "$dev" 2>/dev/null | awk '{ print $4; exit }')"
    [ -n "$cidr" ] && LAN_CIDRS="$(python3 -c 'import ipaddress,sys; print(ipaddress.ip_interface(sys.argv[1]).network)' "$cidr" 2>/dev/null || true)"
  fi
  if [ -z "$DNS_SERVERS" ]; then
    DNS_SERVERS="$(resolvectl dns 2>/dev/null | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}' | grep -vx '100\.100\.100\.100' | sort -u | paste -sd, - || true)"
    DNS_SERVERS="${DNS_SERVERS:-$GATEWAY}"
  fi
}

inst_valid_ip() {
  local o
  [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  for o in ${1//./ }; do [ "$o" -le 255 ] || return 1; done
}
inst_valid_cidrs() {
  local c
  [ -n "$1" ] || return 1
  for c in ${1//,/ }; do [[ "$c" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/[0-9]{1,2}$ ]] || return 1; done
}
inst_valid_host() { [ -z "$1" ] || [[ "$1" =~ ^[A-Za-z0-9.-]+$ ]]; }

# 업무망 주소가 붙은 인터페이스. 없으면 이 병원 서버의 enp1s0.
inst_lan_iface() {
  local iface=""
  if [ -n "${LAN_IFACE:-}" ] && [[ "${LAN_IFACE}" =~ ^[A-Za-z0-9._:-]+$ ]]; then
    printf '%s' "$LAN_IFACE"
    return
  fi
  if [ -n "${SERVER_IP:-}" ]; then
    iface="$(ip -4 -o addr show 2>/dev/null | awk -v ip="$SERVER_IP" '{ split($4, a, "/"); if (a[1] == ip) { print $2; exit } }')"
  fi
  if [[ "$iface" =~ ^[A-Za-z0-9._:-]+$ ]]; then printf '%s' "$iface"; else printf '%s' enp1s0; fi
}

# SSH 들어오는 길: tailscale = Tailscale SSH만(openssh 서버 없음 — clinic-server 기본), openssh = 열쇠 SSH(sshd).
# SSH_MODE로 정할 수 있고, 없으면 openssh-server 패키지가 깔려 있을 때만 openssh.
inst_ssh_mode() {
  case "${SSH_MODE:-}" in
    tailscale | openssh) printf '%s' "$SSH_MODE" ;;
    *) if dpkg -s openssh-server >/dev/null 2>&1; then printf openssh; else printf tailscale; fi ;;
  esac
}
# Tailscale SSH가 켜져 있나(tailscale set --ssh)
inst_tailscale_ssh_on() {
  tailscale debug prefs 2>/dev/null | grep -qE '"RunSSH": *true'
}
# ufw가 켜져 있나(설정 파일로 — 화면 문구는 언어에 따라 바뀜)
inst_ufw_active() {
  command -v ufw >/dev/null 2>&1 && grep -qx 'ENABLED=yes' "$INSTALL_ROOT/etc/ufw/ufw.conf" 2>/dev/null
}

# 한 줄 질문(기본값은 Enter). 입력이 없으면(자동 설치) 기본값
inst_ask() {
  local var="$1" prompt="$2" def="${!1:-}" answer
  printf '      %s%s: ' "$prompt" "${def:+ [Enter = $def]}"
  if IFS= read -r answer; then printf -v "$var" '%s' "${answer:-$def}"; else echo; printf -v "$var" '%s' "$def"; fi
}

inst_answers_ask() {
  inst_detect_network
  echo "      서버 주소·업무망을 확인합니다(모르면 Enter — 지금 서버에서 찾은 값을 씁니다)."
  while true; do
    inst_ask SERVER_IP "서버 IP 주소(공유기에서 고정해 둔 주소)"
    inst_valid_ip "$SERVER_IP" && break
    echo "      IP 주소 형식이 아닙니다(예: 192.0.2.10)."
  done
  while true; do
    inst_ask SERVER_NAME "서버 이름(공유기 DNS에 등록했을 때만, 없으면 Enter)"
    inst_valid_host "$SERVER_NAME" && break
    echo "      영문·숫자·점·하이픈만 쓸 수 있습니다."
  done
  while true; do
    inst_ask LAN_CIDRS "업무망 대역(이 대역의 기기만 접속, 여러 개는 쉼표)"
    inst_valid_cidrs "$LAN_CIDRS" && break
    echo "      대역 형식이 아닙니다(예: 192.0.2.0/24)."
  done
  inst_ask GATEWAY "공유기 주소"
  inst_ask DNS_SERVERS "DNS 주소(보통 공유기와 같음)"
  # Tailscale SSH만 쓰는 서버(openssh 없음)는 원내 SSH 허용 PC를 묻지 않는다(열 SSH 서버가 없음)
  while [ "$(inst_ssh_mode)" = openssh ]; do
    inst_ask ADMIN_SSH_IP "원격 관리(SSH)를 허용할 원장 PC 1대의 IP(쓰지 않으면 Enter — SSH 닫힘)"
    [ -z "$ADMIN_SSH_IP" ] || inst_valid_ip "$ADMIN_SSH_IP" && break
    echo "      IP 주소 형식이 아닙니다."
  done
  while true; do
    inst_ask MESSENGER_RELAY_HOST "원내 메신저 중계 수신함 주소(도메인, 아직 없으면 Enter)"
    inst_valid_host "$MESSENGER_RELAY_HOST" && break
    echo "      도메인 형식이 아닙니다."
  done
}

inst_server_hosts() {
  printf '%s%s' "$SERVER_IP" "${SERVER_NAME:+ $SERVER_NAME}"
}

# ── NAS 설정 입력(4단계, sudo ops/install.sh --nas로 다시) ───────────────
# '나중에'라고 답하면 아무것도 쓰지 않고 2(NAS 공유 폴더·계정이 아직 없을 때 — 시범 운영은 가짜 자료만)
inst_nas_ask() {
  local t host port share user pass pass2
  echo "      NAS 백업 공유 폴더를 입력합니다(설치 설명서 'NAS 준비'에서 만든 폴더·계정). 아직 없으면 '나중에'."
  while true; do
    printf "      NAS 종류 — smb(시놀로지·QNAP 기본) 또는 nfs, 아직 없으면 '나중에' [Enter = smb]: "
    IFS= read -r t || t=""
    t="${t:-smb}"
    case "$t" in
      smb | nfs) break ;;
      나중에 | later) return 2 ;;
      *) echo "      smb·nfs·나중에 중 하나를 입력해 주세요." ;;
    esac
  done
  while true; do
    printf '      NAS IP 주소: '
    IFS= read -r host || host=""
    inst_valid_ip "$host" && break
    echo "      IP 주소 형식이 아닙니다(예: 192.0.2.20)."
  done
  port="$([ "$t" = nfs ] && echo 2049 || echo 445)"
  while true; do
    if [ "$t" = smb ]; then printf '      공유 폴더 이름(예: dental-backup): '; else printf '      내보내기 경로(예: /volume1/dental-backup): '; fi
    IFS= read -r share || share=""
    [[ "$share" =~ ^[A-Za-z0-9._/-]+$ ]] && break
    echo "      영문·숫자·점·밑줄·하이픈·/만 쓸 수 있습니다."
  done
  user="" pass=""
  if [ "$t" = smb ]; then
    printf '      NAS 계정 이름: '
    IFS= read -r user || user=""
    while true; do
      printf '      NAS 계정 비밀번호(화면에 보이지 않음): '
      IFS= read -rs pass || pass=""
      echo
      printf '      한 번 더: '
      IFS= read -rs pass2 || pass2=""
      echo
      [ -n "$pass" ] && [ "$pass" = "$pass2" ] && break
      echo "      두 번 입력한 비밀번호가 다릅니다."
    done
  fi
  printf 'NAS_TYPE=%s\nNAS_HOST=%s\nNAS_PORT=%s\nNAS_SHARE=%s\nNAS_USER=%s\nNAS_PASSWORD=%s\n' "$t" "$host" "$port" "$share" "$user" "$pass" |
    keys_write_secret "$DENTAL_ETC/backup-nas.env"
}

# NAS 쓰기 시험: 붙이기 → 작은 파일 쓰고 읽기 → 지우기
inst_nas_write_test() {
  local probe
  (
    nas_mount
    probe="$NAS_DIR/.dental-write-test-$$"
    printf 'dental %s\n' "$(date --iso-8601=seconds)" >"$probe" && grep -q dental "$probe" && rm -f "$probe"
    nas_umount
  )
}

# 자동 출석 토큰·도우미 설정. /etc/dental 은 710(root:dental-assert) 또는 700이라
# dental-presence 가 통과하지 못한다. 그래서 /var/lib/dental/lan-presence/ 에 둔다.
# 토큰은 secrets.env 와 /etc/dentweb/secrets.env 어디에도 넣지 않는다. 이미 있으면 값을 바꾸지 않는다.
LAN_PRESENCE_USER=dental-presence
LAN_PRESENCE_DIR="$DENTAL_VAR/lan-presence"
LAN_PRESENCE_TOKEN_FILE="$LAN_PRESENCE_DIR/lan-presence.token"
LAN_PRESENCE_ENV_FILE="$LAN_PRESENCE_DIR/lan-presence.env"

inst_ensure_presence_user() {
  inst_ensure_app_user
  getent group "$LAN_PRESENCE_USER" >/dev/null 2>&1 || groupadd --system "$LAN_PRESENCE_USER"
  if ! id "$LAN_PRESENCE_USER" >/dev/null 2>&1; then
    useradd --system --gid "$LAN_PRESENCE_USER" --groups "$APP_USER" \
      --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$LAN_PRESENCE_USER"
  else
    usermod -aG "$APP_USER" "$LAN_PRESENCE_USER" >/dev/null 2>&1 || true
    usermod -aG "$LAN_PRESENCE_USER" "$LAN_PRESENCE_USER" >/dev/null 2>&1 || true
  fi
}

# 예전 위치(/etc/dental/lan-presence.token)가 있고 새 파일이 없으면 내용을 옮긴다. 새 파일이 있으면 그 값을 유지한다.
inst_lan_presence_migrate() {
  local old="$1" new="$2" tmp
  if [ -s "$new" ]; then
    rm -f "$old"
    return 0
  fi
  if [ -s "$old" ]; then
    tmp="$(umask 077 && mktemp "$LAN_PRESENCE_DIR/.mig.XXXXXX")"
    cat "$old" >"$tmp"
    mv -f "$tmp" "$new"
    rm -f "$old"
  fi
}

inst_ensure_lan_presence() {
  local tok="$LAN_PRESENCE_TOKEN_FILE" envf="$LAN_PRESENCE_ENV_FILE" tmp copy iface
  if [ -z "${INSTALL_ROOT:-}" ]; then
    inst_ensure_presence_user
    mkdir -p /run/dental/lan-presence
    chown "$APP_UID:$APP_UID" /run/dental/lan-presence
    chmod 750 /run/dental/lan-presence
  fi
  mkdir -p "$DENTAL_VAR" "$LAN_PRESENCE_DIR"
  chmod 755 "$DENTAL_VAR"
  if id "$LAN_PRESENCE_USER" >/dev/null 2>&1 && getent group "$LAN_PRESENCE_USER" >/dev/null 2>&1; then
    chown "$LAN_PRESENCE_USER:$LAN_PRESENCE_USER" "$LAN_PRESENCE_DIR"
  else
    chown root:root "$LAN_PRESENCE_DIR"
  fi
  chmod 750 "$LAN_PRESENCE_DIR"
  inst_lan_presence_migrate "$DENTAL_ETC/lan-presence.token" "$tok"
  if [ ! -s "$tok" ]; then
    tmp="$(umask 077 && mktemp "$LAN_PRESENCE_DIR/.tok.XXXXXX")"
    openssl rand -hex 32 >"$tmp"
    mv -f "$tmp" "$tok"
  fi
  if id "$LAN_PRESENCE_USER" >/dev/null 2>&1 && getent group "$LAN_PRESENCE_USER" >/dev/null 2>&1; then
    chown "$LAN_PRESENCE_USER:$LAN_PRESENCE_USER" "$tok"
  else
    chown root:root "$tok"
  fi
  chmod 600 "$tok"
  iface="$(inst_lan_iface)"
  printf 'LAN_IFACE=%s\nLAN_CIDRS=%s\n' "$iface" "${LAN_CIDRS:-192.0.2.0/24}" >"$LAN_PRESENCE_DIR/.env.new"
  if [ -f "$envf" ] && cmp -s "$LAN_PRESENCE_DIR/.env.new" "$envf"; then
    rm -f "$LAN_PRESENCE_DIR/.env.new"
  else
    mv -f "$LAN_PRESENCE_DIR/.env.new" "$envf"
  fi
  rm -f "$DENTAL_ETC/lan-presence.env"
  if id "$LAN_PRESENCE_USER" >/dev/null 2>&1 && getent group "$LAN_PRESENCE_USER" >/dev/null 2>&1; then
    chown "$LAN_PRESENCE_USER:$LAN_PRESENCE_USER" "$envf"
  else
    chown root:root "$envf"
  fi
  chmod 640 "$envf"
  mkdir -p "$RUNTIME_DIR"
  copy="$(umask 077 && mktemp "$RUNTIME_DIR/.lan.XXXXXX")"
  cat "$tok" >"$copy"
  chown "$APP_UID:$APP_UID" "$copy"
  chmod 600 "$copy"
  mv -f "$copy" "$RUNTIME_DIR/lan-presence.token"
}

# dental-presence 로 토큰과 설정을 실제로 읽어 본다.
# INSTALL_ROOT(설치 시험)는 임시 폴더가 700이라, 러너에 이미 있는 dental-presence 가 그 폴더를 통과하지 못한다.
# 그 경우는 계정으로 읽는 확인을 건너뛴다. 운영 설치(INSTALL_ROOT 없음)는 그대로 확인한다.
inst_lan_presence_verify() {
  local tok="$LAN_PRESENCE_TOKEN_FILE" envf="$LAN_PRESENCE_ENV_FILE"
  if [ -n "${INSTALL_ROOT:-}" ]; then
    return 0
  fi
  if ! id "$LAN_PRESENCE_USER" >/dev/null 2>&1; then
    die "자동 출석 계정 $LAN_PRESENCE_USER 이 없습니다."
  fi
  [ -s "$tok" ] || die "자동 출석 토큰이 없습니다: $tok"
  if ! runuser -u "$LAN_PRESENCE_USER" -- cat "$tok" >/dev/null; then
    die "자동 출석 계정 $LAN_PRESENCE_USER 이 토큰을 읽지 못합니다: $tok (/etc/dental 은 통과할 수 없습니다)"
  fi
  if ! runuser -u "$LAN_PRESENCE_USER" -- cat "$envf" >/dev/null; then
    die "자동 출석 계정 $LAN_PRESENCE_USER 이 설정을 읽지 못합니다: $envf"
  fi
}

# ── 컨테이너에 넘기는 비밀값(dental.service가 켤 때마다 secrets.env에서 다시 만듦) ──────────
inst_render_runtime() {
  local tmp
  mkdir -p "$RUNTIME_DIR"
  chown root:root "$RUNTIME_DIR"
  chmod 700 "$RUNTIME_DIR"
  tmp="$(umask 077 && mktemp "$RUNTIME_DIR/.tmp.XXXXXX")"
  printf 'DB_PASSWORD=%s\nSESSION_SECRET=%s\nDEVICE_TOKEN_KEY=%s\n' "$(keys_secret DB_PASSWORD)" "$(keys_secret SESSION_SECRET)" "$(keys_secret DEVICE_TOKEN_KEY)" >"$tmp"
  chown "$APP_UID:$APP_UID" "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$RUNTIME_DIR/app-secrets.env"
  tmp="$(umask 077 && mktemp "$RUNTIME_DIR/.tmp.XXXXXX")"
  printf '%s' "$(keys_secret POSTGRES_PASSWORD)" >"$tmp"
  chown "$PG_UID:$PG_UID" "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$RUNTIME_DIR/postgres-password"
  local c
  for c in "${RUNTIME_COPIES[@]}"; do inst_runtime_copy "$c"; done
  inst_ensure_messenger_env
  inst_reports_assertion_files
  inst_ensure_lan_presence
}

# 보고서 단언 열쇠(secrets.env의 REPORTS_ASSERTION_KEY만). 사용자 비밀번호가 아니고 화면에 내지 않는다.
# 포털 사본은 uid 1500·600. 호스트 사본은 그룹 dental-assert가 있으면 640, 없으면 root 600.
# 덴트웹 유닛 파일은 고치지 않는다. 그 서비스가 읽으려면 그룹에 들어가는 것은 덴트웹 쪽 패치다.
inst_reports_assertion_files() {
  local key tmp gid mode
  # 그룹과 /etc/dental 통과(710)를 열쇠 파일보다 먼저. 기존 열쇠 값은 바꾸지 않는다.
  keys_reports_dir_access
  key="$(keys_secret REPORTS_ASSERTION_KEY)"
  tmp="$(umask 077 && mktemp "$RUNTIME_DIR/.tmp.XXXXXX")"
  if [ -n "$key" ]; then printf '%s\n' "$key" >"$tmp"; fi
  chown "$APP_UID:$APP_UID" "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$RUNTIME_DIR/reports-assertion.key"
  gid=""
  mode=600
  if getent group dental-assert >/dev/null 2>&1; then
    gid=dental-assert
    mode=640
  fi
  tmp="$(umask 077 && mktemp "$DENTAL_ETC/.tmp.XXXXXX")"
  if [ -n "$key" ]; then printf '%s\n' "$key" >"$tmp"; fi
  if [ -n "$gid" ]; then
    chown "root:$gid" "$tmp"
    chmod "$mode" "$tmp"
  else
    chown root:root "$tmp"
    chmod 600 "$tmp"
  fi
  mv -f "$tmp" "$DENTAL_ETC/reports-assertion.key"
}

# ── 원내 메신저(별도 저장소 messenger, 꾸러미의 messenger/ — ops/release/messenger.pin) ──
# 꾸러미에 메신저 이미지 묶음이 있고 서버에 불러졌을 때만 켠다(.env MESSENGER=on, COMPOSE_PROFILES=messenger).
# 없으면 지금과 똑같이 꺼짐: compose의 messenger 서비스는 안 뜨고 Caddy는 /messenger를 포털로 보낸다.

# 메신저 설정 파일(root 600). 없으면 만든다. 있으면 DB_PASSWORD만 secrets.env(DB_PW_MESSENGER_APP — inst_db_bootstrap이
# messenger_app 역할에 넣는 값)에 맞추고 나머지 줄은 손대지 않는다. 비밀값은 화면·인자에 내지 않는다(printf는 셸 내장).
# 백업하지 않는다(backup-config-files.conf에 없음 — secrets.env에서 다시 만들 수 있음).
inst_ensure_messenger_env() {
  local pw
  pw="$(keys_secret DB_PW_MESSENGER_APP)"
  [ -n "$pw" ] || return 0
  if [ ! -f "$MESSENGER_ENV" ]; then
    printf 'NODE_ENV=production\nLOG_LEVEL=info\nDB_HOST=db\nDB_PORT=5432\nDB_NAME=dental\nDB_USER=messenger_app\nDB_PASSWORD=%s\nPORTAL_INTROSPECT_URL=http://app:8081/internal/session/introspect\nPORTAL_LOGIN_URL=/\nDEV_TOOLS=false\n' "$pw" |
      keys_write_secret "$MESSENGER_ENV"
    return 0
  fi
  if [ "$(keys_env_value "$MESSENGER_ENV" DB_PASSWORD)" != "$pw" ]; then
    { grep -v '^DB_PASSWORD=' "$MESSENGER_ENV" || true; printf 'DB_PASSWORD=%s\n' "$pw"; } | keys_write_secret "$MESSENGER_ENV"
  fi
  chown root:root "$MESSENGER_ENV"
  chmod 600 "$MESSENGER_ENV"
}

# selfcheck: 메신저 설정 파일이 root 600이고 DB_PASSWORD가 secrets.env와 같은지(값은 내지 않음). 틀리면 이유를 찍고 1
inst_messenger_env_check() {
  local why
  why="$(keys_check_mode "$MESSENGER_ENV" 600)" || { printf '%s: %s' "$MESSENGER_ENV" "$why"; return 1; }
  [ "$(keys_env_value "$MESSENGER_ENV" DB_PASSWORD)" = "$(keys_secret DB_PW_MESSENGER_APP)" ] ||
    { printf '%s의 DB_PASSWORD가 secrets.env(DB_PW_MESSENGER_APP)와 다름' "$MESSENGER_ENV"; return 1; }
}

# 지금 돌고 있는 메신저 컨테이너의 이미지 판(dental-messenger-app:<판>). 없으면 아무것도 찍지 않음
inst_messenger_running_version() {
  local img
  img="$(docker ps --filter label=com.docker.compose.project=dental --filter label=com.docker.compose.service=messenger --format '{{.Image}}' 2>/dev/null | head -n1)" || return 0
  case "$img" in
    dental-messenger-app:*) printf '%s' "${img#dental-messenger-app:}" ;;
  esac
}

# 점으로 나눈 판 비교: $1 이 $2 보다 낮으면 0(0.2.9 < 0.2.10)
inst_version_lt() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n1)" = "$1" ]
}

# 메신저 판을 낮추지 않는다(리뷰 수정 1차 PR-6, 확인표 5-b). 꾸러미 판이 지금 돌고 있는 판보다 낮으면 이유를 찍고 1.
# 정말 낮춰야 할 때만 MESSENGER_ALLOW_DOWNGRADE=1(update.sh 는 --allow-messenger-downgrade)로 진행 — 경고만 남긴다.
# messenger.pin 자체는 여기서 바꾸지 않는다.
inst_messenger_downgrade_guard() {
  local want="$1" cur
  cur="$(inst_messenger_running_version)"
  [ -n "$cur" ] || return 0
  inst_version_lt "$want" "$cur" || return 0
  if [ "${MESSENGER_ALLOW_DOWNGRADE:-0}" = 1 ]; then
    echo "⚠ 원내 메신저 판을 낮춥니다(지금 $cur → 꾸러미 $want, MESSENGER_ALLOW_DOWNGRADE=1)." >&2
    return 0
  fi
  printf '원내 메신저 판을 낮출 수 없습니다(지금 %s, 꾸러미 %s). 꾸러미가 맞는지 확인하고, 정말 낮추려면 --allow-messenger-downgrade(또는 MESSENGER_ALLOW_DOWNGRADE=1)를 붙여 다시 실행하세요' "$cur" "$want"
  return 1
}

# 꾸러미의 메신저 이미지 묶음을 체크섬 확인 뒤 docker에 불러온다. 묶음이 없으면 아무것도 하지 않음(0).
# 지금 돌고 있는 메신저보다 낮은 판이면(명시 플래그 없이) 불러오기 전에 멈춘다.
# 틀리면 이유를 찍고 1(부르는 쪽이 "아무것도 바꾸지 않았습니다"로 멈춤)
inst_messenger_load() {
  local src="$1" v
  [ -f "$src/messenger/VERSION" ] || return 0
  v="$(cat "$src/messenger/VERSION")"
  inst_messenger_downgrade_guard "$v" || return 1
  [ -f "$src/messenger/dental-messenger-app.tar.gz" ] || { printf '메신저 이미지 묶음이 없습니다'; return 1; }
  (cd "$src/messenger" && sha256sum --check --quiet --status dental-messenger-app.tar.gz.sha256) ||
    { printf '메신저 이미지 묶음 체크섬이 맞지 않습니다'; return 1; }
  gunzip -c "$src/messenger/dental-messenger-app.tar.gz" | docker load -q >/dev/null 2>&1 ||
    { printf '메신저 이미지를 불러오지 못했습니다'; return 1; }
  docker image inspect "dental-messenger-app:$v" >/dev/null 2>&1 ||
    { printf '꾸러미에 메신저 이미지(dental-messenger-app:%s)가 없습니다' "$v"; return 1; }
}

# 판 폴더의 메신저 판(켤 수 있을 때만 출력): messenger/VERSION이 있고, 그 이미지가 서버에 있고, messenger-off 표시가 없을 때
inst_messenger_version() {
  local dir="$1" v
  { [ -f "$dir/messenger/VERSION" ] && [ ! -e "$MESSENGER_OFF_MARK" ]; } || return 0
  v="$(cat "$dir/messenger/VERSION")"
  docker image inspect "dental-messenger-app:$v" >/dev/null 2>&1 || return 0
  printf '%s' "$v"
}

# 메신저가 꺼진 판이면 남아 있는 메신저 컨테이너를 내린다(compose up은 꺼진 profile의 컨테이너를 그대로 둠).
# --runtime-only가 부른다 — 설치·업데이트·되돌리기·서버 켤 때 모두 compose up 전에 지나감
inst_messenger_reconcile() {
  local dir="$1" ids
  grep -qx 'MESSENGER=on' "$dir/.env" 2>/dev/null && return 0
  ids="$(docker ps -aq --filter label=com.docker.compose.project=dental --filter label=com.docker.compose.service=messenger 2>/dev/null)" || return 0
  [ -z "$ids" ] && return 0
  # shellcheck disable=SC2086 # 컨테이너 ID 여러 개
  docker rm -f $ids >/dev/null 2>&1 || true
}

# 포털 컨테이너(메신저 빼고 전부). 메신저는 따로 켜서, 메신저가 안 떠도 포털 켜기·dental.service·기동 점검은 실패하지 않게
PORTAL_SERVICES=(db app caddy)
# inst_compose_up COMPOSE_FILE [up 인자…] — 포털만 up(인자 그대로, 예: --wait --wait-timeout 300; 실패하면 1),
# 그다음 .env가 MESSENGER=on이면 메신저를 기다리지 않고 켬(실패해도 경고만, 0). 메신저 상태는 selfcheck가 따로 알림
# 보고서 브리지 표시(/etc/dental/reports-bridge.on)가 있을 때만 소켓 마운트를 더한다.
# 없으면 compose.yml 하나 — 브리지가 없어도 포털 켜기는 그대로다. 업데이트는 이 표시를 지우지 않는다.
inst_reports_bridge_mark() {
  printf '%s\n' "${DENTAL_ETC:-/etc/dental}/reports-bridge.on"
}

inst_compose_up() {
  local file="$1"
  shift
  local -a files=(-f "$file")
  local extra
  extra="$(dirname "$file")/ops/compose.reports-bridge.yml"
  if [ -f "$(inst_reports_bridge_mark)" ] && [ -f "$extra" ]; then
    files+=(-f "$extra")
  fi
  docker compose "${files[@]}" up -d --remove-orphans "$@" "${PORTAL_SERVICES[@]}" || return 1
  if grep -qx 'MESSENGER=on' "$(dirname "$file")/.env" 2>/dev/null; then
    docker compose -f "$file" up -d messenger >/dev/null 2>&1 ||
      echo "⚠ 원내 메신저를 켜지 못했습니다(포털은 정상): docker compose -f $file logs messenger" >&2
  fi
  return 0
}

# 메신저 컨테이너가 healthy가 될 때까지(최대 TRIES×2초). 메신저가 꺼진 판이면 바로 0
inst_messenger_wait() {
  local tries="${1:-60}" i
  grep -qx 'MESSENGER=on' "$DENTAL_OPT/.env" 2>/dev/null || return 0
  for i in $(seq 1 "$tries"); do
    [ "$i" -gt 1 ] && sleep 2
    [ "$(docker inspect -f '{{.State.Health.Status}}' dental-messenger-1 2>/dev/null)" = healthy ] && return 0
  done
  return 1
}

# 컨테이너용 열쇠 사본(ADR 006 §5·§7, ToDo 7.11·7.11b): 원본은 root 600이라 root가 아닌 컨테이너가 못 읽는다.
# '원본|사본 이름|읽는 컨테이너 uid' — 사본은 $RUNTIME_DIR/<사본 이름>(그 uid, 600), compose가 읽기 전용으로 연결.
# 원본이 아직 없으면 빈 파일 — 연결할 파일이 늘 있어야 Docker가 폴더를 만들지 않는다(포털은 이때 세션 확인에 503).
RUNTIME_COPIES=(
  "$INTROSPECT_CLIENTS_ENV|portal-introspect-clients.env|$APP_UID"     # 포털(app): 세션 확인 부르는 쪽 해시만
  "$PORTAL_CLIENT_ENV|messenger-portal-client.env|$MESSENGER_UID"      # 메신저: 세션 확인 토큰(PORTAL_INTROSPECT_TOKEN)
  "$NOTICE_CLIENTS_ENV|messenger-notice-clients.env|$MESSENGER_UID"    # 메신저: 시스템 알림 받는 쪽(앱 토큰 해시·HMAC 열쇠)
)

inst_runtime_copy() {
  local src="${1%%|*}" rest="${1#*|}" name uid tmp
  name="${rest%%|*}"
  uid="${rest#*|}"
  tmp="$(umask 077 && mktemp "$RUNTIME_DIR/.tmp.XXXXXX")"
  if [ -f "$src" ]; then cat "$src" >"$tmp"; fi
  chown "$uid:$uid" "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$RUNTIME_DIR/$name"
}

# selfcheck: 사본마다 있음·600·그 uid·원본과 같은 내용(원본이 없으면 빈 파일). 틀리면 이유를 찍고 1
inst_runtime_copies_check() {
  local c src rest name uid dst
  for c in "${RUNTIME_COPIES[@]}"; do
    src="${c%%|*}" rest="${c#*|}"
    name="${rest%%|*}" uid="${rest#*|}" dst="$RUNTIME_DIR/$name"
    if [ ! -f "$dst" ]; then
      printf '%s 없음' "$dst"
      return 1
    fi
    if [ "$(stat -c '%a %u' "$dst")" != "600 $uid" ]; then
      printf '%s 권한·소유자 %s(600 %s이어야 함)' "$dst" "$(stat -c '%a %u' "$dst")" "$uid"
      return 1
    fi
    if [ -f "$src" ]; then
      cmp -s "$src" "$dst" || { printf '%s 내용이 %s와 다름' "$dst" "$src"; return 1; }
    elif [ -s "$dst" ]; then
      printf '%s 원본이 없는데 사본에 내용이 있음' "$dst"
      return 1
    fi
  done
}

# DB 역할·멤버십·DB 만들기(db/src/bootstrap.ts, 관리자 접속). 비밀번호는 secrets.env에 맞춤 — 다시 실행해도 안전.
# install.sh와 update.sh(마이그레이션 직전)가 부른다: 역할 멤버십은 클러스터 단위라 migrator가 마이그레이션에서 줄 수 없다(0018).
inst_db_bootstrap() {
  local compose_file="$1"
  DATABASE_ADMIN_URL="postgres://postgres:$(keys_secret POSTGRES_PASSWORD)@db:5432/postgres" \
    DB_PW_MIGRATOR="$(keys_secret DB_PW_MIGRATOR)" DB_PW_APP_LOGIN="$(keys_secret DB_PASSWORD)" \
    DB_PW_OPS_WRITER="$(keys_secret DB_PW_OPS_WRITER)" DB_PW_BACKUP_READER="$(keys_secret DB_PW_BACKUP_READER)" \
    DB_PW_MESSENGER_APP="$(keys_secret DB_PW_MESSENGER_APP)" \
    docker compose -f "$compose_file" run --rm --no-deps -T -e DATABASE_ADMIN_URL -e DB_PW_MIGRATOR -e DB_PW_APP_LOGIN -e DB_PW_OPS_WRITER \
    -e DB_PW_BACKUP_READER -e DB_PW_MESSENGER_APP app node db/src/cli.ts bootstrap
}

# 메신저 귀가 엑셀(환자 이름, 30일 보관). 컨테이너 uid 1000·700. 업데이트(--runtime-only)에서도 멱등 호출.
inst_ensure_exports_dir() {
  mkdir -p "$DENTAL_VAR/exports"
  chown "$MESSENGER_UID:$MESSENGER_UID" "$DENTAL_VAR/exports"
  chmod 700 "$DENTAL_VAR/exports"
}

# 호스트가 받아 둔 공휴일. 앱(uid 1500)은 읽기만 한다.
inst_ensure_holiday_dir() {
  mkdir -p "$DENTAL_VAR/holidays"
  chmod 755 "$DENTAL_VAR" "$DENTAL_VAR/holidays"
}

# 덴트웹 연차 표시 파일. 앱(uid 1500)이 desired·history를 쓰고, 같은 그룹의 중계가 status를 남긴다.
# setgid라 중계가 만든 파일도 그룹 dental-app을 물려받는다.
inst_ensure_leave_sync_dir() {
  mkdir -p "$DENTAL_VAR/leave-sync"
  chown "$APP_UID:$APP_UID" "$DENTAL_VAR/leave-sync"
  chmod 2770 "$DENTAL_VAR/leave-sync"
}

# 직원 명부 파일(staff-roster.json, docs/staff-roster.md). 앱(uid 1500)이 쓰고, 같은 서버의 기공장부
# (덴트웹 보고서 서비스, 호스트 계정 dentweb)가 그룹으로 읽기만 한다. 폴더 2750 1500:<그룹>, 파일 0640.
# setgid라 앱이 만든 파일은 그룹을 물려받는다(앱이 그 그룹에 들지 않아도). 그룹은 쓰지도 지우지도 못한다.
# 그룹(STAFF_ROSTER_GID): ① 설치 때 준 값(숫자 gid 또는 그룹 이름, none이면 끔 — 아래 파일에 남겨 기동마다 같게)
#   ② 남겨 둔 값 ③ 호스트 그룹 dentweb의 gid ④ 없으면 경고하고 그룹 없이(폴더 0700, 앱만).
# DB 역할·권한은 건드리지 않는다. 기동(--runtime-only)을 멈추지 않는다 — 틀린 값은 경고만.
STAFF_ROSTER_CONF="$DENTAL_ETC/staff-roster.env"
STAFF_ROSTER_DEFAULT_GROUP="${STAFF_ROSTER_DEFAULT_GROUP:-dentweb}"  # 시험만 바꾼다

# 그룹 값 → 숫자 gid. none·빈 값은 빈 줄. root(0)·없는 그룹 이름·형식 오류는 실패(1)
inst_staff_roster_resolve_gid() {
  local v="$1" gid
  case "$v" in
    "" | none) return 0 ;;
  esac
  if [[ "$v" =~ ^[0-9]{1,10}$ ]]; then gid="$((10#$v))"
  elif [[ "$v" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then gid="$(getent group "$v" 2>/dev/null | cut -d: -f3 || true)"
  else return 1
  fi
  [ -n "$gid" ] && [ "$gid" != 0 ] || return 1
  printf '%s' "$gid"
}

# 쓸 gid(빈 값 = 그룹 없음)를 찍는다. 경고는 stderr
inst_staff_roster_gid() {
  local saved="" gid
  if [ -n "${STAFF_ROSTER_GID+x}" ]; then
    if gid="$(inst_staff_roster_resolve_gid "$STAFF_ROSTER_GID")"; then
      # 준 값은 남긴다(기동마다 dental.service 가 환경 없이 --runtime-only 를 부른다)
      (umask 077 && printf 'STAFF_ROSTER_GID=%s\n' "${gid:-none}" >"$STAFF_ROSTER_CONF")
      [ -n "$gid" ] || printf '      ⚠ 직원 명부 파일: STAFF_ROSTER_GID=none — 기공장부가 읽지 못합니다(앱만)\n' >&2
      printf '%s' "$gid"
      return 0
    fi
    printf '      ⚠ 직원 명부 파일: STAFF_ROSTER_GID 값이 숫자 gid(0 아님)나 있는 그룹 이름이 아니라 무시합니다\n' >&2
  fi
  if [ -r "$STAFF_ROSTER_CONF" ]; then
    saved="$(sed -n 's/^STAFF_ROSTER_GID=//p' "$STAFF_ROSTER_CONF" | tail -n 1)"
    if [ "$saved" = none ]; then
      printf ''
      return 0
    fi
    if [[ "$saved" =~ ^[1-9][0-9]{0,9}$ ]]; then
      printf '%s' "$saved"
      return 0
    fi
  fi
  gid="$(getent group "$STAFF_ROSTER_DEFAULT_GROUP" 2>/dev/null | cut -d: -f3 || true)"
  if [ -n "$gid" ] && [ "$gid" != 0 ]; then
    printf '%s' "$gid"
    return 0
  fi
  printf '      ⚠ 직원 명부 파일: 호스트 그룹 %s 이 없어 그룹 읽기를 건너뜁니다(앱만). 덴트웹 설치 뒤 다시 켜거나 STAFF_ROSTER_GID=<gid> 로 설치\n' "$STAFF_ROSTER_DEFAULT_GROUP" >&2
  printf ''
}

inst_ensure_staff_roster_dir() {
  local d="$DENTAL_VAR/staff-roster" f gid
  gid="$(inst_staff_roster_gid)"
  mkdir -p "$d"
  f="$d/staff-roster.json"
  if [ -n "$gid" ]; then
    chown "$APP_UID:$gid" "$d"
    chmod 2750 "$d"
    # 그룹을 바꿨을 때 이미 있는 파일도 맞춘다(링크는 따라가지 않음)
    if [ -f "$f" ] && [ ! -L "$f" ]; then
      chown "$APP_UID:$gid" "$f"
      chmod 640 "$f"
    fi
  else
    chown "$APP_UID:$APP_UID" "$d"
    # 숫자 모드만으로는 폴더의 setgid 가 남는다(GNU chmod) → 따로 뺀다
    chmod 700 "$d"
    chmod g-s "$d"
    if [ -f "$f" ] && [ ! -L "$f" ]; then
      chown "$APP_UID:$APP_UID" "$f"
      chmod 600 "$f"
    fi
  fi
}

# 포털이 명령·감시 알림 파일을 쓰는 폴더. 앱(uid 1500)만 만들고, root(systemd)가 지운다.
inst_ensure_host_trigger_dirs() {
  mkdir -p "$DENTAL_VAR/command-queue" "$DENTAL_VAR/ops-agent/trigger"
  if [ "$(id -u)" -eq 0 ]; then
    chown "$APP_UID:$APP_UID" "$DENTAL_VAR/command-queue" "$DENTAL_VAR/ops-agent/trigger"
    chmod 700 "$DENTAL_VAR/command-queue" "$DENTAL_VAR/ops-agent/trigger"
  fi
}

inst_make_dirs() {
  mkdir -p "$DENTAL_VAR/pgdata" "$DENTAL_VAR/data" "$DENTAL_VAR/caddy" "$DENTAL_VAR/caddy-config" "$DENTAL_RELEASES"
  inst_ensure_holiday_dir
  inst_ensure_leave_sync_dir
  inst_ensure_staff_roster_dir
  inst_ensure_host_trigger_dirs
  chmod 755 "$DENTAL_VAR"
  chmod 700 "$DENTAL_VAR/pgdata" "$DENTAL_VAR/caddy" "$DENTAL_VAR/caddy-config"
  chown "$PG_UID:$PG_UID" "$DENTAL_VAR/pgdata"
  chown "$APP_UID:$APP_UID" "$DENTAL_VAR/data"
  chmod 700 "$DENTAL_VAR/data"
  inst_ensure_exports_dir
}

# 꾸러미의 판을 /opt/dental-releases/<판>에 두고 /opt/dental을 그쪽으로(이미 있으면 그대로)
inst_place_release() {
  local src="$1" version dest
  version="$(cat "$src/VERSION")"
  dest="$DENTAL_RELEASES/$version"
  if [ ! -d "$dest" ]; then
    mkdir -p "$dest.partial"
    cp -a "$src/compose.yml" "$src/VERSION" "$src/caddy" "$src/ops" "$dest.partial/"
    [ -d "$src/docs" ] && cp -a "$src/docs" "$dest.partial/"
    mv "$dest.partial" "$dest"
  fi
  # 메신저: 판 번호·체크섬만 둔다(이미지는 docker에 불러져 있음). 켤지는 inst_activate_release가 정함
  if [ -f "$src/messenger/VERSION" ]; then
    mkdir -p "$dest/messenger"
    cp -a "$src/messenger/VERSION" "$dest/messenger/"
    [ -f "$src/messenger/dental-messenger-app.tar.gz.sha256" ] && cp -a "$src/messenger/dental-messenger-app.tar.gz.sha256" "$dest/messenger/"
  fi
  printf '%s' "$dest"
}

# compose가 읽는 .env(비밀 아님) + /opt/dental 연결 바꾸기.
# PUBLISH_IP: Caddy(80·443)를 서버의 업무망 주소 하나에만 연다(0.0.0.0 아님 — Tailscale·Docker 쪽 주소로는 안 열림)
# 이 칸만 매번 다시 쓴다. 그 밖(운영자가 넣은 DENTWEB_LEAVE_SYNC 등)은 업데이트·--runtime-only가 지우지 않는다.
INST_ENV_MANAGED='DENTAL_VERSION LAN_CIDRS SERVER_IP SERVER_HOSTS PUBLISH_IP MESSENGER MESSENGER_VERSION COMPOSE_PROFILES REPORTS'

# 파일들에서 릴리스가 관리하지 않는 KEY=값 줄만 표준 출력으로. 같은 칸은 나중 파일이 이긴다. 값은 로그에 내지 않는다.
inst_env_operator_lines() {
  [ "$#" -gt 0 ] || return 0
  awk -v managed=" ${INST_ENV_MANAGED} " '
    /^[A-Za-z_][A-Za-z0-9_]*=/ {
      key = $0
      sub(/=.*/, "", key)
      if (index(managed, " " key " ") == 0) {
        if (!(key in seen)) order[++n] = key
        line[key] = $0
        seen[key] = 1
      }
    }
    END { for (i = 1; i <= n; i++) print line[order[i]] }
  ' "$@"
}

inst_activate_release() {
  local dir="$1" mv onoff=off live self kept
  local -a srcs=()
  # 메신저(MESSENGER=on이면 compose profile 'messenger'와 Caddy의 /messenger 길이 켜짐)
  mv="$(inst_messenger_version "$dir")"
  [ -n "$mv" ] && onoff=on
  # 새 판으로 바꾸기 전에, 지금 켜진 .env와 이 폴더에 이미 있는 .env에서 운영자 줄을 읽는다.
  self="$(readlink -f "$dir/.env" 2>/dev/null || printf '%s/.env' "$dir")"
  if [ -f "$DENTAL_OPT/.env" ]; then
    live="$(readlink -f "$DENTAL_OPT/.env" 2>/dev/null || printf '%s' "$DENTAL_OPT/.env")"
    [ "$live" = "$self" ] || srcs+=("$live")
  fi
  [ -f "$dir/.env" ] && srcs+=("$dir/.env")
  kept="$(mktemp)"
  if [ "${#srcs[@]}" -gt 0 ]; then
    inst_env_operator_lines "${srcs[@]}" >"$kept"
  fi
  printf 'DENTAL_VERSION=%s\nLAN_CIDRS=%s\nSERVER_IP=%s\nSERVER_HOSTS=%s\nPUBLISH_IP=%s\nMESSENGER=%s\nMESSENGER_VERSION=%s\nCOMPOSE_PROFILES=%s\n' \
    "$(cat "$dir/VERSION")" "$LAN_CIDRS" "$SERVER_IP" "$(inst_server_hosts)" "$SERVER_IP" "$onoff" "$mv" "${mv:+messenger}" >"$dir/.env"
  # 보고서 켜기는 판 폴더 밖 표시 파일만 본다. 표시가 없으면 .env에 REPORTS를 넣지 않는다(기본 off).
  if [ -f "$(inst_reports_bridge_mark)" ]; then
    printf 'REPORTS=on\n' >>"$dir/.env"
  fi
  if [ -s "$kept" ]; then
    cat "$kept" >>"$dir/.env"
  fi
  rm -f "$kept"
  chmod 644 "$dir/.env"
  ln -sfn "$dir" "$DENTAL_OPT.new"
  mv -Tf "$DENTAL_OPT.new" "$DENTAL_OPT"
  # .env(운영자 칸 포함)를 쓴 뒤에 단위를 맞춘다. 1분 명령 타이머는 여기서 빠진다.
  inst_sync_event_units || true
}

# ── 방화벽(7.3) ─────────────────────────────────────────────
# ufw 대신 이 nftables 표 하나만 쓴다(Docker 공개 포트는 ufw를 거치지 않음 — 결정 D7). ufw가 켜져 있으면
# 이 표를 올린 뒤 6단계가 끈다(방화벽 둘이 겹치지 않게, 되돌리기 안전장치가 다시 켬).
# Tailscale은 바깥 UDP(41641 등)를 막으므로 DERP 중계(443, 프록시)로만 연결된다 — SSH 정도에는 충분.
# 들어오기: 업무망 → 80·443(Caddy), SSH는 Tailscale(tailscale0)로만 + (원하면) 원내 원장 PC 1대. 공유기 포트 포워딩 없음.
# 나가기: DNS(공유기)·NTP·원내 NAS 1대·허용 목록 프록시(보안 업데이트·메신저 중계)만.
# 컨테이너 → 바깥: 막음(O8). Docker가 만드는 규칙과 따로 'inet dental' 표 하나로 — 다시 불러도 그 표만 바뀐다.
inst_render_firewall() {
  local nas_rule="" ssh_rule="" dentweb_rule="" dns_set lan_set
  lan_set="$(printf '%s' "$LAN_CIDRS" | tr -d ' ' | sed 's/,/, /g')"
  dns_set="$(printf '%s' "${DNS_SERVERS:-$GATEWAY}" | tr -d ' ' | sed 's/,/, /g')"
  if [ -r "$DENTAL_ETC/backup-nas.env" ]; then
    local nh np nt
    nt="$(sed -n 's/^NAS_TYPE=//p' "$DENTAL_ETC/backup-nas.env" | head -n 1)"
    nh="$(sed -n 's/^NAS_HOST=//p' "$DENTAL_ETC/backup-nas.env" | head -n 1)"
    np="$(sed -n 's/^NAS_PORT=//p' "$DENTAL_ETC/backup-nas.env" | head -n 1)"
    if [ "$nt" = smb ] || [ "$nt" = nfs ]; then
      np="${np:-$([ "$nt" = nfs ] && echo 2049 || echo 445)}"
      nas_rule="ip daddr $nh tcp dport $np accept comment \"원내 NAS(백업 사본)\""
    fi
  fi
  # 덴트웹 PC DB(원장 승인 2026-10-26): 서버(호스트)에서만 나감. 형식이 틀리면 규칙을 넣지 않고 알린다
  if [ -n "${DENTWEB_DB_HOST:-}${DENTWEB_DB_PORT:-}" ]; then
    local dw_ip="${DENTWEB_DB_HOST:-}" dw_port="${DENTWEB_DB_PORT:-}"
    if inst_valid_ip "$dw_ip" && [[ "$dw_port" =~ ^[0-9]{1,5}$ ]] && [ "$dw_port" -ge 1 ] && [ "$dw_port" -le 65535 ]; then
      dentweb_rule="ip daddr $dw_ip tcp dport $dw_port accept comment \"덴트웹 PC DB(읽기 전용 열람 계정, 원장 승인 2026-10-26)\""
    else
      echo "DENTWEB_DB_HOST·DENTWEB_DB_PORT 형식이 틀려 덴트웹 규칙을 넣지 않습니다(예: DENTWEB_DB_HOST=<dentweb-host> DENTWEB_DB_PORT=<port>): ${dw_ip}:${dw_port}" >&2
    fi
  fi
  [ -n "$ADMIN_SSH_IP" ] && ssh_rule="ip saddr $ADMIN_SSH_IP tcp dport 22 accept comment \"원장 PC SSH(원내)\""
  # 나가기 체인의 'ip protocol icmp accept'가 echo-request 를 이미 허용한다. 같은 규칙을 또 넣지 않는다.
  cat <<EOF
# 치과 서버 방화벽 — install.sh가 만든 파일(손으로 고치지 마세요: sudo ops/install.sh --only 6 으로 다시 만듦)
table inet dental
delete table inet dental
table inet dental {
	set lan {
		type ipv4_addr
		flags interval
		elements = { $lan_set }
	}
	set dns {
		type ipv4_addr
		elements = { $dns_set }
	}

	chain input {
		type filter hook input priority filter; policy drop;
		iif "lo" accept
		ct state established,related accept
		ct state invalid drop
		ip protocol icmp accept
		meta l4proto ipv6-icmp accept
		udp sport 67 udp dport 68 accept comment "DHCP(공유기 고정 할당일 때)"
		ip saddr @lan tcp dport { 80, 443 } accept
		iifname "tailscale0" tcp dport 22 accept comment "SSH는 Tailscale(원장 기기·봇)로만"
		${ssh_rule}
	}

	chain forward {
		type filter hook forward priority filter; policy drop;
		ct state established,related accept
		ip saddr @lan ip daddr $DOCKER_NETS tcp dport { 80, 443 } accept comment "업무망 → Caddy"
		ip saddr $DOCKER_NETS ip daddr $DOCKER_NETS accept comment "컨테이너끼리"
		ip saddr $DOCKER_NETS counter drop comment "컨테이너 → 바깥 막음(O8)"
	}

	chain output {
		type filter hook output priority filter; policy drop;
		oif "lo" accept
		ct state established,related accept
		ip protocol icmp accept
		meta l4proto ipv6-icmp accept
		ip daddr @dns meta l4proto { tcp, udp } th dport 53 accept comment "DNS(공유기)"
		udp dport 123 accept comment "시간 동기화(chrony)"
		ip daddr $DOCKER_NETS accept comment "서버 → 컨테이너"
		${nas_rule}
		${dentweb_rule}
		meta skuid ${PROXY_UID:-$(id -u tinyproxy)} tcp dport { 80, 443 } accept comment "허용 목록 프록시(보안 업데이트·메신저 중계)만 인터넷으로"
		udp sport 68 udp dport 67 accept comment "DHCP"
		counter comment "그 밖은 막음"
	}
}
EOF
}

# 허용 목록 파일에서 한 줄의 주소 칸(쉼표로 여러 개)
inst_allowlist_hosts() {
  local name="$1" conf="${EGRESS_ALLOWLIST:-$HERE/egress-allowlist.conf}"
  awk -F'|' -v n="$name" '$1 ~ "^"n"[[:space:]]*$" { gsub(/[[:space:]]/, "", $2); print $2 }' "$conf" | tr ',' '\n' | grep -v '^\[' | grep -v '^$'
}

# 도메인 허용 목록 프록시(tinyproxy): 보안 업데이트 서버 + 메신저 중계 수신함만
inst_render_tinyproxy_filter() {
  {
    inst_allowlist_hosts updates
    [ -n "$MESSENGER_RELAY_HOST" ] && printf '%s\n' "$MESSENGER_RELAY_HOST"
    inst_allowlist_hosts holidays
  } | sed 's/\./\\./g; s/^/^/; s/$/$/'
  # Tailscale(원격 접속): 로그인·조정 서버와 DERP 중계는 모두 *.tailscale.com·*.tailscale.io 443 — tailscaled도 이 프록시로만 나간다
  printf '%s\n' '^([a-z0-9-]+\.)*tailscale\.(com|io)$'
}

inst_render_tinyproxy_apparmor() {
  echo "# 치과 서버 — install.sh가 만듦. tinyproxy가 허용 목록(Filter) 파일을 읽도록"
  echo "file r /etc/tinyproxy/dental-allow,"
}

# 프록시가 돌고, 허용 목록 도메인(controlplane.tailscale.com)으로 CONNECT가 되는지
inst_proxy_ok() {
  local i
  for i in 1 2 3 4 5; do
    if systemctl is-active --quiet tinyproxy &&
      curl -sS -o /dev/null --max-time 10 -x "http://127.0.0.1:$PROXY_PORT" https://controlplane.tailscale.com/key?v=1 2>/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}

inst_render_tinyproxy_conf() {
  cat <<EOF
# 치과 서버 — 바깥 HTTPS는 이 프록시를 거쳐 허용 목록 도메인만(ToDo 7.3, egress-allowlist.conf). install.sh가 만듦
User tinyproxy
Group tinyproxy
Port $PROXY_PORT
Listen 127.0.0.1
Timeout 600
MaxClients 20
LogLevel Notice
Syslog On
DisableViaHeader Yes
Filter "/etc/tinyproxy/dental-allow"
FilterType ere
FilterURLs Off
FilterDefaultDeny Yes
ConnectPort 443
ConnectPort 80
Allow 127.0.0.1
EOF
}

inst_render_chrony() {
  echo "# 치과 서버 시간 동기화(출퇴근 시각의 기준) — install.sh가 만듦"
  inst_allowlist_hosts ntp | sed 's/^/server /; s/$/ iburst/'
}

# Ubuntu 기본 NTS 풀(ubuntu-ntp-pools.sources)은 NTS 4460/tcp가 방화벽에 막혀 닿지 않고, chrony는 인증(NTS) 원본이
# 설정돼 있으면 인증 없는 한국 서버를 고르지 않는다 → 시간이 안 맞음(2026-10-26 실서버). 원본은 한 번만 보관하고 주석으로 바꾼다.
inst_disable_ubuntu_nts() {
  local f="$INSTALL_ROOT/etc/chrony/sources.d/ubuntu-ntp-pools.sources" keep="$INSTALL_ROOT/etc/chrony/ubuntu-ntp-pools.sources.before-dental"
  [ -f "$f" ] || return 0
  grep -qE '^[[:space:]]*(pool|server|peer)[[:space:]]' "$f" || return 0
  [ -e "$keep" ] || cp -p "$f" "$keep"
  printf '%s\n' "# 치과 서버: Ubuntu NTS 풀 끔(NTS 4460/tcp는 방화벽이 막음). 시간 서버는 dental.sources(한국). 원본: /etc/chrony/ubuntu-ntp-pools.sources.before-dental" |
    inst_put "$f" 644 || true
}

inst_render_apt_proxy() {
  printf 'Acquire::http::Proxy "http://127.0.0.1:%s/";\nAcquire::https::Proxy "http://127.0.0.1:%s/";\n' "$PROXY_PORT" "$PROXY_PORT"
}

# 자동 보안 업데이트(7.8): 보안 패치만, 필요하면 04:30 재부팅(백업 02:00·복원 시험 03:30 뒤)
inst_render_unattended() {
  cat <<'EOF'
// 치과 서버 — install.sh가 만듦(ToDo 7.8)
Unattended-Upgrade::Allowed-Origins:: "";
Unattended-Upgrade::Origins-Pattern {
	"origin=Ubuntu,archive=${distro_codename}-security,label=Ubuntu";
	"origin=Tailscale,label=Tailscale";
};
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
}

inst_render_sshd() {
  cat <<EOF
# 치과 서버 — 열쇠 파일로만 로그인(비밀번호 로그인 끔). 들어오는 길은 방화벽이 Tailscale(+원내 원장 PC 1대)로만 열어 둠(ToDo 7.3)
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PermitEmptyPasswords no
X11Forwarding no
MaxAuthTries 3
AllowUsers $OWNER_USER $BOT_USER
EOF
}

# ── 원격 접속(Tailscale)·관리자 계정 ─────────────────────────
# 공식 apt 저장소(pkgs.tailscale.com). 인증 키는 저장소·서버 어디에도 두지 않는다 — 원장이 화면에 나온 주소로 직접 로그인
inst_tailscale_repo() {
  local codename keyring="$INSTALL_ROOT/usr/share/keyrings/tailscale-archive-keyring.gpg"
  codename="$(sed -n 's/^VERSION_CODENAME=//p' "${OS_RELEASE:-/etc/os-release}" 2>/dev/null | tr -d '"' | head -n 1)"
  codename="${codename:-resolute}"
  mkdir -p "$(dirname "$keyring")"
  if [ ! -s "$keyring" ]; then
    curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/$codename.noarmor.gpg" -o "$keyring.tmp" || return 1
    mv -f "$keyring.tmp" "$keyring" && chmod 644 "$keyring"
  fi
  printf 'deb [signed-by=/usr/share/keyrings/tailscale-archive-keyring.gpg] https://pkgs.tailscale.com/stable/ubuntu %s main\n' "$codename" |
    inst_put "$INSTALL_ROOT/etc/apt/sources.list.d/tailscale.list" 644 || true
}

# tailscaled도 바깥으로는 허용 목록 프록시로만(직접 UDP는 방화벽이 막음 → DERP 중계 443으로 연결)
inst_render_tailscaled_proxy() {
  cat <<EOF
# 치과 서버 — install.sh가 만듦. tailscaled는 허용 목록 프록시(127.0.0.1:$PROXY_PORT)로만 바깥에 나간다
[Service]
Environment=HTTPS_PROXY=http://127.0.0.1:$PROXY_PORT HTTP_PROXY=http://127.0.0.1:$PROXY_PORT NO_PROXY=127.0.0.1,localhost
EOF
}

# 봇 계정: 원장 결정으로 관리자 권한 전체(sudo 비밀번호 없이 + docker). 들어오는 길은 열쇠 로그인 + Tailscale뿐
inst_render_sudoers_bot() {
  cat <<EOF
# 치과 서버 — install.sh가 만듦. 봇 관리자 계정. 끊기: Tailscale 관리 화면에서 봇 기기 삭제 또는 remote-access.sh bot-off
$BOT_USER ALL=(ALL:ALL) NOPASSWD: ALL
EOF
}

# 앱 전용 계정(사진 폴더 주인, 로그인 불가). uid 1500을 다른 계정이 쓰면 멈춘다
inst_ensure_app_user() {
  local who
  who="$(getent passwd "$APP_UID" | cut -d: -f1 || true)"
  if [ -z "$who" ]; then
    getent group "$APP_UID" >/dev/null || groupadd --system --gid "$APP_UID" "$APP_USER"
    useradd --system --uid "$APP_UID" --gid "$APP_UID" --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$APP_USER"
  elif [ "$who" != "$APP_USER" ]; then
    die "uid $APP_UID을 다른 계정($who)이 쓰고 있어 앱 전용 계정 $APP_USER을 만들 수 없습니다 — 개발 담당자에게 알려 주세요."
  fi
}

# 사진 폴더 그룹(dental-app)에 사람 계정이 들어 있으면 뺀다
inst_app_group_clean() {
  local u
  for u in $(getent group "$APP_USER" | cut -d: -f4 | tr ',' ' '); do
    gpasswd -d "$u" "$APP_USER" >/dev/null 2>&1 || true
  done
}

# 봇 계정(없을 때만 만듦). 비밀번호 잠금(열쇠로만), docker 그룹 + sudoers 파일. 열쇠는 remote-access.sh bot-key로 넣는다
inst_ensure_bot_user() {
  local tmp
  if ! getent passwd "$BOT_USER" >/dev/null; then
    useradd --create-home --shell /bin/bash "$BOT_USER"
    passwd -l "$BOT_USER" >/dev/null 2>&1 || true
  fi
  inst_app_group_clean
  if [ -e "$BOT_OFF_MARK" ]; then
    echo "      봇 계정은 원장이 끊어 둔 상태입니다(remote-access.sh bot-off) — 권한을 다시 주지 않습니다."
    return 0
  fi
  if getent group docker >/dev/null; then usermod -aG docker "$BOT_USER"; fi
  tmp="$(mktemp)"
  inst_render_sudoers_bot >"$tmp"
  # Ubuntu 26.04의 sudo-rs visudo도 알아듣는 꼴(-c -f, 묶음 옵션·-q 없이)
  if visudo -c -f "$tmp" >/dev/null 2>&1; then
    inst_put "$INSTALL_ROOT/etc/sudoers.d/50-dental-$BOT_USER" 440 <"$tmp" || true
  else
    warn "봇 sudo 설정 파일 검사(visudo)에 실패해 넣지 않았습니다."
  fi
  rm -f "$tmp"
}

# Tailscale이 로그인되어 켜져 있나
inst_tailscale_running() {
  tailscale status --json 2>/dev/null | grep -qE '"BackendState": *"Running"'
}

inst_render_docker_daemon() {
  cat <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "20m", "max-file": "5" },
  "live-restore": false
}
EOF
}

# ── 원격 설치 안전장치(install.sh --remote) ─────────────────────────
# 방화벽을 올리고 tailscaled를 프록시로 돌린 뒤 봇이 다시 접속하지 못하면, 예약 시간 뒤 이 스크립트가
# 설치 전 상태(우리 방화벽 표 없음·tailscaled 직접 연결·ufw 원래대로)로 되돌린다. 다시 접속되면 --confirm-network로 예약 취소.
inst_render_net_rollback() {
  cat <<EOF
#!/bin/bash
# 치과 서버 — install.sh가 만듦. 원격 설치 안전장치: 방화벽·Tailscale 프록시 설정을 설치 전으로 되돌린다.
# 손으로:  sudo /opt/dental/ops/install.sh --rollback-network
set -u
systemctl disable dental-firewall.service >/dev/null 2>&1
nft delete table inet dental 2>/dev/null
rm -f "$TAILSCALED_DROPIN"
# apt·자동 보안 업데이트도 허용 목록 프록시를 거치지 않고 바로(우리 방화벽이 없으니). 다음 6단계가 다시 만든다
rm -f "$APT_PROXY_CONF"
systemctl daemon-reload
if [ -e "$UFW_WAS_ACTIVE" ] && command -v ufw >/dev/null 2>&1; then
  systemctl enable ufw >/dev/null 2>&1
  ufw --force enable >/dev/null 2>&1 && rm -f "$UFW_WAS_ACTIVE"
fi
systemctl restart tailscaled
mkdir -p "$INSTALL_ROOT/var/log"
echo "\$(date '+%F %T') 원격 설치 안전장치: 방화벽·Tailscale 프록시를 되돌림" >>"$INSTALL_ROOT/var/log/dental-net-rollback.log"
EOF
}

# 안전장치 예약(이미 있으면 새로). 분 단위
inst_net_guard_arm() {
  local minutes="${NET_GUARD_MINUTES:-15}"
  inst_render_net_rollback | inst_put "$NET_ROLLBACK" 700 || true
  systemctl stop "$NET_GUARD_UNIT.timer" >/dev/null 2>&1 || true
  systemctl reset-failed "$NET_GUARD_UNIT.timer" "$NET_GUARD_UNIT.service" >/dev/null 2>&1 || true
  systemd-run --quiet --unit="$NET_GUARD_UNIT" --on-active="${minutes}m" --description="치과 서버 원격 설치 안전장치" /bin/bash "$NET_ROLLBACK"
}

# rpcbind(nfs-common이 같이 깖)는 111번을 연다. NAS는 SMB 또는 NFSv4(mount -t nfs4)라 필요 없음 → 끄고 잠근다
inst_rpcbind_off() {
  systemctl disable --now rpcbind.socket rpcbind.service >/dev/null 2>&1 || true
  systemctl mask rpcbind.socket rpcbind.service >/dev/null 2>&1 || true
}

inst_net_guard_armed() {
  [ "$(systemctl is-active "$NET_GUARD_UNIT.timer" 2>/dev/null)" = active ]
}

# tailscaled 다시 시작은 잠시 뒤 따로(지금 이 Tailscale SSH 연결 안에서 하면 설치 스크립트까지 같이 끊긴다)
inst_tailscaled_restart_later() {
  systemctl reset-failed dental-tailscaled-restart.timer dental-tailscaled-restart.service >/dev/null 2>&1 || true
  systemd-run --quiet --unit=dental-tailscaled-restart --on-active="${TAILSCALED_RESTART_DELAY:-20s}" \
    --description="치과 서버 tailscaled 다시 시작(프록시 설정)" /bin/systemctl restart tailscaled
}

# 파일이 다를 때만 바꾼다(다시 실행해도 안전). 바뀌었으면 0
inst_put() {
  local dest="$1" mode="$2" tmp
  mkdir -p "$(dirname "$dest")"
  tmp="$(mktemp "$(dirname "$dest")/.dental.XXXXXX")"
  cat >"$tmp"
  chmod "$mode" "$tmp"
  if [ -f "$dest" ] && cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    return 1
  fi
  mv -f "$tmp" "$dest"
  return 0
}

INSTALL_UNITS=(dental-firewall.service dental.service dental-boot-check.service dental-backup.service dental-backup.timer
  dental-restore-test.service dental-restore-test.timer dental-ops-agent.service dental-ops-agent.timer dental-ops-agent.path
  dental-command-runner.service dental-command-runner.path dental-queue-purge.service dental-queue-purge.timer
  dental-lan-presence.service dental-lan-presence.timer
  dental-holiday-fetch.service dental-holiday-fetch.timer)
# 켜 둘 것(설치 직후 기본으로 켜짐 — 백업 타이머를 끄는 설정은 없음, 8.0 ①)
# update.sh는 이 목록을 통째로 켜지 않는다. 자동 출석(dental-lan-presence.timer)은 운영자가 끈 채로 둔다.
ENABLE_UNITS=(dental-firewall.service dental.service dental-boot-check.service dental-backup.timer dental-restore-test.timer
  dental-ops-agent.timer dental-ops-agent.path dental-command-runner.service dental-command-runner.path
  dental-queue-purge.timer dental-lan-presence.timer
  dental-holiday-fetch.timer)

# 명령은 경로 단위, 감시는 30분 타이머 + 화면을 열 때의 경로 단위.
# dental-lan-presence.timer · dentweb-* · 백업 타이머 · dentweb-report-* 는 여기서 켜거나 끄지 않는다.
inst_sync_event_units() {
  inst_ensure_host_trigger_dirs || true
  if [ -n "${HERE:-}" ] && [ -d "$HERE/systemd" ]; then
    inst_install_units || true
  fi
  rm -f "$SYSTEMD_DIR/dental-command-runner.timer" 2>/dev/null || true
  if [ -n "${INSTALL_ROOT:-}" ] || [ "$(id -u)" -ne 0 ]; then
    return 0
  fi
  systemctl disable --now dental-command-runner.timer >/dev/null 2>&1 || true
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl enable dental-ops-agent.timer dental-ops-agent.path dental-command-runner.path dental-command-runner.service >/dev/null 2>&1 || true
}

# 예전 update.sh 는 활성화 뒤에 옛 단위 파일을 다시 복사한다. 그 뒤에 한 번 더 맞춘다.
# 지금 켜진 판이 이 스크립트와 같으면(업데이트가 성공했을 때)만. 되돌린 판에는 새 단위를 씌우지 않는다.
inst_schedule_unit_resync() {
  local self sched
  [ -z "${INSTALL_ROOT:-}" ] || return 0
  [ "$(id -u)" -eq 0 ] || return 0
  [ "${DENTAL_UPDATE_SELF:-}" = 1 ] && return 0
  self="$(readlink -f "$0")"
  sched="$(mktemp /run/dental-unit-sync.XXXXXX 2>/dev/null)" || return 0
  cat >"$sched" <<EOF
#!/bin/bash
set -euo pipefail
expected=$(printf '%q' "$self")
current=\$(readlink -f /opt/dental/ops/install.sh 2>/dev/null || true)
[ "\$current" = "\$expected" ] || exit 0
exec "\$current" --sync-units
EOF
  chmod 700 "$sched"
  systemctl reset-failed dental-unit-sync.service >/dev/null 2>&1 || true
  systemd-run --quiet --unit=dental-unit-sync --on-active=15min /bin/bash "$sched" || true
}

inst_install_units() {
  local u changed=1
  for u in "${INSTALL_UNITS[@]}"; do
    inst_put "$SYSTEMD_DIR/$u" 644 <"$HERE/systemd/$u" && changed=0
  done
  return "$changed"
}

# ── 디스크 암호화 무인 해제(7.6): LUKS + TPM(clevis) ─────────────────
# 루트가 올라간 LUKS 장치(디스크 이름을 고정하지 않음 — NVMe·SATA 같음). 없으면 빈 값
inst_luks_device() {
  local src
  src="$(findmnt -no SOURCE / 2>/dev/null)" || return 0
  lsblk -s -lnpo NAME,TYPE "$src" 2>/dev/null | awk 'found { print $1; exit } $2 == "crypt" { found = 1 }'
}
