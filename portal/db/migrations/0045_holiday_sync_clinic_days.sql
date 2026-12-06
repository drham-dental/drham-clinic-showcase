-- 0045 공식 공휴일 자동 갱신, 진료일 20일 알림, 이미 쓴 보상반차를 연차 반차로 바꾸기.
-- 있는 공휴일 행은 지우지 않는다. 새 날짜만 넣고, 이름이 비어 있을 때만 채운다.
-- 2026~2027 시드(kasi_wolryeok)는 calendar_day로 복사하지 않는다. 새로 넣는 공식 공휴일만
-- core.calendar_day(public_holiday)에 같이 넣어 그 뒤 연차 소정근로일과 맞춘다.
-- 이미 쓴(오늘 포함) 보상반차는 그 주 연차 승인 때 취소만 하지 않고, 같은 날 오전반차 신청으로 남긴다.
-- 아직 안 쓴 보상반차는 예전처럼 자동 취소. 연차를 나중에 취소해도 바뀐 반차·취소된 보상반차는 되돌리지 않는다.
-- 실패하면 이 파일 전체가 되돌아간다. 이미 적용된 파일을 고치지 않는다.

-- ── 출처에 키 없는 달력(google_ical)을 더한다 ─────────────────
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
  WHERE conrelid = 'core.kr_public_holiday'::regclass AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%kasi_wolryeok%';
  IF c IS NULL THEN RAISE EXCEPTION '공휴일 source 제약을 찾지 못했습니다.'; END IF;
  EXECUTE format('ALTER TABLE core.kr_public_holiday DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE core.kr_public_holiday ADD CONSTRAINT kr_public_holiday_source_check
  CHECK (source IN ('kasi_wolryeok', 'owner', 'data_go_kr', 'google_ical'));
COMMENT ON TABLE core.kr_public_holiday IS
  '한국 공휴일(대체·선거·임시 포함). 보상반차 주 자격과 진료일수. 연차 소정근로일은 core.calendar_day. 자동 갱신은 source=data_go_kr(특일정보) 또는 google_ical(키 없을 때). 행은 자동으로 지우지 않음';
COMMENT ON COLUMN core.kr_public_holiday.external_key IS '특일정보 locdate(YYYYMMDD) 또는 달력 날짜. 없으면 비움';

-- 원장 세션이 공식 공휴일을 마음대로 넣지 못하게, 갱신 트랜잭션만(app.holiday_sync=1) 허용한다.
CREATE OR REPLACE FUNCTION core.guard_kr_public_holiday() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  sync boolean := coalesce(current_setting('app.holiday_sync', true), '') = '1';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.kind <> 'temporary' OR OLD.source <> 'owner' THEN
      RAISE EXCEPTION '공식 공휴일은 지울 수 없습니다. 임시공휴일만 지울 수 있습니다.' USING ERRCODE = 'check_violation';
    END IF;
    IF current_user IS DISTINCT FROM 'r_owner' THEN
      RAISE EXCEPTION '임시공휴일은 원장님만 지울 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NOT sync OR current_user IS DISTINCT FROM 'r_owner' THEN
      RAISE EXCEPTION '공휴일은 자동 갱신에서 비어 있는 이름만 채웁니다.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.day IS DISTINCT FROM OLD.day OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.source IS DISTINCT FROM OLD.source
       OR NEW.external_key IS DISTINCT FROM OLD.external_key OR NEW.source_note IS DISTINCT FROM OLD.source_note
       OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION '자동 갱신은 비어 있는 이름만 채웁니다.' USING ERRCODE = 'check_violation';
    END IF;
    IF btrim(OLD.name) <> '' AND NEW.name IS DISTINCT FROM OLD.name THEN
      RAISE EXCEPTION '이미 이름이 있는 공휴일은 바꾸지 않습니다.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.kind = 'temporary' AND NOT sync THEN
    IF current_user IS DISTINCT FROM 'r_owner' THEN
      RAISE EXCEPTION '임시공휴일은 원장님만 추가할 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.source := 'owner';
    RETURN NEW;
  END IF;
  IF sync AND current_user = 'r_owner' AND NEW.source IN ('data_go_kr', 'google_ical')
     AND NEW.kind IN ('statutory', 'substitute', 'election', 'temporary') THEN
    RETURN NEW;
  END IF;
  IF current_user IN ('migrator', 'postgres') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '공식 공휴일은 자동 갱신으로만 넣습니다.' USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS kr_public_holiday_guard ON core.kr_public_holiday;
CREATE TRIGGER kr_public_holiday_guard BEFORE INSERT OR UPDATE OR DELETE ON core.kr_public_holiday
  FOR EACH ROW EXECUTE FUNCTION core.guard_kr_public_holiday();
GRANT UPDATE (name) ON core.kr_public_holiday TO r_owner;

-- ── 원장 알림(공휴일 해 처음 반영, 진료일 20일 이하). 확인은 계정마다 ──
CREATE TABLE core.owner_notice (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  kind        text NOT NULL CHECK (kind IN ('holiday_year', 'clinic_days')),
  dedupe_key  text NOT NULL UNIQUE CHECK (btrim(dedupe_key) <> ''),
  message     text NOT NULL CHECK (btrim(message) <> ''),
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE core.owner_notice IS
  '원장만 보는 알림. 같은 dedupe_key는 한 번. 공휴일 해가 처음 들어올 때, 휴진으로 그 달 진료일이 20일 이하가 될 때';
CREATE TABLE core.owner_notice_ack (
  notice_id  uuid NOT NULL REFERENCES core.owner_notice (id),
  account_id uuid NOT NULL REFERENCES core.account (id),
  acked_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notice_id, account_id)
);
GRANT SELECT, INSERT ON core.owner_notice TO r_owner;
GRANT SELECT, INSERT ON core.owner_notice_ack TO r_owner;
ALTER TABLE core.owner_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.owner_notice_ack ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON core.owner_notice TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_ack ON core.owner_notice_ack FOR ALL TO r_owner
  USING (account_id = core.current_account_id()) WITH CHECK (account_id = core.current_account_id());
SELECT ops.enable_audit('core.owner_notice', 'dedupe_key');

-- ── 이미 쓴 보상반차 → 오전반차 ────────────────────────────────
ALTER TABLE leave.compensatory_half_day
  ADD COLUMN converted_request_id uuid REFERENCES leave.request (id);
COMMENT ON COLUMN leave.compensatory_half_day.converted_request_id IS
  '이미 쓴 보상반차를 같은 날 오전반차(연차 차감)로 바꾼 신청. 그 연차를 나중에 취소해도 이 반차는 되돌리지 않는다';

DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
  WHERE conrelid = 'leave.compensatory_half_day'::regclass AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%holiday%' AND pg_get_constraintdef(oid) LIKE '%cancel_reason%';
  IF c IS NULL THEN RAISE EXCEPTION '보상반차 cancel_reason 제약을 찾지 못했습니다.'; END IF;
  EXECUTE format('ALTER TABLE leave.compensatory_half_day DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE leave.compensatory_half_day ADD CONSTRAINT compensatory_half_day_cancel_reason_check
  CHECK (cancel_reason IS NULL OR cancel_reason IN ('manual', 'holiday', 'closure', 'leave', 'converted'));

DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
  WHERE conrelid = 'leave.compensatory_notice'::regclass AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%holiday%';
  IF c IS NULL THEN RAISE EXCEPTION '보상반차 알림 reason 제약을 찾지 못했습니다.'; END IF;
  EXECUTE format('ALTER TABLE leave.compensatory_notice DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE leave.compensatory_notice ADD CONSTRAINT compensatory_notice_reason_check
  CHECK (reason IN ('holiday', 'closure', 'leave', 'converted'));

-- 그 주 활성 보상반차: 아직 안 쓴 날은 자동 취소, 오늘까지 쓴 날은 오전반차로 바꾼다.
-- 신청일과 같은 날이면 그 연차가 차감이므로 반차를 한 건 더 만들지 않고 취소만 한다.
CREATE FUNCTION leave.convert_or_cancel_compensatory(p_day date, p_staff uuid, p_actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core, leave, ops AS $$
DECLARE
  r record;
  today date := (timezone('Asia/Seoul', now()))::date;
  new_id uuid;
  sched integer;
  mins integer;
BEGIN
  FOR r IN
    SELECT c.id, c.staff_id, c.day, s.name
    FROM leave.compensatory_half_day c
    JOIN core.staff s ON s.id = c.staff_id
    WHERE c.status = 'active'
      AND leave.week_monday(c.day) = leave.week_monday(p_day)
      AND (p_staff IS NULL OR c.staff_id = p_staff)
  LOOP
    IF r.day > today OR EXISTS (
      SELECT 1 FROM leave.request q
      WHERE q.staff_id = r.staff_id AND q.leave_date = r.day
        AND q.status IN ('pending', 'approved')
    ) THEN
      PERFORM leave.auto_cancel_compensatory(r.day, r.staff_id, 'leave');
      CONTINUE;
    END IF;
    IF p_actor IS NULL THEN
      RAISE EXCEPTION '보상반차를 반차로 바꾸려면 처리한 계정이 필요합니다.' USING ERRCODE = 'check_violation';
    END IF;
    sched := core.scheduled_minutes_on(r.staff_id, r.day);
    mins := CASE WHEN sched > 0 THEN sched / 2 ELSE 240 END;
    IF mins < 1 THEN mins := 240; END IF;
    PERFORM set_config('app.comp_converting', '1', true);
    INSERT INTO leave.request (
      staff_id, leave_date, unit, minutes, status, channel,
      requested_by, decided_by, decided_at, memo
    ) VALUES (
      r.staff_id, r.day, 'half_am', mins, 'approved', 'desk_proxy',
      p_actor, p_actor, now(), '보상반차 차감'
    ) RETURNING id INTO new_id;
    PERFORM set_config('app.comp_converting', '', true);
    UPDATE leave.compensatory_half_day
    SET status = 'cancelled',
        cancel_reason = 'converted',
        cancelled_at = now(),
        cancelled_by = p_actor,
        updated_at = now(),
        updated_by = p_actor,
        converted_request_id = new_id
    WHERE id = r.id AND status = 'active';
    INSERT INTO leave.compensatory_notice (compensatory_id, staff_id, staff_name, day, reason)
    VALUES (r.id, r.staff_id, r.name, r.day, 'converted');
    PERFORM ops.log_access(
      'compensatory_half_day_converted',
      'leave.compensatory_half_day:' || r.id::text,
      jsonb_build_object(
        'staff_id', r.staff_id, 'name', r.name, 'day', r.day,
        'request_id', new_id, 'reason', 'converted', 'reason_label', '반차 차감'
      )
    );
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION leave.convert_or_cancel_compensatory(date, uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION leave.compensatory_cancel_on_leave() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core, leave AS $$
BEGIN
  IF current_setting('app.comp_converting', true) = '1' THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.status = 'approved'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved' OR OLD.leave_date IS DISTINCT FROM NEW.leave_date) THEN
    PERFORM leave.convert_or_cancel_compensatory(
      NEW.leave_date,
      NEW.staff_id,
      coalesce(core.current_account_id(), NEW.decided_by, NEW.requested_by)
    );
  END IF;
  RETURN NULL;
END $$;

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
  'compensatory_half_day_auto_cancelled', 'compensatory_half_day_converted',
  'temporary_holiday_added', 'temporary_holiday_removed', 'holiday_calendar_synced',
  'lan_consent_recorded', 'lan_consent_withdrawn', 'lan_device_registered', 'lan_device_removed', 'lan_presence_corrected'));
