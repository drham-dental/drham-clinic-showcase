# 포털 요청: 원장 동선 담당 어시 · 대기 사유 (메신저 0.2.3)

> 2026-11-03: `v_room_staff_today` 는 더 이상 쓰지 않음 → [rounds-assistant-exclude.md](rounds-assistant-exclude.md)

원장님 2026-11-03 요청. 메신저 0.2.3은 **이 요청이 적용되지 않아도 그대로 동작**한다(아래 "지금 동작" 참고).
메신저는 DDL을 돌리지 않는다. 포털 저장소(portal)에 마이그레이션으로 넣어 주세요.

## 지금 동작(포털 변경 전)
| 기능 | 포털 변경 없이 | 이 요청 적용 뒤 |
|---|---|---|
| 담당 어시 고르기 | `messenger.v_room_staff_today` 가 없으면(42P01/42501) 화면이 출퇴근판(`/api/kiosk/board`)에서 **오늘 출근·퇴근 전인 전원**(2번째 원장 제외)을 보여 줌. 언제나 "건너뛰기" 가능 | 진료실 직원만 |
| 대기중 · 사유 · 담당 어시 · 귀가 | 메신저 서버 메모리(체어 '진료 중' 표시와 같음). 자정 삭제, 서버 재시작하면 지워짐 | (선택 3) 적용 시 재시작에도 남김 — 메신저 쪽 후속 작업 필요 |
| 직접 적은 대기 사유 목록 | `todo_setting` 키 CHECK 위반(23514) → 메모리(재시작하면 기본 4개만) | `todo_setting 'rounds.wait_reasons'` 에 저장 |

## 1. 오늘 출근한 진료실 직원 뷰 (필수 권장)
메신저가 읽는 모양: `staff_id uuid, name text, clock_in timestamptz, clock_out timestamptz` — 오늘(서울) 출근했고 아직 퇴근 전, 승인된 종일 연차 아님.
'진료실 직원' 기준은 포털이 정함. 아래는 `core.staff.job_title` 로 거르는 초안이다(직종 값은 포털 실제 값으로 바꿔 주세요).

```sql
CREATE VIEW messenger.v_room_staff_today WITH (security_barrier) AS
  SELECT b.staff_id, b.name, b.clock_in, b.clock_out
    FROM attendance.kiosk_board() b
    JOIN core.staff s ON s.id = b.staff_id
   WHERE b.clock_in IS NOT NULL
     AND b.clock_out IS NULL
     AND (b.leave_unit IS DISTINCT FROM 'full')                 -- 포털 연차 단위 값에 맞게
     AND s.job_title IN ('치과위생사', '간호조무사', '진료실');   -- 진료실 직종(포털 값으로)
COMMENT ON VIEW messenger.v_room_staff_today IS '메신저 원장 동선 담당 어시 고르기: 오늘 출근·퇴근 전 진료실 직원(이름만)';
REVOKE ALL ON messenger.v_room_staff_today FROM PUBLIC;
GRANT SELECT ON messenger.v_room_staff_today TO messenger_app;
```
- 뷰 소유자가 `attendance.kiosk_board()` 실행·`core.staff` 읽기 권한을 가져야 함(메신저 역할에는 주지 않음).
- 이름 외 정보(연락처·직종 문자열)는 내보내지 않음.

## 2. 대기 사유 목록 설정 키 (필수 권장)
값: 문자열 배열, 최대 30개, 각 1~20자, 앞뒤 공백·제어 문자 없음. 기본 4개('컨택 애딩', '약국 다녀오시는 중', '대기실', '보철물 연마/세척중')는 메신저 코드에 있고 이 키에는 **직접 적어 배운 사유만** 들어간다.

```sql
ALTER TABLE messenger.todo_setting DROP CONSTRAINT todo_setting_key_check;   -- 0031 의 이름 없는 key CHECK(실제 이름 확인)
ALTER TABLE messenger.todo_setting ADD CONSTRAINT todo_setting_key_check
  CHECK (key IN ('chairs', 'lab_device_ids', 'device_kinds', 'rounds.second_doctor_staff_id', 'rounds.chair_default_doctor', 'rounds.wait_reasons'));

CREATE OR REPLACE FUNCTION messenger.todo_setting_valid(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT COALESCE(CASE k
    -- (0031 의 기존 WHEN 5개 그대로) ...
    WHEN 'rounds.wait_reasons' THEN jsonb_typeof(v) = 'array' AND jsonb_array_length(v) <= 30
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v) e WHERE jsonb_typeof(e) <> 'string'
                      OR (e #>> '{}') <> btrim(e #>> '{}') OR char_length(e #>> '{}') NOT BETWEEN 1 AND 20
                      OR (e #>> '{}') ~ '[[:cntrl:]]')
    ELSE false END, false)
$$;
```
메신저는 `INSERT ... ON CONFLICT (key) DO UPDATE SET value, updated_at` 만 한다(기존 권한으로 충분).

## 3. (선택) 동선 줄 상태를 표에 저장
재시작에도 대기·담당 어시·귀가를 남기려면. 적용되면 메신저 후속 버전에서 메모리 대신 이 열을 쓴다(0.2.3은 쓰지 않음).

```sql
ALTER TABLE messenger.round_item
  ADD COLUMN waiting            boolean NOT NULL DEFAULT false,
  ADD COLUMN wait_reason        text CHECK (wait_reason IS NULL OR (wait_reason = btrim(wait_reason) AND char_length(wait_reason) BETWEEN 1 AND 20)),
  ADD COLUMN assistant_staff_id uuid REFERENCES core.staff (id),
  ADD COLUMN home_at            timestamptz,
  ADD CONSTRAINT round_item_wait_reason_needs_waiting CHECK (waiting OR wait_reason IS NULL),
  ADD CONSTRAINT round_item_home_needs_done CHECK (home_at IS NULL OR done);
-- messenger_app 은 이미 round_item UPDATE 권한 있음(0031). 열 단위 GRANT 를 쓰는 경우 새 열 추가.
```
