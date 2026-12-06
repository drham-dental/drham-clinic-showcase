#!/usr/bin/env bash
# 고정된 메신저 이미지 받기(ops/release/messenger.pin). 릴리스 CI(ci-release.sh)가 꾸러미를 만들기 전에 부른다.
#
#   ops/release/fetch-messenger.sh --out 폴더 [--pin 파일] [--from-file 묶음.tar.gz] [--rehearsal]
#
# 고정값(MESSENGER_VERSION)이 비어 있으면 아무것도 받지 않고 0 — 메신저 없이 꾸러미를 만든다(서버에서 메신저 꺼짐).
# 기본(MESSENGER_IMAGE_REF가 있으면): GHCR에서 docker pull(워크플로가 GITHUB_TOKEN·packages: read로 미리 docker login).
#   받은 이미지 ID = MESSENGER_IMAGE_ID, (적혀 있으면) 저장소 digest = MESSENGER_IMAGE_DIGEST 인지 확인하고
#   dental-messenger-app:<판>으로 docker save | gzip → <폴더>/dental-messenger-app-<판>.tar.gz.
# 예비(MESSENGER_IMAGE_REF가 비어 있으면): 메신저 저장소 릴리스 파일(gh, GH_TOKEN)을 받아 MESSENGER_SHA256으로 확인.
# --from-file: 시험·수동용 — 받지 않고 그 묶음 파일을 쓴다(MESSENGER_SHA256·이미지 ID 확인).
# 받지 못하거나(권한 없음 포함) 값이 다르면 1(릴리스 멈춤). --rehearsal(CI 리허설)일 때만 받지 못하면 경고하고 메신저 없이 0.
# 성공하면 <폴더>/messenger-fetched.env에 MESSENGER_VERSION·MESSENGER_IMAGE(묶음 경로)·MESSENGER_SHA256(묶음)을 적는다.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
pin="$HERE/messenger.pin" out="" from_file="" rehearsal=""
while [ $# -gt 0 ]; do
  case "$1" in
    --out) out="${2:-}"; shift 2 ;;
    --pin) pin="${2:-}"; shift 2 ;;
    --from-file) from_file="${2:-}"; shift 2 ;;
    --rehearsal) rehearsal=1; shift ;;
    *) echo "사용법: fetch-messenger.sh --out 폴더 [--pin 파일] [--from-file 묶음.tar.gz] [--rehearsal]" >&2; exit 2 ;;
  esac
done
{ [ -n "$out" ] && [ -f "$pin" ]; } || { echo "인자가 모자랍니다(--out, 고정 파일 $pin)" >&2; exit 2; }
pin_value() { sed -n "s/^$1=//p" "$pin" | head -n 1 | tr -d '[:space:]'; }
version="$(pin_value MESSENGER_VERSION)"
if [ -z "$version" ]; then
  echo "메신저: 고정된 판 없음 — 메신저 없이 꾸러미를 만듭니다(서버에서 메신저 꺼짐)."
  exit 0
fi
repo="$(pin_value MESSENGER_REPO)" tag="$(pin_value MESSENGER_TAG)" asset="$(pin_value MESSENGER_ASSET)" sha="$(pin_value MESSENGER_SHA256)"
image_id="$(pin_value MESSENGER_IMAGE_ID)" image_ref="$(pin_value MESSENGER_IMAGE_REF)" image_digest="$(pin_value MESSENGER_IMAGE_DIGEST)"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$ ]] || { echo "MESSENGER_VERSION 형식: 0.1.0" >&2; exit 1; }
[[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "MESSENGER_IMAGE_ID는 sha256:<64자>여야 합니다" >&2; exit 1; }
[ -z "$image_digest" ] || [[ "$image_digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "MESSENGER_IMAGE_DIGEST는 비우거나 sha256:<64자>" >&2; exit 1; }
image="dental-messenger-app:$version"
mkdir -p "$out"

# 받지 못함: 진짜 릴리스는 멈춤, 리허설만 경고 후 메신저 없이
cannot_fetch() {
  if [ -n "$rehearsal" ]; then
    echo "::warning::메신저: $1 — 리허설이라 메신저 $version 없이 꾸러미를 만듭니다(진짜 릴리스는 멈춤)."
    exit 0
  fi
  echo "메신저 $version: $1. 릴리스를 멈춥니다." >&2
  exit 1
}
# docker save 묶음(manifest.json) 안 이미지 ID·태그 확인
check_bundle() {
  local manifest
  manifest="$(tar -xzOf "$1" manifest.json 2>/dev/null || true)"
  grep -qF "\"Config\":\"blobs/sha256/${image_id#sha256:}\"" <<<"$manifest" ||
    { echo "메신저 묶음의 이미지 ID가 고정값($image_id)과 다릅니다. 릴리스를 멈춥니다." >&2; rm -f "$1"; exit 1; }
  grep -qF "\"$image\"" <<<"$manifest" ||
    { echo "메신저 묶음 안 이미지 태그가 $image 이 아닙니다." >&2; rm -f "$1"; exit 1; }
}
check_sha() {
  [[ "$sha" =~ ^[0-9a-f]{64}$ ]] || { echo "MESSENGER_SHA256이 64자 16진수가 아닙니다" >&2; exit 1; }
  [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$sha" ] ||
    { echo "메신저 묶음 체크섬이 고정값과 다릅니다($(basename "$1")). 릴리스를 멈춥니다." >&2; rm -f "$1"; exit 1; }
}

if [ -n "$from_file" ] || [ -z "$image_ref" ]; then
  [[ "$asset" =~ ^[A-Za-z0-9._-]+\.tar\.gz$ ]] || { echo "MESSENGER_ASSET은 .tar.gz 파일 이름이어야 합니다" >&2; exit 1; }
  file="$out/$asset"
  if [ -n "$from_file" ]; then
    cp "$from_file" "$file"
  else
    { [ -n "$repo" ] && [ -n "$tag" ]; } || { echo "MESSENGER_REPO·MESSENGER_TAG가 비어 있습니다" >&2; exit 1; }
    [ -n "${GH_TOKEN:-}" ] || cannot_fetch "릴리스 파일을 받을 GH_TOKEN이 비어 있음(MESSENGER_IMAGE_REF도 비어 있음)"
    command -v gh >/dev/null || { echo "gh가 없습니다" >&2; exit 1; }
    gh release download "$tag" -R "$repo" -p "$asset" -D "$out" --clobber || cannot_fetch "릴리스 $repo $tag 의 $asset 을 받지 못함(GH_TOKEN 권한?)"
  fi
  check_sha "$file"
  check_bundle "$file"
  how="릴리스 파일 $asset, 체크섬·이미지 ID 확인"
else
  command -v docker >/dev/null || { echo "docker가 없습니다" >&2; exit 1; }
  # digest가 있으면 digest로 받는다(태그가 바뀌어도 같은 것). 비교는 이미지 ID로(GHCR 올릴 때 층을 다시 압축해 묶음 sha256과는 다름)
  # 주소가 이미 @sha256: 이면 그 주소로 받는다. 태그가 있으면 digest를 붙여 받는다.
  if [[ "$image_ref" =~ ^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$ ]]; then
    pull_ref="$image_ref"
    ref_digest="${image_ref##*@}"
    if [ -n "$image_digest" ] && [ "$ref_digest" != "$image_digest" ]; then
      echo "MESSENGER_IMAGE_REF의 digest가 MESSENGER_IMAGE_DIGEST와 다릅니다. 릴리스를 멈춥니다." >&2
      exit 1
    fi
  elif [[ "$image_ref" =~ ^ghcr\.io/[a-z0-9._/-]+:[A-Za-z0-9._-]+$ ]]; then
    pull_ref="$image_ref"
    [ -z "$image_digest" ] || pull_ref="${image_ref%:*}@$image_digest"
  else
    echo "MESSENGER_IMAGE_REF 형식: ghcr.io/소유자/이름:태그 또는 ghcr.io/소유자/이름@sha256:<64자>" >&2
    exit 1
  fi
  docker pull -q --platform linux/amd64 "$pull_ref" >/dev/null ||
    cannot_fetch "$pull_ref 를 받지 못함 — 워크플로 packages: read 권한·docker login ghcr.io, 또는 패키지가 이 저장소에 읽기 권한을 주었는지 확인"
  got_id="$(docker image inspect -f '{{.Id}}' "$pull_ref")"
  # containerd 이미지 저장소(러너 docker 기본값 변경)에서는 .Id가 manifest digest로 나온다. 그 경우 고정 digest와 같아야 하고,
  # 이미지 ID(config)는 아래 docker save 묶음에서 check_bundle이 다시 확인한다.
  [ "$got_id" = "$image_id" ] || { [ -n "$image_digest" ] && [ "$got_id" = "$image_digest" ]; } || { echo "GHCR 이미지 ID($got_id)가 고정값($image_id)과 다릅니다. 릴리스를 멈춥니다." >&2; exit 1; }
  [ "$(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$pull_ref")" = linux/amd64 ] || { echo "GHCR 이미지가 linux/amd64가 아닙니다" >&2; exit 1; }
  if [ -z "$image_digest" ]; then
    echo "::warning::메신저: MESSENGER_IMAGE_DIGEST가 비어 있음 — 태그로 받아 이미지 ID로만 확인했습니다."
  fi
  docker tag "$pull_ref" "$image"
  file="$out/dental-messenger-app-$version.tar.gz"
  docker save "$image" | gzip -n >"$file"
  check_bundle "$file"
  sha="$(sha256sum "$file" | cut -d' ' -f1)"
  how="GHCR $pull_ref, 이미지 ID 확인"
fi
printf 'MESSENGER_VERSION=%s\nMESSENGER_IMAGE=%s\nMESSENGER_SHA256=%s\n' "$version" "$file" "$sha" >"$out/messenger-fetched.env"
echo "메신저: $image ($how)"
