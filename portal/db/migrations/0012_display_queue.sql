-- 0012 원내 메신저 연동(원장 결정 2026-10-22)
--
-- 1. 기기 용도 'display'(대기실 TV): 로그인·입력 없이 대기 순번 표시만. DB 역할 r_display(NOLOGIN, 앱이 SET ROLE)는
--    가린 이름 표시 뷰 하나만 읽는다. core·연차·출퇴근·메신저 원본 표는 읽을 수 없다.
-- 2. messenger.queue_entry(대기 순번): 환자 이름이 들어가므로 NAS 백업에는 **구조만**(데이터 제외,
--    pg_dump --exclude-table-data). 그날 것만 쓰고 지난 기록은 메신저가 지운다.
-- 3. PIN 잠금·관리자는 core 하나로: 메신저는 계정·잠금 칸을 읽거나 바꿀 수 없고(0008), 관리자는 포털 원장 계정
--    (비밀번호+OTP, 첫 설치를 마친 계정) 하나뿐 — 메신저 전용 관리자 역할·잠금 규칙을 만들지 않는다(core.is_portal_admin).

-- ── 1. 기기 용도 display ──────────────────────────────────────
ALTER TABLE core.device DROP CONSTRAINT device_purpose_check;
ALTER TABLE core.device ADD CONSTRAINT device_purpose_check CHECK (purpose IN ('kiosk', 'desk', 'owner', 'station', 'display'));
COMMENT ON COLUMN core.device.purpose IS 'kiosk=출퇴근 태블릿, desk=데스크 PC, owner=원장 PC, station=진료실·체어 공용 PC(메신저 좌석), display=대기실 TV(표시 전용, 로그인·입력 없음)';
ALTER TABLE core.device_enrollment DROP CONSTRAINT device_enrollment_purpose_check;
ALTER TABLE core.device_enrollment ADD CONSTRAINT device_enrollment_purpose_check CHECK (purpose IN ('kiosk', 'desk', 'owner', 'station', 'display'));

-- 표시 기기에는 로그인 세션이 생기지 않는다(앱이 막고, DB도 막는다)
CREATE FUNCTION core.no_session_on_display() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
BEGIN
  IF (SELECT purpose FROM core.device WHERE id = NEW.device_id) = 'display' THEN
    RAISE EXCEPTION '대기실 TV(표시 전용 기기)에서는 로그인할 수 없습니다.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER session_not_on_display BEFORE INSERT ON core.session FOR EACH ROW EXECUTE FUNCTION core.no_session_on_display();

-- ── 2. 대기 순번(메신저) ─────────────────────────────────────
CREATE TABLE messenger.queue_entry (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  patient_name text NOT NULL CHECK (length(btrim(patient_name)) BETWEEN 1 AND 40),
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'called', 'in_treatment', 'done', 'cancelled')),
  room         text CHECK (room IS NULL OR length(room) <= 40),          -- 부른 진료실·체어(예: '체어 3')
  created_at   timestamptz NOT NULL DEFAULT now(),
  called_at    timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES core.account (id)
);
CREATE INDEX queue_entry_created ON messenger.queue_entry (created_at);
COMMENT ON TABLE messenger.queue_entry IS '대기실 대기 순번(환자 이름 포함). NAS 백업은 구조만(ops.backup_scope structure_only). 대기실 TV는 messenger.v_queue_display(이름 가림)만 읽음';
ALTER TABLE messenger.queue_entry ENABLE ROW LEVEL SECURITY;
CREATE POLICY queue_entry_messenger ON messenger.queue_entry TO messenger_app USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, DELETE ON messenger.queue_entry TO messenger_app;
GRANT UPDATE (status, room, called_at, updated_at) ON messenger.queue_entry TO messenger_app;

-- 이름 가림: 가운데 글자를 *로(홍길동 → 홍*동, 남궁길동 → 남**동, 홍길 → 홍*, 홍 → *)
CREATE FUNCTION messenger.mask_name(p text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN p IS NULL THEN NULL
    WHEN char_length(btrim(p)) <= 1 THEN '*'
    WHEN char_length(btrim(p)) = 2 THEN left(btrim(p), 1) || '*'
    ELSE left(btrim(p), 1) || repeat('*', char_length(btrim(p)) - 2) || right(btrim(p), 1)
  END
$$;

-- 대기실 TV가 읽는 유일한 것: 오늘(서울) 대기·호출·진료 중, 이름은 가린 채로
CREATE VIEW messenger.v_queue_display WITH (security_barrier) AS
  SELECT q.id, messenger.mask_name(q.patient_name) AS display_name, q.status, q.room, q.created_at, q.called_at
  FROM messenger.queue_entry q
  WHERE q.status IN ('waiting', 'called', 'in_treatment')
    AND q.created_at >= ((now() AT TIME ZONE 'Asia/Seoul')::date) AT TIME ZONE 'Asia/Seoul';
COMMENT ON VIEW messenger.v_queue_display IS '대기실 TV용(이름 가림, 오늘 것만). r_display는 이 뷰만 읽는다';

GRANT USAGE ON SCHEMA messenger TO r_display;
GRANT SELECT ON messenger.v_queue_display TO r_display;
GRANT EXECUTE ON FUNCTION messenger.mask_name(text) TO r_display, messenger_app;
-- 원장 화면에서 대기 화면을 미리 볼 수 있게 같은 뷰만(원본 이름은 원장도 이 경로로는 안 봄)
GRANT USAGE ON SCHEMA messenger TO r_owner;
GRANT SELECT ON messenger.v_queue_display TO r_owner;

-- ── 백업 범위: 표 단위 '구조만' ────────────────────────────────
ALTER TABLE ops.backup_scope DROP CONSTRAINT backup_scope_kind_check;
ALTER TABLE ops.backup_scope ADD CONSTRAINT backup_scope_kind_check CHECK (kind IN ('schema', 'files', 'table'));
ALTER TABLE ops.backup_scope ADD COLUMN structure_only boolean NOT NULL DEFAULT false;
ALTER TABLE ops.backup_scope ADD CONSTRAINT structure_only_tables CHECK (NOT structure_only OR kind = 'table');
INSERT INTO ops.backup_scope (kind, name, nas, nas_retention_days, structure_only, note) VALUES
  ('table', 'messenger.queue_entry', true, NULL, true, '대기 순번(환자 이름) — NAS 백업에는 구조만, 데이터 제외(pg_dump --exclude-table-data, 결정 2026-10-22)');
ALTER TABLE ops.backup_scope ADD CONSTRAINT queue_entry_structure_only CHECK (name <> 'messenger.queue_entry' OR structure_only);
COMMENT ON COLUMN ops.backup_scope.structure_only IS 'true = 표 구조만 백업(데이터 제외). backup.sh가 ops.pg_dump_args()로 --exclude-table-data를 붙인다';

-- backup.sh가 쓰는 pg_dump 인자: NAS 대상이 아닌 스키마는 통째로 빼고, 구조만인 표는 데이터만 뺀다
CREATE FUNCTION ops.pg_dump_args() RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
  SELECT '--exclude-schema=' || name FROM ops.backup_scope WHERE kind = 'schema' AND NOT nas
  UNION ALL
  SELECT '--exclude-table-data=' || name FROM ops.backup_scope WHERE kind = 'table' AND structure_only
  ORDER BY 1
$$;
REVOKE ALL ON FUNCTION ops.pg_dump_args() FROM PUBLIC;
GRANT USAGE ON SCHEMA ops TO backup_reader;
GRANT EXECUTE ON FUNCTION ops.pg_dump_args() TO backup_reader, ops_writer, r_owner;

-- ── 3. 관리자는 포털 원장 계정 하나 ─────────────────────────────
-- 메신저가 '관리자 기능'을 열 때 묻는 함수: 세션이 원장 계정이고 첫 설치(비밀번호 변경·OTP)를 마쳤는지.
-- 메신저 전용 관리자 계정·역할은 없다. 원장 계정은 하나뿐(account_single_owner, 0002), 계정 역할은 owner·desk·staff뿐.
CREATE FUNCTION core.is_portal_admin(p_token_hash bytea) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT EXISTS (SELECT 1 FROM core.messenger_session(p_token_hash) m WHERE m.role = 'owner')
$$;
REVOKE ALL ON FUNCTION core.is_portal_admin(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.is_portal_admin(bytea) TO messenger_app;
COMMENT ON FUNCTION core.is_portal_admin(bytea) IS '메신저 관리자 판단은 이 함수 하나: 포털 원장 계정(비밀번호+OTP, 첫 설치 완료) 세션일 때만 true';
