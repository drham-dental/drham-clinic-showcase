#!/usr/bin/env bash
# 설치 꾸러미 서명·체크섬 시험 (ToDo 7.1, 시험 O6). root(설치 런처가 root만 받음). 이미지 없이 빠르게 — 이미지 포함 전체는 stack.test.sh.
#   sudo ops/test/bundle.test.sh
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK_T="$(mktemp -d)"
trap 'rm -rf "$WORK_T"' EXIT
export DENTAL_ETC="$WORK_T/etc"
# shellcheck source-path=SCRIPTDIR source=../lib/release.sh
. "$OPS/lib/release.sh"

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fail "root로 실행해야 합니다(sudo)"

echo "설치 꾸러미 서명·체크섬 시험"
openssl genpkey -algorithm ed25519 -out "$WORK_T/sign.key" 2>/dev/null
openssl genpkey -algorithm ed25519 -out "$WORK_T/other.key" 2>/dev/null
build() { "$OPS/release/build-bundle.sh" --version "$1" --key "$2" --no-images --out "$WORK_T/dist" >/dev/null; }
fresh() { rm -rf "$WORK_T/b" && mkdir "$WORK_T/b" && tar -x -C "$WORK_T/b" -f "$WORK_T/dist/dental-$1.tar" && printf '%s' "$WORK_T/b/dental-$1"; }
flip() { python3 -c 'import sys; p=sys.argv[1]; b=bytearray(open(p,"rb").read()); b[int(sys.argv[2])]^=0x01; open(p,"wb").write(b)' "$1" "$2"; }

# 1. 정상 꾸러미: 구성·서명 확인 통과, 시험 폴더·빌드 스크립트는 들어가지 않음
build 1.0.0 "$WORK_T/sign.key"
B="$(fresh 1.0.0)"
for f in install VERSION compose.yml caddy/Caddyfile ops/install.sh ops/update.sh ops/backup.sh ops/restore.sh ops/restore-test.sh \
  ops/selfcheck.sh ops/lib/release.sh ops/systemd/dental.service release-signing.pub SHA256SUMS SHA256SUMS.sig; do
  [ -e "$B/$f" ] || fail "꾸러미에 $f 없음"
done
{ [ ! -e "$B/ops/test" ] && [ ! -e "$B/ops/release/build-bundle.sh" ] && [ ! -e "$B/ops/release/ci-release.sh" ]; } || fail "시험 폴더·빌드 스크립트가 들어감"
out="$("$B/install" --verify-only 2>&1)" || fail "정상 꾸러미 확인 실패: $out"
grep -q <<<"$out" "확인 완료 — 판 1.0.0, 서명 열쇠 지문 $(release_fingerprint "$B/release-signing.pub")" || fail "확인 문구: $out"
release_verify "$B" "$B/release-signing.pub" >/dev/null || fail "release_verify(업데이트용)도 통과해야 함"
[ -f "$WORK_T/dist/dental-1.0.0.tar.sha256" ] || fail "꾸러미 체크섬 파일"
ok "정상 꾸러미: 런처·스크립트·compose·서명 파일 포함, 시험 폴더 제외, 런처·업데이트 확인 모두 통과(지문 표시)"

# 2. O6: 파일 1바이트 변조 → 런처가 체크섬 불일치로 중단(설치 스크립트를 실행하지 않음)
for target in compose.yml ops/backup.sh VERSION; do
  B="$(fresh 1.0.0)"
  flip "$B/$target" 3
  if out="$("$B/install" --verify-only 2>&1)"; then fail "$target 변조인데 통과"; fi
  grep -q <<<"$out" '파일 체크섬이 맞지 않습니다' || fail "$target 변조 문구: $out"
  why="$(release_verify "$B" "$B/release-signing.pub")" && fail "업데이트 확인이 $target 변조를 통과"
  [ "$why" = '파일 체크섬이 맞지 않습니다(옮기는 중 손상되었거나 변조됨)' ] || fail "업데이트 확인 문구: $why"
done
ok "O6: compose.yml·백업 스크립트·VERSION 1바이트 변조 → 런처·업데이트 확인 모두 중단"

# 3. 체크섬 목록 자체를 고침 → 서명 불일치, 서명 파일 없음 → 중단
B="$(fresh 1.0.0)"
flip "$B/SHA256SUMS" 10
if out="$("$B/install" --verify-only 2>&1)"; then fail "체크섬 목록 변조인데 통과"; fi
grep -q <<<"$out" '서명이 맞지 않습니다' || fail "서명 불일치 문구: $out"
B="$(fresh 1.0.0)"
rm "$B/SHA256SUMS.sig"
if out="$("$B/install" --verify-only 2>&1)"; then fail "서명 파일 없이 통과"; fi
grep -q <<<"$out" '서명 파일이 없습니다' || fail "서명 파일 없음 문구"
ok "체크섬 목록 변조 → 서명 불일치로 중단, 서명 파일이 없으면 중단"

# 4. 목록 밖 파일을 끼워 넣음 → 중단
B="$(fresh 1.0.0)"
printf '#!/bin/sh\necho 끼워 넣은 파일\n' >"$B/ops/extra.sh"
if out="$("$B/install" --verify-only 2>&1)"; then fail "끼워 넣은 파일이 있는데 통과"; fi
grep -q <<<"$out" '목록에 없는 파일' || fail "끼워 넣기 문구: $out"
ok "목록에 없는 파일을 끼워 넣으면 중단"

# 5. 처음 설치: 지문 확인('같음') 없이는 진행하지 않음. 서버에 열쇠가 고정되면 다른 열쇠 꾸러미는 거부
B="$(fresh 1.0.0)"
if printf '아니요\n' | "$B/install" >/dev/null 2>&1; then fail "지문 확인 없이 진행"; fi
[ ! -e "$DENTAL_ETC/release-signing.pub" ] || fail "확인하지 않았는데 열쇠가 고정됨"
mkdir -p "$DENTAL_ETC" && install -m 644 "$B/release-signing.pub" "$DENTAL_ETC/release-signing.pub"
build 1.0.1 "$WORK_T/other.key"
B="$(fresh 1.0.1)"
if out="$("$B/install" --verify-only 2>&1)"; then fail "다른 열쇠 꾸러미가 통과"; fi
grep -q <<<"$out" '고정된 서명 열쇠와 다른 열쇠' || fail "다른 열쇠 문구: $out"
release_verify "$B" "$DENTAL_ETC/release-signing.pub" >/dev/null && fail "업데이트 확인이 다른 열쇠를 통과"
ok "처음 설치는 지문 확인 후 열쇠 고정, 고정 뒤 다른 열쇠로 서명한 꾸러미는 런처·업데이트 모두 거부"

# 6. 운영 공개키(Q23): 릴리스 CI는 --expect-pub로 짝이 맞는 열쇠만 서명, 설치 설명서 첫 쪽 지문 = 저장소 공개키 지문
PROD_PUB="$OPS/release/release-signing.pub"
openssl pkey -pubin -in "$PROD_PUB" -noout 2>/dev/null || fail "운영 공개키가 Ed25519 공개키 PEM이 아님: $PROD_PUB"
if out="$("$OPS/release/build-bundle.sh" --version 1.0.2 --key "$WORK_T/sign.key" --expect-pub "$PROD_PUB" --no-images --out "$WORK_T/dist2" 2>&1)"; then
  fail "운영 공개키와 짝이 아닌 열쇠로 서명함"
fi
grep -q <<<"$out" '짝이 아닙니다' || fail "짝 아님 문구: $out"
[ ! -e "$WORK_T/dist2/dental-1.0.2.tar" ] || fail "짝이 아닌데 꾸러미가 생김"
openssl pkey -in "$WORK_T/sign.key" -pubout -out "$WORK_T/sign.pub"
"$OPS/release/build-bundle.sh" --version 1.0.2 --key "$WORK_T/sign.key" --expect-pub "$WORK_T/sign.pub" --no-images --out "$WORK_T/dist2" >/dev/null || fail "짝이 맞는 열쇠인데 멈춤"
fp="$(release_fingerprint "$PROD_PUB")"
# 공개본 설명서는 실제 지문 대신 자리 표시(<release-fingerprint>)를 둔다. 운영본에서는 실제 지문과 같아야 한다.
head -15 "$OPS/../docs/설치설명서.md" | grep -qF -e "$fp" -e '<release-fingerprint>' || fail "설치 설명서 첫 쪽에 운영 서명 열쇠 지문 $fp(또는 자리 표시) 없음"
ok "운영 공개키: 짝이 아닌 열쇠는 서명 거부, 짝이 맞으면 통과, 설치 설명서 첫 쪽 지문($fp)과 같음"

echo "결과: ${passed}개 통과"
