-- 0038 자동 출석. 등록·동의한 휴대폰이 업무망에 처음 보이면 그날 그 시각을 출석으로 남긴다.
-- 퇴근·유예·근무시간 계산은 없다. 기존 출퇴근(attendance.punch)은 건드리지 않는다.
-- 원본 확인 기록은 출석을 남긴 뒤, 그리고 날짜가 지나면 지운다. MAC은 퇴사·동의 철회 때 바로 지운다.
-- 기능은 기본 꺼짐. 실패하면 이 파일 전체가 되돌아간다.

-- ── 설정 ──────────────────────────────────────────────────
CREATE FUNCTION core.lan_schedule_problem(p jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  k text;
  el jsonb;
  items jsonb;
  i int;
  j int;
  s1 int;
  e1 int;
  s2 int;
  e2 int;
  n int;
BEGIN
  IF jsonb_typeof(p) <> 'object' OR NOT (p ? 'ranges') OR (SELECT count(*) FROM jsonb_object_keys(p)) <> 1 THEN
    RETURN '자동 출석 시간 설정 형식이 아닙니다.';
  END IF;
  IF jsonb_typeof(p -> 'ranges') <> 'object' THEN
    RETURN '자동 출석 시간 설정 형식이 아닙니다.';
  END IF;
  FOR k IN SELECT jsonb_object_keys(p -> 'ranges') LOOP
    IF k NOT IN ('1', '10') THEN
      RETURN '1분과 10분만 쓸 수 있습니다.';
    END IF;
    items := p -> 'ranges' -> k;
    IF jsonb_typeof(items) <> 'array' THEN
      RETURN '시간 범위는 목록이어야 합니다.';
    END IF;
    n := jsonb_array_length(items);
    IF n > 12 THEN
      RETURN '범위는 간격마다 12개까지입니다.';
    END IF;
    FOR i IN 0 .. n - 1 LOOP
      el := items -> i;
      IF jsonb_typeof(el) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(el)) <> 2 OR NOT (el ? 'start' AND el ? 'end') THEN
        RETURN '시간 범위는 시작과 끝만 적습니다.';
      END IF;
      IF (el ->> 'start') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR (el ->> 'end') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
        RETURN '시각은 08:30처럼 적어 주세요.';
      END IF;
      s1 := split_part(el ->> 'start', ':', 1)::int * 60 + split_part(el ->> 'start', ':', 2)::int;
      e1 := split_part(el ->> 'end', ':', 1)::int * 60 + split_part(el ->> 'end', ':', 2)::int;
      IF s1 >= e1 THEN
        RETURN '끝 시각이 시작보다 뒤여야 합니다.';
      END IF;
      FOR j IN 0 .. i - 1 LOOP
        s2 := split_part(items -> j ->> 'start', ':', 1)::int * 60 + split_part(items -> j ->> 'start', ':', 2)::int;
        e2 := split_part(items -> j ->> 'end', ':', 1)::int * 60 + split_part(items -> j ->> 'end', ':', 2)::int;
        IF s1 < e2 AND s2 < e1 THEN
          RETURN '같은 간격의 시간이 겹칩니다.';
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION core.lan_schedule_problem(jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION core.check_setting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  minimum numeric;
  cap integer;
  problem text;
BEGIN
  IF NEW.key = 'half_day_annual_cap_days' AND jsonb_typeof(NEW.value) <> 'null' THEN
    SELECT (value #>> '{}')::numeric INTO minimum FROM core.setting WHERE key = 'half_day_legal_minimum_days';
    IF jsonb_typeof(NEW.value) <> 'number' OR (NEW.value #>> '{}')::numeric < minimum THEN
      RAISE EXCEPTION '반차 연간 상한은 법정 최소(연 %일분)보다 적게 정할 수 없습니다.', minimum USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.key = 'parttime_monthly_rounding' AND NEW.value NOT IN ('"per_grant"', '"cumulative"') THEN
    RAISE EXCEPTION 'parttime_monthly_rounding은 per_grant 또는 cumulative만 됩니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.key = 'attendance_photo_retention_days' THEN
    SELECT coalesce(min(retention_days), 30) INTO cap FROM core.privacy_consent
    WHERE purpose = 'attendance_photo' AND decision = 'consented' AND withdrawn_on IS NULL;
    IF jsonb_typeof(NEW.value) <> 'number' OR (NEW.value #>> '{}')::numeric < 1 OR (NEW.value #>> '{}')::numeric > cap THEN
      RAISE EXCEPTION '출퇴근 사진 보관 기간은 1일 이상, 동의서에 적힌 기간(%일) 이하로만 정할 수 있습니다. 늘리려면 다시 동의를 받아야 합니다.', cap
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.key = 'attendance_photo_enabled' AND NEW.value = 'true'::jsonb
     AND NOT EXISTS (SELECT 1 FROM core.privacy_consent c
                     WHERE c.purpose = 'attendance_photo' AND c.decision = 'consented' AND c.withdrawn_on IS NULL) THEN
    RAISE EXCEPTION '출퇴근 사진 기능은 직원 동의서(docs/출퇴근사진_동의서_초안.md)를 받아 한 명 이상 등록한 뒤에 켤 수 있습니다.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.key = 'messenger_message_retention_days' AND jsonb_typeof(NEW.value) <> 'null'
     AND (jsonb_typeof(NEW.value) <> 'number' OR (NEW.value #>> '{}')::numeric <> trunc((NEW.value #>> '{}')::numeric)
          OR (NEW.value #>> '{}')::numeric < 1 OR (NEW.value #>> '{}')::numeric > 3650) THEN
    RAISE EXCEPTION '메신저 메시지 보관 기간은 1~3650일 정수 또는 null(영구 보관)만 됩니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.key = 'messenger_directory_show_job_title' AND jsonb_typeof(NEW.value) <> 'boolean' THEN
    RAISE EXCEPTION 'messenger_directory_show_job_title은 true 또는 false만 됩니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.key = 'lan_attendance_enabled' AND jsonb_typeof(NEW.value) <> 'boolean' THEN
    RAISE EXCEPTION '자동 출석은 켜기 또는 끄기만 됩니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.key = 'lan_attendance_schedule' THEN
    problem := core.lan_schedule_problem(NEW.value);
    IF problem IS NOT NULL THEN
      RAISE EXCEPTION '%', problem USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

INSERT INTO core.setting (key, value, description) VALUES
  ('lan_attendance_enabled', 'false', '자동 출석. 기본 꺼짐. 켜도 동의한 직원만'),
  ('lan_attendance_schedule', '{"ranges":{"1":[{"start":"08:30","end":"10:00"},{"start":"12:30","end":"14:30"},{"start":"18:00","end":"20:00"}],"10":[{"start":"09:30","end":"19:30"}]}}',
   '자동 출석 확인 간격(분)별 시간. 1과 10만. 겹치면 더 짧은 간격. 범위 밖은 확인하지 않음')
ON CONFLICT (key) DO NOTHING;

-- ── 동의 · 휴대폰 ──────────────────────────────────────────
CREATE TABLE attendance.lan_consent (
  staff_id      uuid PRIMARY KEY REFERENCES core.staff (id),
  consented_on  date NOT NULL,
  recorded_by   uuid NOT NULL REFERENCES core.account (id),
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  withdrawn_on  date,
  CHECK (withdrawn_on IS NULL OR withdrawn_on >= consented_on)
);
COMMENT ON TABLE attendance.lan_consent IS '자동 출석 동의. 철회하거나 동의 전이면 그 직원은 이 기능을 쓰지 않는다.';

CREATE TABLE attendance.lan_device (
  staff_id      uuid PRIMARY KEY REFERENCES core.staff (id),
  mac           text NOT NULL CHECK (mac ~ '^([0-9a-f]{2}:){5}[0-9a-f]{2}$'),
  registered_by uuid NOT NULL REFERENCES core.account (id),
  registered_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX lan_device_mac ON attendance.lan_device (mac);
COMMENT ON TABLE attendance.lan_device IS '자동 출석용 휴대폰 MAC. 동의 중에만. 퇴사·철회 때 행을 지운다. 감사 로그에는 남기지 않는다.';

CREATE FUNCTION attendance.lan_device_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  first_octet int;
BEGIN
  first_octet := get_byte(decode(replace(NEW.mac, ':', ''), 'hex'), 0);
  IF (first_octet & 3) <> 0 THEN
    RAISE EXCEPTION '이 치과 Wi-Fi에서 ''개인 Wi-Fi 주소''를 꺼 주세요.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM attendance.lan_consent c
    WHERE c.staff_id = NEW.staff_id AND c.withdrawn_on IS NULL
      AND c.consented_on <= (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date
  ) THEN
    RAISE EXCEPTION '자동 출석 동의가 없습니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM core.staff s WHERE s.id = NEW.staff_id AND s.status <> 'active') THEN
    RAISE EXCEPTION '퇴사한 직원의 휴대폰은 등록할 수 없습니다.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lan_device_guard BEFORE INSERT OR UPDATE ON attendance.lan_device
  FOR EACH ROW EXECUTE FUNCTION attendance.lan_device_guard();

-- ── 출석(하루 첫 시각) · 원본 확인 ────────────────────────────────
CREATE TABLE attendance.lan_presence (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id           uuid NOT NULL REFERENCES core.staff (id),
  work_date          date NOT NULL,
  seen_at            timestamptz NOT NULL,
  corrected_seen_at  timestamptz,
  corrected_by       uuid REFERENCES core.account (id),
  corrected_at       timestamptz,
  correction_reason  text,
  UNIQUE (staff_id, work_date),
  CHECK (work_date = (seen_at AT TIME ZONE 'Asia/Seoul')::date),
  CHECK (corrected_seen_at IS NULL OR work_date = (corrected_seen_at AT TIME ZONE 'Asia/Seoul')::date),
  CHECK ((corrected_seen_at IS NULL) = (corrected_at IS NULL)),
  CHECK (corrected_seen_at IS NULL OR btrim(coalesce(correction_reason, '')) <> ''),
  CHECK ((corrected_by IS NULL) = (corrected_seen_at IS NULL))
);
COMMENT ON TABLE attendance.lan_presence IS '자동 출석. seen_at은 그날 처음 보인 시각(원본). 고친 시각은 corrected_seen_at. 근무시간 계산에 쓰지 않는다.';

CREATE FUNCTION attendance.lan_presence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '출석 기록은 지울 수 없습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (OLD.staff_id, OLD.work_date, OLD.seen_at) IS DISTINCT FROM (NEW.staff_id, NEW.work_date, NEW.seen_at) THEN
    RAISE EXCEPTION '출석 시각 원본은 고칠 수 없습니다. 수정은 수정 칸에 남깁니다.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lan_presence_guard BEFORE UPDATE OR DELETE ON attendance.lan_presence
  FOR EACH ROW EXECUTE FUNCTION attendance.lan_presence_guard();

CREATE TABLE attendance.lan_observation (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id  uuid NOT NULL REFERENCES core.staff (id),
  seen_at   timestamptz NOT NULL,
  work_date date NOT NULL,
  CHECK (work_date = (seen_at AT TIME ZONE 'Asia/Seoul')::date)
);
COMMENT ON TABLE attendance.lan_observation IS '자동 출석 원본 확인. MAC 없음. 출석을 남기거나 날짜가 지나면 지운다.';

-- 퇴사·동의 철회 때 MAC과 남은 원본 확인을 바로 지운다. 출석 시각(lan_presence)은 남긴다.
CREATE FUNCTION attendance.lan_drop_mac() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, attendance AS $$
BEGIN
  IF TG_TABLE_NAME = 'staff' THEN
    IF NEW.status = 'retired' AND OLD.status IS DISTINCT FROM 'retired' THEN
      DELETE FROM attendance.lan_device WHERE staff_id = NEW.id;
      DELETE FROM attendance.lan_observation WHERE staff_id = NEW.id;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.withdrawn_on IS NOT NULL AND OLD.withdrawn_on IS NULL THEN
    DELETE FROM attendance.lan_device WHERE staff_id = NEW.staff_id;
    DELETE FROM attendance.lan_observation WHERE staff_id = NEW.staff_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION attendance.lan_drop_mac() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attendance.lan_drop_mac() TO r_owner, r_desk;

CREATE TRIGGER lan_drop_mac_staff AFTER UPDATE OF status ON core.staff
  FOR EACH ROW EXECUTE FUNCTION attendance.lan_drop_mac();
CREATE TRIGGER lan_drop_mac_consent AFTER UPDATE OF withdrawn_on ON attendance.lan_consent
  FOR EACH ROW EXECUTE FUNCTION attendance.lan_drop_mac();

CREATE OR REPLACE FUNCTION ops.redact(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT j - ARRAY['password_hash', 'pin_hash', 'totp_secret', 'token_hash', 'code_hash', 'mac']
$$;

-- 범위 안인지(간격 정렬과 무관). 범위 밖 확인은 출석으로 받지 않는다.
CREATE FUNCTION attendance.lan_minute_inside(p_minute integer) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
DECLARE
  sched jsonb;
  k text;
  el jsonb;
  s int;
  e int;
BEGIN
  SELECT value INTO sched FROM core.setting WHERE key = 'lan_attendance_schedule';
  IF sched IS NULL OR jsonb_typeof(sched -> 'ranges') <> 'object' THEN
    RETURN false;
  END IF;
  FOR k IN SELECT jsonb_object_keys(sched -> 'ranges') LOOP
    FOR el IN SELECT value FROM jsonb_array_elements(sched -> 'ranges' -> k) LOOP
      s := split_part(el ->> 'start', ':', 1)::int * 60 + split_part(el ->> 'start', ':', 2)::int;
      e := split_part(el ->> 'end', ':', 1)::int * 60 + split_part(el ->> 'end', ':', 2)::int;
      IF p_minute >= s AND p_minute < e THEN
        RETURN true;
      END IF;
    END LOOP;
  END LOOP;
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION attendance.lan_minute_inside(integer) FROM PUBLIC;

CREATE FUNCTION attendance.lan_purge_observations(p_today date DEFAULT (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, attendance AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM attendance.lan_observation o
  WHERE o.work_date < p_today
     OR EXISTS (
       SELECT 1 FROM attendance.lan_presence p
       WHERE p.staff_id = o.staff_id AND p.work_date = o.work_date
     );
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION attendance.lan_purge_observations(date) FROM PUBLIC;

-- 호스트 도우미가 부르는 기록. 그날 첫 시각만. 이미 있으면 시각을 유지하고 원본 확인은 지운다.
CREATE FUNCTION attendance.lan_note_seen(p_staff uuid, p_seen timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, attendance, core AS $$
DECLARE
  v_day date := (p_seen AT TIME ZONE 'Asia/Seoul')::date;
  v_minute int := extract(hour FROM p_seen AT TIME ZONE 'Asia/Seoul')::int * 60
                + extract(minute FROM p_seen AT TIME ZONE 'Asia/Seoul')::int;
BEGIN
  IF NOT coalesce(core.setting_bool('lan_attendance_enabled'), false) THEN
    RETURN 'disabled';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.staff s WHERE s.id = p_staff AND s.status = 'active') THEN
    RETURN 'skipped';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM attendance.lan_consent c
    WHERE c.staff_id = p_staff AND c.withdrawn_on IS NULL AND c.consented_on <= v_day
  ) OR NOT EXISTS (SELECT 1 FROM attendance.lan_device d WHERE d.staff_id = p_staff) THEN
    RETURN 'skipped';
  END IF;
  IF NOT attendance.lan_minute_inside(v_minute) THEN
    RETURN 'outside';
  END IF;
  INSERT INTO attendance.lan_observation (staff_id, seen_at, work_date) VALUES (p_staff, p_seen, v_day);
  IF EXISTS (SELECT 1 FROM attendance.lan_presence p WHERE p.staff_id = p_staff AND p.work_date = v_day) THEN
    PERFORM attendance.lan_purge_observations(v_day);
    RETURN 'already';
  END IF;
  INSERT INTO attendance.lan_presence (staff_id, work_date, seen_at) VALUES (p_staff, v_day, p_seen);
  PERFORM attendance.lan_purge_observations(v_day);
  RETURN 'recorded';
END $$;
REVOKE ALL ON FUNCTION attendance.lan_note_seen(uuid, timestamptz) FROM PUBLIC;

-- 아직 오늘 출석이 아닌, 동의·등록된 휴대폰만. MAC은 이 함수로만 호스트에 나간다.
CREATE FUNCTION attendance.lan_list_devices()
RETURNS TABLE (staff_id uuid, mac text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, attendance, core AS $$
  SELECT d.staff_id, d.mac
  FROM attendance.lan_device d
  JOIN core.staff s ON s.id = d.staff_id AND s.status = 'active'
  JOIN attendance.lan_consent c ON c.staff_id = d.staff_id AND c.withdrawn_on IS NULL
    AND c.consented_on <= (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date
  WHERE coalesce(core.setting_bool('lan_attendance_enabled'), false)
    AND NOT EXISTS (
      SELECT 1 FROM attendance.lan_presence p
      WHERE p.staff_id = d.staff_id
        AND p.work_date = (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date
    )
$$;
REVOKE ALL ON FUNCTION attendance.lan_list_devices() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION attendance.lan_note_seen(uuid, timestamptz), attendance.lan_list_devices(),
  attendance.lan_purge_observations(date) TO app_login;

-- ── 권한 ──────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON attendance.lan_consent, attendance.lan_device TO r_owner, r_desk;
GRANT SELECT, UPDATE (corrected_seen_at, corrected_by, corrected_at, correction_reason)
  ON attendance.lan_presence TO r_owner, r_desk;
GRANT SELECT ON attendance.lan_presence TO r_owner, r_desk;

ALTER TABLE attendance.lan_consent ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance.lan_device ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance.lan_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance.lan_observation ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON attendance.lan_consent TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_all ON attendance.lan_consent TO r_desk USING (true) WITH CHECK (true);
CREATE POLICY owner_all ON attendance.lan_device TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_all ON attendance.lan_device TO r_desk USING (true) WITH CHECK (true);
CREATE POLICY owner_all ON attendance.lan_presence TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_all ON attendance.lan_presence TO r_desk USING (true) WITH CHECK (true);
-- 원본 확인은 역할에 정책을 주지 않는다. 보안 정의 함수만 읽고 지운다.

SELECT ops.enable_audit('attendance.lan_presence');

ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled', 'leave_exempt_changed',
  'work_term_deleted', 'pin_changed', 'daily_attendance_changed', 'leave_overlap_exempt_changed', 'attendance_day_marked',
  'hourly_hours_sum_changed', 'leave_owner_entry', 'leave_owner_entry_changed',
  'can_request_leave_for_others_changed',
  'compensatory_half_day_eligible_changed',
  'compensatory_half_day_entered', 'compensatory_half_day_changed', 'compensatory_half_day_cancelled',
  'compensatory_half_day_auto_cancelled',
  'temporary_holiday_added', 'temporary_holiday_removed',
  'lan_consent_recorded', 'lan_consent_withdrawn', 'lan_device_registered', 'lan_device_removed', 'lan_presence_corrected'));
