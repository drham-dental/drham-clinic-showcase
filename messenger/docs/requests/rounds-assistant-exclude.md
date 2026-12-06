# 포털 요청: 담당 어시 목록에서 뺄 사람 (`rounds.assistant_exclude`)

2026-11-03 17:06 원장 요청 — 담당 어시 목록 = 재직 직원 전원(출근 안 했어도), 일부만 뺌.
메신저 0.2.4 는 DDL 없이 동작: 2번째 원장(`rounds.second_doctor_staff_id`)은 자동 제외, 나머지는
운영자 env `ROUNDS_ASSISTANT_EXCLUDE_STAFF_IDS` 로 뺌. 아래 마이그레이션이 들어가면 원장이
할 일 설정 → "담당 어시 목록에서 빼기" 체크로 직접 고를 수 있음(그 전에는 체크가 잠김, 저장 시 409).
`messenger.v_room_staff_today` 뷰(이전 요청)는 이제 필요 없음.

```sql
BEGIN;
ALTER TABLE messenger.todo_setting DROP CONSTRAINT todo_setting_key_check;
ALTER TABLE messenger.todo_setting ADD CONSTRAINT todo_setting_key_check CHECK (key IN (
  'chairs', 'lab_device_ids', 'device_kinds',
  'rounds.second_doctor_staff_id', 'rounds.chair_default_doctor',
  'rounds.assistant_exclude'));

-- todo_setting_valid(k, v) 의 CASE 에 한 줄 추가(기존 분기 그대로 두고):
--   WHEN 'rounds.assistant_exclude' THEN
--     jsonb_typeof(v) = 'array' AND jsonb_array_length(v) <= 100
--     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v) e
--       WHERE jsonb_typeof(e) <> 'string'
--          OR (e #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
COMMIT;
```

값 모양: `["<staff_id>", ...]` (소문자 uuid). 메신저는 읽기·`INSERT … ON CONFLICT (key) DO UPDATE` 만 함.
