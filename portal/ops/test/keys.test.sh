#!/usr/bin/env bash
# ops 열쇠 단계 시험 (ToDo 7.2·7.10·8.6, 2026-10-21 메신저 중계 개인키 결정).
# root로 실행(파일 소유자 점검 때문). 진짜 /etc/dental은 건드리지 않고 임시 폴더를 쓴다.
#   sudo ops/test/keys.test.sh
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# /var/lib/dental(자동 출석 토큰 폴더)도 임시 폴더로 — 같은 기계에서 동시에 도는 다른 시험·운영 구성 시험과 겹치지 않게
export DENTAL_ETC="$WORK/etc" PAPER_DIR="$WORK/paper" DENTAL_VAR="$WORK/var"
# shellcheck source-path=SCRIPTDIR source=../lib/keys.sh
. "$OPS/lib/keys.sh"

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }
mode() { stat -c '%a %U:%G' "$1"; }

[ "$(id -u)" -eq 0 ] || fail "root로 실행해야 합니다(sudo)"

echo "ops 열쇠 단계 시험"

# 1. 완성 전에는 전체 설치를 거부
if "$OPS/install.sh" >/dev/null 2>&1; then fail "옵션 없는 install.sh가 실행됨"; fi
ok "완성 전 install.sh 전체 실행은 거부(--keys-only만)"

# 2. 열쇠 단계 + 종이 열쇠: '확인' 입력 전까지 계속 묻고, 확인 뒤 종이 파일을 지운다
out="$(printf '아니요\n확인\n' | "$OPS/install.sh" --keys-only 2>&1)" || fail "install.sh --keys-only 실패: $out"
[ "$(mode "$DENTAL_ETC")" = "710 root:dental-assert" ] || fail "열쇠 폴더 권한 $(mode "$DENTAL_ETC")"
for f in secrets.env backup-age.key messenger-relay.key; do
  [ "$(mode "$DENTAL_ETC/$f")" = "600 root:root" ] || fail "$f 권한 $(mode "$DENTAL_ETC/$f")"
done
for f in backup-age.pub messenger-relay.pub; do
  [ "$(mode "$DENTAL_ETC/$f")" = "644 root:root" ] || fail "$f 권한 $(mode "$DENTAL_ETC/$f")"
done
ok "열쇠 파일은 /etc/dental 아래(폴더 710 dental-assert 통과만, 개인키 600, 공개키 644)"
# 2b. 시스템 알림 앱 열쇠(2026-10-24): 보내는 쪽 app-inventory.env, 받는 쪽 messenger-notice-clients.env, 둘 다 root 600
for f in app-inventory.env messenger-notice-clients.env; do
  [ "$(mode "$DENTAL_ETC/$f")" = "600 root:root" ] || fail "$f 권한 $(mode "$DENTAL_ETC/$f")"
done
[ "$(sed 's/=.*//' "$DENTAL_ETC/app-inventory.env" | sort | tr '\n' ' ')" = "MESSENGER_APP_HMAC_KEY MESSENGER_APP_TOKEN " ] || fail "app-inventory.env 칸: $(sed 's/=.*//' "$DENTAL_ETC/app-inventory.env")"
[ "$(sed 's/=.*//' "$DENTAL_ETC/messenger-notice-clients.env" | sort | tr '\n' ' ')" = "NOTICE_CLIENT_INVENTORY_HMAC_KEY NOTICE_CLIENT_INVENTORY_TOKEN_SHA256 " ] || fail "messenger-notice-clients.env 칸"
tok="$(sed -n 's/^MESSENGER_APP_TOKEN=//p' "$DENTAL_ETC/app-inventory.env")"
[ "$(sed -n 's/^NOTICE_CLIENT_INVENTORY_TOKEN_SHA256=//p' "$DENTAL_ETC/messenger-notice-clients.env")" = "$(printf '%s' "$tok" | sha256sum | cut -d' ' -f1)" ] || fail "토큰 해시가 맞지 않음"
grep -qF "$tok" "$DENTAL_ETC/messenger-notice-clients.env" && fail "받는 쪽 파일에 원본 토큰"
[ "$(sed -n 's/^NOTICE_CLIENT_INVENTORY_HMAC_KEY=//p' "$DENTAL_ETC/messenger-notice-clients.env")" = "$(sed -n 's/^MESSENGER_APP_HMAC_KEY=//p' "$DENTAL_ETC/app-inventory.env")" ] || fail "HMAC 열쇠가 다름"
keys_ensure_notice_clients >/dev/null
[ "$(sed -n 's/^MESSENGER_APP_TOKEN=//p' "$DENTAL_ETC/app-inventory.env")" = "$tok" ] || fail "다시 실행했더니 토큰이 바뀜"
chmod 644 "$DENTAL_ETC/messenger-notice-clients.env"
if sc="$("$OPS/selfcheck.sh" --keys-only 2>&1)"; then fail "알림 열쇠 644인데 selfcheck 통과"; fi
printf '%s' "$sc" | grep -q '^\[확인 필요\] 시스템 알림 앱 열쇠:' || fail "알림 열쇠 권한 안내 없음: $sc"
keys_ensure_notice_clients >/dev/null
[ "$(mode "$DENTAL_ETC/messenger-notice-clients.env")" = "600 root:root" ] || fail "다시 실행해도 권한 안 고쳐짐"
ok "시스템 알림 앱 열쇠: app-inventory.env(MESSENGER_APP_TOKEN·HMAC_KEY)·messenger-notice-clients.env(토큰 SHA-256·HMAC 열쇠) root 600, 다시 실행해도 토큰 유지, 권한 틀리면 selfcheck 확인 필요"
# 2c. 포털 세션 확인 열쇠(2026-10-24 원장 결정 A, ADR 006 §7): 메신저 쪽 원본 토큰, 포털 쪽 해시만, 둘 다 root 600
for f in messenger-portal-client.env portal-introspect-clients.env; do
  [ "$(mode "$DENTAL_ETC/$f")" = "600 root:root" ] || fail "$f 권한 $(mode "$DENTAL_ETC/$f")"
done
[ "$(sed 's/=.*//' "$DENTAL_ETC/messenger-portal-client.env" | tr '\n' ' ')" = "PORTAL_INTROSPECT_TOKEN " ] || fail "messenger-portal-client.env 칸"
[ "$(sed 's/=.*//' "$DENTAL_ETC/portal-introspect-clients.env" | tr '\n' ' ')" = "INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256 " ] || fail "portal-introspect-clients.env 칸"
ptok="$(sed -n 's/^PORTAL_INTROSPECT_TOKEN=//p' "$DENTAL_ETC/messenger-portal-client.env")"
printf '%s' "$ptok" | grep -Eq '^[0-9a-f]{64}$' || fail "세션 확인 토큰 형식"
[ "$(sed -n 's/^INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256=//p' "$DENTAL_ETC/portal-introspect-clients.env")" = "$(printf '%s' "$ptok" | sha256sum | cut -d' ' -f1)" ] || fail "세션 확인 토큰 해시가 맞지 않음"
grep -qF "$ptok" "$DENTAL_ETC/portal-introspect-clients.env" && fail "포털 쪽 파일에 원본 토큰"
grep -q 'PORTAL_INTROSPECT\|INTROSPECT_CLIENT' "$DENTAL_ETC/messenger-notice-clients.env" && fail "알림 열쇠 파일에 세션 확인 열쇠가 섞임"
keys_ensure_introspect_client >/dev/null
[ "$(sed -n 's/^PORTAL_INTROSPECT_TOKEN=//p' "$DENTAL_ETC/messenger-portal-client.env")" = "$ptok" ] || fail "다시 실행했더니 세션 확인 토큰이 바뀜"
sc="$("$OPS/selfcheck.sh" --keys-only 2>&1)" || true
printf '%s' "$sc" | grep -q '^\[통과\] 포털 세션 확인 열쇠' || fail "세션 확인 열쇠 통과 줄 없음: $sc"
chmod 644 "$DENTAL_ETC/messenger-portal-client.env"
if sc="$("$OPS/selfcheck.sh" --keys-only 2>&1)"; then fail "세션 확인 열쇠 644인데 selfcheck 통과"; fi
printf '%s' "$sc" | grep -q '^\[확인 필요\] 포털 세션 확인 열쇠:' || fail "세션 확인 열쇠 권한 안내 없음: $sc"
keys_ensure_introspect_client >/dev/null
[ "$(mode "$DENTAL_ETC/messenger-portal-client.env")" = "600 root:root" ] || fail "다시 실행해도 세션 확인 열쇠 권한 안 고쳐짐"
printf 'INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256=%064d\n' 0 | keys_write_secret "$DENTAL_ETC/portal-introspect-clients.env"
if sc="$("$OPS/selfcheck.sh" --keys-only 2>&1)"; then fail "해시가 다른데 selfcheck 통과"; fi
printf '%s' "$sc" | grep -q '^\[확인 필요\] 포털 세션 확인 열쇠:.*맞지 않음' || fail "해시 불일치 안내 없음: $sc"
keys_ensure_introspect_client >/dev/null
keys_introspect_client_check >/dev/null || fail "다시 실행해도 해시 안 맞춰짐"
[ "$(sed -n 's/^PORTAL_INTROSPECT_TOKEN=//p' "$DENTAL_ETC/messenger-portal-client.env")" = "$ptok" ] || fail "해시를 다시 맞추다 토큰이 바뀜"
ok "포털 세션 확인 열쇠: messenger-portal-client.env(PORTAL_INTROSPECT_TOKEN)·portal-introspect-clients.env(SHA-256만) root 600, 다시 실행해도 토큰 유지, 권한·해시 틀리면 selfcheck 확인 필요"
grep -q 'X25519 Private-Key' <(openssl pkey -in "$DENTAL_ETC/messenger-relay.key" -noout -text) || fail "X25519 아님"
ok "메신저 중계 개인키는 X25519"
age_line="$(keys_backup_age_secret_line)"
code="$(keys_relay_recovery_code)"
printf '%s' "$out" | grep -qF "$age_line" || fail "종이 열쇠에 백업 열쇠가 없음"
printf '%s' "$out" | grep -qF "$(printf '%s' "$code" | cut -d- -f1-7)" || fail "종이 열쇠에 메신저 복구 코드 앞부분이 없음"
printf '%s' "$out" | grep -qF "$(printf '%s' "$code" | cut -d- -f8-14)" || fail "종이 열쇠에 메신저 복구 코드 뒷부분이 없음"
printf '%s' "$out" | grep -q '같은 오프라인 보관 장소' || fail "같은 오프라인 보관 안내 없음"
[ "$(printf '%s' "$out" | grep -o "'확인'을 입력하세요" | wc -l)" -eq 2 ] || fail "'확인' 전까지 다시 묻지 않음"
[ -z "$(ls -A "$PAPER_DIR")" ] || fail "종이 열쇠 파일이 서버에 남음"
ok "종이 열쇠 한 장에 백업 열쇠 + 메신저 복구 코드, '확인' 뒤 파일 삭제"

# 3. 다시 실행해도 열쇠가 바뀌지 않음(멱등)
before="$(sha256sum "$DENTAL_ETC"/* | sort)"
printf '확인\n' | "$OPS/install.sh" --keys-only >/dev/null 2>&1 || fail "두 번째 실행 실패"
[ "$before" = "$(sha256sum "$DENTAL_ETC"/* | sort)" ] || fail "두 번째 실행에서 열쇠가 바뀜"
ok "두 번 실행해도 열쇠 그대로"

# 4. 확인 입력 없이 끊기면 종이 파일을 지우고 멈춤
if "$OPS/install.sh" --keys-only </dev/null >/dev/null 2>&1; then fail "입력 없이 끝까지 진행됨"; fi
[ -z "$(ls -A "$PAPER_DIR")" ] || fail "입력이 끊겼는데 종이 열쇠 파일이 남음"
ok "오프라인 보관 확인 없이 끊기면 종이 파일 지우고 중단"

# 5. 복구 코드 형식: 56자(4자 × 14), A–Z·2–7
[[ "$code" =~ ^([A-Z2-7]{4}-){13}[A-Z2-7]{4}$ ]] || fail "복구 코드 형식: $code"
ok "복구 코드 56자(4자씩 14묶음)"

# 6. 종이 코드로 되살리기: 지운 뒤 소문자·띄어쓰기·0/1/8 오타로 입력해도 같은 열쇠
orig_der="$(openssl pkey -in "$RELAY_KEY" -outform DER | sha256sum)"
orig_pub="$(cat "$RELAY_PUB")"
rm -f "$RELAY_KEY" "$RELAY_PUB"
typed="$(printf '%s' "$code" | tr '[:upper:]' '[:lower:]' | tr '-' ' ' | sed 's/o/0/g; s/i/1/g; s/b/8/g')"
printf '%s\n' "$typed" | "$OPS/relay-key.sh" restore >/dev/null || fail "복구 코드로 되살리기 실패"
[ "$orig_der" = "$(openssl pkey -in "$RELAY_KEY" -outform DER | sha256sum)" ] || fail "되살린 열쇠가 원래와 다름"
[ "$orig_pub" = "$(cat "$RELAY_PUB")" ] || fail "되살린 공개키가 원래와 다름"
[ "$(mode "$RELAY_KEY")" = "600 root:root" ] || fail "되살린 열쇠 권한 $(mode "$RELAY_KEY")"
ok "종이 복구 코드(소문자·띄어쓰기·0/1/8 오타 허용)로 같은 개인키·공개키, 권한 600"

# 7. 한 글자 틀리면 거부, 기존 열쇠는 그대로
wrong="$(printf '%s' "$code" | sed 's/^./Z/')"
[ "$wrong" != "$code" ] || wrong="$(printf '%s' "$code" | sed 's/^./Y/')"
if printf '%s\n' "$wrong" | "$OPS/relay-key.sh" restore --force >/dev/null 2>&1; then fail "틀린 코드가 통과"; fi
[ "$orig_der" = "$(openssl pkey -in "$RELAY_KEY" -outform DER | sha256sum)" ] || fail "틀린 코드로 열쇠가 바뀜"
ok "한 글자 틀린 코드는 거부(확인용 4자), 열쇠 그대로"

# 8. 다른 열쇠가 있으면 --force 없이 덮어쓰지 않음
other="$WORK/other" && mkdir -p "$other"
other_code="$(DENTAL_ETC="$other" bash -c ". '$OPS/lib/keys.sh'; keys_ensure_dir; keys_ensure_relay >/dev/null; keys_relay_recovery_code")"
if printf '%s\n' "$other_code" | "$OPS/relay-key.sh" restore >/dev/null 2>&1; then fail "--force 없이 다른 열쇠로 덮어씀"; fi
ok "--force 없이 다른 열쇠로 덮어쓰지 않음"

# 9. selfcheck: 정상이면 열쇠 줄 통과(NAS 설정 파일은 이 시험에서 만들어 둠)
printf 'NAS_TYPE=smb\n' | keys_write_secret "$DENTAL_ETC/backup-nas.env"
sc="$("$OPS/selfcheck.sh" --keys-only 2>&1)" || fail "정상 상태에서 selfcheck 실패: $sc"
printf '%s' "$sc" | grep -q '^\[통과\] 메신저 중계 개인키:' || fail "selfcheck에 메신저 중계 개인키 통과 줄 없음"
printf '%s' "$sc" | grep -q '^\[통과\] 백업 제외 열쇠:' || fail "selfcheck에 백업 제외 열쇠 통과 줄 없음"
ok "selfcheck 정상: 메신저 중계 개인키·백업 제외 통과"

# 10. selfcheck: 권한 644 → 확인 필요, 끝 상태 1
chmod 644 "$RELAY_KEY"
if sc="$("$OPS/selfcheck.sh" --keys-only 2>&1)"; then fail "권한 644인데 selfcheck 통과"; fi
printf '%s' "$sc" | grep -q '^\[확인 필요\] 메신저 중계 개인키: 권한 644' || fail "권한 문제 안내 없음: $sc"
chmod 600 "$RELAY_KEY"
ok "selfcheck: 개인키 권한 644 → 확인 필요"

# 11. selfcheck: 소유자가 root가 아니면 확인 필요
chown nobody "$RELAY_KEY"
if "$OPS/selfcheck.sh" --keys-only >/dev/null 2>&1; then fail "소유자 nobody인데 통과"; fi
chown root "$RELAY_KEY"
ok "selfcheck: 소유자 root 아님 → 확인 필요"

# 12. selfcheck: 개인키가 없으면 확인 필요(종이 복구 코드 안내)
mv "$RELAY_KEY" "$WORK/keep"
if sc="$("$OPS/selfcheck.sh" --keys-only 2>&1)"; then fail "개인키 없는데 통과"; fi
printf '%s' "$sc" | grep -q 'relay-key.sh restore' || fail "되살리기 안내 없음"
mv "$WORK/keep" "$RELAY_KEY"
ok "selfcheck: 개인키 없음 → 확인 필요 + 종이 복구 코드 안내"

# 13. selfcheck: 공개키가 개인키와 다르면 확인 필요
cp "$other/messenger-relay.pub" "$RELAY_PUB"
if "$OPS/selfcheck.sh" --keys-only >/dev/null 2>&1; then fail "공개키 불일치인데 통과"; fi
keys_relay_write_pub
ok "selfcheck: 공개키 불일치 → 확인 필요"

# 14. 백업 설정 목록: 기본 목록에 개인키·백업 열쇠 없음, 누가 적어 넣으면 목록 자체를 거부
list="$(keys_backup_config_files "$OPS/backup-config-files.conf")" || fail "기본 백업 목록 거부됨"
if printf '%s' "$list" | grep -qE 'messenger-relay\.key|backup-age\.key'; then fail "기본 백업 목록에 개인키"; fi
printf '%s' "$list" | grep -qF "$DENTAL_ETC/secrets.env" || fail "@DENTAL_ETC@ 치환 안 됨"
bad="$WORK/bad.conf"
{ cat "$OPS/backup-config-files.conf"; echo "/etc/dental/messenger-relay.key"; } >"$bad"
if keys_backup_config_files "$bad" >/dev/null 2>&1; then fail "개인키를 적은 백업 목록이 통과"; fi
if BACKUP_CONFIG_LIST="$bad" "$OPS/selfcheck.sh" --keys-only >/dev/null 2>&1; then fail "selfcheck가 백업 목록의 개인키를 못 찾음"; fi
if printf '%s' "$list" | grep -qE 'messenger-portal-client\.env|portal-introspect-clients\.env'; then fail "기본 백업 목록에 세션 확인 열쇠"; fi
for f in /etc/dental/messenger-portal-client.env @DENTAL_ETC@/portal-introspect-clients.env; do
  { cat "$OPS/backup-config-files.conf"; echo "$f"; } >"$bad"
  if keys_backup_config_files "$bad" >/dev/null 2>&1; then fail "세션 확인 열쇠($f)를 적은 백업 목록이 통과"; fi
done
ok "메신저 중계 개인키·백업 열쇠·세션 확인 열쇠 두 파일은 NAS 백업 목록에 들어갈 수 없음(적으면 백업·selfcheck 실패)"

# 15. 컨테이너용 열쇠 사본(ToDo 7.11·7.11b): 포털 uid 1500, 메신저 uid 1000(node:26 USER node), 600, 원본과 같음
(
  # shellcheck source-path=SCRIPTDIR source=../lib/common.sh
  . "$OPS/lib/common.sh"
  # shellcheck source-path=SCRIPTDIR source=../lib/install.sh
  . "$OPS/lib/install.sh"
  inst_render_runtime
  [ "$(stat -c '%a %u' "$RUNTIME_DIR/portal-introspect-clients.env")" = "600 1500" ] || fail "포털 사본 권한"
  for f in messenger-portal-client.env messenger-notice-clients.env; do
    [ "$(stat -c '%a %u' "$RUNTIME_DIR/$f")" = "600 1000" ] || fail "메신저 사본 $f 권한 $(stat -c '%a %u' "$RUNTIME_DIR/$f")"
    cmp -s "$DENTAL_ETC/$f" "$RUNTIME_DIR/$f" || fail "메신저 사본 $f 내용"
  done
  inst_runtime_copies_check >/dev/null || fail "사본 점검이 실패: $(inst_runtime_copies_check)"
  chmod 640 "$RUNTIME_DIR/messenger-notice-clients.env"
  if why="$(inst_runtime_copies_check)"; then fail "640인데 점검 통과"; fi
  grep -qF '600 1000' <<<"$why" || fail "이유: $why"
  inst_render_runtime
  chown 1500:1500 "$RUNTIME_DIR/messenger-portal-client.env"
  inst_runtime_copies_check >/dev/null && fail "uid 1500인데 점검 통과"
  inst_render_runtime
  printf 'X=1\n' >>"$RUNTIME_DIR/messenger-portal-client.env"
  inst_runtime_copies_check >/dev/null && fail "내용이 다른데 점검 통과"
  inst_render_runtime
  inst_runtime_copies_check >/dev/null || fail "다시 만든 뒤 점검 실패"
)
ok "컨테이너용 열쇠 사본: 포털(1500)·메신저(1000) 600, 원본과 같음, 권한·소유자·내용 틀리면 점검 실패, 다시 만들면 통과"

echo "결과: ${passed}개 통과"
