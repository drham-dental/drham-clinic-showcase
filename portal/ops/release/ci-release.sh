#!/usr/bin/env bash
# 릴리스 CI 공통 단계(Q23): 앱 이미지 빌드(amd64) → 이미지까지 넣은 꾸러미 만들고 서명 → 서명·체크섬 다시 확인 → 올릴 파일 모으기.
# 릴리스(.github/workflows/release.yml, main·환경 'release'의 비밀값)와 리허설(ci.yml, 임시 열쇠)이 같은 단계를 쓴다.
#
#   ops/release/ci-release.sh --version 0.1.0-r12 --key 열쇠.pem --pub 기대공개키.pub --out 폴더 [--rehearsal]
#
# --rehearsal(ci.yml): 메신저 이미지를 받지 못하면 경고하고 메신저 없이 꾸러미. 없으면(release.yml) 받지 못할 때 멈춘다.
# 열쇠 파일은 이 스크립트가 끝날 때 지운다(shred). 비밀 열쇠 내용은 어디에도 출력하지 않는다.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
version="" key="" pub="" out="" fetch_opts=()
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="${2:-}"; shift 2 ;;
    --key) key="${2:-}"; shift 2 ;;
    --pub) pub="${2:-}"; shift 2 ;;
    --out) out="${2:-}"; shift 2 ;;
    --rehearsal) fetch_opts=(--rehearsal); shift ;;
    *) echo "사용법: ci-release.sh --version 판 --key 열쇠.pem --pub 공개키.pub --out 폴더" >&2; exit 2 ;;
  esac
done
{ [ -n "$version" ] && [ -f "$key" ] && [ -f "$pub" ] && [ -n "$out" ]; } || { echo "인자가 모자랍니다" >&2; exit 2; }
trap 'shred -u "$key" 2>/dev/null || rm -f "$key"' EXIT

# 원내 메신저 이미지(ops/release/messenger.pin에 고정된 판·체크섬). 고정값이 비어 있으면 메신저 없이
mdir="$(mktemp -d)"
"$REPO/ops/release/fetch-messenger.sh" --out "$mdir" "${fetch_opts[@]}"
messenger_args=()
if [ -f "$mdir/messenger-fetched.env" ]; then
  messenger_args=(--messenger-image "$(sed -n 's/^MESSENGER_IMAGE=//p' "$mdir/messenger-fetched.env")"
    --messenger-version "$(sed -n 's/^MESSENGER_VERSION=//p' "$mdir/messenger-fetched.env")")
fi

docker build -q -f "$REPO/apps/api/Dockerfile" --platform linux/amd64 --build-arg "DENTAL_VERSION=$version" -t "dental-app:$version" "$REPO" >/dev/null
"$REPO/ops/release/build-bundle.sh" --version "$version" --key "$key" --expect-pub "$pub" --out "$out" "${messenger_args[@]}"
rm -rf "$mdir"

# 받은 쪽과 같은 규칙으로 다시 확인(ops/lib/release.sh — 서버의 update.sh가 쓰는 것)
# shellcheck source-path=SCRIPTDIR source=../lib/release.sh
. "$REPO/ops/lib/release.sh"
chk="$(mktemp -d)"
tar -x -C "$chk" -f "$out/dental-$version.tar"
release_verify "$chk/dental-$version" "$pub" || { echo " — 만든 꾸러미 확인 실패" >&2; exit 1; }
[ -f "$chk/dental-$version/images.tar" ] || { echo "꾸러미에 images.tar가 없습니다" >&2; exit 1; }
if [ "${#messenger_args[@]}" -gt 0 ]; then
  (cd "$chk/dental-$version/messenger" && sha256sum --check --quiet dental-messenger-app.tar.gz.sha256) || { echo "꾸러미의 메신저 묶음 체크섬이 다릅니다" >&2; exit 1; }
fi
cmp -s "$chk/dental-$version/release-signing.pub" "$pub" || { echo "꾸러미 공개키가 기대 공개키와 다릅니다" >&2; exit 1; }
cp "$chk/dental-$version/SHA256SUMS" "$out/dental-$version.SHA256SUMS"
cp "$chk/dental-$version/SHA256SUMS.sig" "$out/dental-$version.SHA256SUMS.sig"
rm -rf "$chk"
(cd "$out" && sha256sum -c "dental-$version.tar.sha256")
echo "서명 열쇠 지문 $(release_fingerprint "$pub") · 판 $version · $(du -h "$out/dental-$version.tar" | cut -f1)"
