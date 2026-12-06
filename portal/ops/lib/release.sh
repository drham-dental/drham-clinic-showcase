# shellcheck shell=bash
# 설치 꾸러미 서명·체크섬 확인 (ToDo 7.1·7.9, 시험 O6·P13). update.sh가 쓴다(꾸러미 맨 위의 install 런처도 같은 규칙을 그대로 담고 있다).
#
# 꾸러미 = dental-<판>/ 폴더를 묶은 tar. 그 안의 SHA256SUMS에 모든 파일의 체크섬이 있고,
# SHA256SUMS.sig는 그 파일에 대한 Ed25519 서명(openssl — Ubuntu에 기본으로 있는 도구로 확인 가능).
# 서명 열쇠의 공개키는 처음 설치 때 /etc/dental/release-signing.pub에 고정한다 → 업데이트는 그 열쇠로만 받는다.

# 공개키 지문(설치 설명서에 인쇄해 둔 값과 눈으로 비교): SHA-256 앞 20자, 4자씩
release_fingerprint() {
  openssl pkey -pubin -in "$1" -outform DER 2>/dev/null | sha256sum | cut -c1-20 | fold -w4 | paste -sd- -
}

# 서명 → 체크섬 → 목록 밖 파일 없음. 문제를 한 줄로 출력하고 1
release_verify() {
  local dir="$1" pub="$2" listed actual
  { [ -f "$dir/SHA256SUMS" ] && [ -f "$dir/SHA256SUMS.sig" ]; } || { printf '서명 파일이 없습니다'; return 1; }
  openssl pkeyutl -verify -pubin -inkey "$pub" -rawin -in "$dir/SHA256SUMS" -sigfile "$dir/SHA256SUMS.sig" >/dev/null 2>&1 ||
    { printf '서명이 맞지 않습니다(공식 꾸러미가 아니거나 손상)'; return 1; }
  (cd "$dir" && sha256sum --check --strict --quiet SHA256SUMS >/dev/null 2>&1) ||
    { printf '파일 체크섬이 맞지 않습니다(옮기는 중 손상되었거나 변조됨)'; return 1; }
  listed="$(sed 's/^[0-9a-f]\{64\}  //' "$dir/SHA256SUMS" | sort)"
  actual="$(cd "$dir" && find . -type f ! -name SHA256SUMS ! -name SHA256SUMS.sig | sort)"
  [ "$listed" = "$actual" ] || { printf '목록에 없는 파일이 들어 있거나 빠진 파일이 있습니다'; return 1; }
}

# 새 판의 update.sh 로 갈아탈지. 0이면 갈아탄다(지금 판은 .env를 건드리지 않음).
# $1 새 판의 update.sh, $2 지금 스크립트. DENTAL_UPDATE_SELF=1 이면 이미 새 판이다.
update_should_hand_off() {
  local next="$1" self="${2:-}"
  [ "${DENTAL_UPDATE_SELF:-}" = 1 ] && return 1
  [ -f "$next" ] || return 1
  [ -n "$self" ] && [ "$(readlink -f "$next")" = "$(readlink -f "$self")" ] && return 1
  return 0
}
