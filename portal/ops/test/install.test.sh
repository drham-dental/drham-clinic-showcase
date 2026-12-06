#!/usr/bin/env bash
# 설치 스크립트 시험 (ToDo 7.2~7.8·7.10). root. 시스템을 바꾸는 명령(apt-get·systemctl 등)은 가짜로 바꿔 기록만 하고,
# 모든 설정 파일은 임시 폴더(INSTALL_ROOT) 아래에 실제로 만든다. 방화벽 규칙은 진짜 nft로 문법 검사(-c).
# 5단계(이미지·DB·HTTPS)는 stack.test.sh가 진짜 Docker로, 실제 OS·방화벽 동작은 ToDo 10(가상 머신·실서버)에서 확인.
#   sudo ops/test/install.test.sh
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
export INSTALL_ROOT="$W/root" DENTAL_ETC="$W/root/etc/dental" PAPER_DIR="$W/paper" DENTAL_ALLOW_ANY_OS=1 PROXY_UID=4242 INSTALL_MIN_DISK_GB=1
export WORK_BASE="$W/mem" OPS_LOCK_FILE="$W/ops.lock" NAS_MOUNT="$W/mnt"
# 1~10은 열쇠 SSH(openssh) 서버, 11은 clinic-server처럼 Tailscale SSH만·ufw 켜짐·NAS 없음(원격 설치)
export SSH_MODE=openssh
LOG="$W/calls.log"
mkdir -p "$W/bin" "$W/mem" "$W/nas" "$INSTALL_ROOT"
NFT_REAL="$(command -v nft)"
CURL_REAL="$(command -v curl)"

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fail "root로 실행해야 합니다(sudo)"
[ -n "$NFT_REAL" ] || fail "nft가 필요합니다(apt-get install nftables)"

# ── 가짜 시스템 명령(호출을 기록) ───────────────────────────────
stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" >"$W/bin/$1" && chmod +x "$W/bin/$1"; }
stub apt-get "echo \"apt-get \$*\" >>'$LOG'"
stub dpkg "[ \"\$2\" = openssh-server ] && [ \"\${NO_OPENSSH:-}\" = 1 ] && exit 1; [ -e '$W/installed' ]"
stub systemctl "echo \"systemctl \$*\" >>'$LOG'; [ \"\$1\" = is-enabled ] && echo enabled; [ \"\$1\" = is-active ] && echo active; exit 0"
stub nft "if [ \"\$1\" = -c ]; then exec '$NFT_REAL' \"\$@\"; fi; echo \"nft \$*\" >>'$LOG'"
stub timedatectl "case \"\$*\" in *Timezone*) echo \"\${TZ_NAME:-Asia/Seoul}\" ;; *) echo yes ;; esac"
stub systemd-run "echo \"systemd-run \$*\" >>'$LOG'"
# ufw: 켜고 끄면 설정 파일(ENABLED=)만 바꾼다
stub ufw "echo \"ufw \$*\" >>'$LOG'; f=\"\$INSTALL_ROOT/etc/ufw/ufw.conf\"; case \"\$*\" in *disable*) echo ENABLED=no >\"\$f\" ;; *enable*) echo ENABLED=yes >\"\$f\" ;; esac"
stub resolvectl "echo 'Link 2 (eth0): 192.0.2.1'"
stub update-initramfs "exit 0"
stub findmnt "echo /dev/sda2"
stub lsblk "echo '/dev/sda2 part'"
stub ip 'case "$*" in
  "-4 route get 1.1.1.1") echo "1.1.1.1 via 192.0.2.1 dev eth0 src 192.0.2.10 uid 0" ;;
  "-4 route show default") echo "default via 192.0.2.1 dev eth0 proto static" ;;
  "-4 -o addr show dev eth0") echo "2: eth0    inet 192.0.2.10/24 brd 192.0.2.255 scope global eth0" ;;
esac'
# 계정·Tailscale: 진짜 시스템을 바꾸지 않게 기록만(Tailscale은 TS_RUNNING=1이면 '연결됨')
for c in useradd usermod passwd gpasswd groupadd; do stub "$c" "echo \"$c \$*\" >>'$LOG'"; done
stub visudo "grep -q 'NOPASSWD: ALL' \"\${@: -1}\""
stub tailscale "echo \"tailscale \$*\" >>'$LOG'; case \"\$1\" in status) [ \"\${TS_RUNNING:-}\" = 1 ] && echo '{\"BackendState\": \"Running\"}' ;; ip) echo 198.51.100.103 ;; debug) [ \"\${TS_SSH:-}\" = 1 ] && echo '{\"RunSSH\": true}' ;; esac; exit 0"
stub sshd "printf '%s\\n' \"passwordauthentication \${SSHD_PW:-no}\" 'kbdinteractiveauthentication no' 'permitrootlogin no'"
stub curl "case \"\$*\" in *pkgs.tailscale.com*) echo \"curl \$*\" >>'$LOG'; while [ \$# -gt 0 ]; do [ \"\$1\" = -o ] && echo tailscale-key >\"\$2\"; shift; done ;; *) exec '$CURL_REAL' \"\$@\" ;; esac"
export PATH="$W/bin:$PATH"

# 꾸러미 모양(5단계를 돌리지 않으므로 이미지 없이)
B="$W/bundle"
mkdir -p "$B"
cp -a "$OPS/compose.yml" "$OPS/caddy" "$B/"
mkdir "$B/ops" && (cd "$OPS" && tar --exclude=./test -cf - .) | tar -x -C "$B/ops"
echo "1.0.0" >"$B/VERSION"
export BUNDLE_DIR="$B"
mkdir -p "$DENTAL_ETC" && chmod 700 "$DENTAL_ETC"
mkdir -p "$INSTALL_ROOT/etc/chrony/sources.d" && printf '# Use NTS by default\npool 1.ntp.ubuntu.com iburst maxsources 1 nts prefer\n' >"$INSTALL_ROOT/etc/chrony/sources.d/ubuntu-ntp-pools.sources"
printf 'NAS_TYPE=dir\nNAS_PATH=%s\n' "$W/nas" >"$DENTAL_ETC/backup-nas.env" && chmod 600 "$DENTAL_ETC/backup-nas.env"

echo "설치 스크립트 시험"

# 1. 사전 점검: Ubuntu 26.04가 아니면 멈춤, 꾸러미 없이 처음 설치는 거부
if out="$(DENTAL_ALLOW_ANY_OS=0 BUNDLE_DIR="" "$OPS/install.sh" 2>&1)"; then fail "꾸러미 없이 설치됨"; fi
grep -q <<<"$out" '서명을 확인한 설치 꾸러미에서' || fail "꾸러미 없음 문구: $out"
if [ "$(sed -n 's/^VERSION_ID="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' /etc/os-release)" != "26.04" ]; then
  if out="$(DENTAL_ALLOW_ANY_OS=0 "$OPS/install.sh" --only 1 </dev/null 2>&1)"; then fail "다른 OS에서 진행됨"; fi
  grep -q <<<"$out" 'Ubuntu Server 26.04에서만 설치합니다' || fail "OS 문구: $out"
fi
ok "꾸러미 없이 처음 설치 거부, Ubuntu 26.04가 아니면 사전 점검에서 멈춤"

# 2. 설치(5·8단계 빼고): 질문에 답(기본값 Enter, 잘못된 값은 다시 물음) → 패키지 → 비밀값 → 열쇠 → 시스템 설정 → 종이 열쇠
answers=$'\n'"clinic.lan"$'\n\n\n\n'"999.1"$'\n'"192.0.2.50"$'\n'"relay.example.kr"$'\n'"확인"$'\n'
out="$(printf "%s" "$answers" | "$OPS/install.sh" --only 1,2,3,4,6,7 2>&1)" || fail "설치 실패: $out"
for s in 1 2 3 4 6 7; do grep -q <<<"$out" "^\[$s/8\]" || fail "[$s/8] 단계 표시 없음"; done
grep -q <<<"$out" 'IP 주소 형식이 아닙니다' || fail "잘못된 SSH IP를 다시 묻지 않음"
[ "$(stat -c '%a %U' "$DENTAL_ETC/install.env")" = "600 root" ] || fail "install.env 권한"
[ "$(cat "$DENTAL_ETC/install.env")" = $'SERVER_IP=192.0.2.10\nSERVER_NAME=clinic.lan\nLAN_CIDRS=192.0.2.0/24\nGATEWAY=192.0.2.1\nDNS_SERVERS=192.0.2.1\nADMIN_SSH_IP=192.0.2.50\nMESSENGER_RELAY_HOST=relay.example.kr\nDENTWEB_DB_HOST=\nDENTWEB_DB_PORT=' ] ||
  fail "설치 답: $(cat "$DENTAL_ETC/install.env")"
grep -q "apt-get install -y -q docker.io docker-compose-v2 nftables tinyproxy chrony age.* tailscale openssh-server$" "$LOG" || fail "패키지 설치 호출: $(cat "$LOG")"
{ grep -q 'curl .*pkgs.tailscale.com/stable/ubuntu/.*\.noarmor\.gpg' "$LOG" && grep -q '^deb \[signed-by=/usr/share/keyrings/tailscale-archive-keyring.gpg\] https://pkgs.tailscale.com/stable/ubuntu ' "$INSTALL_ROOT/etc/apt/sources.list.d/tailscale.list"; } || fail "Tailscale 공식 저장소"
ok "질문(서버 주소·업무망·공유기는 찾은 값이 기본, 잘못된 IP는 다시 물음) → install.env(root 600), 빠진 패키지 설치(Tailscale은 공식 저장소)"

# 3. 방화벽(7.3): 진짜 nft 문법 검사 통과 + 업무망·SSH 1대·NAS·프록시·컨테이너 막기
fw="$DENTAL_ETC/firewall.nft"
[ "$(stat -c '%a' "$fw")" = 600 ] || fail "방화벽 파일 권한"
"$NFT_REAL" -c -f "$fw" || fail "nft 문법"
for want in 'elements = { 192.0.2.0/24 }' 'ip saddr @lan tcp dport { 80, 443 } accept' 'ip saddr 192.0.2.50 tcp dport 22 accept' \
  'iifname "tailscale0" tcp dport 22 accept' 'policy drop;' 'ip saddr 172.30.0.0/16 counter drop' 'meta skuid 4242 tcp dport { 80, 443 } accept' 'ip daddr @dns'; do
  grep -qF "$want" "$fw" || fail "방화벽에 '$want' 없음"
done
[ "$(grep -c 'policy drop;' "$fw")" = 3 ] || fail "들어오기·나가기·전달 모두 기본 차단이 아님"
grep -q 'tcp dport 445' "$fw" && fail "NAS(폴더 종류)인데 445 규칙"
grep -q 'systemctl restart dental-firewall.service' "$LOG" || fail "방화벽 적용 안 함"
ok "방화벽: nft 문법 통과, 들어오기·나가기·컨테이너 기본 차단, 업무망→80·443, SSH는 Tailscale + 원장 PC 1대, 바깥은 프록시 사용자만"

# 4. 허용 목록 프록시·시간·보안 업데이트·SSH·Docker 로그(7.3·7.8)
R="$INSTALL_ROOT"
grep -qx "file r /etc/tinyproxy/dental-allow," "$R/etc/apparmor.d/local/tinyproxy" || fail "tinyproxy AppArmor 허용"
[ "$(cat "$R/etc/tinyproxy/dental-allow")" = $'^security\\.ubuntu\\.com$\n^relay\\.example\\.kr$\n^calendar\\.google\\.com$\n^apis\\.data\\.go\\.kr$\n^([a-z0-9-]+\\.)*tailscale\\.(com|io)$' ] || fail "프록시 허용 목록: $(cat "$R/etc/tinyproxy/dental-allow")"
{ grep -qx 'FilterDefaultDeny Yes' "$R/etc/tinyproxy/tinyproxy.conf" && grep -qx 'Listen 127.0.0.1' "$R/etc/tinyproxy/tinyproxy.conf"; } || fail "프록시 설정"
[ "$(grep '^server ' "$R/etc/chrony/sources.d/dental.sources")" = $'server time.bora.net iburst\nserver time.kriss.re.kr iburst\nserver kr.pool.ntp.org iburst' ] || fail "시간 서버(한국): $(cat "$R/etc/chrony/sources.d/dental.sources")"
{ ! grep -qE '^(pool|server)' "$R/etc/chrony/sources.d/ubuntu-ntp-pools.sources" && grep -q 'nts prefer' "$R/etc/chrony/ubuntu-ntp-pools.sources.before-dental"; } || fail "Ubuntu NTS 풀 끄기·원본 보관"
# shellcheck disable=SC2016 # 설정 파일의 ${distro_codename} 글자 그대로
{ grep -qF 'archive=${distro_codename}-security' "$R/etc/apt/apt.conf.d/52dental-unattended" && grep -q 'Automatic-Reboot-Time "04:30"' "$R/etc/apt/apt.conf.d/52dental-unattended"; } || fail "보안 업데이트 설정"
grep -q 'Proxy "http://127.0.0.1:8888/"' "$R/etc/apt/apt.conf.d/95dental-proxy" || fail "apt 프록시"
{ grep -qx 'PasswordAuthentication no' "$R/etc/ssh/sshd_config.d/50-dental.conf" && grep -qx 'AllowUsers admin bot' "$R/etc/ssh/sshd_config.d/50-dental.conf"; } || fail "SSH 비밀번호 로그인·계정"
grep -q 'origin=Tailscale' "$R/etc/apt/apt.conf.d/52dental-unattended" || fail "Tailscale 자동 업데이트"
grep -q 'systemctl enable --now unattended-upgrades.service' "$LOG" || fail "자동 보안 업데이트 켜기"
{ grep -q 'systemctl disable --now rpcbind.socket rpcbind.service' "$LOG" && grep -q 'systemctl mask rpcbind.socket rpcbind.service' "$LOG"; } || fail "rpcbind(111) 끄고 잠그기"
grep -q 'systemctl enable --now ssh$' "$LOG" || fail "잠근 뒤 SSH 다시 켜기"
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d["log-opts"]["max-size"]=="20m"' "$R/etc/docker/daemon.json" || fail "Docker 로그 크기"
ok "프록시는 보안 업데이트·메신저 중계·Tailscale만(기본 거부), 시간 서버 3곳(한국, Ubuntu NTS 풀 끔·원본 보관), 보안 패치만·04:30 재부팅(켜기), SSH 열쇠만·admin·bot만, Docker 로그 크기 제한"

# 4b. 원격 접속: tailscaled는 프록시로만, 로그인은 원장이 화면 주소로(인증 키 없음), 봇 계정 = 전체 sudo + docker, 사진 그룹엔 안 넣음
grep -qx 'Environment=HTTPS_PROXY=http://127.0.0.1:8888 HTTP_PROXY=http://127.0.0.1:8888 NO_PROXY=127.0.0.1,localhost' "$R/etc/systemd/system/tailscaled.service.d/50-dental-proxy.conf" || fail "tailscaled 프록시"
grep -q 'tailscale up --hostname=clinic-server --accept-dns=false --timeout=10m --reset$' "$LOG" || fail "tailscale up 안 함"
# tailscaled 다시 시작은 잠시 뒤 따로(Tailscale SSH 안에서 돌려도 설치가 같이 끊기지 않게)
{ grep -q 'systemd-run .*--unit=dental-tailscaled-restart .*/bin/systemctl restart tailscaled' "$LOG" && ! grep -q '^systemctl restart tailscaled' "$LOG"; } || fail "tailscaled 늦춰 다시 시작"
grep -q 'dental-net-rollback' "$LOG" && fail "보통 설치(서버 앞)인데 원격 안전장치를 예약"
grep -rqiE 'auth-?key|tskey-' "$R/etc" "$LOG" && fail "Tailscale 인증 키가 들어감"
{ grep -q 'useradd --create-home --shell /bin/bash bot' "$LOG" && grep -q 'passwd -l bot' "$LOG"; } || fail "봇 계정 만들기: $(cat "$LOG")"
if getent group docker >/dev/null; then grep -q 'usermod -aG docker bot' "$LOG" || fail "봇 docker 그룹"; fi
{ [ "$(stat -c '%a' "$R/etc/sudoers.d/50-dental-bot")" = 440 ] && grep -qx 'bot ALL=(ALL:ALL) NOPASSWD: ALL' "$R/etc/sudoers.d/50-dental-bot"; } || fail "봇 sudo"
grep -q 'usermod.*dental-app' "$LOG" && fail "사진 폴더 그룹에 계정을 넣음"
grep -q <<<"$out" '원장 계정(admin)에 SSH 열쇠가 없습니다' || fail "원장 열쇠 없음 경고"
ok "원격 접속: tailscaled는 허용 목록 프록시로만, tailscale up(인증 키 없음), bot = 비밀번호 잠금·sudo(440)·docker, 원장 열쇠 없으면 경고"

# 5. 자동 시작·타이머(7.5·8.0 ①): 단위 파일 설치 + 켜기(백업 타이머 기본 켜짐)
for u in dental.service dental-firewall.service dental-boot-check.service dental-backup.timer dental-restore-test.timer dental-ops-agent.timer dental-ops-agent.path dental-command-runner.path dental-command-runner.service dental-queue-purge.timer; do
  [ -f "$R/etc/systemd/system/$u" ] || fail "$u 없음"
  grep -q "systemctl enable .*$u" "$LOG" || fail "$u 켜지 않음"
done
{ grep -q 'OnCalendar=\*-\*-\* 02:00:00 Asia/Seoul' "$R/etc/systemd/system/dental-backup.timer" && grep -q '^Persistent=true' "$R/etc/systemd/system/dental-backup.timer"; } || fail "백업 타이머"
{ grep -q 'OnCalendar=\*-\*-\* 23:59:00 Asia/Seoul' "$R/etc/systemd/system/dental-queue-purge.timer" && grep -q 'OnCalendar=\*-\*-\* 00:05:00 Asia/Seoul' "$R/etc/systemd/system/dental-queue-purge.timer" && grep -q '^Persistent=false' "$R/etc/systemd/system/dental-queue-purge.timer" && grep -q 'ExecStart=/opt/dental/ops/queue-purge.sh' "$R/etc/systemd/system/dental-queue-purge.service"; } || fail "대기 순번 지우기 타이머"
{ grep -q '^TimeoutStopSec=150' "$R/etc/systemd/system/dental.service" && grep -q 'stop -t 60' "$R/etc/systemd/system/dental.service"; } || fail "DB 종료 대기"
grep -q 'OnUnitActiveSec=30min' "$R/etc/systemd/system/dental-ops-agent.timer" || fail "감시 간격이 30분이 아님"
grep -q 'OnBootSec=2min' "$R/etc/systemd/system/dental-ops-agent.timer" || fail "감시 부팅 실행 없음"
grep -q 'DirectoryNotEmpty=/var/lib/dental/command-queue' "$R/etc/systemd/system/dental-command-runner.path" || fail "명령 경로 단위"
grep -q 'DirectoryNotEmpty=/var/lib/dental/ops-agent/trigger' "$R/etc/systemd/system/dental-ops-agent.path" || fail "감시 경로 단위"
[ ! -e "$R/etc/systemd/system/dental-command-runner.timer" ] || fail "1분 명령 타이머를 설치함"
ok "단위 파일 설치·켜기: 본체·방화벽·기동 점검·백업(하루 3회)·복원 시험·감시(30분·화면)·명령(요청 때)·대기 순번 지우기(매일 23:59), DB 종료 대기 60초"

# 5b. 업그레이드: 남아 있던 1분 명령 타이머를 지우고 경로 단위를 깐다. .env·자동 출석·dentweb 은 그대로
printf '[Timer]\nOnUnitActiveSec=1min\n' >"$R/etc/systemd/system/dental-command-runner.timer"
env_existed=0
env_mark="$W/env-mark"
if [ -f "$INSTALL_ROOT/opt/dental/.env" ]; then env_existed=1; cp "$INSTALL_ROOT/opt/dental/.env" "$env_mark"; fi
: >"$LOG"
"$OPS/install.sh" --sync-units || fail "--sync-units"
[ ! -e "$R/etc/systemd/system/dental-command-runner.timer" ] || fail "1분 명령 타이머가 남음"
grep -q 'DirectoryNotEmpty=/var/lib/dental/command-queue' "$R/etc/systemd/system/dental-command-runner.path" || fail "sync가 경로 단위를 안 깔음"
if [ "$env_existed" = 1 ]; then
  cmp -s "$INSTALL_ROOT/opt/dental/.env" "$env_mark" || fail "--sync-units가 .env를 바꿈"
else
  [ ! -e "$INSTALL_ROOT/opt/dental/.env" ] || fail "--sync-units가 .env를 만듦"
fi
if grep -E 'dental-lan-presence|dentweb' "$LOG"; then fail "sync가 자동 출석이나 dentweb을 건드림: $(cat "$LOG")"; fi
ok "--sync-units: 1분 명령 타이머를 지우고 경로 단위를 깐다. .env·자동 출석·dentweb은 그대로"

# 6. 디스크 암호화가 없으면 경고, 종이 열쇠 [3] 칸은 비어 있음 안내, 확인 뒤 종이 파일 삭제
grep -q <<<"$out" '디스크가 암호화되어 있지 않습니다' || fail "디스크 암호화 경고 없음"
grep -q <<<"$out" '\[3\] 디스크 암호(LUKS) 복구 암호' || fail "종이 [3] 칸"
grep -q <<<"$out" "$(grep '^AGE-SECRET-KEY-' "$DENTAL_ETC/backup-age.key")" || fail "종이에 백업 열쇠 없음"
[ -z "$(ls -A "$PAPER_DIR")" ] || fail "종이 열쇠 파일이 남음"
ok "디스크 암호화 없으면 경고(TPM 단계 건너뜀), 종이 열쇠 한 장(백업 열쇠·메신저 복구 코드·디스크 복구 칸), 확인 뒤 삭제"

# 7. 다시 실행: 묻지 않고, 패키지 설치 없음, 열쇠·비밀값·설정 파일 그대로(멱등)
touch "$W/installed"
: >"$LOG"
before="$(cd "$INSTALL_ROOT" && find . -type f ! -path './etc/dental/runtime/*' -exec sha256sum {} + | sort)"
# 서버 콘솔은 한글을 못 칠 때가 있어 종이 열쇠 확인에 ok도 받는다(아무 말이나는 다시 물음)
out="$(printf '네\nok\n' | "$OPS/install.sh" --only 1,2,3,4,6,7 2>&1)" || fail "두 번째 실행 실패: $out"
[ "$(grep -o "한글이 안 되면 ok 또는 y" <<<"$out" | wc -l)" = 2 ] || fail "종이 열쇠 확인 다시 묻기·ok 받기: $out"
grep -q <<<"$out" '지난 설치 때 답한 값' || fail "다시 물음"
grep -q 'apt-get' "$LOG" && fail "설치된 패키지를 다시 설치"
{ [ "$before" = "$(cd "$INSTALL_ROOT" && find . -type f ! -path './etc/dental/runtime/*' -exec sha256sum {} + | sort)" ]; } || fail "두 번째 실행에서 파일이 바뀜"
ok "다시 실행해도 묻지 않고 패키지·열쇠·비밀값·설정 파일 그대로(멱등)"

# 8. NAS 다시 입력(--nas): 형식 검사, 비밀번호는 화면에 안 보임·두 번 확인, root 600, 쓰기 시험 실패 시 다시 묻고 방화벽에 NAS 규칙
nas_in=""
for _ in 1 2 3; do nas_in+=$'smb\n'"300.1.1.1"$'\n'"192.0.2.20"$'\n'"dental-backup"$'\n'"backup"$'\n'"pw-가짜-1"$'\n'"pw-가짜-2"$'\n'"pw-가짜-1"$'\n'"pw-가짜-1"$'\n'; done
# 연결 시험(timeout 5 bash -c …/dev/tcp) 때 방화벽 파일에 이미 NAS 규칙이 있었는지 기록(2026-10-26 현장: 규칙이 시험 뒤에 들어가 실패)
stub timeout "if grep -qF 'ip daddr 192.0.2.20 tcp dport 445 accept' '$DENTAL_ETC/firewall.nft'; then echo 'NAS 시험: 방화벽 열림' >>'$LOG'; else echo 'NAS 시험: 방화벽 닫힘' >>'$LOG'; fi; exit 1"
: >"$LOG"
out="$(printf '%s' "$nas_in" | "$OPS/install.sh" --nas 2>&1)" || fail "--nas 실패: $out"
rm -f "$W/bin/timeout"
{ [ "$(grep -c 'NAS 시험: 방화벽 열림' "$LOG")" = 3 ] && ! grep -q 'NAS 시험: 방화벽 닫힘' "$LOG"; } || fail "NAS 연결 시험 전에 방화벽 규칙이 없음: $(cat "$LOG")"
fw_at="$(grep -n 'systemctl restart dental-firewall.service' "$LOG" | head -n 1 | cut -d: -f1)"
test_at="$(grep -n 'NAS 시험' "$LOG" | head -n 1 | cut -d: -f1)"
{ [ -n "$fw_at" ] && [ "$fw_at" -lt "$test_at" ]; } || fail "방화벽을 다시 올리기 전에 NAS 시험: $(cat "$LOG")"
{ grep -q <<<"$out" '두 번 입력한 비밀번호가 다릅니다' && grep -q <<<"$out" 'IP 주소 형식이 아닙니다'; } || fail "입력 검사 문구"
grep -q <<<"$out" 'pw-가짜' && fail "비밀번호가 화면에 보임"
grep -q <<<"$out" 'NAS에 연결할 수 없습니다(주소 192.0.2.20, 포트 445)' || fail "연결 실패 안내: $out"
grep -q <<<"$out" 'NAS 설정을 마치지 못했습니다' || fail "세 번 실패 뒤 안내"
[ "$(stat -c '%a %U' "$DENTAL_ETC/backup-nas.env")" = "600 root" ] || fail "NAS 설정 권한"
{ grep -qx 'NAS_PASSWORD=pw-가짜-1' "$DENTAL_ETC/backup-nas.env" && grep -qx 'NAS_SHARE=dental-backup' "$DENTAL_ETC/backup-nas.env"; } || fail "NAS 설정 내용"
grep -qF 'ip daddr 192.0.2.20 tcp dport 445 accept' "$fw" || fail "방화벽에 NAS 규칙 없음"
"$NFT_REAL" -c -f "$fw" || fail "NAS 규칙 넣은 방화벽 문법"
ok "--nas: 잘못된 IP·다른 비밀번호 다시 물음, 비밀번호 안 보임, root 600, 연결 안 되면 세 번까지 다시, 연결 시험 전에 방화벽에 NAS 1대 규칙"

# 8b. 덴트웹 PC DB(원장 승인 2026-10-26): install.env의 DENTWEB_DB_HOST·DENTWEB_DB_PORT로 서버에서만 나가는 길 1개(컨테이너 forward는 열지 않음)
# 시험 값은 문서용 주소(RFC 5737)와 아무 포트 — 실제 값은 운영 서버의 install.env에만 있다.
DW_HOST=192.0.2.40 DW_PORT=40000
sed -i "s/^DENTWEB_DB_HOST=.*/DENTWEB_DB_HOST=$DW_HOST/; s/^DENTWEB_DB_PORT=.*/DENTWEB_DB_PORT=$DW_PORT/" "$DENTAL_ETC/install.env"
"$OPS/install.sh" --only 6 </dev/null >/dev/null 2>&1 || fail "덴트웹 주소 넣고 6단계"
"$NFT_REAL" -c -f "$fw" || fail "덴트웹 규칙 넣은 방화벽 문법"
dw="$(awk '/chain output \{/{f=1} f{print} f&&/^[[:space:]]*}$/{exit}' "$fw")"
{ grep -qF "ip daddr $DW_HOST tcp dport $DW_PORT accept comment \"덴트웹 PC DB(읽기 전용 열람 계정, 원장 승인 2026-10-26)\"" <<<"$dw" &&
  grep -qF 'ip daddr 192.0.2.20 tcp dport 445 accept' <<<"$dw"; } || fail "output 체인에 덴트웹·NAS 규칙: $dw"
[ "$(grep -c "$DW_PORT" "$fw")" = 1 ] || fail "덴트웹 규칙이 output 밖에도 있음(컨테이너 forward는 아직 열지 않음)"
sed -i 's/^DENTWEB_DB_PORT=.*/DENTWEB_DB_PORT=/' "$DENTAL_ETC/install.env"
out="$("$OPS/install.sh" --only 6 </dev/null 2>&1)" || fail "덴트웹 형식 틀림에 6단계 실패: $out"
{ grep -q <<<"$out" 'DENTWEB_DB_HOST·DENTWEB_DB_PORT 형식이 틀려' && ! grep -q "$DW_PORT\|$DW_HOST" "$fw"; } || fail "덴트웹 형식 틀림: $out"
sed -i 's/^DENTWEB_DB_HOST=.*/DENTWEB_DB_HOST=/' "$DENTAL_ETC/install.env"
"$OPS/install.sh" --only 6 </dev/null >/dev/null 2>&1 || fail "덴트웹 비운 뒤 6단계"
{ ! grep -q "$DW_HOST" "$fw" && "$NFT_REAL" -c -f "$fw"; } || fail "덴트웹 비웠는데 규칙이 남음"
ok "덴트웹 DB: DENTWEB_DB_HOST(IP)·DENTWEB_DB_PORT면 output 체인에 1개(nft 문법 통과, NAS 규칙과 함께, forward는 그대로), 틀린 형식·빈 값이면 없음"

# docker: 메신저 이미지 있음(MSG_IMAGE=1)·남은 메신저 컨테이너(MSG_PS)만 흉내, 나머지는 기록만
stub docker "echo \"docker \$*\" >>'$LOG'; case \"\$*\" in 'image inspect dental-messenger-app:'*) [ -n \"\${MSG_IMAGE:-}\" ] ;; 'ps '*) printf '%s\\n' \"\${MSG_PS:-}\" ;; 'load '*) cat >/dev/null ;; 'compose '*' up -d messenger') [ -z \"\${MSG_UP_FAIL:-}\" ] ;; 'compose '*' db app caddy') [ -z \"\${PORTAL_UP_FAIL:-}\" ] ;; *) exit 0 ;; esac"

# 9. 컨테이너용 비밀값(dental.service가 켤 때마다): 앱 uid 1500(dental-app)·DB uid 999, secrets.env와 같은 값
mkdir -p "$INSTALL_ROOT/opt/dental-releases/1.0.0" && cp "$B/VERSION" "$INSTALL_ROOT/opt/dental-releases/1.0.0/"
ln -sfn "$INSTALL_ROOT/opt/dental-releases/1.0.0" "$INSTALL_ROOT/opt/dental"
"$OPS/install.sh" --runtime-only || fail "--runtime-only"
{ [ "$(stat -c '%a %u' "$DENTAL_ETC/runtime/app-secrets.env")" = "600 1500" ] && [ "$(stat -c '%a %u' "$DENTAL_ETC/runtime/postgres-password")" = "600 999" ]; } || fail "컨테이너용 비밀값 권한"
grep -qx "SESSION_SECRET=$(grep -m1 '^SESSION_SECRET=' "$DENTAL_ETC/secrets.env" | cut -d= -f2-)" "$DENTAL_ETC/runtime/app-secrets.env" || fail "앱 비밀값 내용"
grep -q 'POSTGRES_PASSWORD' "$DENTAL_ETC/runtime/app-secrets.env" && fail "앱에 DB 관리자 비밀번호가 넘어감"
# 포털 세션 확인 열쇠(ADR 006 §7): 앱(uid 1500)엔 해시 파일 사본만, 메신저 토큰 원본·SESSION_SECRET 파일과 섞이지 않음
[ "$(stat -c '%a %u' "$DENTAL_ETC/runtime/portal-introspect-clients.env")" = "600 1500" ] || fail "세션 확인 해시 사본 권한"
if [ -f "$DENTAL_ETC/portal-introspect-clients.env" ]; then
  cmp -s "$DENTAL_ETC/portal-introspect-clients.env" "$DENTAL_ETC/runtime/portal-introspect-clients.env" || fail "세션 확인 해시 사본 내용"
fi
grep -q 'PORTAL_INTROSPECT_TOKEN' "$DENTAL_ETC/runtime/portal-introspect-clients.env" && fail "앱에 메신저 토큰 원본이 넘어감"
# 메신저(uid 1000, node:26 USER node) 사본: 세션 확인 토큰·시스템 알림 받는 쪽, 원본과 같음, 포털 uid 아님
for f in messenger-portal-client.env messenger-notice-clients.env; do
  [ "$(stat -c '%a %u' "$DENTAL_ETC/runtime/$f")" = "600 1000" ] || fail "메신저 사본 $f 권한 $(stat -c '%a %u' "$DENTAL_ETC/runtime/$f")"
  if [ -f "$DENTAL_ETC/$f" ]; then cmp -s "$DENTAL_ETC/$f" "$DENTAL_ETC/runtime/$f" || fail "메신저 사본 $f 내용"; fi
done
grep -q 'SESSION_SECRET' "$DENTAL_ETC"/runtime/messenger-*.env && fail "메신저 사본에 SESSION_SECRET"
[ "$(cat "$INSTALL_ROOT/opt/dental/.env")" = $'DENTAL_VERSION=1.0.0\nLAN_CIDRS=192.0.2.0/24\nSERVER_IP=192.0.2.10\nSERVER_HOSTS=192.0.2.10 clinic.lan\nPUBLISH_IP=192.0.2.10\nMESSENGER=off\nMESSENGER_VERSION=\nCOMPOSE_PROFILES=' ] || fail ".env: $(cat "$INSTALL_ROOT/opt/dental/.env")"
rep_key="$(grep -m1 '^REPORTS_ASSERTION_KEY=' "$DENTAL_ETC/secrets.env" | cut -d= -f2-)"
printf '%s' "$rep_key" | grep -Eq '^[0-9a-f]{64}$' || fail "보고서 단언 열쇠 형식"
[ "$(stat -c '%a %u' "$DENTAL_ETC/runtime/reports-assertion.key")" = "600 1500" ] || fail "포털 보고서 단언 열쇠 권한"
printf '%s\n' "$rep_key" | cmp -s - "$DENTAL_ETC/runtime/reports-assertion.key" || fail "포털 보고서 단언 열쇠 내용"
host_mode="$(stat -c '%a %U:%G' "$DENTAL_ETC/reports-assertion.key")"
case "$host_mode" in
  "600 root:root"|"640 root:dental-assert") ;;
  *) fail "호스트 보고서 단언 열쇠 권한 $host_mode" ;;
esac
printf '%s\n' "$rep_key" | cmp -s - "$DENTAL_ETC/reports-assertion.key" || fail "호스트 보고서 단언 열쇠 내용"
grep -q REPORTS_ASSERTION "$DENTAL_ETC/runtime/app-secrets.env" && fail "앱 비밀값 묶음에 보고서 단언 열쇠가 섞임"
unset rep_key host_mode
ok "--runtime-only: 앱(uid 1500)엔 앱 비밀값 3개·세션 확인 해시 사본만, 메신저(uid 1000)엔 세션 확인 토큰·알림 받는 쪽 사본(SESSION_SECRET 없음), DB(uid 999)엔 관리자 비밀번호만, compose .env(판·업무망·주소·Caddy는 서버 업무망 주소에만)"

# 9-1. 원내 메신저: 설정 파일(root 600, 없을 때만 만듦 — DB_PASSWORD는 secrets.env의 DB_PW_MESSENGER_APP), 꾸러미에 메신저가
#      있고 이미지가 불러졌을 때만 .env MESSENGER=on(compose profile·Caddy 길), 꺼진 판이면 남은 메신저 컨테이너를 내림
ME="$DENTAL_ETC/messenger.env"
REL="$INSTALL_ROOT/opt/dental-releases/1.0.0"
msg_pw="$(grep -m1 '^DB_PW_MESSENGER_APP=' "$DENTAL_ETC/secrets.env" | cut -d= -f2-)"
[ -n "$msg_pw" ] || fail "secrets.env에 DB_PW_MESSENGER_APP 없음"
[ "$(stat -c '%a %U' "$ME")" = "600 root" ] || fail "messenger.env 권한 $(stat -c '%a %U' "$ME")"
for want in NODE_ENV=production DB_HOST=db DB_PORT=5432 DB_NAME=dental DB_USER=messenger_app \
  PORTAL_INTROSPECT_URL=http://app:8081/internal/session/introspect PORTAL_LOGIN_URL=/ DEV_TOOLS=false; do
  grep -qx "$want" "$ME" || fail "messenger.env에 $want 없음"
done
grep -qxF "DB_PASSWORD=$msg_pw" "$ME" || fail "messenger.env DB_PASSWORD가 secrets.env와 다름"
[ "$(grep -c '^DB_PASSWORD=' "$ME")" = 1 ] || fail "DB_PASSWORD 줄이 하나가 아님"
grep -qE 'SESSION_SECRET|POSTGRES_PASSWORD|PORTAL_INTROSPECT_TOKEN' "$ME" && fail "messenger.env에 다른 비밀값"
before="$(stat -c '%i %Y' "$ME")"
sleep 1
"$OPS/install.sh" --runtime-only || fail "--runtime-only(두 번째)"
[ "$(stat -c '%i %Y' "$ME")" = "$before" ] || fail "다시 실행했더니 messenger.env를 다시 씀"
# 손으로 고친 줄은 두고, 틀린 DB 비밀번호만 secrets.env 값으로
sed -i 's/^LOG_LEVEL=.*/LOG_LEVEL=debug/; s/^DB_PASSWORD=.*/DB_PASSWORD=wrong/' "$ME" && chmod 644 "$ME"
"$OPS/install.sh" --runtime-only || fail "--runtime-only(비밀번호 맞추기)"
{ grep -qx 'LOG_LEVEL=debug' "$ME" && grep -qxF "DB_PASSWORD=$msg_pw" "$ME" && [ "$(grep -c '^DB_PASSWORD=' "$ME")" = 1 ] &&
  [ "$(stat -c '%a %U' "$ME")" = "600 root" ]; } || fail "messenger.env 맞추기(손으로 고친 줄 유지·비밀번호·600)"
# 메신저 켜고 끄기: 꾸러미에 messenger/VERSION + 이미지가 있어야 on, /etc/dental/messenger-off 이면 off
envof() { sed -n "s/^$1=//p" "$INSTALL_ROOT/opt/dental/.env"; }
mkdir -p "$REL/messenger" && echo 0.1.0 >"$REL/messenger/VERSION"
"$OPS/install.sh" --runtime-only || fail "--runtime-only(메신저 이미지 없음)"
[ "$(envof MESSENGER)" = off ] || fail "이미지가 없는데 메신저 켜짐"
: >"$LOG"
MSG_IMAGE=1 "$OPS/install.sh" --runtime-only || fail "--runtime-only(메신저 있음)"
{ [ "$(envof MESSENGER)" = on ] && [ "$(envof MESSENGER_VERSION)" = 0.1.0 ] && [ "$(envof COMPOSE_PROFILES)" = messenger ]; } ||
  fail "메신저 켜짐 .env: $(cat "$INSTALL_ROOT/opt/dental/.env")"
grep -q 'docker rm' "$LOG" && fail "메신저가 켜졌는데 컨테이너를 내림"
touch "$DENTAL_ETC/messenger-off"
MSG_IMAGE=1 MSG_PS=c0ffee "$OPS/install.sh" --runtime-only || fail "--runtime-only(messenger-off)"
{ [ "$(envof MESSENGER)" = off ] && [ -z "$(envof MESSENGER_VERSION)" ] && [ -z "$(envof COMPOSE_PROFILES)" ]; } || fail "messenger-off인데 켜짐"
grep -q 'docker rm -f c0ffee' "$LOG" || fail "꺼진 판인데 남은 메신저 컨테이너를 내리지 않음: $(cat "$LOG")"
rm -f "$DENTAL_ETC/messenger-off"
# 메신저 이미지 묶음 불러오기(install.sh 5단계·update.sh): 체크섬이 틀리면 멈춤, 맞으면 불러옴, 묶음이 없으면 그냥 지나감
MB="$W/mbundle"
mkdir -p "$MB/messenger" && echo 0.1.0 >"$MB/messenger/VERSION" && echo stub | gzip >"$MB/messenger/dental-messenger-app.tar.gz"
(cd "$MB/messenger" && sha256sum dental-messenger-app.tar.gz >dental-messenger-app.tar.gz.sha256)
# shellcheck disable=SC2016 # 아래 bash -c 안의 $1·$2는 그 셸이 푼다
mload() { bash -c 'set -euo pipefail; . "$1/lib/keys.sh"; . "$1/lib/common.sh"; . "$1/lib/install.sh"; inst_messenger_load "$2"' _ "$OPS" "$1"; }
MSG_IMAGE=1 mload "$MB" || fail "메신저 묶음 불러오기"
mload "$MB" >/dev/null && fail "불러온 뒤 이미지가 없는데 통과"
mload "$W/none" || fail "메신저 묶음 없는 꾸러미가 멈춤"
echo x >>"$MB/messenger/dental-messenger-app.tar.gz"
why="$(MSG_IMAGE=1 mload "$MB")" && fail "체크섬 틀린 메신저 묶음을 불러옴"
[ "$why" = '메신저 이미지 묶음 체크섬이 맞지 않습니다' ] || fail "체크섬 문구: $why"
# 켜기(dental.service → start.sh): 포털만 기다리고, 메신저는 실패해도 경고만(0). 포털이 실패하면 1
# shellcheck disable=SC2016 # 아래 bash -c 안의 $1·$2는 그 셸이 푼다
cup() { bash -c 'set -euo pipefail; . "$1/lib/keys.sh"; . "$1/lib/common.sh"; . "$1/lib/install.sh"; inst_compose_up "$2" --wait' _ "$OPS" "$1"; }
mkdir -p "$W/cu" && touch "$W/cu/compose.yml" && printf 'MESSENGER=on\n' >"$W/cu/.env"
since() { tail -n +"$(($1 + 1))" "$LOG"; }
n0="$(wc -l <"$LOG")"
MSG_UP_FAIL=1 cup "$W/cu/compose.yml" 2>"$W/cu.err" || fail "메신저가 안 켜지면 포털 켜기도 실패함"
grep -qF '원내 메신저를 켜지 못했습니다(포털은 정상)' "$W/cu.err" || fail "메신저 실패 경고"
grep -qx "docker compose -f $W/cu/compose.yml up -d --remove-orphans --wait db app caddy" <(since "$n0") || fail "포털만 --wait: $(since "$n0")"
grep -qx "docker compose -f $W/cu/compose.yml up -d messenger" <(since "$n0") || fail "메신저는 따로·기다리지 않음: $(since "$n0")"
PORTAL_UP_FAIL=1 cup "$W/cu/compose.yml" 2>/dev/null && fail "포털이 안 켜졌는데 성공"
printf 'MESSENGER=off\n' >"$W/cu/.env" && n0="$(wc -l <"$LOG")"
cup "$W/cu/compose.yml" || fail "메신저 꺼짐 켜기"
since "$n0" | grep -q 'messenger' && fail "메신저 꺼졌는데 메신저를 켬"
grep -qF "ExecStart=/bin/sh -c 'if [ -x /opt/dental/ops/start.sh ]; then exec /opt/dental/ops/start.sh;" "$R/etc/systemd/system/dental.service" || fail "dental.service가 start.sh를 안 씀"
rm -rf "$REL/messenger"
"$OPS/install.sh" --runtime-only || fail "--runtime-only(메신저 없는 판으로)"
[ "$(envof MESSENGER)" = off ] || fail "메신저 없는 판인데 켜짐"
ok "메신저: messenger.env(root 600, 운영 값·DB_PASSWORD=secrets.env, 다시 실행해도 그대로, 틀린 비밀번호만 고침), 꾸러미 메신저+이미지일 때만 MESSENGER=on·profile, messenger-off면 끔·남은 컨테이너 내림, 묶음 체크섬 틀리면 멈춤, 켜기는 포털만 기다리고 메신저 실패는 경고만(dental.service → start.sh)"

# 10. selfcheck(7.10): 방화벽·포트·타이머·시간·보안 업데이트 줄, 예상 밖 포트·디스크 암호화 없음은 '확인 필요'
stub ss "if [ -n \"\${SS_OUT:-}\" ]; then echo \"\$SS_OUT\"; else printf '%s\n' 'LISTEN 0 4096 0.0.0.0:443 0.0.0.0:*' 'LISTEN 0 4096 0.0.0.0:80 0.0.0.0:*' 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:*' 'LISTEN 0 4096 127.0.0.1:8888 0.0.0.0:*' 'LISTEN 0 4096 [fd7a:115c:a1e0::1]:45678 [::]:*'; fi"
stub nft "if [ \"\$1\" = -c ]; then exec '$NFT_REAL' \"\$@\"; fi; [ \"\$*\" = 'list table inet dental' ] && sed -n '/^table inet dental {/,\$p' '$fw'"
stub docker "case \"\$*\" in *'exec -T app node'*) [ -n \"\${NODE_V:-}\" ] && echo \"\$NODE_V\" ;; *) exit 1 ;; esac"
sc="$(SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" && fail "DB 없이 selfcheck 통과"
for want in '[통과] 방화벽:' '[통과] 열린 포트: 22 80 443' '[통과] 자동 시작·타이머:' '[통과] 대기 순번 지우기:' '[통과] 시간 동기화:' '[통과] 보안 업데이트:' \
  '[확인 필요] 디스크 암호화:' '[확인 필요] 마지막 성공 백업: DB에 접속하지 못함' '[직접 확인] 정전 뒤 자동 켜짐(BIOS):'; do
  grep -qF <<<"$sc" "$want" || fail "selfcheck에 '$want' 없음: $sc"
done
for want in '[통과] SSH 비밀번호 로그인:' '[통과] SSH 들어오는 길: Tailscale로만 + 원내 192.0.2.50' '[확인 필요] Tailscale(원격 접속):' '[확인 필요] 출퇴근 사진 폴더:'; do
  grep -qF <<<"$sc" "$want" || fail "selfcheck에 '$want' 없음: $sc"
done
mkdir -p "$INSTALL_ROOT/var/lib/dental/data" && chown 1500:1500 "$INSTALL_ROOT/var/lib/dental/data" && chmod 700 "$INSTALL_ROOT/var/lib/dental/data"
sc="$(TS_RUNNING=1 SSHD_PW=yes SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" || true
for want in '[통과] Tailscale(원격 접속): 연결됨 198.51.100.103' '[확인 필요] SSH 비밀번호 로그인:'; do
  grep -qF <<<"$sc" "$want" || fail "selfcheck에 '$want' 없음: $sc"
done
if [ -z "$(getent group dental-app | cut -d: -f4)" ]; then grep -qF <<<"$sc" '[통과] 출퇴근 사진 폴더:' || fail "사진 폴더(700 dental-app): $sc"; fi
grep -qF <<<"$sc" '[통과] 컨테이너용 열쇠 사본:' || fail "selfcheck 사본 통과 없음: $sc"
chmod 644 "$DENTAL_ETC/runtime/messenger-portal-client.env"
sc="$(SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" || true
grep -qF <<<"$sc" '[확인 필요] 컨테이너용 열쇠 사본:' || fail "사본 644인데 확인 필요 아님: $sc"
"$OPS/install.sh" --runtime-only || fail "--runtime-only(사본 다시)"
echo 'NOTICE_CLIENT_X_TOKEN_SHA256=00' >>"$DENTAL_ETC/runtime/messenger-notice-clients.env"
sc="$(SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" || true
grep -qF <<<"$sc" '내용이' || fail "사본 내용 다른데 확인 필요 아님: $sc"
"$OPS/install.sh" --runtime-only || fail "--runtime-only(사본 다시)"
sc="$(SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" || true
grep -qF <<<"$sc" '[통과] 컨테이너용 열쇠 사본:' || fail "다시 만든 뒤 사본 통과 없음: $sc"
sc="$(SS_OUT="LISTEN 0 1 0.0.0.0:5432 0.0.0.0:*" SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" || true
grep -qF <<<"$sc" '[확인 필요] 열린 포트: 예상 밖 포트가 열려 있음: 5432' || fail "예상 밖 포트: $sc"
grep -qF <<<"$sc" '[확인 필요] 앱 Node 판: 앱에 접속하지 못해' || fail "Node 판(앱 없음): $sc"
sc="$(NODE_V=26.12.1 SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" || true
grep -qF <<<"$sc" '[통과] 앱 Node 판: 26.12.1' || fail "Node 판(보안판): $sc"
sc="$(NODE_V=26.12.0 SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" || true
grep -qF <<<"$sc" '[확인 필요] 앱 Node 판: 26.12.0' || fail "Node 판(옛 판): $sc"
# 메신저 줄: 꺼진 판엔 없음, 켜진 판인데 컨테이너·응답이 없으면 '확인 필요'
grep -qF <<<"$sc" '원내 메신저' && fail "메신저 꺼졌는데 selfcheck 메신저 줄: $sc"
sed -i 's/^MESSENGER=off$/MESSENGER=on/' "$INSTALL_ROOT/opt/dental/.env"
sc="$(SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" || true
grep -qF <<<"$sc" '[확인 필요] 원내 메신저: 컨테이너 없음' || fail "메신저 켜졌는데 컨테이너 없음이 확인 필요 아님: $sc"
grep -F '원내 메신저' <<<"$sc" | grep -q 'DB_PASSWORD' && fail "메신저 설정 파일 비밀번호 불일치로 나옴: $sc"
sed -i 's/^MESSENGER=on$/MESSENGER=off/' "$INSTALL_ROOT/opt/dental/.env"
ok "selfcheck: 방화벽(기본 차단 3곳)·포트(Tailscale 안쪽 제외)·타이머·시간·보안 업데이트·SSH 비밀번호 꺼짐·Tailscale·사진 폴더 권한·Node 판·컨테이너용 열쇠 사본(644·내용 다름은 확인 필요), DB 접속 실패·예상 밖 포트·디스크 암호화 없음은 확인 필요, BIOS는 직접 확인"

# 11. clinic-server처럼 이미 준비된 서버에 원격 설치(--remote): openssh 없음(Tailscale SSH만), ufw 켜짐, NAS 아직 없음
R2="$W/r2"
export INSTALL_ROOT="$R2" DENTAL_ETC="$R2/etc/dental" NO_OPENSSH=1 TS_SSH=1 TS_RUNNING=1
unset SSH_MODE
mkdir -p "$R2/etc/ufw" && echo ENABLED=yes >"$R2/etc/ufw/ufw.conf"
rm -f "$W/installed"
: >"$LOG"
fw2="$DENTAL_ETC/firewall.nft"
stub nft "if [ \"\$1\" = -c ]; then exec '$NFT_REAL' \"\$@\"; fi; echo \"nft \$*\" >>'$LOG'; [ \"\$*\" = 'list table inet dental' ] && sed -n '/^table inet dental {/,\$p' '$fw2'; exit 0"
answers=$'\n'"clinic.lan"$'\n\n\n\n'"relay.example.kr"$'\n'
out="$(printf "%s" "$answers" | "$OPS/install.sh" --remote --only 1,2,3,4,6 2>&1)" || fail "원격 설치 실패: $out"
grep -q <<<"$out" '원격 관리(SSH)를 허용할' && fail "openssh 없는데 원내 SSH PC를 물음"
grep -qx 'ADMIN_SSH_IP=' "$DENTAL_ETC/install.env" || fail "ADMIN_SSH_IP: $(cat "$DENTAL_ETC/install.env")"
grep -q <<<"$out" 'Tailscale SSH만(openssh 서버는 깔지 않음)' || fail "SSH 방식 안내"
{ grep -q '^apt-get install' "$LOG" && ! grep -q 'openssh-server' "$LOG"; } || fail "openssh-server를 깔거나 패키지 설치 안 함: $(grep apt-get "$LOG")"
grep -q 'systemctl enable --now ssh' "$LOG" && fail "openssh 없는데 ssh를 켬"
grep -q 'ip saddr .* tcp dport 22' "$fw2" && fail "원내 SSH 규칙이 생김"
# ufw: 우리 표를 올린 뒤 끔, 되돌리기용 표시
{ grep -q '^ufw --force disable' "$LOG" && grep -qx 'ENABLED=no' "$R2/etc/ufw/ufw.conf" && [ -e "$DENTAL_ETC/ufw-was-active" ]; } || fail "ufw 끄기"
[ "$(grep -n 'systemctl restart dental-firewall' "$LOG" | head -n1 | cut -d: -f1)" -lt "$(grep -n '^ufw --force disable' "$LOG" | cut -d: -f1)" ] || fail "ufw를 우리 방화벽보다 먼저 끔"
# 안전장치: 방화벽을 바꾸기 전에 예약(15분), 되돌리기 스크립트(root 700)
{ grep -q 'systemd-run .*--unit=dental-net-rollback --on-active=15m' "$LOG" &&
  [ "$(grep -n 'dental-net-rollback --on-active' "$LOG" | cut -d: -f1)" -lt "$(grep -n 'systemctl restart dental-firewall' "$LOG" | head -n1 | cut -d: -f1)" ]; } || fail "안전장치 예약: $(cat "$LOG")"
nr="$DENTAL_ETC/net-rollback.sh"
{ [ "$(stat -c '%a' "$nr")" = 700 ] && grep -q 'nft delete table inet dental' "$nr" && grep -q 'ufw --force enable' "$nr" && grep -q 'systemctl restart tailscaled' "$nr" && bash -n "$nr"; } || fail "되돌리기 스크립트"
grep -q 'systemd-run .*--unit=dental-tailscaled-restart' "$LOG" || fail "tailscaled 늦춰 다시 시작"
grep -q '^systemctl restart tailscaled' "$LOG" && fail "tailscaled를 바로 다시 시작(SSH 끊김)"
# NAS·TPM·종이 열쇠·원장 설치 코드는 원장 현장(--onsite)으로
{ grep -q <<<"$out" 'NAS 설정이 아직 없어 건너뜁니다' && [ ! -e "$DENTAL_ETC/backup-nas.env" ]; } || fail "NAS 건너뜀"
grep -q <<<"$out" 'TPM 자동 해제는 원장이 서버 앞에서' || fail "TPM 안내"
grep -qE <<<"$out" '디스크가 암호화|디스크 암호를 입력|\[7/8\]|AGE-SECRET-KEY|admin / 12345' && fail "원격 설치에서 현장 단계·비밀을 보임"
{ grep -q <<<"$out" 'install.sh --confirm-network' && grep -q <<<"$out" 'install.sh --onsite'; } || fail "다음 할 일 안내"
grep -q <<<"$out" 'SSH: Tailscale SSH만(openssh 서버 없음)' || fail "Tailscale SSH 켜짐 확인"
grep -q 'tailscale up' "$LOG" && fail "이미 연결된 Tailscale에 다시 로그인"
ok "원격 설치(clinic-server 모양): openssh 안 깔고 원내 SSH 묻지 않음, 안전장치 예약 → 우리 방화벽 → ufw 끔, tailscaled는 늦춰 다시 시작, NAS·TPM·종이 열쇠·설치 코드는 현장으로"

# 11b. 다시 실행: 바뀐 게 없으면 안전장치·tailscaled 다시 시작 없음, 파일 그대로. --confirm-network는 예약 취소
touch "$W/installed"
: >"$LOG"
before="$(cd "$R2" && find . -type f ! -path './etc/dental/runtime/*' -exec sha256sum {} + | sort)"
out="$("$OPS/install.sh" --remote --only 1,2,3,4,6 </dev/null 2>&1)" || fail "원격 두 번째 실행 실패: $out"
grep -qE 'apt-get|systemd-run|^ufw' "$LOG" && fail "다시 실행에서 설치·예약·ufw를 또 함: $(cat "$LOG")"
[ "$before" = "$(cd "$R2" && find . -type f ! -path './etc/dental/runtime/*' -exec sha256sum {} + | sort)" ] || fail "원격 두 번째 실행에서 파일이 바뀜"
"$OPS/install.sh" --confirm-network >/dev/null || fail "--confirm-network"
grep -q 'systemctl stop dental-net-rollback.timer' "$LOG" || fail "안전장치 예약 취소"
cp -a "$R2" "$W/r2.keep"
# 예전 판의 되돌리기 스크립트(apt 프록시를 남김)가 있어도 --rollback-network는 새 것으로 바꿔 돌린다
printf '#!/bin/bash\n' >"$nr" && chmod 700 "$nr"
[ -e "$R2/etc/apt/apt.conf.d/95dental-proxy" ] || fail "되돌리기 전 apt 프록시 없음"
"$OPS/install.sh" --rollback-network >/dev/null || fail "--rollback-network"
{ [ ! -e "$R2/etc/apt/apt.conf.d/95dental-proxy" ] && grep -q '95dental-proxy' "$nr"; } || fail "--rollback-network: apt 프록시가 남음"
"$OPS/install.sh" --rollback-network >/dev/null || fail "--rollback-network 두 번째(멱등)"
{ grep -q 'nft delete table inet dental' "$LOG" && grep -qx 'ENABLED=yes' "$R2/etc/ufw/ufw.conf" && [ ! -e "$DENTAL_ETC/ufw-was-active" ] &&
  [ ! -e "$R2/etc/systemd/system/tailscaled.service.d/50-dental-proxy.conf" ] && grep -q '^systemctl restart tailscaled' "$LOG"; } || fail "--rollback-network: $(cat "$LOG")"
# 되돌린 뒤 6단계를 다시 하면 apt 프록시가 다시 생김
"$OPS/install.sh" --remote --only 6 </dev/null >/dev/null 2>&1 || fail "되돌린 뒤 6단계 다시 실행"
grep -q 'Proxy "http://127.0.0.1:8888/"' "$R2/etc/apt/apt.conf.d/95dental-proxy" || fail "6단계 다시 실행에서 apt 프록시가 안 생김"
rm -rf "$R2" && mv "$W/r2.keep" "$R2"
ok "원격 설치 다시 실행: 패키지·안전장치·ufw·tailscaled 그대로(멱등), --confirm-network로 예약 취소, --rollback-network는 우리 표 지우고 ufw·tailscaled·apt 프록시 원래대로(옛 되돌리기 스크립트도 새로), 6단계 다시 하면 apt 프록시 다시 생김"

# 11c. selfcheck(Tailscale SSH만): openssh 없음 = 비밀번호 SSH 없음, ufw 다시 켜지면·안전장치 남으면·시간대 다르면 확인 필요
rm -f "$W/bin/sshd"
echo ENABLED=yes >"$R2/etc/ufw/ufw.conf"
sc="$(TZ_NAME=UTC SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" && fail "selfcheck 통과(DB 없음)"
for want in '[통과] SSH 비밀번호 로그인: openssh 서버 없음' '[통과] SSH 들어오는 길: Tailscale SSH로만' '[확인 필요] ufw:' '[확인 필요] 원격 설치 안전장치:' '[확인 필요] 시간대: UTC'; do
  grep -qF <<<"$sc" "$want" || fail "selfcheck에 '$want' 없음: $sc"
done
sc="$(TS_SSH=0 SELFCHECK_SKIP_AMCHECK=1 COMPOSE_FILE="$W/none.yml" "$OPS/selfcheck.sh" 2>&1)" || true
{ grep -qF <<<"$sc" '[확인 필요] SSH 들어오는 길: Tailscale SSH가 꺼져 있음' && grep -qF <<<"$sc" '[통과] 시간대: Asia/Seoul'; } || fail "Tailscale SSH 꺼짐: $sc"
ok "selfcheck(Tailscale SSH만): openssh 없으면 비밀번호 SSH 통과, Tailscale SSH 꺼짐·ufw 켜짐·안전장치 남음·시간대 다름은 확인 필요"

# 11d. 봇 끊기(bot-off): Tailscale SSH는 열쇠 파일을 안 보므로 계정 잠금·sudo·docker 뺌, 다시 설치해도 권한 안 돌아옴, bot-on으로 다시
: >"$LOG"
"$OPS/remote-access.sh" bot-off >/dev/null || fail "bot-off"
{ grep -q 'usermod -L -e 1 -s /usr/sbin/nologin bot' "$LOG" && grep -q 'gpasswd -d bot sudo' "$LOG" && grep -q 'gpasswd -d bot docker' "$LOG" &&
  [ ! -e "$R2/etc/sudoers.d/50-dental-bot" ] && [ -e "$DENTAL_ETC/bot-off" ]; } || fail "bot-off: $(cat "$LOG")"
out="$("$OPS/install.sh" --only 6 </dev/null 2>&1)" || fail "bot-off 뒤 6단계: $out"
[ -e "$R2/etc/sudoers.d/50-dental-bot" ] && fail "bot-off 뒤 다시 설치하니 봇 sudo가 돌아옴"
"$OPS/remote-access.sh" bot-on >/dev/null || fail "bot-on"
{ [ -e "$R2/etc/sudoers.d/50-dental-bot" ] && [ ! -e "$DENTAL_ETC/bot-off" ]; } || fail "bot-on"
ok "bot-off: 봇 계정 잠금·sudo·docker 뺌(다시 설치해도 그대로), bot-on으로 되돌림"

echo "결과: ${passed}개 통과"
