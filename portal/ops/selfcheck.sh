#!/usr/bin/env bash
# 서버 자가 점검 (ToDo 7.10). 설치 뒤와 매월 1회 원장이  sudo /opt/dental/ops/selfcheck.sh  로 실행해 '통과/확인 필요' 표를 본다.
# 하나라도 '확인 필요'면 끝 상태 1. '직접 확인' 줄은 프로그램이 알 수 없어 사람이 보는 항목(실패로 세지 않음).
#
#   sudo ops/selfcheck.sh              전체
#   sudo ops/selfcheck.sh --keys-only  열쇠 파일만(설치 전·시험)
#
# 점검: 열쇠 파일(폴더·비밀값·NAS 설정·백업 열쇠·메신저 중계 개인키·백업 제외 열쇠), 방화벽, 열린 포트, HTTPS(루트 인증서),
#       자동 시작·타이머, NAS 연결, 마지막 성공 백업(24시간), 월간 복원 시험(35일), DB 무결성(pg_amcheck), 정전 대비 DB 설정,
#       접속 기록 해시 사슬, 시간 동기화, 디스크 암호화(TPM), 보안 업데이트, SSH 비밀번호 로그인 꺼짐·Tailscale로만,
#       Tailscale 연결, 봇 계정(직접 확인), 출퇴근 사진 폴더 권한, 앱 Node 보안판, BIOS 정전 후 켜짐(직접 확인)
# 환경: DENTAL_ETC, BACKUP_CONFIG_LIST, COMPOSE_FILE, DB_NAME, 시험용 DB_TEST_HOST(lib/db.sh)·SELFCHECK_SKIP_AMCHECK
set -uo pipefail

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
BACKUP_CONFIG_LIST="${BACKUP_CONFIG_LIST:-$HERE/backup-config-files.conf}"

if [ "$(id -u)" -ne 0 ]; then
  echo "관리자 권한이 필요합니다:  sudo ops/selfcheck.sh" >&2
  exit 1
fi
keys_only=0
[ "${1:-}" = "--keys-only" ] && keys_only=1

failed=0
# 한 줄에 한 항목: [결과] 항목: 안내 (한글은 폭 맞춤이 깨지므로 칸을 맞추지 않는다)
row() {
  printf '[%s] %s: %s\n' "$1" "$2" "$3"
  [ "$1" = "확인 필요" ] && failed=1
  return 0
}
pass() { row "통과" "$1" "${2:-}"; }
need() { row "확인 필요" "$1" "$2"; }
look() { row "직접 확인" "$1" "$2"; }

check_secret_file() {
  local name="$1" file="$2" hint="$3" why
  if why="$(keys_check_mode "$file" 600)"; then pass "$name" "$file"; else need "$name" "$why — $hint"; fi
}
sql() { printf '%s\n' "$1" | db_psql "$DB_SUPERUSER" "$DB_NAME" 2>/dev/null; }

echo "서버 자가 점검  $(date '+%Y-%m-%d %H:%M')"
echo "------------------------------------------------------------------------"

# ── 열쇠 파일 ─────────────────────────────────────────────
if [ -d "$DENTAL_ETC" ] && { [ "$(stat -c '%a %U:%G' "$DENTAL_ETC")" = "710 root:dental-assert" ] || { [ "$(stat -c '%a %U:%G' "$DENTAL_ETC")" = "700 root:root" ] && ! getent group dental-assert >/dev/null 2>&1; }; }; then
  pass "열쇠 폴더" "$DENTAL_ETC ($(stat -c '%a %U:%G' "$DENTAL_ETC"), 다른 비밀 파일은 600)"
else
  need "열쇠 폴더" "$DENTAL_ETC 는 dental-assert 가 있으면 710 root:dental-assert(통과만, 목록 없음), 그룹이 없으면 700 root:root 여야 합니다."
fi
check_secret_file "비밀값" "$SECRETS_ENV" "install.sh를 다시 실행하세요"
check_secret_file "NAS 백업 설정" "$DENTAL_ETC/backup-nas.env" "sudo ops/install.sh --nas 로 NAS 주소·계정 입력"
check_secret_file "백업 열쇠(age)" "$BACKUP_AGE_KEY" "없으면 종이 열쇠로 되살리세요(restore.sh)"
if [ -f "$BACKUP_AGE_KEY" ] && [ -f "$BACKUP_AGE_PUB" ] && ! cmp -s <(age-keygen -y "$BACKUP_AGE_KEY" 2>/dev/null) "$BACKUP_AGE_PUB"; then
  need "백업 공개 열쇠" "backup-age.pub가 백업 열쇠와 맞지 않음 — install.sh를 다시 실행하세요"
fi
if why="$(keys_relay_check)"; then
  pass "메신저 중계 개인키" "$RELAY_KEY (600 root, X25519)"
else
  need "메신저 중계 개인키" "$why — 권한이면 sudo chmod 600 $RELAY_KEY, 없거나 손상이면 sudo ops/relay-key.sh restore(오프라인 보관 장소의 종이 복구 코드)"
fi
if why="$(keys_notice_clients_check)"; then
  pass "시스템 알림 앱 열쇠" "$(for a in "${NOTICE_APPS[@]}"; do printf 'app-%s.env ' "$a"; done)+ messenger-notice-clients.env (600 root, 서로 맞음)"
else
  need "시스템 알림 앱 열쇠" "$why — sudo ops/install.sh --keys-only 로 다시 맞추세요(이미 있는 토큰은 그대로)"
fi
if why="$(keys_introspect_client_check)"; then
  pass "포털 세션 확인 열쇠" "messenger-portal-client.env + portal-introspect-clients.env (600 root, 해시 맞음)"
else
  need "포털 세션 확인 열쇠" "$why — sudo ops/install.sh --keys-only 로 다시 맞추세요(이미 있는 토큰은 그대로)"
fi
if keys_backup_config_files "$BACKUP_CONFIG_LIST" >/dev/null 2>&1; then
  pass "백업 제외 열쇠" "백업 열쇠·메신저 중계 개인키·세션 확인 열쇠는 NAS 백업에 없음"
else
  need "백업 제외 열쇠" "$BACKUP_CONFIG_LIST 에 넣으면 안 되는 열쇠가 적혀 있음 — 그 줄을 지우세요"
fi

if [ "$keys_only" -eq 1 ]; then
  echo "------------------------------------------------------------------------"
  [ "$failed" -eq 0 ] && echo "결과: 확인 필요 항목이 없습니다(열쇠만 점검)." || echo "결과: [확인 필요] 줄의 안내를 따라 고친 뒤 다시 실행해 주세요."
  exit "$failed"
fi
inst_answers_load >/dev/null 2>&1 || true
if why="$(inst_runtime_copies_check)"; then
  pass "컨테이너용 열쇠 사본" "runtime/ 포털(uid $APP_UID) portal-introspect-clients.env, 메신저(uid $MESSENGER_UID) messenger-portal-client.env·messenger-notice-clients.env (600, 원본과 같음)"
else
  need "컨테이너용 열쇠 사본" "$why — sudo ops/install.sh --runtime-only 로 다시 만드세요(dental.service가 켤 때마다 자동)"
fi

# ── 방화벽·포트(7.3) ─────────────────────────────────────────
if fw="$(nft list table inet dental 2>/dev/null)" && grep -q 'hook input priority filter; policy drop' <<<"$fw" &&
  grep -q 'hook output priority filter; policy drop' <<<"$fw" && grep -q 'hook forward priority filter; policy drop' <<<"$fw"; then
  pass "방화벽" "들어오기·나가기·컨테이너 모두 기본 차단 + 허용 목록"
else
  need "방화벽" "방화벽 규칙이 없거나 기본 차단이 아님 — sudo systemctl restart dental-firewall (안 되면 sudo ops/install.sh --only 6)"
fi
if inst_ufw_active; then
  need "ufw" "ufw도 켜져 있음(방화벽 둘이 겹침 — 결정 D7은 'inet dental' 표 하나만) — sudo ops/install.sh --only 6"
fi
if inst_net_guard_armed; then
  need "원격 설치 안전장치" "되돌리기 예약이 남아 있음 — 원격 접속이 되면 sudo ops/install.sh --confirm-network (안 하면 방화벽이 설치 전으로 되돌아감)"
fi
open="$(ss -H -ltn 2>/dev/null | awk '{ print $4 }' | grep -vE '^(127\.|\[::1\]|::1|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|\[fd7a:115c:a1e0:)' | sed 's/.*://' | sort -un | paste -sd' ' -)"
extra="$(tr ' ' '\n' <<<"$open" | grep -vxE '22|80|443|' | paste -sd' ' -)"
if [ -z "$extra" ]; then pass "열린 포트" "${open:-없음} (22는 방화벽이 Tailscale·원내 원장 PC만 허용, Tailscale 안쪽 주소는 제외하고 셈)"; else need "열린 포트" "예상 밖 포트가 열려 있음: $extra — 무엇인지 확인해 주세요"; fi

# ── HTTPS(7.4) ────────────────────────────────────────────
CA="$DENTAL_VAR/caddy/pki/authorities/local/root.crt"
if [ ! -f "$CA" ]; then
  need "HTTPS" "내부 인증서가 아직 없음 — sudo systemctl restart dental"
elif ! openssl x509 -in "$CA" -noout -checkend $((30 * 86400)) >/dev/null 2>&1; then
  need "HTTPS" "루트 인증서가 30일 안에 끝남 — 개발 담당자에게 알려 주세요"
elif [ -n "${SERVER_IP:-}" ] && curl --noproxy "*" -fsS --max-time 5 --cacert "$CA" "https://$SERVER_IP/health" >/dev/null 2>&1; then
  pass "HTTPS" "https://$SERVER_IP 응답, 루트 인증서 만료 $(openssl x509 -in "$CA" -noout -enddate | cut -d= -f2)"
else
  need "HTTPS" "https://${SERVER_IP:-서버주소} 가 응답하지 않음 — sudo systemctl restart dental"
fi

# ── 원내 메신저(켜진 판에서만 — .env MESSENGER=on) ─────────────────────
if grep -qx 'MESSENGER=on' "$DENTAL_OPT/.env" 2>/dev/null; then
  m_bad=()
  m_health="$(docker inspect -f '{{.State.Health.Status}}' dental-messenger-1 2>/dev/null || true)"
  [ "$m_health" = healthy ] || m_bad+=("컨테이너 ${m_health:-없음}(healthy여야 함)")
  curl --noproxy "*" -fsS --max-time 5 --cacert "$CA" "https://${SERVER_IP:-127.0.0.1}/messenger/api/health" 2>/dev/null | grep -q '"status":"ok"' ||
    m_bad+=("/messenger/api/health 응답 없음")
  m_code="$(curl --noproxy "*" -s -o /dev/null -w '%{http_code}' --max-time 5 --cacert "$CA" "https://${SERVER_IP:-127.0.0.1}/messenger/api/internal/x" 2>/dev/null || true)"
  [ "$m_code" = 404 ] || m_bad+=("/messenger/api/internal 이 바깥에서 ${m_code:-응답 없음}(404여야 함)")
  why="$(inst_messenger_env_check)" || m_bad+=("$why")
  if [ "${#m_bad[@]}" -eq 0 ]; then
    pass "원내 메신저" "dental-messenger-app:$(sed -n 's/^MESSENGER_VERSION=//p' "$DENTAL_OPT/.env") healthy, /messenger/api/health 정상, 내부 경로 404, messenger.env 600 root"
  else
    need "원내 메신저" "$(IFS=';'; printf '%s' "${m_bad[*]}") — docker compose -f $DENTAL_OPT/compose.yml logs messenger (설정 파일은 sudo ops/install.sh --runtime-only 로 맞춤)"
  fi
fi

# ── 자동 시작·타이머(7.5·8.0 ①) ─────────────────────────────────
not_on=()
for u in dental.service dental-firewall.service dental-boot-check.service dental-backup.timer dental-restore-test.timer dental-ops-agent.timer dental-ops-agent.path dental-command-runner.path dental-queue-purge.timer dental-lan-presence.timer dental-holiday-fetch.timer; do
  [ "$(systemctl is-enabled "$u" 2>/dev/null)" = enabled ] || not_on+=("$u")
done
if [ "${#not_on[@]}" -eq 0 ]; then pass "자동 시작·타이머" "본체·방화벽·기동 점검·백업·복원 시험·감시(30분)·명령(요청 때)·대기 순번 지우기 모두 켜짐"; else need "자동 시작·타이머" "꺼져 있음: ${not_on[*]} — sudo systemctl enable --now ${not_on[*]}"; fi
if [ "$(systemctl is-enabled dental-command-runner.timer 2>/dev/null || true)" = enabled ]; then
  need "명령 대기열" "1분 타이머가 아직 켜져 있습니다 — sudo /opt/dental/ops/install.sh --sync-units"
fi
# 대기 순번은 하루를 넘기지 않는다(2026-10-24 메신저 합의): 23:59 지우기 타이머가 지금 돌고 있어야 함
if [ "$(systemctl is-active dental-queue-purge.timer 2>/dev/null)" = active ]; then pass "대기 순번 지우기" "매일 23:59 타이머 작동 중"; else need "대기 순번 지우기" "타이머가 멈춤 — sudo systemctl enable --now dental-queue-purge.timer"; fi

# ── NAS·백업·복원 시험(8.0) ────────────────────────────────────
if [ -r "$NAS_ENV" ] && (nas_load && nas_reachable) 2>/dev/null; then pass "NAS 연결" "응답함"; else need "NAS 연결" "NAS에 닿지 않음 — NAS 전원·랜선 확인, 주소가 바뀌었으면 sudo ops/install.sh --nas"; fi
st="$(sql "SELECT coalesce(to_char(last_success AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD HH24:MI'), '없음') || '|' || coalesce(last_ok::text, '') || '|' || stale FROM ops.backup_status()")"
case "$st" in
  *"|true|false") pass "마지막 성공 백업" "${st%%|*}(24시간 이내)" ;;
  "") need "마지막 성공 백업" "DB에 접속하지 못함 — sudo systemctl status dental" ;;
  *) need "마지막 성공 백업" "${st%%|*} — 마지막 백업이 실패했거나 24시간 넘게 성공하지 않음. sudo /opt/dental/ops/backup.sh 를 실행해 원인을 보세요" ;;
esac
rt="$(sql "SELECT coalesce(to_char(max(at) AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD'), '없음') || '|' || coalesce(max(at) > now() - interval '35 days', false) FROM ops.restore_test WHERE ok")"
rt_last="${rt%%|*}"
if [ "${rt#*|}" = true ]; then pass "월간 복원 시험" "마지막 성공 $rt_last"; else need "월간 복원 시험" "35일 넘게 성공 기록 없음(마지막 ${rt_last:-확인 못 함}) — sudo /opt/dental/ops/restore-test.sh"; fi

# ── DB(7.7) ──────────────────────────────────────────────
if [ "${SELFCHECK_SKIP_AMCHECK:-0}" = 1 ]; then
  look "DB 무결성(pg_amcheck)" "이번에는 건너뜀"
elif db_run "$DB_SUPERUSER" "$DB_NAME" pg_amcheck --install-missing --heapallindexed >/dev/null 2>&1; then
  pass "DB 무결성(pg_amcheck)" "표·색인 이상 없음"
else
  need "DB 무결성(pg_amcheck)" "이상 발견 — 장애 복구 절차서(마지막 NAS 백업으로 복원)를 보세요"
fi
dbset="$(sql "SELECT current_setting('fsync') || current_setting('full_page_writes') || current_setting('synchronous_commit')")"
if [ "$dbset" = "ononon" ]; then pass "정전 대비 DB 설정" "fsync·full_page_writes·synchronous_commit 켜짐"; else need "정전 대비 DB 설정" "꺼진 설정이 있음(${dbset:-접속 실패}) — 끄면 정전 때 DB가 깨질 수 있습니다"; fi
chain="$(sql "SELECT ok FROM ops.verify_access_log_chain()")"
if [ "$chain" = t ]; then pass "접속 기록 해시 사슬" "끊김·수정 없음"; else need "접속 기록 해시 사슬" "사슬이 끊겼거나 확인하지 못함 — 개발 담당자에게 알려 주세요"; fi

# ── 시간·디스크 암호화·보안 업데이트·BIOS ────────────────────────────
if [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ]; then pass "시간 동기화" "맞춰짐(출퇴근 시각의 기준)"; else need "시간 동기화" "서버 시간이 맞춰지지 않음 — sudo systemctl restart chrony"; fi
tz="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
if [ "$tz" = Asia/Seoul ]; then pass "시간대" "Asia/Seoul"; else need "시간대" "${tz:-확인 못 함} — sudo timedatectl set-timezone Asia/Seoul"; fi
luks="$(inst_luks_device)"
if [ -z "$luks" ]; then
  need "디스크 암호화" "암호화되어 있지 않음 — 서버 도난 때 자료 노출. 설치 설명서 4단계(디스크 암호화)로 다시 설치를 권합니다"
elif clevis luks list -d "$luks" 2>/dev/null | grep -q tpm2; then
  pass "디스크 암호화" "암호화 + TPM 자동 해제(키보드 없이 재부팅)"
else
  look "디스크 암호화" "암호화됨, TPM 자동 해제 없음 — 정전 뒤 모니터·키보드로 디스크 암호를 입력(장애 복구 절차서). 설정: 서버 앞에서 sudo /opt/dental/ops/install.sh --onsite"
fi
if [ "$(systemctl is-enabled unattended-upgrades 2>/dev/null)" = enabled ]; then pass "보안 업데이트" "자동(보안 패치만, 필요하면 04:30 재부팅)"; else need "보안 업데이트" "자동 보안 업데이트가 꺼져 있음 — sudo ops/install.sh --only 6"; fi
# ── 원격 접속·관리자 계정·사진 폴더 ─────────────────────────────
ssh_mode="$(inst_ssh_mode)"
if [ "$ssh_mode" = tailscale ] && ! dpkg -s openssh-server >/dev/null 2>&1; then
  pass "SSH 비밀번호 로그인" "openssh 서버 없음 — 비밀번호로 들어올 SSH가 없음(Tailscale SSH만)"
else
  sshd_cfg="$(sshd -T 2>/dev/null)"
  if grep -qx 'passwordauthentication no' <<<"$sshd_cfg" && grep -qx 'kbdinteractiveauthentication no' <<<"$sshd_cfg" && grep -qx 'permitrootlogin no' <<<"$sshd_cfg"; then
    pass "SSH 비밀번호 로그인" "꺼짐(열쇠로만, root 로그인 금지)"
  else
    need "SSH 비밀번호 로그인" "켜져 있거나 확인 못 함 — sudo ops/install.sh --only 6"
  fi
fi
if [ "$ssh_mode" = tailscale ]; then
  if inst_tailscale_ssh_on; then
    pass "SSH 들어오는 길" "Tailscale SSH로만(누가 들어올지는 Tailscale 접근 규칙 ACL, 공유기 포트 포워딩 없음)"
  else
    need "SSH 들어오는 길" "Tailscale SSH가 꺼져 있음 — 원격 관리를 하려면 sudo tailscale set --ssh"
  fi
elif nft list table inet dental 2>/dev/null | grep -q 'iifname "tailscale0" tcp dport 22 accept'; then
  pass "SSH 들어오는 길" "Tailscale로만${ADMIN_SSH_IP:+ + 원내 $ADMIN_SSH_IP}(방화벽 nftables, 공유기 포트 포워딩 없음)"
else
  need "SSH 들어오는 길" "방화벽에 Tailscale SSH 규칙이 없음 — sudo ops/install.sh --only 6"
fi
if inst_tailscale_running; then
  pass "Tailscale(원격 접속)" "연결됨 $(tailscale ip -4 2>/dev/null | head -n 1)"
else
  need "Tailscale(원격 접속)" "연결 안 됨 — sudo /opt/dental/ops/remote-access.sh login"
fi
if [ -e "$BOT_OFF_MARK" ]; then
  pass "봇 계정($BOT_USER)" "끊어 둠(sudo /opt/dental/ops/remote-access.sh bot-on 으로 다시)"
elif getent passwd "$BOT_USER" >/dev/null; then
  look "봇 계정($BOT_USER)" "관리자 권한 있음. 끊기: Tailscale 관리 화면에서 봇 기기 삭제 또는 sudo /opt/dental/ops/remote-access.sh bot-off"
fi
photo_dir="$DENTAL_VAR/data"
photo_st="$(stat -c '%a %u' "$photo_dir" 2>/dev/null)"
photo_members="$(getent group "$APP_USER" | cut -d: -f4)"
if [ "$photo_st" = "700 $APP_UID" ] && [ -z "$photo_members" ]; then
  pass "출퇴근 사진 폴더" "앱 전용 계정($APP_USER)만 열 수 있음(원장·봇 계정 그룹에 없음)"
else
  need "출퇴근 사진 폴더" "권한 ${photo_st:-확인 못 함}${photo_members:+, 그룹에 $photo_members} — sudo ops/install.sh --only 5"
fi
# Node 보안판(2026-10-21 보안 릴리스: Brotli RCE·TLS 호스트 이름 우회 등 — 26.x는 26.12.1부터 고쳐짐)
NODE_MIN="${NODE_MIN:-26.12.1}"
nv="$(docker compose -f "$COMPOSE_FILE" exec -T app node -p 'process.versions.node' 2>/dev/null | tr -d '\r')"
if [ -z "$nv" ]; then
  need "앱 Node 판" "앱에 접속하지 못해 확인 못 함 — sudo systemctl status dental"
elif [ "$(printf '%s\n%s\n' "$NODE_MIN" "$nv" | sort -V | head -n 1)" = "$NODE_MIN" ]; then
  pass "앱 Node 판" "$nv (보안판 $NODE_MIN 이상)"
else
  need "앱 Node 판" "$nv — 보안판 $NODE_MIN 보다 낮음. 새 설치 꾸러미로 업데이트(sudo /opt/dental/ops/update.sh)"
fi
if [ -e "$TRIAL_MARK" ]; then
  look "시범 운영" "가짜 자료만 넣으세요. NAS 백업·복원 시험 통과 뒤 sudo /opt/dental/ops/install.sh --end-trial"
fi
look "정전 뒤 자동 켜짐(BIOS)" "BIOS Advanced → Power → After Power Failure = Power On 인지 설치 설명서대로 한 번 확인"

echo "------------------------------------------------------------------------"
if [ "$failed" -eq 0 ]; then
  echo "결과: 확인 필요 항목이 없습니다. 이 화면을 인쇄하거나 사진으로 남겨 정기 점검표에 붙여 주세요."
else
  echo "결과: [확인 필요] 줄의 안내를 따라 고친 뒤 다시 실행해 주세요."
fi
exit "$failed"
