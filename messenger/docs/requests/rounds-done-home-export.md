# 포털 요청: 동선 마무리·귀가 시각과 오늘 동선 엑셀 (메신저 0.2.7)

원장님 2026-11-06 요청(연차 봇 채팅 17:04–17:09). 메신저는 DDL을 돌리지 않는다.
포털 저장소(portal)에 **마이그레이션 0034**로 넣어 주세요.
**메신저 0.2.7 배포 전에 0034를 적용해야** 귀가 상태가 재시작 후에도 남고, 오늘 동선 엑셀이 만들어집니다.

대기중·담당 어시 칸(docs/requests/rounds-wait-assist.md §3)은 이번 버전에서 쓰지 않습니다. 같이 넣지 않아도 됩니다.

## 1. `messenger.round_item` 칸

```sql
ALTER TABLE messenger.round_item
  ADD COLUMN done_at timestamptz,
  ADD COLUMN home_at timestamptz;

-- 이미 끝난(V) 줄이 있으면 CHECK 전에 채워 주세요(시각을 모르면 created_at).
UPDATE messenger.round_item SET done_at = created_at WHERE done AND done_at IS NULL;

ALTER TABLE messenger.round_item
  ADD CONSTRAINT round_item_done_at_matches_done CHECK (done = (done_at IS NOT NULL)),
  ADD CONSTRAINT round_item_home_needs_done CHECK (home_at IS NULL OR done);

COMMENT ON COLUMN messenger.round_item.done_at IS '진료 마무리(V) 시각. 체크를 해제하면 NULL';
COMMENT ON COLUMN messenger.round_item.home_at IS '귀가 시각. 있으면 오늘 동선 목록에서 숨김(줄은 지우지 않음)';
```

메신저 동작:
- V 체크 → `done = true`, `done_at = now()`
- V 해제 → `done = false`, `done_at = NULL`, `home_at = NULL`
- 귀가 → `home_at = now()` (끝난 줄만)
- 귀가 되돌리기 → `home_at = NULL`
- 목록은 `home_at IS NOT NULL` 인 줄을 숨김

## 2. 권한

0031에서 `messenger.round_item` 전체에 `GRANT SELECT, INSERT, UPDATE, DELETE ON messenger.round_item TO messenger_app` 이 있으면 **추가 GRANT는 필요 없습니다.**
열 단위 GRANT를 쓰는 경우에는 `done_at`, `home_at` UPDATE(그리고 SELECT)를 `messenger_app`에 더해 주세요.

```sql
-- 열 단위 GRANT를 쓰는 경우에만
GRANT UPDATE (done_at, home_at) ON messenger.round_item TO messenger_app;
```

엑셀의 '담당 원장' 칸은 이미 있는 `messenger.v_person_directory`(SELECT)에서 2번째 원장 표시 이름을 읽습니다. 새 뷰·`core.staff` 직접 권한은 필요 없습니다.

오늘 연차 줄은 포털 `GET /api/kiosk/board` 의 `leaveUnit`(`full`/`half_am`/`half_pm`)을 메신저 서버가 세션 쿠키를 넘겨 읽습니다. 포털 API·함수 변경은 없습니다. (`attendance.kiosk_board()` 새 GRANT도 필요 없습니다.)

## 3. 엑셀 저장 폴더 (설정 + 볼륨)

메신저 서버가 파일을 만들고, 원장 기기에서만 `GET /messenger/api/todo/export/today` 로 내려받습니다. 환자 이름이 들어가므로 메일·메신저·외부로 보내지 않습니다.

| 항목 | 값 |
|---|---|
| env | `ROUNDS_EXPORT_DIR` (선택, 기본 `/var/lib/dental/exports`) |
| 파일 이름 | `rounds-YYYY-MM-DD.xlsx` (서울 병원 날짜) |
| 보관 | 30일 뒤 파일 이름 날짜 기준으로 자동 삭제 |
| 만드는 때 | 서울 19:00 이후, 그날 대표원장(`doctor_staff_id IS NULL`) 동선이 하나 이상 있고 모두 귀가. 이후 귀가마다 같은 파일을 다시 만듦. 2번째 원장(`rounds.second_doctor_staff_id`) 동선도 같은 파일 |
| 권한 | 파일 모드 0600 |

운영 컨테이너(`deploy/portal/compose.messenger.yaml`)는 `read_only: true` 이고 사용자 `node`(uid 1000)입니다. **쓰기 가능한 볼륨이 없으면 엑셀을 만들지 못합니다.** 메신저 0.2.7 compose에 아래가 들어 있습니다.

```yaml
volumes:
  - /var/lib/dental/exports:/var/lib/dental/exports
```

호스트에서 한 번:

```bash
mkdir -p /var/lib/dental/exports
chown 1000:1000 /var/lib/dental/exports
chmod 700 /var/lib/dental/exports
```

`ROUNDS_EXPORT_DIR` 을 다른 경로로 바꾸면 볼륨 경로도 같게 맞춰 주세요.
systemd로 메신저를 직접 띄우는 경우에도 같은 디렉터리에 쓰기 권한(실행 사용자)이 있어야 합니다. `/tmp` 는 재시작 때 지워지므로 쓰지 않습니다.

`/etc/dental/messenger.env` 에는 기본값을 쓸 거면 적지 않아도 됩니다. 바꿀 때만:

```
ROUNDS_EXPORT_DIR=/var/lib/dental/exports
```

## 4. 배포 순서

1. 포털 0034 적용
2. 위 디렉터리·볼륨 준비
3. 메신저 0.2.7 배포 (원장님 합치기 승인 뒤)
