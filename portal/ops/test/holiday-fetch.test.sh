#!/usr/bin/env bash
# 공휴일은 호스트만 정해진 주소에서 받는다. 앱 바깥 연결은 열지 않는다.
# update.sh는 dental-holiday-fetch.timer만 켜고, dental-lan-presence.timer는 건드리지 않는다.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fail() { printf '실패: %s\n' "$*" >&2; exit 1; }

grep -q 'systemctl enable --now dental-holiday-fetch.timer' "$HERE/update.sh" || fail "update.sh가 공휴일 타이머를 켜지 않음"
if grep -E 'systemctl .*dental-lan-presence' "$HERE/update.sh"; then
  fail "update.sh가 dental-lan-presence를 켜거나 끔(운영자가 둔 상태 그대로)"
fi
grep -q 'dental-holiday-fetch.timer' "$HERE/lib/install.sh" || fail "설치 단위에 공휴일 타이머 없음"
# shellcheck disable=SC2016 # $DOCKER_NETS 는 nft 규칙 안의 글자 그대로다
grep -q 'ip saddr $DOCKER_NETS counter drop' "$HERE/lib/install.sh" || fail "앱 컨테이너 나가기 차단이 빠짐"
grep -q '/var/lib/dental/holidays:/var/lib/dental/holidays:ro' "$HERE/compose.yml" || fail "읽기 전용 마운트 없음"
grep -q 'HOLIDAY_FETCH_NETWORK: "0"' "$HERE/compose.yml" || fail "앱 네트워크 받기가 기본으로 켜져 있음"
! grep -q 'KASI_HOLIDAY_API_KEY' "$HERE/compose.yml" || fail "앱 환경에 특일정보 키를 넣음"

grep -q 'OnBootSec=2min' "$HERE/systemd/dental-holiday-fetch.timer" || fail "부팅 실행 없음"
grep -q 'OnCalendar=Mon \*-\*-\* 03:10:00 Asia/Seoul' "$HERE/systemd/dental-holiday-fetch.timer" || fail "매주 시각 없음"
grep -q 'RandomizedDelaySec=15min' "$HERE/systemd/dental-holiday-fetch.timer" || fail "흩뿌리기 없음"
grep -q 'calendar.google.com/calendar/ical/ko.south_korea' "$HERE/holiday-fetch.sh" || fail "구글 주소가 스크립트에 없음"
grep -q 'apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo' "$HERE/holiday-fetch.sh" || fail "특일정보 주소가 스크립트에 없음"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin" "$WORK/feed"
LOG="$WORK/curl.log"
cat >"$WORK/bin/curl" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$CURL_LOG"
url=""
prev=""
for a in "$@"; do
  case "$prev" in
    --data-urlencode) printf 'data %s\n' "$a" >>"$CURL_LOG" ;;
  esac
  prev="$a"
  case "$a" in
    https://*) url="$a" ;;
  esac
done
case "$url" in
  *calendar.google.com/calendar/ical/ko.south_korea*)
    cat >"$WORK_FEED/part.ics" <<'ICS'
BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280101
SUMMARY:신정
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280206
SUMMARY:설날
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280301
SUMMARY:삼일절
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280505
SUMMARY:어린이날
END:VEVENT
END:VCALENDAR
ICS
    # curl -o dest 를 흉내: 마지막 -o 다음 경로에 쓴다
    out=""
    prev=""
    for a in "$@"; do
      if [ "$prev" = -o ]; then out="$a"; fi
      prev="$a"
    done
    cp "$WORK_FEED/part.ics" "$out"
    printf '%s' "$url"
    exit 0
    ;;
  *example.invalid*)
    printf 'no\n' >"${2:-/dev/null}"
    exit 22
    ;;
  *)
    printf 'blocked %s\n' "$url" >>"$CURL_LOG"
    exit 22
    ;;
esac
EOF
# The fake curl above is too brittle with -o parsing mixed in python. Rewrite simply below.
cat >"$WORK/bin/curl" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$CURL_LOG"
out=""
prev=""
url=""
for a in "$@"; do
  if [ "$prev" = -o ]; then out="$a"; fi
  case "$a" in
    https://*) url="$a" ;;
  esac
  prev="$a"
done
case "$url" in
  *calendar.google.com/calendar/ical/ko.south_korea*)
    cat >"$out" <<'ICS'
BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280101
SUMMARY:신정
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280206
SUMMARY:설날
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280301
SUMMARY:삼일절
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280505
SUMMARY:어린이날
END:VEVENT
END:VCALENDAR
ICS
    printf '%s' "$url"
    exit 0
    ;;
  *apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo*)
    cat >"$out" <<'JSON'
{"response":{"header":{"resultCode":"00"},"body":{"items":{"item":[
  {"dateName":"신정","isHoliday":"Y","locdate":20280101},
  {"dateName":"설날","isHoliday":"Y","locdate":20280206},
  {"dateName":"삼일절","isHoliday":"Y","locdate":20280301},
  {"dateName":"어린이날","isHoliday":"Y","locdate":20280505},
  {"dateName":"현충일","isHoliday":"Y","locdate":20280606},
  {"dateName":"추석","isHoliday":"Y","locdate":20280914}
]},"totalCount":6}}}
JSON
    printf '%s' "$url"
    exit 0
    ;;
  *)
    printf 'blocked %s\n' "$url" >>"$CURL_LOG"
    exit 22
    ;;
esac
EOF
chmod 755 "$WORK/bin/curl"

CURL_LOG="$LOG" WORK_FEED="$WORK/feed" PATH="$WORK/bin:$PATH" HOLIDAY_HTTPS_PROXY='' \
  HOLIDAY_FEED_DIR="$WORK/feed" KASI_HOLIDAY_KEY_FILE="$WORK/no-such-key" \
  "$HERE/holiday-fetch.sh" || fail "키 없이 구글 달력 받기 실패"
[ -s "$WORK/feed/google.ics" ] || fail "google.ics 없음"
grep -q 'BEGIN:VCALENDAR' "$WORK/feed/google.ics" || fail "ics가 아님"
grep -q 'calendar.google.com/calendar/ical/ko.south_korea' "$LOG" || fail "구글 주소를 안 부름"
if grep -q 'blocked ' "$LOG"; then fail "다른 주소를 부름: $(cat "$LOG")"; fi
[ ! -e "$WORK/feed/data-go-kr.json" ] || fail "키 없이 특일정보 파일을 만듦"

# 깨진 응답은 기존 파일을 바꾸지 않는다
cp "$WORK/feed/google.ics" "$WORK/feed/good.ics"
cat >"$WORK/bin/curl" <<'EOF'
#!/bin/sh
out=""
prev=""
for a in "$@"; do
  if [ "$prev" = -o ]; then out="$a"; fi
  prev="$a"
done
printf '안녕하세요 관측일만 있습니다\n' >"$out"
printf '%s' 'https://calendar.google.com/calendar/ical/ko.south_korea%23holiday%40group.v.calendar.google.com/public/basic.ics'
exit 0
EOF
chmod 755 "$WORK/bin/curl"
stamp="$(cksum "$WORK/feed/google.ics")"
PATH="$WORK/bin:$PATH" HOLIDAY_HTTPS_PROXY='' HOLIDAY_FEED_DIR="$WORK/feed" \
  KASI_HOLIDAY_KEY_FILE="$WORK/no-such-key" "$HERE/holiday-fetch.sh" && fail "잘못된 달력을 성공으로 봄"
[ "$(cksum "$WORK/feed/google.ics")" = "$stamp" ] || fail "잘못된 응답이 기존 파일을 덮어씀"

# 키 파일이 있으면 특일정보만 추가로, 다른 주소는 없음
printf 'fake-key-value' >"$WORK/key"
chmod 600 "$WORK/key"
cat >"$WORK/bin/curl" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$CURL_LOG"
out=""
prev=""
url=""
for a in "$@"; do
  if [ "$prev" = -o ]; then out="$a"; fi
  case "$a" in https://*) url="$a" ;; esac
  prev="$a"
done
case "$url" in
  *calendar.google.com/calendar/ical/ko.south_korea*)
    cat >"$out" <<'ICS'
BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280101
SUMMARY:신정
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280301
SUMMARY:삼일절
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20280505
SUMMARY:어린이날
END:VEVENT
END:VCALENDAR
ICS
    printf '%s' "$url"
    ;;
  *apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo*)
    cat >"$out" <<'JSON'
{"response":{"header":{"resultCode":"00"},"body":{"items":{"item":[
  {"dateName":"신정","isHoliday":"Y","locdate":20280101},
  {"dateName":"설날","isHoliday":"Y","locdate":20280206},
  {"dateName":"삼일절","isHoliday":"Y","locdate":20280301},
  {"dateName":"어린이날","isHoliday":"Y","locdate":20280505},
  {"dateName":"현충일","isHoliday":"Y","locdate":20280606},
  {"dateName":"추석","isHoliday":"Y","locdate":20280914}
]},"totalCount":6}}}
JSON
    printf '%s' "$url"
    ;;
  *)
    printf 'blocked %s\n' "$url" >>"$CURL_LOG"
    exit 22
    ;;
esac
EOF
chmod 755 "$WORK/bin/curl"
: >"$LOG"
PATH="$WORK/bin:$PATH" HOLIDAY_HTTPS_PROXY='' HOLIDAY_FEED_DIR="$WORK/feed" \
  KASI_HOLIDAY_KEY_FILE="$WORK/key" CURL_LOG="$LOG" "$HERE/holiday-fetch.sh" || fail "키 있을 때 받기 실패"
[ -s "$WORK/feed/data-go-kr.json" ] || fail "특일정보 파일 없음"
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert "신정" in json.dumps(d,ensure_ascii=False)' "$WORK/feed/data-go-kr.json"
grep -q 'serviceKey=fake-key-value' "$LOG" || fail "키를 특일정보에 안 넘김"
if grep -q 'blocked ' "$LOG"; then fail "다른 주소를 부름: $(cat "$LOG")"; fi
# 받은 파일에 키 문자열이 들어가면 안 된다
if grep -q 'fake-key-value' "$WORK/feed/google.ics" "$WORK/feed/data-go-kr.json"; then fail "키 값이 공휴일 파일에 들어감"; fi

# 644로 다른 사용자가 키를 읽으면 특일정보는 건너뛴다
chmod 644 "$WORK/key"
rm -f "$WORK/feed/data-go-kr.json"
PATH="$WORK/bin:$PATH" HOLIDAY_HTTPS_PROXY='' HOLIDAY_FEED_DIR="$WORK/feed" \
  KASI_HOLIDAY_KEY_FILE="$WORK/key" CURL_LOG="$LOG" "$HERE/holiday-fetch.sh" || fail "열린 키 파일 때 구글만이라도 실패"
[ ! -e "$WORK/feed/data-go-kr.json" ] || fail "열린 키 파일인데 특일정보를 받음"

printf '통과: 호스트 공휴일 받기\n'
