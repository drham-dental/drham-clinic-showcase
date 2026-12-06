#!/usr/bin/env bash
# 설치 꾸러미 맨 위의 ./install (ToDo 7.1, 시험 O6). 원장은  sudo ./install  한 줄만 실행한다.
# 1) 서명(Ed25519)·체크섬·파일 목록 확인 — 1바이트라도 다르면 멈춤  2) 서명 열쇠 지문을 설치 설명서와 비교
# 3) 처음 설치면 서명 열쇠를 /etc/dental/release-signing.pub에 고정(이후 업데이트는 이 열쇠로만)  4) ops/install.sh 실행
#
#   sudo ./install                 확인 후 설치
#   sudo ./install --verify-only   확인만
# 같은 규칙: ops/lib/release.sh(업데이트용). 이 파일은 꾸러미 안의 다른 파일을 확인하기 전에 불러 쓰지 않는다.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DENTAL_ETC="${DENTAL_ETC:-/etc/dental}"
PINNED="$DENTAL_ETC/release-signing.pub"
PUB="$HERE/release-signing.pub"

stop() { printf '[설치 중단] %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || stop "관리자 권한이 필요합니다:  sudo ./install"
command -v openssl >/dev/null || stop "openssl이 없습니다(Ubuntu에 기본으로 들어 있어야 함)."

echo "[0/8] 설치 꾸러미 확인 중…(서명·체크섬, 1~2분)"
{ [ -f "$HERE/SHA256SUMS" ] && [ -f "$HERE/SHA256SUMS.sig" ] && [ -f "$PUB" ]; } || stop "서명 파일이 없습니다. 꾸러미를 다시 받아 주세요."
key="$PUB"
if [ -f "$PINNED" ]; then
  cmp -s "$PINNED" "$PUB" || stop "이 서버에 고정된 서명 열쇠와 다른 열쇠로 서명된 꾸러미입니다. 공식 꾸러미인지 확인해 주세요."
  key="$PINNED"
fi
openssl pkeyutl -verify -pubin -inkey "$key" -rawin -in "$HERE/SHA256SUMS" -sigfile "$HERE/SHA256SUMS.sig" >/dev/null 2>&1 ||
  stop "서명이 맞지 않습니다(공식 꾸러미가 아니거나 손상). 꾸러미를 다시 받아 주세요."
(cd "$HERE" && sha256sum --check --strict --quiet SHA256SUMS >/dev/null 2>&1) ||
  stop "파일 체크섬이 맞지 않습니다(USB로 옮기는 중 손상되었거나 변조됨). 꾸러미를 다시 받아 주세요."
listed="$(sed 's/^[0-9a-f]\{64\}  //' "$HERE/SHA256SUMS" | sort)"
actual="$(cd "$HERE" && find . -type f ! -name SHA256SUMS ! -name SHA256SUMS.sig | sort)"
[ "$listed" = "$actual" ] || stop "목록에 없는 파일이 들어 있거나 빠진 파일이 있습니다. 꾸러미를 다시 받아 주세요."
fp="$(openssl pkey -pubin -in "$PUB" -outform DER | sha256sum | cut -c1-20 | fold -w4 | paste -sd- -)"
echo "      확인 완료 — 판 $(cat "$HERE/VERSION"), 서명 열쇠 지문 $fp"

[ "${1:-}" = "--verify-only" ] && exit 0

if [ ! -f "$PINNED" ]; then
  echo "      설치 설명서 첫 쪽에 인쇄된 '서명 열쇠 지문'과 위 지문이 같은지 확인해 주세요."
  printf "      같으면 '같음'을 입력하세요: "
  IFS= read -r answer || answer=""
  [ "$answer" = "같음" ] || stop "지문이 다르거나 확인하지 않았습니다. 꾸러미를 다시 받아 주세요."
  mkdir -p "$DENTAL_ETC"
  chmod 700 "$DENTAL_ETC"
  install -m 644 -o root -g root "$PUB" "$PINNED"
fi
exec env BUNDLE_DIR="$HERE" "$HERE/ops/install.sh" "$@"
