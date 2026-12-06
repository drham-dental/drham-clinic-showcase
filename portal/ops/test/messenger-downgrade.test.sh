#!/usr/bin/env bash
# 메신저 판 하향 방지(리뷰 수정 1차 PR-6): 꾸러미 판이 지금 돌고 있는 메신저보다 낮으면 불러오기 전에 멈춘다.
# 명시 플래그(MESSENGER_ALLOW_DOWNGRADE=1, update.sh --allow-messenger-downgrade)가 있을 때만 진행. 가짜 docker 만 쓴다.
set -euo pipefail

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT

passed=0
ok() { passed=$((passed + 1)); printf '  통과  %s\n' "$1"; }
fail() { printf '  실패  %s\n' "$1" >&2; exit 1; }

echo "메신저 판 하향 방지 시험"

mkdir -p "$W/bin" "$W/bundle/messenger"
LOG="$W/docker.log"
cat >"$W/bin/docker" <<EOF
#!/usr/bin/env bash
echo "docker \$*" >>'$LOG'
case "\$1" in
  ps) [ -n "\${RUNNING:-}" ] && printf '%s\n' "\$RUNNING"; exit 0 ;;
  load) cat >/dev/null; exit 0 ;;
  image) exit 0 ;;
esac
exit 0
EOF
chmod +x "$W/bin/docker"
export PATH="$W/bin:$PATH"

bundle() {
  printf '%s' "$1" >"$W/bundle/messenger/VERSION"
  printf 'fake-image' | gzip -c >"$W/bundle/messenger/dental-messenger-app.tar.gz"
  (cd "$W/bundle/messenger" && sha256sum dental-messenger-app.tar.gz >dental-messenger-app.tar.gz.sha256)
}

# lib 를 불러 inst_messenger_load 를 그대로 부른다(install.sh·update.sh 가 부르는 함수)
load() {
  bash -c 'set -euo pipefail; . "$1/lib/keys.sh"; . "$1/lib/common.sh"; . "$1/lib/install.sh"; inst_messenger_load "$2"' _ "$OPS" "$W/bundle"
}

# 판 비교: 0.2.9 < 0.2.10(사전순이 아님)
bash -c '. "$1/lib/keys.sh"; . "$1/lib/common.sh"; . "$1/lib/install.sh"; inst_version_lt 0.2.9 0.2.10 && ! inst_version_lt 0.2.10 0.2.9 && ! inst_version_lt 0.2.22 0.2.22' _ "$OPS" ||
  fail "판 비교가 틀림"
ok "판 비교(0.2.9 < 0.2.10, 같은 판은 낮지 않음)"

# 1) 지금 0.2.22 가 도는데 꾸러미가 0.2.21 → 멈춤, docker load 를 부르지 않음
export RUNNING='dental-messenger-app:0.2.22'
bundle 0.2.21
: >"$LOG"
if out="$(load 2>&1)"; then fail "낮은 판인데 멈추지 않음: $out"; fi
printf '%s' "$out" | grep -F '원내 메신저 판을 낮출 수 없습니다(지금 0.2.22, 꾸러미 0.2.21)' >/dev/null || fail "안내 문구 없음: $out"
printf '%s' "$out" | grep -F -- '--allow-messenger-downgrade' >/dev/null || fail "플래그 안내 없음: $out"
if grep -F 'docker load' "$LOG" >/dev/null; then fail "멈췄는데 이미지를 불러옴"; fi
ok "낮은 판 설치는 불러오기 전에 멈추고 플래그를 안내"

# 2) 같은 판·높은 판은 그대로 진행
for v in 0.2.22 0.2.23 0.3.0; do
  bundle "$v"
  : >"$LOG"
  load >/dev/null 2>&1 || fail "$v 를 막음"
  grep -F 'docker load' "$LOG" >/dev/null || fail "$v 를 불러오지 않음"
done
ok "같은 판·높은 판은 진행"

# 3) 명시 플래그가 있으면 경고만 하고 진행
bundle 0.2.21
: >"$LOG"
out="$(MESSENGER_ALLOW_DOWNGRADE=1 load 2>&1)" || fail "플래그가 있는데 멈춤: $out"
printf '%s' "$out" | grep -F '원내 메신저 판을 낮춥니다(지금 0.2.22 → 꾸러미 0.2.21' >/dev/null || fail "경고 없음: $out"
grep -F 'docker load' "$LOG" >/dev/null || fail "플래그가 있는데 불러오지 않음"
ok "MESSENGER_ALLOW_DOWNGRADE=1 이면 경고 후 진행"

# 4) 메신저가 돌고 있지 않으면(첫 설치·꺼진 판) 비교하지 않음
unset RUNNING
bundle 0.2.1
load >/dev/null 2>&1 || fail "돌고 있는 메신저가 없는데 막음"
ok "돌고 있는 메신저가 없으면 막지 않음"

# 5) update.sh 가 플래그를 받는다
grep -F -- '= --allow-messenger-downgrade ]; then export MESSENGER_ALLOW_DOWNGRADE=1' "$OPS/update.sh" >/dev/null || fail "update.sh 에 플래그 없음"
ok "update.sh --allow-messenger-downgrade"

echo "결과: ${passed}개 통과"
