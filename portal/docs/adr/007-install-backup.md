# ADR 007 — 설치 꾸러미·NAS 백업·복원·업데이트 (ToDo 7·8장)

- 상태: 채택 (2026-10-22, `feature/dashboard`) — 원장 결정 B-2·B-3(NAS 전용, 클라우드 없음)·C-2(메신저 중계 개인키 백업 제외)·C-3(대기 순번 구조만) 안에서 기술 선택
- 파일: `ops/install.sh`·`ops/lib/install.sh`, `ops/compose.yml`, `ops/caddy/Caddyfile`, `ops/systemd/*`, `ops/backup.sh`·`ops/restore.sh`·`ops/restore-test.sh`·`ops/lib/{nas,db,restore,common}.sh`, `ops/update.sh`·`ops/lib/release.sh`, `ops/release/{build-bundle,launch}.sh`, `ops/selfcheck.sh`, `db/migrations/0013_backup_checks.sql`, `db/src/first-admin.ts`
- 시험: `ops/test/backup.test.sh`(12)·`stack.test.sh`(12, 진짜 운영 이미지·compose)·`install.test.sh`(10)·`bundle.test.sh`(5)·`keys.test.sh`(16), DB `backup.test.ts`·`first-admin.test.ts` — 모두 CI
- 실서버에서만 확인할 것: ToDo 10.0 목록

## 1. 서버 배치

| 위치 | 내용 | 권한 |
|---|---|---|
| `/etc/dental/` | `secrets.env`(비밀값 8개: DB 관리자·역할 5개·세션·기기 토큰), `install.env`(설치 때 답한 주소·업무망·SSH PC·메신저 중계), `backup-nas.env`, `backup-age.key/.pub`, `messenger-relay.key/.pub`, `release-signing.pub`, `firewall.nft` | 폴더 700 root, 비밀 600 root |
| `/etc/dental/runtime/` | 컨테이너에 넘기는 파일만: `app-secrets.env`(앱 비밀값 3개 — uid 1000), `postgres-password`(uid 999) | 600, 켤 때마다 secrets.env에서 다시 만듦(`install.sh --runtime-only`) |
| `/opt/dental` → `/opt/dental-releases/<판>` | compose.yml·Caddyfile·ops·VERSION·.env | 업데이트·되돌리기는 이 연결만 바꿈 |
| `/var/lib/dental/` | `pgdata`(999)·`data`(사진, 1000)·`caddy`(내부 인증서 — 루트 열쇠는 백업 설정 묶음에 포함)·`public/dental-root.crt` | |

- 컨테이너마다 자기 비밀값만 받는다(앱은 DB 관리자 비밀번호를 모름). 비밀값을 환경 변수·compose 파일에 쓰지 않는다.
- 호스트 스크립트(백업·감시·복원)는 `docker compose exec db …`로 컨테이너 안 로컬 소켓을 쓴다 → 서버에 DB 비밀번호 파일을 더 두지 않는다.

## 2. compose 구성(7.2·7.4·7.5·7.7)

- `db`(postgres:18.6, 데이터 체크섬 켜고 initdb, fsync 등 기본값 유지, 종료 대기 60초) · `app`(읽기 전용 파일 시스템) → 둘 다 **internal 네트워크(인터넷 없음)**. 공개 포트는 `caddy`(80·443)뿐.
- Caddy `tls internal`: IP·이름 둘 다 인증서. IP로 접속하면 기기가 이름(SNI)을 보내지 않아 `default_sni`로 서버 IP 인증서를 기본으로. `http://<서버>/dental-root.crt`로 루트 인증서를 내려받고 나머지 HTTP는 308로 HTTPS. HSTS, Server 머리글 숨김.
- `dental.service`(oneshot, `up -d --wait`, 끌 때 `stop -t 60`) + `dental-boot-check.service`(기동 점검) + 타이머(백업·복원 시험·감시·명령 실행기).

## 3. 방화벽(7.3)

- nftables **표 하나(`inet dental`)** 만 넣고 뺀다(`dental-firewall.service`). Ubuntu 기본 `nftables.conf`는 `flush ruleset`으로 Docker 규칙까지 지우므로 쓰지 않는다.
- 들어오기·나가기·전달 모두 기본 차단. 업무망 → 80·443(전달 사슬 — Docker 공개 포트는 DNAT 뒤 forward로 지나감), SSH는 원장 PC 1대(비밀번호 로그인 끔), 컨테이너 → 바깥 차단(O8), 컨테이너끼리 허용.
- 나가기: DNS(공유기)·NTP·원내 NAS 1대(주소·포트 하나)·**허용 목록 프록시(tinyproxy, 127.0.0.1)를 실행하는 사용자만** 80·443. 프록시는 `egress-allowlist.conf`의 보안 업데이트 서버 + 설치 때 입력한 메신저 중계 수신함만 허용(기본 거부). apt는 이 프록시를 쓴다.
- 알려진 제약: Ubuntu 기본 저장소 목록 중 archive 쪽은 허용 목록에 없어 `apt update`가 그 부분을 받지 못한다(보안 저장소는 받음). 자동 보안 업데이트가 실제로 도는지 ToDo 10.0에서 확인.

## 4. 설치 꾸러미·업데이트(7.1·7.9)

- 서명: **minisign 대신 openssl Ed25519**(ToDo 7.1 원안 변경). 이유: 갓 설치한 Ubuntu에 minisign이 없어 패키지 설치 전에 확인할 수 없고, openssl은 기본으로 있다. `SHA256SUMS`(모든 파일) 하나에 서명하고 파일 목록 밖 파일이 있으면 거부.
- 꾸러미 맨 위 `./install`(런처)이 확인 → **지문을 설치 설명서 인쇄값과 비교**('같음') → 공개키를 `/etc/dental/release-signing.pub`에 고정 → `ops/install.sh`. 런처 자신의 변조는 스스로 알 수 없어 지문 비교가 첫 설치의 기준(설명서 첫 쪽에 지문 인쇄 — 9.1).
- `update.sh`는 **서버에 고정된 열쇠로만** 확인(꾸러미 안 열쇠는 믿지 않음) → NAS 사전 백업(실패하면 중단) → 새 판 → 마이그레이션 → 헬스체크 → 실패하면 이전 판 연결 + 사전 백업으로 DB 복원(`restore.sh --from latest:pre_update`). 마이그레이션은 앞으로만이라 되돌리기는 **DB 복원**으로 한다(시험: 깨진 판의 표가 남지 않음, 20초 안팎). 새 판 `.env`는 판·업무망·주소·메신저·보고서만 다시 쓰고, 운영자가 넣어 둔 그 밖 칸(`DENTWEB_LEAVE_SYNC` 등)은 지금 켜진 `.env`에서 남긴다(값은 로그에 없음).
- **서명 비밀 열쇠 보관(Q23, 2026-10-26 10:21 KST 원장 결정 "도장은 GitHub에 두고 자동으로 찍어")**: 비밀 열쇠는 GitHub 저장소 <github-account>/<portal-repo>의 **환경 `release`** 비밀값 **`RELEASE_SIGNING_KEY`**에만 있다(저장소 전체 비밀값 아님, 로컬 사본은 저장 직후 shred). 환경 배포 규칙 = **main 브랜치만**, 관리자 우회 꺼짐. `.github/workflows/release.yml`이 main 푸시(또는 main에서 수동 실행) 때만 이 환경에 들어가 이미지 포함 꾸러미를 만들고 서명해 Actions 산출물로 올린다(커밋하지 않음). PR·기능 브랜치 실행은 환경에 못 들어가 비밀값을 받지 못한다. 서명 전에 `build-bundle.sh --expect-pub`이 비밀값이 저장소 공개키 `ops/release/release-signing.pub`와 짝인지 확인한다. 같은 단계를 임시 열쇠로 `ci.yml`의 '릴리스 리허설'이 매번 돈다.
- 운영 공개키 지문: **`<release-fingerprint>`**(설치 설명서 첫 쪽, `release_fingerprint` = DER 공개키 SHA-256 앞 20자).
- **위험**: GitHub 계정(<github-account>, 또는 main에 올릴 수 있는 계정)이 털리면 main에 코드를 올려 **진짜 서명이 붙은 가짜 업데이트**를 만들 수 있다. 오프라인 보관(원안 ①)보다 약한 선택임을 원장님이 알고 고름. 줄이는 방법: <github-account>에 **2단계 인증(2FA) 필수**(권고 — 계정 설정이라 봇이 바꾸지 않음), main 브랜치 보호, 업데이트는 원장님 확인 뒤에만 서버에 올림(자동 설치 없음).
- **열쇠를 잃거나 샐 때(교체 절차)**:
  1. 새 열쇠를 만든다(`openssl genpkey -algorithm ed25519`, umask 077) → 환경 `release`의 `RELEASE_SIGNING_KEY`를 `gh secret set --env release`로 바꾸고 로컬 비밀 열쇠는 shred → `ops/release/release-signing.pub`와 설치 설명서 첫 쪽 지문을 새 값으로 커밋(시험 `bundle.test.sh` 6번이 둘이 같은지 확인) → main에서 새 꾸러미.
  2. **이미 설치된 서버**는 새 열쇠 꾸러미를 거부하므로(의도된 동작) 현장에서 고정 열쇠를 바꾼다: 원장님이 새 설명서 첫 쪽 지문과 새 꾸러미 `./install --verify-only`가 보여 주는 지문을 비교 → 같으면 `sudo install -m 644 -o root -g root release-signing.pub /etc/dental/release-signing.pub`(꾸러미 맨 위 파일) → `update.sh`. 원격으로 봇이 혼자 바꾸지 않는다(가짜 열쇠를 심는 길이 되므로).
  3. 아직 설치된 서버가 없으면(2026-10-26 현재) 1만 하면 된다.
  - 빈 곳: 옛 열쇠로 서명한 '열쇠 교체' 업데이트(`update.sh --rotate-key`)는 없다. 옛 열쇠를 잃은 경우에는 어차피 쓸 수 없으므로 현장 절차가 기준.

## 5. NAS 백업(8.1·8.2)

- 한 시점: 한 세션에서 `pg_export_snapshot()` → 그 트랜잭션 안에서 **확인표**(`ops.backup_checks()` — 백업하는 표별 행 수 + 직원별 잔여 분 합계 해시) → `pg_dump --snapshot`. 제외 인자는 `ops.pg_dump_args()` 한 곳.
- 파일: `dental-<시각>-<종류>.tar.age` = {manifest, checks.tsv, db.dump(사용자 지정 형식), config.tar} → **age 공개키로만 암호화**(서버에서 백업할 때 비밀 열쇠가 필요 없음). 평문은 메모리 디스크(`/dev/shm`)에서만, 끝나면 shred.
- NAS: 회차마다 주소·포트 확인 → 붙이기(SMB는 `cache=none` — 쓴 뒤 NAS에서 다시 읽어 체크섬 대조) → 임시 이름 → 대조 → 이름 바꾸기, `.sha256` 짝. 끝나면 떼기.
- 보관(8.2 해석): `daily/` **최근 30일치**(하루 3회 → 최대 90개), `monthly/` 달마다 그달 마지막 회차 12개, `yearly/` 해마다 마지막 회차 3년. 백업이 오래 실패해도 최근 3개는 지우지 않는다. 해석 확인은 Q24.
- 결과는 성공·실패 모두 `ops.backup_run`(→ 대시보드·원장 홈 경고), NAS 여유 공간은 감시 파일로.

## 6. 복원(8.4·8.5)

- 복원 시험(매월 1일 03:30, 대시보드 '지금 복원 시험'): NAS 최신본 → 체크섬 → 복호화(서버의 root 전용 열쇠) → 임시 DB에 `pg_restore` → 확인표 대조 → 임시 DB 삭제 → `ops.restore_test`.
- `restore.sh`: 새 DB(`<db>_restoring`)에 복원·대조가 끝난 뒤에만 이름을 바꾼다 → 중간 실패 시 지금 DB는 그대로. 바꾸기 전 **현재 상태 자동 백업**, 이전 DB는 `<db>_before_<시각>`으로 남김(`--drop-old`). 서버 열쇠가 없거나 안 맞으면 종이 열쇠 손 입력(대소문자·띄어쓰기 허용).
- `pg_dump`는 `--create` 없이는 DB 단위 설정(접속 권한·시간대)을 담지 않으므로 복원 때 `db/src/bootstrap.ts`와 같은 설정을 다시 건다(`lib/db.sh db_apply_database_settings` — 두 곳을 같이 고칠 것).
- 새 서버(`--with-config`): 설정 묶음(비밀값·Caddy 루트 열쇠)을 되살리고 DB 역할 비밀번호를 맞춘다. 메신저 중계 개인키는 백업에 없음 → 종이 복구 코드.

## 7. 디스크 암호화(7.6)

- 루트가 올라간 LUKS 장치를 이름 고정 없이 찾는다(`findmnt`+`lsblk -s`, NVMe·SATA 같음). TPM이 있으면 clevis(PCR 7)로 묶고, **종이용 복구 암호 칸을 하나 더 만들어** 종이 열쇠 [3]에 인쇄. TPM이 없으면 경고 + 정전 뒤 수동 입력 안내, 암호화가 없으면 selfcheck '확인 필요'.

## 8. 백업·원격 운영의 경계 (2026-11-26 리뷰 수정 1차 — 문서로만, 기능 변경 없음)

| 항목 | 지금 상태 | 뜻 |
|---|---|---|
| 복호화 열쇠 위치 | NAS 백업을 여는 age 비밀 열쇠는 **서버 `/etc/dental/backup-age.key`(root 600)**와 **종이 인쇄본(오프라인 보관 장소)** 두 곳(`ops/lib/keys.sh`, §1). NAS에는 공개키로 암호화한 파일만 | NAS를 통째로 가져가도 열쇠 없이는 못 읽는다. 반대로 **서버 root 권한이 있으면 모든 백업을 열 수 있다** |
| 백업 진위 확인 | 없음. 암호화는 **공개키**로 하므로 공개키를 아는 누구나 '형식이 맞는' 백업 파일을 만들 수 있다. `.sha256` 짝·확인표(`checks.tsv`)는 같은 파일 안·옆에 있어 위조자도 함께 만들 수 있다. 서명(별도 비밀 열쇠)은 없다 | NAS에 쓸 수 있는 사람이 가짜 백업을 끼워 넣으면 복원 시험·`restore.sh`는 그것을 정상으로 받을 수 있다. 백업 위조 확인은 이번 범위 밖(리뷰 나머지 항목) |
| 복원 시험의 열쇠 | 매월 복원 시험은 **서버에 있는 열쇠**로 푼다(§6). 종이 인쇄본 열쇠로 푸는 자동 시험은 없다 | 서버 열쇠가 바뀌거나 종이 인쇄본과 달라져도 매월 시험은 통과한다. 종이 열쇠 확인은 사람이 따로 해야 한다 |
| 봇 계정 권한 | 관리 봇 `bot`은 원장 결정으로 **`NOPASSWD: ALL` + docker**(`ops/lib/install.sh` `inst_render_sudoers_bot`) | `secrets.env`·`backup-age.key`·사진 폴더·DB를 **기술적으로는 모두 읽을 수 있다.** '비밀값을 보지 않는다·사진 폴더를 열지 않는다'는 **운영 규칙일 뿐** 시스템이 막지 않는다(docs/봇_원격접속.md §4). 막는 장치는 끊기(Tailscale 기기 삭제, `remote-access.sh bot-off`)와 sudo 기록(journal)뿐 |
| 저장소·CI 쪽 | 코드·스크립트는 `/etc/dental/secrets.env`를 읽지 않는다(설치 스크립트가 컨테이너별 파일만 만들어 넘김, §1). 서명 열쇠는 GitHub 환경 `release`에만(§4) | GitHub 계정이 털리면 진짜 서명이 붙은 가짜 업데이트가 가능하다(§4 위험) |
