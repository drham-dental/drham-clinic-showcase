# shellcheck shell=bash
# 원내 NAS 공유 폴더 (ToDo 8.1~8.5). 백업 사본의 유일한 보관 위치(2026-10-21 원장 결정 — 클라우드 없음).
#
# 설정 파일 /etc/dental/backup-nas.env (root 600, install.sh 4단계에서 원장이 입력. NAS 백업에는 넣지 않음)
#   NAS_TYPE=smb | nfs | dir      dir = 이미 붙어 있는 폴더(시험·USB 디스크용)
#   NAS_HOST=192.0.2.20         NAS 내부 주소
#   NAS_PORT=445                  smb 445, nfs 2049(비우면 종류에 맞게)
#   NAS_SHARE=dental-backup       smb 공유 이름 또는 nfs 내보내기 경로(/volume1/dental-backup)
#   NAS_USER=… NAS_PASSWORD=… NAS_DOMAIN=…   smb 계정(nfs는 없음)
#   NAS_PATH=/mnt/usb/backup      dir 종류일 때 폴더
#
# 폴더 구조: daily/(매 회차) monthly/(달마다 마지막 것) yearly/(해마다 마지막 것). 파일은 age 암호화본과 .sha256 짝.
# 보관: daily 최근 30일(적어도 최근 3개는 남김), monthly 12개, yearly 3년(ToDo 8.2).

NAS_ENV="${NAS_ENV:-${DENTAL_ETC:-/etc/dental}/backup-nas.env}"
NAS_MOUNT="${NAS_MOUNT:-/mnt/dental-nas}"
NAS_DIR=""
NAS_MOUNTED_BY_US=0

nas_load() {
  [ -r "$NAS_ENV" ] || die "NAS 설정 파일($NAS_ENV)이 없습니다. install.sh 4단계에서 NAS 주소·계정을 입력해 주세요."
  local key value
  NAS_TYPE="" NAS_HOST="" NAS_PORT="" NAS_SHARE="" NAS_USER="" NAS_PASSWORD="" NAS_DOMAIN="" NAS_PATH=""
  # 값에 특수 문자가 있어도 안전하게: 실행(source)하지 않고 한 줄씩 읽는다
  while IFS='=' read -r key value || [ -n "$key" ]; do
    case "$key" in
      NAS_TYPE | NAS_HOST | NAS_PORT | NAS_SHARE | NAS_USER | NAS_PASSWORD | NAS_DOMAIN | NAS_PATH) printf -v "$key" '%s' "$value" ;;
    esac
  done <"$NAS_ENV"
  case "$NAS_TYPE" in
    smb) NAS_PORT="${NAS_PORT:-445}" ;;
    nfs) NAS_PORT="${NAS_PORT:-2049}" ;;
    dir) ;;
    *) die "NAS 종류(NAS_TYPE)가 올바르지 않습니다: '${NAS_TYPE}' — smb 또는 nfs" ;;
  esac
}

# NAS 주소·포트에 5초 안에 닿는지
nas_reachable() {
  [ "$NAS_TYPE" = dir ] && return 0
  # shellcheck disable=SC2016 # 주소·포트는 안쪽 bash의 $1·$2로 넘긴다
  timeout 5 bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$NAS_HOST" "$NAS_PORT" 2>/dev/null
}

nas_mount() {
  nas_load
  if [ "$NAS_TYPE" = dir ]; then
    NAS_DIR="$NAS_PATH"
  else
    nas_reachable || die "NAS에 연결할 수 없습니다(주소 $NAS_HOST, 포트 $NAS_PORT). NAS 전원·랜선·주소를 확인해 주세요."
    mkdir -p "$NAS_MOUNT"
    chmod 700 "$NAS_MOUNT"
    if ! mountpoint -q "$NAS_MOUNT"; then
      local err
      if [ "$NAS_TYPE" = smb ]; then
        local cred
        cred="$(umask 077 && mktemp "${WORK:-/dev/shm}/nas-cred.XXXXXX")"
        printf 'username=%s\npassword=%s\n' "$NAS_USER" "$NAS_PASSWORD" >"$cred"
        [ -n "$NAS_DOMAIN" ] && printf 'domain=%s\n' "$NAS_DOMAIN" >>"$cred"
        # cache=none: 복사한 뒤 체크섬을 서버(NAS)에서 다시 읽어 확인하기 위해
        err="$(mount -t cifs "//$NAS_HOST/$NAS_SHARE" "$NAS_MOUNT" \
          -o "credentials=$cred,port=$NAS_PORT,vers=3.0,uid=0,gid=0,dir_mode=0700,file_mode=0600,nosuid,nodev,noexec,cache=none" 2>&1)" ||
          { shred -u "$cred"; die "NAS 공유 폴더에 붙지 못했습니다(//$NAS_HOST/$NAS_SHARE): ${err:-원인 모름} — NAS 계정 비밀번호가 바뀌었으면 sudo ops/install.sh --nas 로 다시 입력"; }
        shred -u "$cred"
      else
        err="$(mount -t nfs4 "$NAS_HOST:$NAS_SHARE" "$NAS_MOUNT" -o "port=$NAS_PORT,proto=tcp,soft,timeo=150,retrans=3,noac,nosuid,nodev,noexec" 2>&1)" ||
          die "NAS 공유 폴더에 붙지 못했습니다($NAS_HOST:$NAS_SHARE): ${err:-원인 모름}"
      fi
      NAS_MOUNTED_BY_US=1
    fi
    NAS_DIR="$NAS_MOUNT"
  fi
  mkdir -p "$NAS_DIR/daily" "$NAS_DIR/monthly" "$NAS_DIR/yearly" 2>/dev/null ||
    die "NAS 폴더에 쓸 수 없습니다($NAS_DIR). NAS 계정의 쓰기 권한을 확인해 주세요."
}

nas_umount() {
  if [ "$NAS_MOUNTED_BY_US" -eq 1 ]; then
    umount "$NAS_MOUNT" 2>/dev/null || umount -l "$NAS_MOUNT" 2>/dev/null || true
    NAS_MOUNTED_BY_US=0
  fi
}

# 'free total' 바이트(호스트 감시 ops-agent.sh가 읽는 형식)
nas_space() {
  df -B1 --output=avail,size "$NAS_DIR" | tail -n 1 | awk '{ print $1, $2 }'
}

# 임시 이름으로 복사 → NAS에서 다시 읽은 체크섬 대조 → 이름 바꾸기. .sha256 짝도 같은 방법으로
nas_put() {
  local src="$1" dir="$2" name="$3" sum="$4" got
  local part="$NAS_DIR/$dir/.partial-$name"
  cp "$src" "$part" 2>/dev/null || { rm -f "$part"; die "NAS에 백업 파일을 쓰지 못했습니다(공간 부족이거나 연결 끊김). NAS 여유 공간을 확인해 주세요."; }
  sync "$part" 2>/dev/null || sync
  got="$(sha256_of "$part")"
  if [ "$got" != "$sum" ]; then
    rm -f "$part"
    die "NAS에 쓴 백업 파일의 체크섬이 맞지 않습니다(복사 중 손상). 다음 회차에 다시 시도합니다."
  fi
  printf '%s  %s\n' "$sum" "$name" >"$NAS_DIR/$dir/.partial-$name.sha256" || die "NAS에 체크섬 파일을 쓰지 못했습니다."
  mv -f "$part" "$NAS_DIR/$dir/$name"
  mv -f "$NAS_DIR/$dir/.partial-$name.sha256" "$NAS_DIR/$dir/$name.sha256"
}

# 백업 파일 목록(이름순 = 시간순). 하위 폴더 하나
nas_list() {
  find "$NAS_DIR/$1" -maxdepth 1 -type f -name 'dental-*.tar.age' -printf '%f\n' 2>/dev/null | sort
}

nas_remove() {
  rm -f "$NAS_DIR/$1/$2" "$NAS_DIR/$1/$2.sha256"
}

# 보관 규칙(8.2). 오늘 날짜(YYYYMMDD)를 받는다(시험에서 바꿀 수 있게)
nas_prune() {
  local today="$1" cutoff name keep_from removed=0 i
  local -a files
  cutoff="$(date -d "${today:0:4}-${today:4:2}-${today:6:2} -29 days" +%Y%m%d)"
  # daily: 최근 30일. 단 최근 3개는 날짜와 상관없이 남긴다(백업이 오래 실패했을 때 마지막 사본을 지우지 않게)
  mapfile -t files < <(nas_list daily)
  keep_from=$((${#files[@]} - 3))
  for i in "${!files[@]}"; do
    name="${files[$i]}"
    [ "$i" -ge "$keep_from" ] && continue
    if [[ "$name" =~ ^dental-([0-9]{8})- ]] && [ "${BASH_REMATCH[1]}" -lt "$cutoff" ]; then
      nas_remove daily "$name"
      removed=$((removed + 1))
    fi
  done
  # monthly: 최근 12개
  mapfile -t files < <(nas_list monthly)
  for ((i = 0; i < ${#files[@]} - 12; i++)); do
    nas_remove monthly "${files[$i]}"
    removed=$((removed + 1))
  done
  # yearly: 올해 포함 3년
  mapfile -t files < <(nas_list yearly)
  for name in "${files[@]}"; do
    if [[ "$name" =~ ^dental-([0-9]{4})\. ]] && [ "${BASH_REMATCH[1]}" -lt $((${today:0:4} - 2)) ]; then
      nas_remove yearly "$name"
      removed=$((removed + 1))
    fi
  done
  # 하루 넘게 남은 임시 파일(복사 중 끊긴 것)
  find "$NAS_DIR" -maxdepth 2 -type f -name '.partial-*' -mmin +1440 -delete 2>/dev/null || true
  printf '%s' "$removed"
}
