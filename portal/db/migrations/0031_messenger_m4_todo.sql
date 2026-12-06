-- 0031 메신저 M4 할 일(원장 동선·할 일 보내기·자주 쓰는 말·원장 설정) — 메신저 봇 요청서
--      (dental-clinic-messenger PR #7 feature/m4-home-todo aa0449d db/dev/m4-portal-request.md). 소유 규칙(ADR 006 §5):
--      messenger 스키마 표·권한·RLS는 포털 마이그레이션에서만. 0021/0023과 같은 꼴(주인 migrator, RLS messenger_app 정책, PUBLIC 회수).
--      원장님 승인 전 — 병합·배포 안 함.
--
-- 원장님 결정:
--   2026-10-31 20:22 "원장동선은 하루지나면 지우고, 백업도 안해도 되는데"
--     → round_item: 서울 날짜가 지난 줄 지움(ops/queue-purge.sql, dental-queue-purge.timer 00:05 회차), NAS 백업 구조만.
--   2026-10-31 20:31 → todo_task: 끝난 할 일은 done_at 7일 뒤 지움(같은 지우기 SQL), 인덱스 (done, done_at).
--   todo_word_day: 14일 지난 줄 매일 지움, NAS 백업 구조만(요청서 "백업 제외 가능"). todo_word_hidden도 구조만(낱말뿐).
--   todo_setting: 백업 포함(원장 설정).
--   todo_phrase_day(요청서 추가 20:52, 471cd0e): 14일 지난 줄 매일 지움(todo_word_day와 같은 작업), NAS 백업 구조만, messenger_app SELECT·INSERT·DELETE.
--
-- 요청과 다르게 한 것(포털 규칙):
--   1. varchar(n) 대신 text + CHECK char_length(포털 규칙, 0023과 같음). 앞뒤 공백·빈 글 거부. 낱말은 공백 없는 1~8자.
--   2. id 기본값 uuidv7(), created_at 기본값 now(), done 기본값 false, clinic_day 기본값 서울 오늘(messenger.clinic_today()).
--   3. todo_task: done·done_at·done_by가 함께 움직이게 CHECK(완료면 셋 다, 아니면 done_at·done_by NULL).
--   4. position 0 이상. todo_setting.key 는 'chairs'·'lab_device_ids' 둘만, value 모양 CHECK(문자열 배열 / uuid 문자열 배열).
--   5. lab_device_ids: 기기를 해지(revoked_at)하거나 지우면 트리거(core.device)가 배열에서 뺀다.
--   8. (메신저 봇 추가 요청 21:10, 메신저 b1b09db 기준) todo_setting 'device_kinds' = {기기 uuid: chair|room|desk|lab|owner}.
--      lab_device_ids는 호환용으로 따로 둠(device_kinds에서 자동으로 만들지 않음). 기기 해지·삭제 트리거가 둘 다에서 뺌.
--      'rounds.second_doctor_staff_id' = staff uuid 문자열 또는 JSON null(기본 null).
--      'rounds.chair_default_doctor' = {체어 이름(체어 규칙): staff uuid | 'owner'}('owner' = 대표원장, 기본 {}).
--      설정 안의 staff uuid는 FK가 아님 — 없는·퇴사 직원 id는 메신저가 무시.
--      todo_task.from_device_id → core.device ON DELETE SET NULL. round_item.doctor_staff_id → core.staff(NULL = 대표원장,
--      ON DELETE 기본 NO ACTION — 줄은 하루 뒤 지워짐), 인덱스 (clinic_day, doctor_staff_id).
--      체어 이름 규칙은 messenger.is_chair_name 하나(round_item.chair·chairs 값·chair_default_doctor 키 공통).
--   9. 접수 대기 reception_item(요청서 m4-reception-portal-request.md, 6551b36): 요청서 CHECK 둘(이름·메모·배정 묶음)은 CHECK 대신
--      BEFORE 트리거로 — CHECK 위반 DETAIL에 환자 이름이 들어가기 때문. 규칙은 같음(메모도 앞뒤 공백·제어 문자 없음, 요청서 초안대로).
--      '나중' 부분(source, external_ref, QR, 완료 이벤트)은 만들지 않음. 인덱스 (clinic_day) 하나 더(지우기용).
--   7. todo_phrase_day PK(coalesce(prev2,'')…) → UNIQUE NULLS NOT DISTINCT(prev2, prev1, word, clinic_day)(PK엔 식·NULL 못 씀).
--   6. 새 기기 목록 뷰는 만들지 않음 — 0020 messenger.v_place_directory 가 이미 device_id 를 줌(요청서 3-1).

CREATE FUNCTION messenger.clinic_today() RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$ SELECT (now() AT TIME ZONE 'Asia/Seoul')::date $$;
COMMENT ON FUNCTION messenger.clinic_today() IS '서울 기준 오늘 날짜(0031, 원장 동선·자주 쓰는 말 하루 단위)';
REVOKE ALL ON FUNCTION messenger.clinic_today() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION messenger.clinic_today() TO messenger_app;

-- 체어 이름 규칙 하나(round_item.chair, todo_setting 'chairs' 값·'rounds.chair_default_doctor' 키): 1~12자,
-- 앞뒤 공백 없음, 줄바꿈·제어 문자 없음(가운데 빈칸은 됨).
CREATE FUNCTION messenger.is_chair_name(t text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT t ~ '^\S(.{0,10}\S)?$' AND t !~ '[[:cntrl:]]'
$$;
REVOKE ALL ON FUNCTION messenger.is_chair_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION messenger.is_chair_name(text) TO messenger_app;

-- todo_setting 값 모양(키마다).
CREATE FUNCTION messenger.todo_setting_valid(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT COALESCE(CASE k
    WHEN 'chairs' THEN jsonb_typeof(v) = 'array' AND jsonb_array_length(v) BETWEEN 1 AND 50
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v) e WHERE jsonb_typeof(e) <> 'string' OR NOT messenger.is_chair_name(e #>> '{}'))
    WHEN 'lab_device_ids' THEN jsonb_typeof(v) = 'array' AND jsonb_array_length(v) <= 50
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v) e WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    WHEN 'device_kinds' THEN jsonb_typeof(v) = 'object'
      AND NOT EXISTS (SELECT 1 FROM jsonb_each(v) e WHERE e.key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      OR jsonb_typeof(e.value) <> 'string' OR (e.value #>> '{}') NOT IN ('chair', 'room', 'desk', 'lab', 'owner'))
    WHEN 'rounds.second_doctor_staff_id' THEN jsonb_typeof(v) = 'null' OR (jsonb_typeof(v) = 'string' AND (v #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    WHEN 'rounds.chair_default_doctor' THEN jsonb_typeof(v) = 'object'
      AND NOT EXISTS (SELECT 1 FROM jsonb_each(v) e WHERE NOT messenger.is_chair_name(e.key) OR jsonb_typeof(e.value) <> 'string'
                      OR ((e.value #>> '{}') <> 'owner' AND (e.value #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
    ELSE false END, false)
$$;
REVOKE ALL ON FUNCTION messenger.todo_setting_valid(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION messenger.todo_setting_valid(text, jsonb) TO messenger_app;

-- ── 원장 동선(진료 중) ─────────────────────────────────────
CREATE TABLE messenger.round_item (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  clinic_day date NOT NULL DEFAULT messenger.clinic_today(),
  position   integer NOT NULL CHECK (position >= 0),
  chair      text CHECK (messenger.is_chair_name(chair)),  -- 체어 이름(todo_setting 'chairs' 값과 같은 규칙)
  text       text NOT NULL CHECK (text = btrim(text) AND char_length(text) BETWEEN 1 AND 60),
  done       boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  doctor_staff_id uuid REFERENCES core.staff (id)  -- 어느 원장 동선인지. NULL = 대표원장
);
CREATE INDEX round_item_day ON messenger.round_item (clinic_day, position);
CREATE INDEX round_item_day_doctor ON messenger.round_item (clinic_day, doctor_staff_id);
COMMENT ON TABLE messenger.round_item IS
  '원장 동선(0031, M4). 짧은 진료 메모 — 환자 이름 쓰지 않음. 서울 날짜가 지난 줄은 지움(ops/queue-purge.sql, 메신저도 시작할 때). NAS 백업은 구조만(원장 2026-10-31 20:22)';

-- ── 접수 대기(데스크 접수 → 체어 배정) — 메신저 요청서 m4-reception-portal-request.md (6551b36), 원장 2026-10-31 21:31·22:24 ──
-- 환자 이름은 오늘만 보관(서울 날짜가 지나면 00:05 회차에 round_item과 함께 지움), NAS 백업 구조만, 감사 트리거 없음.
-- 이름이 오류·로그로 새지 않게: 이 표에는 CHECK·NOT NULL 위반이 없도록 BEFORE 트리거가 먼저 검사하고, 오류 글에는
-- 규칙 이름만 넣는다(PostgreSQL CHECK/NOT NULL 위반은 DETAIL "Failing row contains (…)" 로 행 전체 = 이름을 서버 로그·클라이언트에 남김).
CREATE TABLE messenger.reception_item (
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  clinic_day             date NOT NULL DEFAULT messenger.clinic_today(),
  patient_name           text NOT NULL,   -- 1~20자, 앞뒤 공백·제어 문자 없음(트리거 reception_item_check)
  note                   text NOT NULL DEFAULT '',  -- 0~60자, 앞뒤 공백·제어 문자 없음(트리거)
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by_device_id   uuid REFERENCES core.device (id) ON DELETE SET NULL,
  assigned_at            timestamptz,     -- NULL = 대기
  assigned_by_device_id  uuid REFERENCES core.device (id) ON DELETE SET NULL,
  assigned_round_item_id uuid REFERENCES messenger.round_item (id) ON DELETE SET NULL
);
CREATE INDEX reception_item_day_waiting ON messenger.reception_item (clinic_day, created_at) WHERE assigned_at IS NULL;
CREATE INDEX reception_item_day ON messenger.reception_item (clinic_day);
COMMENT ON TABLE messenger.reception_item IS
  '접수 대기(0031, M4, 원장 2026-10-31 21:31·22:24). 환자 이름은 오늘만 — 서울 날짜가 지나면 round_item과 함께 지움(ops/queue-purge.sql 00:05). NAS 백업 구조만. 감사 기록 없음. 검사는 트리거(오류에 행 값 없음)';
COMMENT ON COLUMN messenger.reception_item.patient_name IS '환자 이름(민감) — 로그·백업·감사·round_item 복사 금지. 낱말 학습에 넣지 않음';

CREATE FUNCTION messenger.reception_item_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.patient_name IS NULL OR char_length(NEW.patient_name) NOT BETWEEN 1 AND 20
     OR NEW.patient_name <> btrim(NEW.patient_name) OR NEW.patient_name ~ '^\s|\s$|[[:cntrl:]]' THEN
    RAISE EXCEPTION 'reception_item_patient_name: 환자 이름은 1~20자, 앞뒤 공백·줄바꿈 없음'
      USING ERRCODE = 'check_violation', SCHEMA = 'messenger', TABLE = 'reception_item', CONSTRAINT = 'reception_item_patient_name';
  END IF;
  IF NEW.note IS NULL OR char_length(NEW.note) > 60 OR NEW.note ~ '^\s|\s$|[[:cntrl:]]' THEN
    RAISE EXCEPTION 'reception_item_note: 메모는 60자 이하, 앞뒤 공백·줄바꿈 없음'
      USING ERRCODE = 'check_violation', SCHEMA = 'messenger', TABLE = 'reception_item', CONSTRAINT = 'reception_item_note';
  END IF;
  IF NEW.assigned_at IS NULL AND (NEW.assigned_by_device_id IS NOT NULL OR NEW.assigned_round_item_id IS NOT NULL) THEN
    RAISE EXCEPTION 'reception_item_assigned: 대기 줄(assigned_at NULL)은 배정 기기·동선 줄도 NULL'
      USING ERRCODE = 'check_violation', SCHEMA = 'messenger', TABLE = 'reception_item', CONSTRAINT = 'reception_item_assigned';
  END IF;
  IF NEW.clinic_day IS NULL OR NEW.created_at IS NULL THEN
    RAISE EXCEPTION 'reception_item_required: clinic_day·created_at 필요'
      USING ERRCODE = 'not_null_violation', SCHEMA = 'messenger', TABLE = 'reception_item', CONSTRAINT = 'reception_item_required';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION messenger.reception_item_check() FROM PUBLIC;
CREATE TRIGGER reception_item_check BEFORE INSERT OR UPDATE ON messenger.reception_item
  FOR EACH ROW EXECUTE FUNCTION messenger.reception_item_check();

-- 동선 줄 ↔ 접수 줄(서로 가리킴, 둘 다 ON DELETE SET NULL — 어느 쪽을 먼저 지워도 됨). 이름은 동선 줄에 복사하지 않고 조인.
ALTER TABLE messenger.round_item ADD COLUMN reception_item_id uuid REFERENCES messenger.reception_item (id) ON DELETE SET NULL;
CREATE UNIQUE INDEX round_item_reception ON messenger.round_item (reception_item_id) WHERE reception_item_id IS NOT NULL;

-- ── 할 일 보내기 ───────────────────────────────────────────
CREATE TABLE messenger.todo_task (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  target     text NOT NULL CHECK (target IN ('전체', '원장', '기공사', '데스크', '진료실')),
  text       text NOT NULL CHECK (text = btrim(text) AND char_length(text) BETWEEN 1 AND 60),
  from_place text NOT NULL CHECK (length(btrim(from_place)) BETWEEN 1 AND 40),
  done       boolean NOT NULL DEFAULT false,
  done_at    timestamptz,
  done_by    text CHECK (length(btrim(done_by)) BETWEEN 1 AND 40),
  from_device_id uuid REFERENCES core.device (id) ON DELETE SET NULL,  -- 보낸 기기(짝 맞추기는 이름 아닌 기기로)
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT todo_task_done CHECK (done = (done_at IS NOT NULL) AND done = (done_by IS NOT NULL))
);
CREATE INDEX todo_task_done_at ON messenger.todo_task (done, done_at);
CREATE INDEX todo_task_from_device ON messenger.todo_task (from_device_id) WHERE from_device_id IS NOT NULL;
CREATE INDEX todo_task_open ON messenger.todo_task (target, created_at) WHERE NOT done;
COMMENT ON TABLE messenger.todo_task IS
  '할 일 보내기(0031, M4). 받는 곳 = 전체·원장·기공사·데스크·진료실. 끝난 할 일은 done_at 7일 뒤 지움(ops/queue-purge.sql, 원장 2026-10-31 20:31). NAS 백업 포함';

-- ── 자주 쓰는 말(낱말 × 날짜), 숨긴 낱말 ───────────────────────
CREATE TABLE messenger.todo_word_day (
  word       text NOT NULL CHECK (char_length(word) BETWEEN 1 AND 8 AND word !~ '\s'),
  clinic_day date NOT NULL DEFAULT messenger.clinic_today(),
  PRIMARY KEY (word, clinic_day)
);
CREATE INDEX todo_word_day_day ON messenger.todo_word_day (clinic_day);
COMMENT ON TABLE messenger.todo_word_day IS
  '자주 쓰는 말(0031, M4): 낱말을 쓴 서울 날짜(같은 날 여러 번 = 한 줄). 낱말만 — 메모 문장·환자 이름 저장 안 함. 14일 지난 줄 매일 지움. NAS 백업은 구조만';
CREATE TABLE messenger.todo_word_hidden (
  word text PRIMARY KEY CHECK (char_length(word) BETWEEN 1 AND 8 AND word !~ '\s')
);
COMMENT ON TABLE messenger.todo_word_hidden IS '×로 지운 낱말(0031, 다시 배우지 않음). NAS 백업은 구조만';

-- ── 연관 문구(앞말 둘 → 다음 말) × 날짜 — 요청서 추가 요청 2026-10-31 20:52 (471cd0e) ──
-- 요청서 PK (coalesce(prev2,''), prev1, word, clinic_day) 는 PK에 식을 못 써서 PG18 UNIQUE NULLS NOT DISTINCT 로(같은 뜻:
-- prev2 NULL 끼리 같은 줄). prev2 '' 는 CHECK로 막으므로 NULL과 '' 가 섞일 일 없음.
CREATE TABLE messenger.todo_phrase_day (
  prev2      text CHECK (char_length(prev2) BETWEEN 1 AND 8 AND prev2 !~ '\s'),
  prev1      text NOT NULL CHECK (char_length(prev1) BETWEEN 1 AND 8 AND prev1 !~ '\s'),
  word       text NOT NULL CHECK (char_length(word) BETWEEN 1 AND 8 AND word !~ '\s'),
  clinic_day date NOT NULL DEFAULT messenger.clinic_today(),
  CONSTRAINT todo_phrase_day_once UNIQUE NULLS NOT DISTINCT (prev2, prev1, word, clinic_day)
);
CREATE INDEX todo_phrase_day_day ON messenger.todo_phrase_day (clinic_day);
COMMENT ON TABLE messenger.todo_phrase_day IS
  '연관 문구(0031, M4 추가 요청 20:52): 두 앞말(prev2 없으면 NULL)·앞말·다음 말 × 서울 날짜, 하루 한 줄. 말 순서와 날짜만 — 메모 원문 저장 안 함. 14일 지난 줄 매일 지움. NAS 백업은 구조만. 숨긴 낱말은 메신저가 지움(DELETE)';

-- ── 원장 설정 ────────────────────────────────────────────
CREATE TABLE messenger.todo_setting (
  key        text PRIMARY KEY CHECK (key IN ('chairs', 'lab_device_ids', 'device_kinds', 'rounds.second_doctor_staff_id', 'rounds.chair_default_doctor')),
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT todo_setting_shape CHECK (messenger.todo_setting_valid(key, value))
);
INSERT INTO messenger.todo_setting (key, value) VALUES
  ('chairs', '["1번","2번","3번","4번","5번","6번","7번","수술실"]'),
  ('lab_device_ids', '[]'),
  ('device_kinds', '{}'),
  ('rounds.second_doctor_staff_id', 'null'),
  ('rounds.chair_default_doctor', '{}');
COMMENT ON TABLE messenger.todo_setting IS
  '할 일 원장 설정(0031): chairs = 체어 이름 배열(기본 1번~7번·수술실), lab_device_ids = 기공실 PC core.device.id 배열(해지·삭제하면 트리거가 뺌). 기기 고르기는 messenger.v_place_directory';

-- 기기 해지·삭제 → lab_device_ids 에서 뺌(주인 migrator 권한으로 — 포털 역할에 messenger 권한 없음)
CREATE FUNCTION messenger.todo_setting_drop_device() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE messenger.todo_setting
     SET value = COALESCE((SELECT jsonb_agg(e) FROM jsonb_array_elements(value) e WHERE e #>> '{}' <> OLD.id::text), '[]'::jsonb),
         updated_at = now()
   WHERE key = 'lab_device_ids' AND value ? OLD.id::text;
  UPDATE messenger.todo_setting SET value = value - OLD.id::text, updated_at = now()
   WHERE key = 'device_kinds' AND value ? OLD.id::text;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION messenger.todo_setting_drop_device() FROM PUBLIC;
CREATE TRIGGER todo_setting_drop_revoked AFTER UPDATE OF revoked_at ON core.device
  FOR EACH ROW WHEN (NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL) EXECUTE FUNCTION messenger.todo_setting_drop_device();
CREATE TRIGGER todo_setting_drop_deleted AFTER DELETE ON core.device
  FOR EACH ROW EXECUTE FUNCTION messenger.todo_setting_drop_device();

-- ── 권한·RLS(여섯 표(접수 대기 포함) messenger_app CRUD, todo_phrase_day는 UPDATE 없이) ──────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['round_item', 'reception_item', 'todo_task', 'todo_word_day', 'todo_word_hidden', 'todo_setting'] LOOP
    EXECUTE format('ALTER TABLE messenger.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON messenger.%I TO messenger_app USING (true) WITH CHECK (true)', t || '_messenger', t);
    EXECUTE format('REVOKE ALL ON messenger.%I FROM PUBLIC', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON messenger.%I TO messenger_app', t);
  END LOOP;
END $$;
ALTER TABLE messenger.todo_phrase_day ENABLE ROW LEVEL SECURITY;
CREATE POLICY todo_phrase_day_messenger ON messenger.todo_phrase_day TO messenger_app USING (true) WITH CHECK (true);
REVOKE ALL ON messenger.todo_phrase_day FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON messenger.todo_phrase_day TO messenger_app;  -- 요청서: select/insert/delete (UPDATE 없음)

-- ── 백업 ─────────────────────────────────────────────────
INSERT INTO ops.backup_scope (kind, name, nas, nas_retention_days, structure_only, note) VALUES
  ('table', 'messenger.round_item', true, NULL, true,
   '원장 동선 — NAS 백업에는 구조만, 데이터 제외. 서울 날짜가 지나면 지움(원장 2026-10-31 20:22 "하루지나면 지우고, 백업도 안해도")'),
  ('table', 'messenger.todo_word_day', true, NULL, true,
   '자주 쓰는 말 낱말×날짜 — NAS 백업에는 구조만(메신저 M4 요청서 "백업 제외 가능"), 14일 지난 줄 지움'),
  ('table', 'messenger.todo_word_hidden', true, NULL, true,
   '숨긴 낱말 — NAS 백업에는 구조만(자주 쓰는 말과 같이)'),
  ('table', 'messenger.reception_item', true, NULL, true,
   '접수 대기(환자 이름) — NAS 백업에는 구조만(데이터 절대 안 들어감), 서울 날짜 지나면 지움(메신저 요청서 6551b36)'),
  ('table', 'messenger.todo_phrase_day', true, NULL, true,
   '연관 문구 말 순서×날짜 — NAS 백업에는 구조만(요청서 20:52 "백업 대상에서 뺌"), 14일 지난 줄 지움');
ALTER TABLE ops.backup_scope ADD CONSTRAINT m4_structure_only
  CHECK (name NOT IN ('messenger.round_item', 'messenger.todo_word_day', 'messenger.todo_word_hidden', 'messenger.todo_phrase_day', 'messenger.reception_item') OR structure_only);
