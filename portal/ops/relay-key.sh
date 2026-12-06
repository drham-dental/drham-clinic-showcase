#!/usr/bin/env bash
# 원내 메신저 중계 수신함 X25519 열쇠 도구 (2026-10-21 원장 결정: 개인키는 NAS 백업 제외, 종이 복구 코드는 오프라인 보관 장소).
#
#   sudo ops/relay-key.sh show-pub     중계 수신함에 등록할 공개키 보기(비밀 아님)
#   sudo ops/relay-key.sh check        개인키 존재·권한(600 root)·형식 점검
#   sudo ops/relay-key.sh restore      새 서버·고장 뒤: 오프라인 보관 장소의 종이 복구 코드(56자)를 입력해 개인키 되살리기
#   sudo ops/relay-key.sh restore --force   이미 다른 개인키가 있어도 종이 코드로 바꾸기
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR source=lib/keys.sh
. "$HERE/lib/keys.sh"

if [ "$(id -u)" -ne 0 ]; then
  echo "관리자 권한이 필요합니다:  sudo ops/relay-key.sh ${1:-}" >&2
  exit 1
fi

case "${1:-}" in
  show-pub)
    cat "$RELAY_PUB"
    ;;
  check)
    if why="$(keys_relay_check)"; then
      echo "메신저 중계 개인키: 이상 없음 ($RELAY_KEY)"
    else
      echo "메신저 중계 개인키: 확인 필요 — $why" >&2
      exit 1
    fi
    ;;
  restore)
    printf '오프라인 보관 장소의 종이 복구 코드 56자를 입력하세요(하이픈·띄어쓰기는 상관없음): '
    IFS= read -r code
    keys_relay_restore "$code" "${2:-}"
    ;;
  *)
    echo "사용법: sudo ops/relay-key.sh show-pub | check | restore [--force]" >&2
    exit 2
    ;;
esac
