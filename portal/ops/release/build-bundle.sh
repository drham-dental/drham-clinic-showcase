#!/usr/bin/env bash
# 릴리스 꾸러미 만들기 (ToDo 7.1). 개발 PC·CI에서 실행 → dental-<판>.tar 하나 → 원장 PC에서 받아 USB로 서버에.
#
#   ops/release/build-bundle.sh --version 1.0.0 --key 서명열쇠.pem [--out dist] [--images "dental-app:1.0.0 postgres:18.6 caddy:2.11.7-alpine"]
#   ops/release/build-bundle.sh --version 1.0.0 --key 서명열쇠.pem --no-images      (시험용: 이미지 빼고)
#   ... --expect-pub ops/release/release-signing.pub   서명 열쇠가 저장소의 운영 공개키와 짝이 아니면 멈춤(릴리스 CI가 씀)
#   ... --messenger-image 묶음.tar.gz --messenger-version 0.1.0   원내 메신저 이미지(docker save | gzip)를 함께 넣음(없으면 메신저 꺼짐)
#
# 꾸러미 안(dental-<판>/):
#   install                 런처(서명·체크섬 확인 → ops/install.sh) — ops/release/launch.sh
#   VERSION compose.yml caddy/ ops/(시험 폴더 제외) docs/(설치·업데이트 설명서)
#   images.tar              Docker 이미지 3개(앱 dental-app:<판>, DB postgres, Caddy) — amd64
#   messenger/              (있을 때만) 원내 메신저: VERSION, dental-messenger-app.tar.gz(이미지 dental-messenger-app:<메신저 판>),
#                           dental-messenger-app.tar.gz.sha256 — install.sh·update.sh가 불러 메신저를 켠다(ops/release/messenger.pin)
#   release-signing.pub     서명 공개키(처음 설치 때 서버에 고정)
#   SHA256SUMS(.sig)        모든 파일 체크섬 + Ed25519 서명
#
# 운영 서명 열쇠(Q23, 2026-10-26 원장 결정 "도장은 GitHub에 두고 자동으로 찍어"): 비밀 열쇠는 GitHub 환경 'release'의 비밀값
# RELEASE_SIGNING_KEY에만 있고(main에서만 씀), 공개키는 ops/release/release-signing.pub. 열쇠 형식(새로 만들 때 — ADR 007 §4):
#   openssl genpkey -algorithm ed25519 -out dental-release.key && openssl pkey -in dental-release.key -pubout -out dental-release.pub
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPS="$(cd "$HERE/.." && pwd)"
REPO="$(cd "$OPS/.." && pwd)"

version="" key="" out="$REPO/dist" images="" expect_pub=""
no_images=0 messenger_image="" messenger_version=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="${2:-}"; shift 2 ;;
    --key) key="${2:-}"; shift 2 ;;
    --out) out="${2:-}"; shift 2 ;;
    --images) images="${2:-}"; shift 2 ;;
    --no-images) no_images=1; shift ;;
    --expect-pub) expect_pub="${2:-}"; shift 2 ;;
    --messenger-image) messenger_image="${2:-}"; shift 2 ;;
    --messenger-version) messenger_version="${2:-}"; shift 2 ;;
    *) echo "사용법: build-bundle.sh --version 1.0.0 --key 서명열쇠.pem [--out 폴더] [--images \"이미지 …\" | --no-images]" >&2; exit 2 ;;
  esac
done
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$ ]] || { echo "판 번호 형식: 1.0.0" >&2; exit 2; }
[ -f "$key" ] || { echo "서명 열쇠 파일이 없습니다: $key" >&2; exit 2; }
if [ -n "$expect_pub" ]; then
  [ -f "$expect_pub" ] || { echo "운영 공개키 파일이 없습니다: $expect_pub" >&2; exit 2; }
  cmp -s <(openssl pkey -in "$key" -pubout 2>/dev/null) "$expect_pub" ||
    { echo "서명 열쇠가 운영 공개키($expect_pub)와 짝이 아닙니다. 서명하지 않았습니다." >&2; exit 1; }
fi
if [ -n "$messenger_image$messenger_version" ]; then
  [ -f "$messenger_image" ] || { echo "메신저 이미지 묶음이 없습니다: $messenger_image" >&2; exit 2; }
  [[ "$messenger_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$ ]] || { echo "메신저 판 번호 형식: 0.1.0" >&2; exit 2; }
  # 묶음 안의 이미지 이름이 dental-messenger-app:<판>인지(서버가 이 이름으로 켠다)
  tar -xzOf "$messenger_image" manifest.json 2>/dev/null | grep -qF "\"dental-messenger-app:$messenger_version\"" ||
    { echo "메신저 묶음에 이미지 dental-messenger-app:$messenger_version 이 없습니다" >&2; exit 1; }
fi
images="${images:-dental-app:$version $(sed -n 's/^ *image: \(postgres:.*\)$/\1/p; s/^ *image: \(caddy:.*\)$/\1/p' "$OPS/compose.yml" | paste -sd' ' -)}"

name="dental-$version"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
B="$stage/$name"
mkdir -p "$B/ops" "$B/docs"
echo "$version" >"$B/VERSION"
cp -a "$OPS/compose.yml" "$OPS/caddy" "$B/"
(cd "$OPS" && tar --exclude=./test --exclude=./release/build-bundle.sh --exclude=./release/ci-release.sh --exclude=./release/fetch-messenger.sh --exclude=./release/messenger.pin -cf - .) | tar -x -C "$B/ops"
cp "$HERE/launch.sh" "$B/install"
chmod 755 "$B/install"
if [ -n "$messenger_image" ]; then
  mkdir -p "$B/messenger"
  echo "$messenger_version" >"$B/messenger/VERSION"
  cp "$messenger_image" "$B/messenger/dental-messenger-app.tar.gz"
  (cd "$B/messenger" && sha256sum dental-messenger-app.tar.gz >dental-messenger-app.tar.gz.sha256)
  echo "메신저 포함: dental-messenger-app:$messenger_version"
fi
# 원장용 설명서(9.1~9.5가 완성되면 PDF로 함께) — 지금은 설치 설명서 초안
find "$REPO/docs" -maxdepth 1 -name '설치설명서*.md' -exec cp {} "$B/docs/" \;
openssl pkey -in "$key" -pubout -out "$B/release-signing.pub"

if [ "$no_images" -eq 0 ]; then
  echo "이미지 저장: $images"
  # DB·Caddy처럼 받아 쓰는 이미지가 이 PC에 없으면 먼저 받는다(앱 이미지는 미리 빌드해 둬야 함)
  for img in $images; do
    docker image inspect "$img" >/dev/null 2>&1 && continue
    case "$img" in
      dental-app:*) echo "앱 이미지 $img 가 없습니다. 먼저 docker build 하세요." >&2; exit 1 ;;
      *) docker pull -q "$img" >/dev/null ;;
    esac
  done
  # shellcheck disable=SC2086 # 이미지 이름 여러 개
  docker save -o "$B/images.tar" $images
fi

(cd "$B" && find . -type f | sort | xargs -d '\n' sha256sum) >"$stage/SHA256SUMS"
mv "$stage/SHA256SUMS" "$B/SHA256SUMS"
openssl pkeyutl -sign -inkey "$key" -rawin -in "$B/SHA256SUMS" -out "$B/SHA256SUMS.sig"

mkdir -p "$out"
tar -C "$stage" -cf "$out/$name.tar" "$name"
sha256sum "$out/$name.tar" | sed "s|$out/||" >"$out/$name.tar.sha256"
fp="$(openssl pkey -pubin -in "$B/release-signing.pub" -outform DER | sha256sum | cut -c1-20 | fold -w4 | paste -sd- -)"
echo "꾸러미: $out/$name.tar ($(du -h "$out/$name.tar" | cut -f1)) — 서명 열쇠 지문 $fp"
