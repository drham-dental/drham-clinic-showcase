#!/usr/bin/env bash
# 원격 접속 도구 (Tailscale SSH 또는 Tailscale + 열쇠 SSH). 공유기 포트 포워딩은 쓰지 않는다. 인증 키는 저장하지 않는다(원장이 화면의 주소로 직접 로그인).
#
#   sudo ops/remote-access.sh status                  Tailscale 연결·SSH 계정·등록된 열쇠 개수 보기
#   sudo ops/remote-access.sh login                   서버를 Tailscale에 로그인(화면에 나온 주소를 휴대폰·PC로 열기)
#   sudo ops/remote-access.sh owner-key '<공개키>'    원장(admin) 노트북·휴대폰의 SSH 공개키 등록
#   sudo ops/remote-access.sh bot-key '<공개키>'      봇(bot) 공개키 등록
#   sudo ops/remote-access.sh bot-off                 봇을 끊음: 열쇠 지움 + 봇 계정 잠금(로그인 셸 없음·만료) + 관리자(sudo)·docker 권한 뺌 + 접속 끊기
#                                                    가장 확실한 길은 Tailscale 관리 화면에서 봇 기기 삭제(둘 다 해도 됨)
#   sudo ops/remote-access.sh bot-on                  bot-off를 되돌림(권한 다시 줌)
#
# clinic-server는 openssh 서버 없이 Tailscale SSH만 쓴다(install.sh SSH_MODE=tailscale) — 이때 열쇠 등록(owner-key·bot-key)은
# 쓰지 않고, 누가 들어올지는 Tailscale 관리 화면의 접근 규칙(ACL "ssh")이 정한다.
#
# 공개키는 'ssh-ed25519 AAAA… 메모' 한 줄(비밀 아님). 개인키는 절대 붙여 넣지 마세요.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR source=lib/keys.sh
. "$HERE/lib/keys.sh"
# shellcheck source-path=SCRIPTDIR source=lib/common.sh
. "$HERE/lib/common.sh"
# shellcheck source-path=SCRIPTDIR source=lib/install.sh
. "$HERE/lib/install.sh"

warn() { printf '⚠ %s\n' "$*"; }

if [ "$(id -u)" -ne 0 ]; then
  echo "관리자 권한이 필요합니다:  sudo ops/remote-access.sh ${1:-}" >&2
  exit 1
fi

# 계정 홈의 authorized_keys 경로
ra_keys_file() {
  local home
  home="$(getent passwd "$1" | cut -d: -f6)"
  [ -n "$home" ] || die "계정 $1 이 없습니다(설치 6단계에서 만듭니다)."
  printf '%s/.ssh/authorized_keys' "$INSTALL_ROOT$home"
}

ra_key_count() {
  local f
  f="$(ra_keys_file "$1" 2>/dev/null)" || { echo "계정 없음"; return; }
  if [ -f "$f" ]; then grep -cE '^(ssh-ed25519|ecdsa-sha2-nistp[0-9]+|sk-ssh-ed25519@openssh.com|ssh-rsa) ' "$f" || true; else echo 0; fi
}

ra_add_key() {
  local user="$1" key="$2" f
  [[ "$key" =~ ^(ssh-ed25519|sk-ssh-ed25519@openssh\.com|ecdsa-sha2-nistp(256|384|521))\ [A-Za-z0-9+/=]+(\ [^[:cntrl:]]*)?$ ]] ||
    die "공개키 형식이 아닙니다. 'ssh-ed25519 AAAA… 메모' 한 줄을 그대로 붙여 넣어 주세요(개인키 아님)."
  f="$(ra_keys_file "$user")"
  mkdir -p "$(dirname "$f")"
  touch "$f"
  if grep -qF "$(printf '%s' "$key" | cut -d' ' -f2)" "$f"; then
    echo "이미 등록된 열쇠입니다($user)."
  else
    printf '%s\n' "$key" >>"$f"
    echo "열쇠 등록됨($user) — 지금 $(ra_key_count "$user")개"
  fi
  chmod 700 "$(dirname "$f")"
  chmod 600 "$f"
  chown -R "$user:$(id -gn "$user")" "$(dirname "$f")"
}

case "${1:-}" in
  status)
    if inst_tailscale_running; then
      echo "Tailscale: 연결됨 — 서버 주소 $(tailscale ip -4 2>/dev/null | head -n 1) (이름 $TS_HOSTNAME)"
    else
      echo "Tailscale: 연결 안 됨 —  sudo ops/remote-access.sh login"
    fi
    echo "원장 계정 $OWNER_USER: 열쇠 $(ra_key_count "$OWNER_USER")개"
    echo "봇 계정 $BOT_USER: 열쇠 $(ra_key_count "$BOT_USER")개$([ -e "$BOT_OFF_MARK" ] && echo " — 끊어 둠(bot-off)")"
    if [ "$(inst_ssh_mode)" = tailscale ]; then
      echo "SSH: Tailscale SSH만 — $(inst_tailscale_ssh_on && echo 켜짐 || echo '꺼짐(sudo tailscale set --ssh)')"
    fi
    ;;
  login)
    echo "아래에 나오는 https://login.tailscale.com/… 주소를 휴대폰이나 PC에서 열어 원장 계정으로 로그인하세요."
    ssh_flag=()
    [ "$(inst_ssh_mode)" = tailscale ] && ssh_flag=(--ssh)
    tailscale up --hostname="$TS_HOSTNAME" --accept-dns=false --timeout=10m --reset "${ssh_flag[@]}"
    echo "연결됨. Tailscale 관리 화면(Machines)에서 이 서버의 '키 만료(Key expiry)'를 끄세요."
    ;;
  owner-key)
    ra_add_key "$OWNER_USER" "${2:-}"
    ;;
  bot-key)
    ra_add_key "$BOT_USER" "${2:-}"
    ;;
  bot-off)
    if f="$(ra_keys_file "$BOT_USER" 2>/dev/null)" && [ -f "$f" ]; then : >"$f"; fi
    : >"$BOT_OFF_MARK"
    # Tailscale SSH는 열쇠 파일을 보지 않으므로 계정 자체를 막는다
    usermod -L -e 1 -s /usr/sbin/nologin "$BOT_USER" 2>/dev/null || true
    rm -f "$INSTALL_ROOT/etc/sudoers.d/50-dental-$BOT_USER"
    for g in sudo admin docker; do gpasswd -d "$BOT_USER" "$g" >/dev/null 2>&1 || true; done
    pkill -KILL -u "$BOT_USER" 2>/dev/null || true
    echo "봇을 끊었습니다(열쇠 지움·계정 잠금·관리자 권한 뺌·접속 끊음). 다시 허용:  sudo ops/remote-access.sh bot-on"
    ;;
  bot-on)
    rm -f "$BOT_OFF_MARK"
    usermod -e '' -s /bin/bash "$BOT_USER"
    inst_ensure_bot_user
    echo "봇 계정을 다시 열었습니다(관리자 권한 + docker). 열쇠 SSH 서버라면  sudo ops/remote-access.sh bot-key '<공개키>'"
    ;;
  *)
    echo "사용법: sudo ops/remote-access.sh status | login | owner-key '<공개키>' | bot-key '<공개키>' | bot-off | bot-on" >&2
    exit 2
    ;;
esac
