# ops/ — 서버 설치·운영 스크립트 (ToDo 6~8장)

병원 서버(Ubuntu Server 26.04, NUC14MNK97)에서 root로 실행합니다. 설계와 이유는 `docs/adr/007-install-backup.md`, 하드웨어 최소 구성은 `docs/adr/005-hardware-minimal.md`. 백업은 **원내 NAS로만**(클라우드 없음, 결정 B-3).

## 원장님이 쓰는 것

| 명령 | 하는 일 |
|---|---|
| `sudo ./install` (꾸러미 맨 위) | 서명·체크섬 확인 → 지문 비교('같음') → 8단계 설치. 다시 실행해도 안전 |
| `sudo /opt/dental/ops/selfcheck.sh` | 설치 뒤·매월 1회 점검표(통과/확인 필요/직접 확인) |
| `sudo /opt/dental/ops/backup.sh` | 지금 NAS 백업(대시보드 '지금 백업'과 같음) |
| `sudo /opt/dental/ops/restore.sh` | 복원(질문에 답하며). `--dry-run` 시험만, `--list` 목록, `--drop-old` 복원 전 DB 지우기 |
| `sudo /opt/dental/ops/update.sh 꾸러미.tar` | 업데이트(사전 백업 → 새 판 → 안 되면 자동으로 이전 판·직전 데이터). 꾸러미의 메신저 판이 지금 돌고 있는 판보다 낮으면 아무것도 바꾸지 않고 멈춤 — 정말 낮출 때만 `--allow-messenger-downgrade` |
| `sudo /opt/dental/ops/dental-prune-releases.sh --dry-run` | 지금 판·이전 판·가장 최근 되돌리기만 남기고 오래된 판을 지울 목록. 인자 없이 실행하면 실제로 지움. DentWeb·SQLite·DB 백업은 건드리지 않음. 지금 돌고 있는 컨테이너의 이미지는 pin 과 달라도 지우지 않고, 실행 목록을 못 읽으면 이미지는 하나도 지우지 않음 |
| `sudo /opt/dental/ops/install.sh --nas` | NAS 주소·계정 다시 입력(NAS 비밀번호를 바꿨을 때) |
| `sudo ./install --remote` | 봇의 원격 설치(이미 Ubuntu가 깔린 서버). 1~6단계만, NAS 건너뛰기 허용, TPM·종이 열쇠·원장 기기 코드는 만들지 않음. 방화벽을 바꾸기 전에 15분 자동 되돌리기를 걸어 둠(`docs/원격설치_런북.md`) |
| `sudo /opt/dental/ops/install.sh --confirm-network` | 원격 설치 뒤 다시 접속되면 15분 자동 되돌리기 취소 |
| `sudo /opt/dental/ops/install.sh --rollback-network` | 방화벽을 설치 전(ufw)으로 되돌리기(자동 되돌리기와 같은 동작) |
| `sudo /opt/dental/ops/install.sh --onsite` | 원장님이 서버 앞에서: NAS 입력·디스크 암호 TPM·종이 열쇠·원장 기기 코드 |
| `sudo /opt/dental/ops/install.sh --end-trial` | 시범 운영 끝(NAS 백업 성공 + 35일 안 복원 시험 통과일 때만) |
| `sudo /opt/dental/ops/relay-key.sh restore` | 메신저 중계 개인키를 오프라인 보관 장소의 종이 복구 코드로 되살리기 |
| `sudo /opt/dental/ops/remote-access.sh status` | 원격 접속(Tailscale) 상태·계정별 SSH 열쇠 개수. `login`·`owner-key '<공개키>'`·`bot-key '<공개키>'`·`bot-off`·`bot-on` |

## 관리자 수칙(원격 접속·봇)

- 원격 SSH는 **Tailscale로만**(공유기 포트 포워딩 없음, 비밀번호 로그인 없음 — 열쇠로만). 계정은 원장 `admin`와 봇 `bot` 둘만(`AllowUsers`).
- 봇 계정 `bot`은 원장 결정으로 관리자 권한 전체(sudo 비밀번호 없이 + docker). 원장 계정과 따로 두어 언제든 끊을 수 있다: ① Tailscale 관리 화면에서 봇 기기 삭제(봇이 되돌릴 수 없음, 가장 확실) ② `sudo /opt/dental/ops/remote-access.sh bot-off`(봇 계정 잠금·sudo/docker 권한 빼기·열쇠 지움, `bot-on`으로 되돌림).
- **출퇴근 사진 폴더(`/var/lib/dental/data`)는 원장만 앱 화면으로 봅니다(동의서).** 폴더 주인은 앱 전용 계정 `dental-app`(700·600)이고 원장·봇 계정은 그 그룹에 없다. 관리자 권한(root)으로는 기술적으로 열 수 있으므로 **봇은 이 폴더를 열거나 복사·나열하지 않는다(규칙)** — 봇 작업 지시에도 이 줄을 넣는다. 자세한 것은 `docs/봇_원격접속.md`.

## 파일

- `install.sh` + `lib/install.sh`: 설치 8단계(7.2), `--keys-only`·`--nas`·`--only N`·`--runtime-only`·`--remote [--only N,..]`·`--onsite`·`--confirm-network`·`--rollback-network`·`--end-trial`. SSH 방식(openssh/Tailscale SSH)을 스스로 알아내고, 켜져 있던 ufw는 dental 방화벽을 올린 뒤 끈다(D7, 표시 파일 남김). 설치 직후는 시범 운영(가짜 자료만). 설정 파일(방화벽·프록시·시간·자동 업데이트·SSH·Tailscale·봇 계정·Docker 로그)과 systemd 단위를 만든다.
- `compose.yml`·`caddy/Caddyfile`: 운영 구성(DB·앱은 인터넷 없는 내부 네트워크, 공개 포트는 Caddy 80·443, 내부 HTTPS·`/dental-root.crt`).
- `systemd/`: `dental.service`(본체)·`dental-firewall.service`·`dental-boot-check.service`·`dental-backup.timer`(12:30·19:30·02:00)·`dental-restore-test.timer`(매월 1일 03:30)·`dental-ops-agent.timer`(켠 뒤 2분, 이후 30분. 상태가 같으면 최대 60분까지 DB에 안 씀)·`dental-ops-agent.path`(원장이 서버 상태를 열면)·`dental-command-runner.path`(명령을 넣으면 바로)·`dental-queue-purge.timer`(매일 23:59·00:05, 대기 순번 전부·지난 날짜 원장 동선 지움)·`dental-lan-presence.timer`(1분, 자동 출석. 업데이트는 켜거나 끄지 않음)·`dental-holiday-fetch.timer`(켤 때·매주 월요일 03:10, 공식 공휴일).
- 덴트웹 연차 표시: 앱은 `127.0.0.1:5089`로 나가지 않는다. `DENTWEB_LEAVE_SYNC=on`일 때만 `/var/lib/dental/leave-sync`에 `desired.json`(오늘 이후, 연차·휴진이 바뀔 때와 기동 시)·`closed_days.json`(오늘 이후 평일 공휴일·휴진, 같은 때)·`history.json`(어제까지, 매일 03:10과 기동 시)을 쓴다. 내용이 같으면 파일을 다시 쓰지 않는다. 중계가 같은 폴더에 `status.json`을 남긴다. 폴더는 uid 1500·2770. 형식은 `docs/leave-sync.md`. 기본은 off. 네트워크·외부 차단은 그대로다. `update.sh`와 켤 때의 `--runtime-only`가 `/opt/dental/.env`를 다시 쓸 때, 릴리스가 관리하지 않는 줄(`DENTWEB_LEAVE_SYNC` 등)은 지우지 않는다. 그 값은 로그에 내지 않는다.
- 공식 공휴일(`holiday-fetch.sh`): 호스트만 `calendar.google.com` 한국 공휴일 달력(키 파일 `/etc/dental/kasi-holiday-api.key`가 root 600이면 `apis.data.go.kr` 특일정보도)을 받아 `/var/lib/dental/holidays`에 둔다. 앱은 이 폴더를 읽기 전용으로만 보고, 기동 때 한 번 넣은 뒤 파일이 바뀔 때 넣는다. 호스트 수신 타이머는 그대로다. `update.sh`는 `dental-holiday-fetch.timer`만 켜고, `dental-lan-presence.timer`는 운영자가 둔 상태 그대로 둔다.
- 직원 명부 파일(기공장부용): 앱이 `/var/lib/dental/staff-roster/staff-roster.json`(id·이름·재직/퇴사·직종만, 자료 삭제된 직원 제외)을 직원 등록·수정·퇴사·자료 삭제 직후(커밋 뒤)와 기동 시에만 쓴다. 타이머 없음. 내용이 같으면 다시 쓰지 않는다. 실패해도 직원 요청은 성공(로그만). 폴더는 uid 1500·`2750`·그룹 = 읽는 그룹(`STAFF_ROSTER_GID` → `/etc/dental/staff-roster.env`에 남긴 값 → 호스트 `dentweb` 그룹, 없으면 경고하고 `0700` 앱만), 파일 `0640`. 기공장부(`dentweb`)는 읽기만, 쓰거나 지우지 못한다. DB 역할·권한은 그대로. 형식은 `docs/staff-roster.md`.
- 자동 출석(`lan-presence.sh`): 앱은 내부망만 쓰므로 호스트의 `dental-presence` 계정이 1분마다 깨어난다. 원장이 정한 1분·10분 시간 범위 밖이거나, 더 긴 간격의 사이 시각이면 바로 끝난다(이웃 조회·ping 없음). 등록된 MAC만 `ip neigh`로 보고, 마지막으로 아는 주소에 ping을 한 번 보낸다. 대역 전체는 훑지 않는다. 그날 이미 출석한 휴대폰은 다음 날까지 목록에서 빠진다. `/etc/dental`은 이 계정이 통과하지 못하므로 토큰·설정은 `/var/lib/dental/lan-presence/`(폴더 0750, 토큰 `lan-presence.token` 0600, 설정 `lan-presence.env` 0640, 주인 `dental-presence`)에 둔다. `secrets.env`와 `/etc/dentweb/secrets.env`에는 넣지 않는다. 예전 `/etc/dental/lan-presence.token`이 있으면 `update.sh`가 값을 그대로 옮기고, 이미 새 파일이 있으면 바꾸지 않는다. 앱 사본만 `/etc/dental/runtime/lan-presence.token`(uid 1500, 600)이다. 앱과는 유닉스 소켓 `/run/dental/lan-presence/api.sock`(호스트에만, 포트 게시 없음)으로 직원 id와 시각만 주고받는다. `update.sh`는 끝난 뒤 `dental-presence`로 토큰을 읽어 확인한다.
- 방화벽: 나가기 체인의 `ip protocol icmp accept`가 echo-request를 이미 허용하므로 자동 출석용 ICMP 규칙을 더하지 않는다. 인터페이스 이름은 `/var/lib/dental/lan-presence/lan-presence.env`의 `LAN_IFACE`다.
- `backup.sh`: 한 스냅숏의 확인표 + pg_dump → 설정 묶음 → age 암호화 → NAS(daily·monthly·yearly, 체크섬 대조) → 보관 규칙 → `ops.backup_run`.
- `restore-test.sh`: NAS 최신본을 임시 DB에 복원해 확인표 대조 → `ops.restore_test`.
- `restore.sh` + `lib/restore.sh`: 복원 도구. 새 DB에 복원·대조가 끝난 뒤에만 바꾸고, 이전 DB는 남긴다.
- `update.sh` + `lib/release.sh`: 서버에 고정된 서명 열쇠로만 업데이트.
- `release/build-bundle.sh`·`release/launch.sh`: 꾸러미 만들기(개발용)·꾸러미 맨 위 `./install` 런처.
- 원내 메신저(선택): `release/messenger.pin`에 고정한 판·sha256의 이미지 묶음(`dental-messenger-app:<판>` tar.gz)을
  `release/fetch-messenger.sh`가 메신저 저장소 릴리스에서 받아 꾸러미 `messenger/`에 싣는다(SHA256SUMS·서명에 포함).
  고정 값이 비어 있으면 메신저 없이 만들고 서버에서는 꺼진 채(`MESSENGER=off`)로 둔다.
  켜짐 조건: 꾸러미에 `messenger/VERSION` + 이미지 로드 성공 + `/etc/dental/messenger-off` 없음 → compose profile `messenger`.
  `/etc/dental/messenger.env`(root 600)는 설치·`--runtime-only`가 없으면 만든다(DB 비밀번호는 secrets.env의 `DB_PW_MESSENGER_APP`).
  Caddy: `/messenger*`(웹소켓 포함) → messenger:3000, `/messenger/api/internal*`은 바깥에서 항상 404.
  처음 켜기는 이 기능이 든 판(r7 이후)의 update.sh로 올린 다음 판부터(그 전 판의 업데이트 스크립트는 메신저 이미지를 싣지 않음).
  판 낮추기 방지(2026-11-26 리뷰 수정 1차 PR-6): `lib/install.sh` `inst_messenger_load`가 이미지를 불러오기 전에 지금 돌고 있는
  메신저 판과 비교해, 낮으면 멈추고 안내한다(`MESSENGER_ALLOW_DOWNGRADE=1` 또는 update.sh `--allow-messenger-downgrade`일 때만 경고 후 진행).
  켜기 순서(`start.sh` — dental.service·설치·업데이트): 포털(DB·앱·Caddy)만 healthy까지 기다리고 메신저는 그다음 기다리지 않고 켬.
  메신저가 안 떠도 dental.service·기동 점검·업데이트는 실패하지 않고, selfcheck의 '원내 메신저' 줄만 확인 필요.
  끄기: `sudo touch /etc/dental/messenger-off && sudo systemctl restart dental`.
- `queue-purge.sh`(+`queue-purge.sql`): 대기실 대기 순번 `messenger.queue_entry` 전부, 원장 동선 `messenger.round_item` 서울 날짜 지난 줄 지우기(0031, messenger_app 권한, 여러 번 돌려도 같음). 꺼져 있던 날은 다시 돌리지 않음 — 지난 기록은 메신저 앱이 시작할 때 지움(2026-10-24).
- `selfcheck.sh`: 자가 점검(7.10). `--keys-only`는 열쇠 파일만.
- `boot-check.sh`: 켜질 때마다 DB 무결성·접속 기록 사슬 확인(정전 대비, 7.7).
- `ops-agent.sh`·`command-runner.sh`: 호스트 감시(6.1, 30분·상태 변화·화면을 열 때)·대시보드 명령 실행(6.6, 넣으면 바로, 허용 목록 backup.sh·restore-test.sh만).
- `backup-dump-args.sh`: pg_dump 제외 인자 보기(`ops.pg_dump_args()` — 사진·환자 스키마 통째로, 대기 순번은 데이터만 제외).
- `remote-access.sh`: 원격 접속(Tailscale 로그인·SSH 공개키 등록·봇 끊기). 설치 6단계가 Tailscale(공식 저장소)·봇 계정·SSH 설정을 만든다.
- `relay-key.sh`·`lib/keys.sh`: 열쇠 파일(`/etc/dental/` root 전용). 비밀값 9개(DB·세션·기기 토큰·보고서 단언 열쇠)는 처음 한 번 무작위로 만들고 다시 실행해도 바꾸지 않는다. 보고서 단언 열쇠는 사용자 비밀번호가 아니다.
- `lib/common.sh`·`lib/db.sh`·`lib/nas.sh`: 잠금·메모리 디스크 작업 폴더·DB 접속(컨테이너 안 로컬 소켓)·NAS 붙이기.
- `backup-config-files.conf`: NAS 백업 '설정 묶음' 목록. **백업 age 열쇠·메신저 중계 개인키는 넣을 수 없음**(적으면 백업·selfcheck 실패). NAS 계정 파일도 넣지 않음.
- `egress-allowlist.conf`: 바깥 연결 허용 목록(DNS·NTP·보안 업데이트·메신저 중계·원내 NAS). install.sh가 방화벽·프록시를 이 파일로 만든다.

## 시험(개발 PC·CI — 진짜 서버에서는 실행하지 마세요)

| 시험 | 개수 | 내용 |
|---|---|---|
| `sudo -E env "PATH=$PATH" test/backup.test.sh` | 12 | 백업·복원(P9·P10·P17·O11·O12·O13·보관 규칙·대시보드 명령) — 미리보기 DB 필요 |
| `sudo DENTAL_STACK_TEST=1 test/stack.test.sh` | 12 | 진짜 운영 이미지: 꾸러미 설치·HTTPS·백업·selfcheck·업데이트·P13 자동 복귀 |
| `sudo test/install.test.sh` | 15 | 설치 질문·방화벽(진짜 nft 문법)·프록시·원격 접속(Tailscale·봇 계정)·타이머·멱등·`--nas`·selfcheck |
| `sudo test/bundle.test.sh` | 5 | 서명·체크섬(O6) |
| `sudo test/keys.test.sh` | 16 | 열쇠·종이 복구 코드 |
| `test/agent.test.sh` · `test/backup-scope.test.sh` | 7 · 3 | 감시·명령 실행기, 백업 범위 |

`*.sh`는 CI에서 `shellcheck -x`(0.9.0)로 검사합니다. 실제 기기에서만 확인할 것은 ToDo 10.0.
