#!/usr/bin/env bash
# 공식 공휴일을 호스트에서만 받아 /var/lib/dental/holidays 에 둔다.
# 앱 컨테이너는 이 폴더를 읽기 전용으로 본다. 앱의 바깥 연결은 열지 않는다.
# 받는 주소는 아래 두 개뿐(구글 한국 공휴일 달력, 키가 있으면 특일정보).
#
#   sudo ops/holiday-fetch.sh
# 키 파일(없어도 됨): /etc/dental/kasi-holiday-api.key (root 600)
# 프록시: 기본 http://127.0.0.1:8888 (허용 목록). 비우면 프록시 없이(시험).
set -euo pipefail

DIR="${HOLIDAY_FEED_DIR:-/var/lib/dental/holidays}"
KEY_FILE="${KASI_HOLIDAY_KEY_FILE:-/etc/dental/kasi-holiday-api.key}"
# 비어 있지 않게 기본값을 주되, 빈 문자열을 넘기면 프록시를 쓰지 않는다.
PROXY="${HOLIDAY_HTTPS_PROXY-http://127.0.0.1:8888}"
MAX_BYTES=1048576
GOOGLE_URL='https://calendar.google.com/calendar/ical/ko.south_korea%23holiday%40group.v.calendar.google.com/public/basic.ics'
DATA_URL='https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo'

say() { printf '[공휴일] %s\n' "$*"; }

allowed_url() {
  case "$1" in
    "$GOOGLE_URL"|"$DATA_URL") return 0 ;;
    *) return 1 ;;
  esac
}

fetch_to() {
  local url="$1" dest="$2"
  local args=(-fsS --proto '=https' --tlsv1.2 --max-time 20 --max-redirs 2 --location)
  local effective
  allowed_url "$url" || { say "허용되지 않은 주소라 받지 않습니다."; return 1; }
  if [ -n "$PROXY" ]; then args+=(-x "$PROXY"); fi
  if ! effective="$(timeout 25 curl "${args[@]}" -o "$dest" -w '%{url_effective}' "$url")"; then
    rm -f "$dest"
    return 1
  fi
  case "$effective" in
    https://calendar.google.com/*|https://apis.data.go.kr/B090041/*) ;;
    *) rm -f "$dest"; say "다른 주소로 넘어가 버렸습니다."; return 1 ;;
  esac
  local size
  size="$(wc -c <"$dest" | tr -d ' ')"
  if [ "$size" -lt 40 ] || [ "$size" -gt "$MAX_BYTES" ]; then
    rm -f "$dest"
    say "받은 파일 크기가 범위 밖입니다(${size}바이트)."
    return 1
  fi
}

ics_ok() {
  local f="$1" n
  grep -q 'BEGIN:VCALENDAR' "$f" && grep -q 'BEGIN:VEVENT' "$f" || return 1
  n="$(grep -cE 'SUMMARY[:;].*(신정|설날|삼일절|어린이날|현충일|광복절|개천절|한글날|추석|기독탄신일|크리스마스|제헌절|노동절|근로자|부처님)' "$f" || true)"
  [ "${n:-0}" -ge 3 ]
}

publish() {
  local src="$1" name="$2"
  mkdir -p "$DIR"
  chmod 755 "$DIR"
  mv -f "$src" "$DIR/$name"
  chmod 644 "$DIR/$name"
}

fetch_google() {
  local tmp
  tmp="$(mktemp)"
  if fetch_to "$GOOGLE_URL" "$tmp" && ics_ok "$tmp"; then
    publish "$tmp" google.ics
    say "구글 한국 공휴일 달력을 넣었습니다."
    return 0
  fi
  rm -f "$tmp"
  say "구글 달력을 받지 못했습니다. 기존 파일은 그대로 둡니다."
  return 1
}

key_ok() {
  [ -s "$KEY_FILE" ] || return 1
  local mode
  mode="$(stat -c '%a' "$KEY_FILE")"
  if [ $((8#$mode & 8#044)) -ne 0 ]; then
    say "키 파일을 다른 사용자도 읽을 수 있어 특일정보는 받지 않습니다($KEY_FILE 을 600으로)."
    return 1
  fi
}

json_ok() {
  python3 - "$1" <<'PY'
import json, sys
path = sys.argv[1]
data = json.load(open(path, encoding='utf-8'))
body = data.get('response', {}).get('body', {})
raw = (body.get('items') or {}).get('item')
if raw is None or raw == '':
    items = []
elif isinstance(raw, list):
    items = raw
else:
    items = [raw]
names = []
for item in items:
    if str(item.get('isHoliday', '')).upper() != 'Y':
        continue
    name = str(item.get('dateName', ''))
    loc = ''.join(ch for ch in str(item.get('locdate', '')) if ch.isdigit())
    if len(loc) < 8 or not name.strip():
        continue
    names.append(name)
need = ('신정', '설날', '삼일절', '어린이날', '현충일', '추석', '한글날', '광복절', '개천절', '제헌절')
hit = sum(1 for stem in need if any(stem in name for name in names))
if hit < 3 or len(names) < 5:
    sys.exit(1)
PY
}

fetch_data_go() {
  local key year month dir part merged now next size args
  key="$(tr -d '[:space:]' <"$KEY_FILE")"
  [ -n "$key" ] || return 1
  now="$(TZ=Asia/Seoul date +%Y)"
  next="$((now + 1))"
  dir="$(mktemp -d)"
  merged="$(mktemp)"
  for year in "$now" "$next"; do
    for month in 01 02 03 04 05 06 07 08 09 10 11 12; do
      part="$dir/${year}-${month}.json"
      args=(-fsS --proto '=https' --tlsv1.2 --max-time 20 --max-redirs 2 --get
        --data-urlencode "solYear=${year}" --data-urlencode "solMonth=${month}"
        --data-urlencode "_type=json" --data-urlencode "numOfRows=100"
        --data-urlencode "serviceKey=${key}" -o "$part" -w '%{url_effective}')
      if [ -n "$PROXY" ]; then args+=(-x "$PROXY"); fi
      if timeout 25 curl "${args[@]}" "$DATA_URL" | grep -q '^https://apis.data.go.kr/B090041/'; then
        size="$(wc -c <"$part" | tr -d ' ')"
        if [ "$size" -gt "$MAX_BYTES" ]; then rm -f "$part"; fi
      else
        rm -f "$part"
      fi
    done
  done
  if ! python3 - "$dir" "$merged" <<'PY'
import json, sys
from pathlib import Path
src, dest = Path(sys.argv[1]), Path(sys.argv[2])
items = []
for path in sorted(src.glob('*.json')):
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except json.JSONDecodeError:
        continue
    code = str(data.get('response', {}).get('header', {}).get('resultCode', ''))
    if code and code != '00':
        continue
    raw = (data.get('response', {}).get('body', {}).get('items') or {}).get('item')
    if raw is None or raw == '':
        continue
    items.extend(raw if isinstance(raw, list) else [raw])
out = {'response': {'header': {'resultCode': '00'}, 'body': {'items': {'item': items}, 'totalCount': len(items)}}}
dest.write_text(json.dumps(out, ensure_ascii=False), encoding='utf-8')
PY
  then
    rm -rf "$dir" "$merged"
    return 1
  fi
  rm -rf "$dir"
  if json_ok "$merged"; then
    publish "$merged" data-go-kr.json
    say "특일정보 공휴일을 넣었습니다."
    return 0
  fi
  rm -f "$merged"
  say "특일정보 응답이 공휴일 목록으로 보이지 않습니다. 기존 파일은 그대로 둡니다."
  return 1
}

mkdir -p "$DIR"
chmod 755 "$DIR"
google_ok=0
data_ok=0
if fetch_google; then google_ok=1; fi
if key_ok && fetch_data_go; then data_ok=1; fi
if [ "$google_ok" = 1 ] || [ "$data_ok" = 1 ]; then
  exit 0
fi
say "새로 받은 공휴일이 없습니다."
exit 1
