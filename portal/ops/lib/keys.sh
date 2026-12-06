#!/usr/bin/env bash
# 서버 열쇠 파일 공통 함수 (install.sh·selfcheck.sh·restore.sh가 불러 씀, ToDo 7.2·7.10·8.6).
#
# 열쇠는 모두 /etc/dental/ 아래 root 전용(폴더 700, 파일 600)에 둔다.
#   secrets.env            DB 비밀번호·세션 키·기기 토큰 서명 키·보고서 단언 열쇠(설치 때 무작위)
#                          보고서 단언 열쇠는 사용자 비밀번호가 아니다. 포털과 덴트웹만 쓴다.
#                          파생 파일(값만, DB 비밀번호 없음): reports-assertion.key, runtime/reports-assertion.key
#   backup-age.key         NAS 백업 복호화 열쇠(age). 종이 인쇄본은 오프라인 보관 장소
#   backup-age.pub         NAS 백업 암호화용 공개 열쇠(비밀 아님)
#   messenger-relay.key    원내 메신저 중계 수신함 복호화용 X25519 개인키(2026-10-21 원장 결정)
#                          → NAS 백업에 넣지 않는다. 대신 종이 복구 코드를 백업 열쇠 인쇄본과 같은 오프라인 보관 장소에 보관
#   messenger-relay.pub    중계 수신함에 등록하는 공개키(비밀 아님)
#   app-<앱>.env           시스템 알림 보내는 쪽(앱별, 예 app-inventory.env): MESSENGER_APP_TOKEN·MESSENGER_APP_HMAC_KEY
#                          → 그 앱 컨테이너에만 연결(2026-10-24 메신저 합의, ToDo 7장)
#   messenger-notice-clients.env  받는 쪽(메신저 하나): 앱마다 NOTICE_CLIENT_<앱>_TOKEN_SHA256(토큰의 SHA-256, 원본 토큰 아님)·
#                          NOTICE_CLIENT_<앱>_HMAC_KEY → 메신저 컨테이너에만 연결
#   messenger-portal-client.env   메신저가 포털 세션 확인(POST /internal/session/introspect)을 부를 때 쓰는
#                          PORTAL_INTROSPECT_TOKEN(원본) → 메신저 컨테이너에만 연결(2026-10-24 원장 결정 A, ADR 006 §7)
#   portal-introspect-clients.env 포털 쪽: INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256(해시만) → 포털(app)에만
#                          (컨테이너가 root가 아니라 /etc/dental/runtime/에 uid 1500 사본을 만들어 연결)
#                          → 두 파일 모두 NAS 백업에 넣지 않는다(새 서버에서는 install.sh가 다시 만듦)
#
# 종이 복구 코드: 개인키 32바이트를 base32(A–Z, 2–7)로 쓴 52자 + 확인용 4자 = 56자(4자씩 14묶음).
# 손으로 옮겨 적다 생기는 실수(소문자, 0↔O, 1↔I, 8↔B, 띄어쓰기·하이픈)는 받아 주고, 확인용 4자가 틀리면 거부한다.
# shellcheck shell=bash

DENTAL_ETC="${DENTAL_ETC:-/etc/dental}"
SECRETS_ENV="$DENTAL_ETC/secrets.env"
BACKUP_AGE_KEY="$DENTAL_ETC/backup-age.key"
BACKUP_AGE_PUB="$DENTAL_ETC/backup-age.pub"
RELAY_KEY="$DENTAL_ETC/messenger-relay.key"
RELAY_PUB="$DENTAL_ETC/messenger-relay.pub"
PORTAL_CLIENT_ENV="$DENTAL_ETC/messenger-portal-client.env"
INTROSPECT_CLIENTS_ENV="$DENTAL_ETC/portal-introspect-clients.env"
# NAS 백업 설정 묶음에 절대 넣지 않는 파일. 백업 열쇠를 백업 안에 넣으면 의미가 없고,
# 메신저 중계 개인키는 원장 결정(2026-10-21)으로 백업에서 뺀다(종이 복구 코드로만 되살림).
# 세션 확인 열쇠 두 파일도 뺀다(2026-10-24 원장 결정 A) — 새 서버에서는 install.sh가 두 쪽을 함께 새로 만든다.
# 자동 출석 토큰은 secrets.env·/etc/dentweb/secrets.env 에 넣지 않는다.
# /etc/dental 은 dental-presence 가 통과하지 못하므로 토큰은 /var/lib/dental/lan-presence/ 에 둔다.
LAN_PRESENCE_TOKEN="${DENTAL_VAR:-/var/lib/dental}/lan-presence/lan-presence.token"
NEVER_BACKUP=("$BACKUP_AGE_KEY" "$RELAY_KEY" "$PORTAL_CLIENT_ENV" "$INTROSPECT_CLIENTS_ENV" "$LAN_PRESENCE_TOKEN")

# X25519 개인키 DER(PKCS#8) 앞부분 16바이트 — 뒤에 개인키 32바이트가 붙는다(RFC 8410)
X25519_PKCS8_PREFIX='\x30\x2e\x02\x01\x00\x30\x05\x06\x03\x2b\x65\x6e\x04\x22\x04\x20'

keys_say() { printf '%s\n' "$*"; }

# 그룹을 먼저 만든다. 폴더는 root만 읽는다. dental-assert 는 통과(x)만 하고 목록은 못 본다.
# 열쇠 파일(640)보다 그룹·통과 권한이 먼저다. groupadd 가 없으면(시험용 가짜) 700 root:root 그대로.
keys_reports_dir_access() {
  if ! getent group dental-assert >/dev/null 2>&1; then
    groupadd --system dental-assert >/dev/null 2>&1 || true
  fi
  if getent group dental-assert >/dev/null 2>&1; then
    chgrp dental-assert "$DENTAL_ETC"
    chmod 710 "$DENTAL_ETC"
  else
    chown root:root "$DENTAL_ETC"
    chmod 700 "$DENTAL_ETC"
  fi
}

# root 전용 폴더. 이미 있으면 권한만 맞춘다.
keys_ensure_dir() {
  mkdir -p "$DENTAL_ETC"
  chown root:root "$DENTAL_ETC"
  chmod 700 "$DENTAL_ETC"
  keys_reports_dir_access
}

# 표준 입력을 root 전용(600) 파일로 저장. 같은 폴더의 임시 파일에 쓴 뒤 이름을 바꿔 중간 상태가 남지 않게 한다
keys_write_secret() {
  local dest="$1" tmp
  tmp="$(umask 077 && mktemp "$DENTAL_ETC/.tmp.XXXXXX")"
  cat >"$tmp"
  chown root:root "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$dest"
}

# 공개 파일(644, 비밀 아님)
keys_write_public() {
  local dest="$1" tmp
  tmp="$(mktemp "$DENTAL_ETC/.tmp.XXXXXX")"
  cat >"$tmp"
  chown root:root "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$dest"
}

# 파일 권한·소유자 점검. 문제가 있으면 문구를 출력하고 1
keys_check_mode() {
  local file="$1" want="$2" got
  if [ ! -f "$file" ]; then
    printf '파일 없음'
    return 1
  fi
  got="$(stat -c '%a %U:%G' "$file")"
  if [ "$got" != "$want root:root" ]; then
    printf '권한 %s(기대값 %s root:root)' "$got" "$want"
    return 1
  fi
  return 0
}

# ── 비밀값(secrets.env) ────────────────────────────────────────
# 64자 무작위. apps/api/src/config.ts의 REQUIRED_SECRET_KEYS(DB_PASSWORD=app_login·SESSION_SECRET·DEVICE_TOKEN_KEY)와
# DB 역할 비밀번호(lib/db.sh의 DB_LOGIN_ROLES), DB 관리자(postgres) 비밀번호.
# 이미 있는 값은 절대 바꾸지 않는다(다시 실행해도 안전). 새 판에서 늘어난 값만 덧붙인다.
SECRET_KEYS=(POSTGRES_PASSWORD DB_PASSWORD DB_PW_MIGRATOR DB_PW_OPS_WRITER DB_PW_BACKUP_READER DB_PW_MESSENGER_APP SESSION_SECRET DEVICE_TOKEN_KEY REPORTS_ASSERTION_KEY)

keys_ensure_secrets() {
  local k missing=()
  for k in "${SECRET_KEYS[@]}"; do
    [ -f "$SECRETS_ENV" ] && grep -q "^$k=" "$SECRETS_ENV" && continue
    missing+=("$k")
  done
  if [ "${#missing[@]}" -eq 0 ]; then
    keys_say "비밀값 파일이 이미 있어 그대로 둡니다."
    return 0
  fi
  {
    [ -f "$SECRETS_ENV" ] && cat "$SECRETS_ENV"
    for k in "${missing[@]}"; do printf '%s=%s\n' "$k" "$(openssl rand -hex 32)"; done
  } | keys_write_secret "$SECRETS_ENV"
  if [ "${#missing[@]}" -eq "${#SECRET_KEYS[@]}" ]; then
    keys_say "비밀값을 무작위로 만들었습니다(root만 읽을 수 있음)."
  else
    keys_say "비밀값 파일에 빠진 값 ${#missing[@]}개를 덧붙였습니다(기존 값은 그대로)."
  fi
}

# secrets.env에서 값 하나
keys_secret() {
  sed -n "s/^$1=//p" "$SECRETS_ENV" | head -n 1
}

# ── 시스템 알림 앱 토큰·HMAC 열쇠(2026-10-24, messenger.system_notice) ─────────────
# 다른 앱은 알림 표에 직접 쓰지 않고 메신저 API(앱별 토큰 + HMAC 서명, Docker 내부망)로만 보낸다.
# 보내는 쪽 파일(앱별)과 받는 쪽 파일(메신저)은 이름이 정해져 있다(바꾸지 말 것). 둘 다 root 600.
# 받는 쪽은 토큰 원본 대신 SHA-256(토큰 문자열의 16진수 소문자 해시)만 가진다.
# 이미 있는 토큰·열쇠는 바꾸지 않는다(다시 실행해도 안전). 받는 쪽 파일은 매번 보내는 쪽 파일에서 다시 맞춘다.
# NAS 백업에 넣지 않는다 — 새 서버에서는 install.sh가 두 쪽을 함께 새로 만든다(앱·메신저 설정 다시 할 일 없음).
NOTICE_APPS=(inventory)
NOTICE_CLIENTS_ENV="$DENTAL_ETC/messenger-notice-clients.env"

keys_notice_app_env() { printf '%s/app-%s.env' "$DENTAL_ETC" "$1"; }
keys_notice_prefix() { printf 'NOTICE_CLIENT_%s_' "$(printf '%s' "$1" | tr '[:lower:]-' '[:upper:]_')"; }
# 파일이 없거나 값이 없으면 빈 문자열(set -e·pipefail에서도 실패로 끝나지 않게 항상 0)
keys_env_value() {
  [ -f "$1" ] || return 0
  sed -n "s/^$2=//p" "$1" | head -n 1 || true
}
keys_sha256_hex() { printf '%s' "$1" | openssl dgst -sha256 -r | cut -d' ' -f1; }

keys_ensure_notice_clients() {
  local app f token hmac made=() tmp p
  for app in "${NOTICE_APPS[@]}"; do
    f="$(keys_notice_app_env "$app")"
    token="$(keys_env_value "$f" MESSENGER_APP_TOKEN)"
    hmac="$(keys_env_value "$f" MESSENGER_APP_HMAC_KEY)"
    if [ -z "$token" ] || [ -z "$hmac" ]; then
      [ -n "$token" ] || token="$(openssl rand -hex 32)"
      [ -n "$hmac" ] || hmac="$(openssl rand -hex 32)"
      printf 'MESSENGER_APP_TOKEN=%s\nMESSENGER_APP_HMAC_KEY=%s\n' "$token" "$hmac" | keys_write_secret "$f"
      made+=("$app")
    else
      chown root:root "$f" && chmod 600 "$f"
    fi
  done
  # 받는 쪽: 아는 앱 줄만 다시 쓰고 나머지 줄은 그대로
  tmp="$(umask 077 && mktemp)"
  if [ -f "$NOTICE_CLIENTS_ENV" ]; then cp "$NOTICE_CLIENTS_ENV" "$tmp"; fi
  for app in "${NOTICE_APPS[@]}"; do
    f="$(keys_notice_app_env "$app")"
    p="$(keys_notice_prefix "$app")"
    grep -v -e "^${p}TOKEN_SHA256=" -e "^${p}HMAC_KEY=" "$tmp" >"$tmp.n" || true
    printf '%sTOKEN_SHA256=%s\n%sHMAC_KEY=%s\n' "$p" "$(keys_sha256_hex "$(keys_env_value "$f" MESSENGER_APP_TOKEN)")" \
      "$p" "$(keys_env_value "$f" MESSENGER_APP_HMAC_KEY)" >>"$tmp.n"
    mv -f "$tmp.n" "$tmp"
  done
  keys_write_secret "$NOTICE_CLIENTS_ENV" <"$tmp"
  rm -f "$tmp"
  if [ "${#made[@]}" -gt 0 ]; then
    keys_say "시스템 알림 앱 토큰·HMAC 열쇠를 만들었습니다: ${made[*]} (root만 읽을 수 있음)."
  else
    keys_say "시스템 알림 앱 토큰·HMAC 열쇠가 이미 있어 그대로 둡니다."
  fi
}

# 점검: 두 쪽 파일이 root 600이고 값이 다 있고 서로 맞는지. 문제가 있으면 문구를 출력하고 1
keys_notice_clients_check() {
  local app f p why token
  for app in "${NOTICE_APPS[@]}"; do
    f="$(keys_notice_app_env "$app")"
    why="$(keys_check_mode "$f" 600)" || { printf '%s: %s' "$f" "$why"; return 1; }
    token="$(keys_env_value "$f" MESSENGER_APP_TOKEN)"
    if [ -z "$token" ] || [ -z "$(keys_env_value "$f" MESSENGER_APP_HMAC_KEY)" ]; then
      printf '%s: MESSENGER_APP_TOKEN·MESSENGER_APP_HMAC_KEY 중 빠진 값' "$f"
      return 1
    fi
  done
  why="$(keys_check_mode "$NOTICE_CLIENTS_ENV" 600)" || { printf '%s: %s' "$NOTICE_CLIENTS_ENV" "$why"; return 1; }
  for app in "${NOTICE_APPS[@]}"; do
    f="$(keys_notice_app_env "$app")"
    p="$(keys_notice_prefix "$app")"
    if [ "$(keys_env_value "$NOTICE_CLIENTS_ENV" "${p}TOKEN_SHA256")" != "$(keys_sha256_hex "$(keys_env_value "$f" MESSENGER_APP_TOKEN)")" ] ||
      [ "$(keys_env_value "$NOTICE_CLIENTS_ENV" "${p}HMAC_KEY")" != "$(keys_env_value "$f" MESSENGER_APP_HMAC_KEY)" ]; then
      printf '%s의 %s 값이 %s와 맞지 않음' "$NOTICE_CLIENTS_ENV" "${p}*" "$f"
      return 1
    fi
  done
  return 0
}


# ── 포털 세션 확인 열쇠(2026-10-24 원장 결정 A, ADR 006 §7) ─────────────────────
# 메신저는 SESSION_SECRET을 받지 않는다(그 값으로 OTP 열쇠·연차 기록 열쇠도 만들어지므로).
# 대신 포털의 내부 전용 리스너(app:8081, Docker 내부망)에 세션 쿠키 원본을 보내 확인을 받는다.
# 부르는 쪽(메신저) 파일에는 Bearer 토큰 원본, 포털 파일에는 그 SHA-256만. 둘 다 root 600, 이름은 정해져 있다.
# 이미 있는 토큰은 바꾸지 않는다(다시 실행해도 안전). 포털 파일은 매번 메신저 파일에서 다시 맞춘다.
keys_ensure_introspect_client() {
  local token created=0
  token="$(keys_env_value "$PORTAL_CLIENT_ENV" PORTAL_INTROSPECT_TOKEN)"
  if ! printf '%s' "$token" | grep -Eq '^[0-9a-f]{64}$'; then
    token="$(openssl rand -hex 32)"
    printf 'PORTAL_INTROSPECT_TOKEN=%s\n' "$token" | keys_write_secret "$PORTAL_CLIENT_ENV"
    created=1
  else
    chown root:root "$PORTAL_CLIENT_ENV" && chmod 600 "$PORTAL_CLIENT_ENV"
  fi
  printf 'INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256=%s\n' "$(keys_sha256_hex "$token")" | keys_write_secret "$INTROSPECT_CLIENTS_ENV"
  if [ "$created" -eq 1 ]; then
    keys_say "포털 세션 확인 열쇠(메신저용 토큰·포털용 해시)를 만들었습니다(root만 읽을 수 있음)."
  else
    keys_say "포털 세션 확인 열쇠가 이미 있어 그대로 둡니다."
  fi
}

# 점검: 두 파일이 root 600이고 포털 파일의 해시가 메신저 토큰과 맞는지. 문제가 있으면 문구를 출력하고 1
keys_introspect_client_check() {
  local why token
  why="$(keys_check_mode "$PORTAL_CLIENT_ENV" 600)" || { printf '%s: %s' "$PORTAL_CLIENT_ENV" "$why"; return 1; }
  why="$(keys_check_mode "$INTROSPECT_CLIENTS_ENV" 600)" || { printf '%s: %s' "$INTROSPECT_CLIENTS_ENV" "$why"; return 1; }
  token="$(keys_env_value "$PORTAL_CLIENT_ENV" PORTAL_INTROSPECT_TOKEN)"
  if [ -z "$token" ]; then
    printf '%s: PORTAL_INTROSPECT_TOKEN 없음' "$PORTAL_CLIENT_ENV"
    return 1
  fi
  if [ "$(keys_env_value "$INTROSPECT_CLIENTS_ENV" INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256)" != "$(keys_sha256_hex "$token")" ]; then
    printf '%s의 INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256 값이 %s와 맞지 않음' "$INTROSPECT_CLIENTS_ENV" "$PORTAL_CLIENT_ENV"
    return 1
  fi
  return 0
}

# ── NAS 백업 열쇠(age) ────────────────────────────────────────
keys_ensure_backup_age() {
  if [ -f "$BACKUP_AGE_KEY" ]; then
    keys_say "백업 열쇠가 이미 있어 그대로 둡니다(바꾸면 지난 백업을 열 수 없음)."
  else
    age-keygen 2>/dev/null | keys_write_secret "$BACKUP_AGE_KEY"
    keys_say "백업 열쇠(age)를 만들었습니다."
  fi
  age-keygen -y "$BACKUP_AGE_KEY" | keys_write_public "$BACKUP_AGE_PUB"
}

# 종이에 옮길 백업 열쇠 문자열(AGE-SECRET-KEY-1…)
keys_backup_age_secret_line() {
  grep -m1 '^AGE-SECRET-KEY-' "$BACKUP_AGE_KEY"
}

# ── 메신저 중계 X25519 개인키 ─────────────────────────────────
keys_relay_is_valid() {
  [ -f "$RELAY_KEY" ] && openssl pkey -in "$RELAY_KEY" -noout -text 2>/dev/null | head -n1 | grep -q 'X25519 Private-Key'
}

keys_relay_write_pub() {
  openssl pkey -in "$RELAY_KEY" -pubout | keys_write_public "$RELAY_PUB"
}

keys_ensure_relay() {
  if [ -f "$RELAY_KEY" ]; then
    if ! keys_relay_is_valid; then
      keys_say "메신저 중계 개인키 파일이 손상되었습니다: $RELAY_KEY — 종이 복구 코드로 되살리세요(selfcheck.sh 안내)." >&2
      return 1
    fi
    keys_say "메신저 중계 개인키가 이미 있어 그대로 둡니다."
  else
    (umask 077 && openssl genpkey -algorithm X25519) | keys_write_secret "$RELAY_KEY"
    keys_say "메신저 중계 개인키(X25519)를 만들었습니다(NAS 백업에는 넣지 않음)."
  fi
  keys_relay_write_pub
}

# 개인키 32바이트 → 종이 복구 코드(4자씩 하이픈)
keys_relay_recovery_code() {
  local body sum
  body="$(openssl pkey -in "$RELAY_KEY" -outform DER | tail -c 32 | basenc --base32 | tr -d '=\n')"
  sum="$(openssl pkey -in "$RELAY_KEY" -outform DER | tail -c 32 | openssl dgst -sha256 -binary | basenc --base32 | cut -c1-4)"
  printf '%s%s' "$body" "$sum" | fold -w4 | paste -sd- -
}

# 손으로 입력한 코드 정리: 대문자, 헷갈리는 숫자 바로잡기, 글자 외 제거
keys_normalize_code() {
  printf '%s' "$1" | tr '[:lower:]' '[:upper:]' | tr '018' 'OIB' | tr -cd 'A-Z2-7'
}

# 종이 복구 코드 → 개인키 파일. 이미 다른 키가 있으면 --force 없이는 바꾸지 않는다
keys_relay_restore() {
  local force="${2:-}" norm work raw sum
  norm="$(keys_normalize_code "$1")"
  if [ "${#norm}" -ne 56 ]; then
    keys_say "복구 코드 글자 수가 맞지 않습니다(${#norm}자, 56자여야 함). 다시 확인해 주세요." >&2
    return 1
  fi
  work="$(umask 077 && mktemp -d)"
  raw="$work/raw"
  if ! printf '%s====' "${norm:0:52}" | basenc -d --base32 >"$raw" 2>/dev/null || [ "$(stat -c %s "$raw")" -ne 32 ]; then
    rm -rf "$work"
    keys_say "복구 코드를 읽을 수 없습니다. 옮겨 적은 글자를 다시 확인해 주세요." >&2
    return 1
  fi
  sum="$(openssl dgst -sha256 -binary <"$raw" | basenc --base32 | cut -c1-4)"
  if [ "$sum" != "${norm:52:4}" ]; then
    rm -rf "$work"
    keys_say "복구 코드의 확인용 글자(마지막 4자)가 맞지 않습니다. 잘못 옮겨 적은 글자가 있습니다." >&2
    return 1
  fi
  # shellcheck disable=SC2059
  { printf "$X25519_PKCS8_PREFIX"; cat "$raw"; } >"$work/der"
  if ! openssl pkey -inform DER -in "$work/der" -out "$work/pem" 2>/dev/null; then
    rm -rf "$work"
    keys_say "복구 코드로 열쇠를 만들지 못했습니다." >&2
    return 1
  fi
  if [ -f "$RELAY_KEY" ] && ! cmp -s <(openssl pkey -in "$RELAY_KEY" -outform DER 2>/dev/null) "$work/der" && [ "$force" != "--force" ]; then
    rm -rf "$work"
    keys_say "이미 다른 메신저 중계 개인키가 있습니다. 바꾸려면 --force를 붙이세요(지금 키로 받은 메시지를 못 읽게 될 수 있음)." >&2
    return 1
  fi
  keys_ensure_dir
  keys_write_secret "$RELAY_KEY" <"$work/pem"
  rm -rf "$work"
  keys_relay_write_pub
  keys_say "메신저 중계 개인키를 종이 복구 코드로 되살렸습니다."
}

# 점검: 존재·권한(600 root:root)·형식(X25519)·공개키 일치. 문제를 한 줄로 출력하고 1
keys_relay_check() {
  local why
  if ! why="$(keys_check_mode "$RELAY_KEY" 600)"; then
    printf '%s' "$why"
    return 1
  fi
  if ! keys_relay_is_valid; then
    printf 'X25519 개인키 형식이 아님(손상)'
    return 1
  fi
  if [ ! -f "$RELAY_PUB" ] || ! cmp -s <(openssl pkey -in "$RELAY_KEY" -pubout) "$RELAY_PUB"; then
    printf '공개키 파일(messenger-relay.pub)이 없거나 개인키와 맞지 않음'
    return 1
  fi
  return 0
}

# ── NAS 백업에 넣는 설정 파일 목록 ───────────────────────────────
# ops/backup-config-files.conf를 읽어 목록을 출력한다. 금지 파일이 적혀 있으면 아무것도 출력하지 않고 실패
keys_backup_config_files() {
  local conf="$1" line bad=0 deny
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%%#*}"
    line="$(printf '%s' "$line" | tr -d '[:space:]')"
    [ -z "$line" ] && continue
    line="${line//@DENTAL_ETC@/$DENTAL_ETC}"
    for deny in "${NEVER_BACKUP[@]}"; do
      if [ "$(realpath -m "$line")" = "$(realpath -m "$deny")" ] || [ "$(basename "$line")" = "$(basename "$deny")" ]; then
        keys_say "백업 설정 목록에 넣으면 안 되는 파일이 있습니다: $line" >&2
        bad=1
      fi
    done
  done <"$conf"
  [ "$bad" -eq 0 ] || return 1
  grep -v '^[[:space:]]*#' "$conf" | sed 's/#.*//' | tr -d ' \t' | grep -v '^$' | sed "s|@DENTAL_ETC@|$DENTAL_ETC|g"
}
