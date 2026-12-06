-- 0007 서버 기능 지원 (ToDo 4장)
-- 로그인 잠금·첫 설치 흐름, 키오스크 화면용 함수, 제62조 유급 휴무 기록, 직원·데스크의 예외 열람

-- ── 계정: 잠금·첫 설치·OTP 재사용 방지·초기 PIN 표시 ───────────────
ALTER TABLE core.account
  ADD COLUMN locked_until        timestamptz,              -- 원장 로그인 5회 실패: 15분 잠금(Design v4, ADR 002 C18). null이면 원장이 풀 때까지
  ADD COLUMN setup_completed_at  timestamptz,              -- 첫 설치 3단계(비밀번호·OTP·복구 코드) 완료 시각(ToDo 4.3)
  ADD COLUMN password_changed_at timestamptz,
  ADD COLUMN totp_last_step      bigint,                   -- 마지막으로 받은 OTP 칸(같은 코드 재사용 방지)
  ADD COLUMN pin_is_initial      boolean NOT NULL DEFAULT true;   -- 초기 PIN 그대로 쓰는 중(원장 홈 안내)
CREATE INDEX recovery_code_unused ON core.recovery_code (account_id) WHERE used_at IS NULL;

GRANT UPDATE (failed_attempts, locked_at, locked_until, totp_last_step) ON core.account TO app_login;

-- ── 직원·데스크도 연차 계산에 필요한 출근율 예외를 본다 ────────────────
-- 직원: 본인 것만(메모 포함). 데스크: 대리 신청·잔여 확인용으로 기간·종류만(메모 칸은 권한 없음).
ALTER TABLE leave.attendance_exception ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON leave.attendance_exception TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_read ON leave.attendance_exception FOR SELECT TO r_desk USING (true);
CREATE POLICY staff_self ON leave.attendance_exception FOR SELECT TO r_staff USING (staff_id = core.current_staff_id());
GRANT SELECT ON leave.attendance_exception TO r_staff;
GRANT SELECT (id, staff_id, period, kind, treatment) ON leave.attendance_exception TO r_desk;

-- ── 제62조 휴무일에 연차가 부족해 차감하지 않은 직원(합의서 제5조 A안: 통상임금 100% 유급 휴무, S16) ──
CREATE TABLE leave.art62_paid_off (
  staff_id     uuid NOT NULL REFERENCES core.staff (id),
  day          date NOT NULL,
  agreement_id uuid REFERENCES leave.art62_agreement (id),          -- 합의서 없이 원장 확인으로 진행한 날은 null
  reason       text NOT NULL CHECK (reason IN ('insufficient_balance', 'no_leave_entitlement', 'parttime_leave_off')),
  created_by   uuid REFERENCES core.account (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, day)
);
COMMENT ON TABLE leave.art62_paid_off IS '제62조 휴무일 유급 휴무(연차 차감 없음, 결근·무급 아님). 금액 계산은 1차 범위 밖';
GRANT SELECT, INSERT ON leave.art62_paid_off TO r_owner;
GRANT SELECT ON leave.art62_paid_off TO r_desk;
SELECT ops.enable_audit('leave.art62_paid_off', 'staff_id');

-- ── 키오스크 화면: 직원 타일(이름 + 오늘 상태만) ─────────────────────
-- 로그인 없는 공용 화면이므로 이름·출퇴근 시각·오늘 연차 여부·PIN 잠김만 돌려준다(연락처·사유·잔여 없음).
CREATE FUNCTION attendance.kiosk_board(p_day date DEFAULT (now() AT TIME ZONE 'Asia/Seoul')::date)
RETURNS TABLE (staff_id uuid, name text, clock_in timestamptz, clock_out timestamptz, leave_unit text, pin_locked boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, attendance, core, leave AS $$
  SELECT s.id, s.name,
         (SELECT min(p.punched_at) FROM attendance.punch p WHERE p.staff_id = s.id AND p.work_date = p_day AND p.direction = 'in'
            AND NOT EXISTS (SELECT 1 FROM attendance.punch_cancel c WHERE c.punch_id = p.id)),
         (SELECT max(p.punched_at) FROM attendance.punch p WHERE p.staff_id = s.id AND p.work_date = p_day AND p.direction = 'out'
            AND NOT EXISTS (SELECT 1 FROM attendance.punch_cancel c WHERE c.punch_id = p.id)),
         (SELECT r.unit FROM leave.request r WHERE r.staff_id = s.id AND r.leave_date = p_day AND r.status = 'approved'),
         EXISTS (SELECT 1 FROM core.account a WHERE a.staff_id = s.id AND a.role = 'staff' AND a.disabled_at IS NULL AND a.locked_at IS NOT NULL)
  FROM core.staff s
  WHERE s.status = 'active' AND (s.last_work_date IS NULL OR s.last_work_date >= p_day) AND s.hire_date <= p_day
  ORDER BY s.name
$$;
REVOKE ALL ON FUNCTION attendance.kiosk_board(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attendance.kiosk_board(date) TO app_login;

-- ── 제62조: 합의서 없이 원장 확인 후 진행한 일괄 차감(S8) ─────────────
-- 미등록이면 경고 후 원장이 확인해야 진행된다. 그 사실을 신청 기록에 남긴다.
ALTER TABLE leave.request ADD COLUMN art62_without_agreement boolean NOT NULL DEFAULT false;
ALTER TABLE leave.request DROP CONSTRAINT request_check1;
ALTER TABLE leave.request ADD CONSTRAINT art62_needs_agreement_or_confirm
  CHECK (channel <> 'art62_bulk' OR agreement_id IS NOT NULL OR art62_without_agreement);

-- 실수로 넣은 공휴일·휴무일은 원장이 지울 수 있다(감사 기록에 남음)
GRANT DELETE ON core.calendar_day TO r_owner;

-- ── 그날 소정근로시간(분): 근로조건 요일 시간, 공휴일·약정 휴무일은 0 ─────────
CREATE FUNCTION core.scheduled_minutes_on(p_staff uuid, p_day date) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM core.calendar_day c WHERE c.day = p_day AND c.kind IN ('public_holiday', 'clinic_closed')) THEN 0
              ELSE coalesce((SELECT w.daily_minutes[extract(isodow FROM p_day)::int] FROM core.work_term w
                             WHERE w.staff_id = p_staff AND w.period @> p_day), 0) END
$$;
REVOKE ALL ON FUNCTION core.scheduled_minutes_on(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.scheduled_minutes_on(uuid, date) TO app_login, r_owner, r_desk, r_staff;

-- 휴게 미사용 요청은 그날 소정근로가 정확히 4시간(240분)인 날만(Concept 부록 B2-15)
CREATE FUNCTION attendance.check_rest_waiver() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, attendance, core AS $$
BEGIN
  IF core.scheduled_minutes_on(NEW.staff_id, NEW.work_date) <> 240 THEN
    RAISE EXCEPTION '휴게 미사용 요청은 그날 소정근로시간이 정확히 4시간인 날에만 할 수 있습니다.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rest_waiver_check BEFORE INSERT ON attendance.rest_waiver FOR EACH ROW EXECUTE FUNCTION attendance.check_rest_waiver();

-- ── 데스크·직원도 접속 기록 함수를 부를 수 있게(ops 표 자체 권한은 여전히 없음) ──────
GRANT USAGE ON SCHEMA ops TO r_desk, r_staff;

-- ── 본인 PIN·비밀번호 변경: 계정 표를 직접 고치는 권한 대신, 본인 행만 바꾸는 함수 ────────
-- 해시는 앱이 argon2id로 만들어 넘긴다(DB는 원문을 보지 않음).
CREATE FUNCTION core.change_own_pin(p_pin_hash text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
BEGIN
  IF p_pin_hash !~ '^\$argon2id\$' THEN RAISE EXCEPTION 'PIN 해시 형식이 아닙니다.' USING ERRCODE = 'invalid_parameter_value'; END IF;
  UPDATE core.account SET pin_hash = p_pin_hash, pin_is_initial = false, failed_attempts = 0
  WHERE id = core.current_account_id() AND role = 'staff' AND disabled_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '본인 직원 계정만 PIN을 바꿀 수 있습니다.' USING ERRCODE = 'insufficient_privilege'; END IF;
END $$;
CREATE FUNCTION core.change_own_password(p_password_hash text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
BEGIN
  IF p_password_hash !~ '^\$argon2id\$' THEN RAISE EXCEPTION '비밀번호 해시 형식이 아닙니다.' USING ERRCODE = 'invalid_parameter_value'; END IF;
  UPDATE core.account SET password_hash = p_password_hash, must_change_password = false, password_changed_at = now()
  WHERE id = core.current_account_id() AND role = 'desk' AND disabled_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '본인 데스크 계정만 비밀번호를 바꿀 수 있습니다.' USING ERRCODE = 'insufficient_privilege'; END IF;
END $$;
REVOKE ALL ON FUNCTION core.change_own_pin(text), core.change_own_password(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.change_own_pin(text) TO r_staff;
GRANT EXECUTE ON FUNCTION core.change_own_password(text) TO r_desk;

-- ── 출퇴근 사진은 그 출퇴근을 찍은 기기에서만 붙일 수 있다 ──────────────
-- 앱은 요청마다 app.device_id를 정한다. 다른 기기(또는 기기 문맥 없음)에서 남의 출퇴근에 사진을 붙이지 못하게 한다.
CREATE OR REPLACE FUNCTION photo.check_photo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, photo, attendance, core AS $$
DECLARE
  p attendance.punch;
  keep integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.punch_id, OLD.storage_ref, OLD.sha256, OLD.byte_size, OLD.captured_at, OLD.content_type, OLD.width, OLD.height)
       IS DISTINCT FROM (NEW.punch_id, NEW.storage_ref, NEW.sha256, NEW.byte_size, NEW.captured_at, NEW.content_type, NEW.width, NEW.height)
       OR NEW.expires_at > OLD.expires_at OR OLD.purged_at IS NOT NULL THEN
      RAISE EXCEPTION '출퇴근 사진 기록은 파기 표시와 보관 기한 단축 외에는 바꿀 수 없습니다.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO p FROM attendance.punch WHERE id = NEW.punch_id;
  IF NOT coalesce(core.setting_bool('attendance_photo_enabled'), false) THEN
    RAISE EXCEPTION '출퇴근 사진 기능이 꺼져 있습니다(동의서 등록 후 원장이 켜야 함).' USING ERRCODE = 'check_violation';
  END IF;
  IF p.device_id IS NULL OR p.device_id IS DISTINCT FROM core.current_device_id() THEN
    RAISE EXCEPTION '사진은 출퇴근을 찍은 그 기기에서만 붙일 수 있습니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT core.has_consent(p.staff_id, 'attendance_photo', p.work_date) THEN
    RAISE EXCEPTION '이 직원은 출퇴근 사진 수집·이용 동의서가 등록되지 않았습니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF p.method = 'pin' THEN
    RAISE EXCEPTION 'PIN 출퇴근에는 사진을 붙이지 않습니다.' USING ERRCODE = 'check_violation';
  END IF;
  NEW.captured_at := clock_timestamp();
  IF NEW.captured_at - p.punched_at > interval '2 minutes' OR NEW.captured_at < p.punched_at - interval '5 seconds' THEN
    RAISE EXCEPTION '사진은 출퇴근을 찍은 순간에만 붙일 수 있습니다.' USING ERRCODE = 'check_violation';
  END IF;
  keep := least(core.setting_int('attendance_photo_retention_days'), core.consent_retention_days(p.staff_id, 'attendance_photo'));
  NEW.expires_at := NEW.captured_at + make_interval(days => keep);
  NEW.purged_at := NULL;
  NEW.purge_reason := NULL;
  RETURN NEW;
END $$;

-- ── 데스크 화면의 백업 경고 문구(ToDo 4.12): 데스크는 운영 기록을 볼 수 없고 '문제 있음/없음'과 문구만 받는다 ──
-- 최근 36시간 안에 SSD·클라우드 백업이 각각 한 번 이상 성공했는지(하루 3회 백업, ADR 002 C19).
CREATE FUNCTION ops.backup_warning(p_now timestamptz DEFAULT now())
RETURNS TABLE (ok boolean, message text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
  WITH t AS (
    SELECT target, bool_or(ok) AS any_ok
    FROM ops.backup_run WHERE started_at > p_now - interval '36 hours' GROUP BY target
  ), s AS (
    SELECT coalesce((SELECT any_ok FROM t WHERE target = 'ssd'), false) AS ssd,
           coalesce((SELECT any_ok FROM t WHERE target = 'cloud'), false) AS cloud
  )
  SELECT ssd AND cloud,
         CASE WHEN ssd AND cloud THEN '백업 정상'
              WHEN NOT ssd AND NOT cloud THEN '백업에 문제가 있습니다(외장 SSD·클라우드). 원장님께 알려 주세요.'
              WHEN NOT ssd THEN '외장 SSD 백업에 문제가 있습니다. 원장님께 알려 주세요.'
              ELSE '클라우드 백업에 문제가 있습니다. 원장님께 알려 주세요.' END
  FROM s
$$;
REVOKE ALL ON FUNCTION ops.backup_warning(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.backup_warning(timestamptz) TO r_owner, r_desk;

-- ── 제61조 사용 촉진 기록: 직원·데스크도 본다(소멸 연차가 수당 대상인지 표시에 필요). 직원은 본인 것만 ──
ALTER TABLE leave.use_promotion ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON leave.use_promotion TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_read ON leave.use_promotion FOR SELECT TO r_desk USING (true);
CREATE POLICY staff_self ON leave.use_promotion FOR SELECT TO r_staff USING (staff_id = core.current_staff_id());
GRANT SELECT ON leave.use_promotion TO r_desk, r_staff;

-- 연차 계산에 쓰는 합의서 번호(사용 기록의 근거 표시)만 직원·데스크도 본다. 근로자대표·원본 위치 등은 원장만
GRANT SELECT (id, agreement_no) ON leave.art62_agreement TO r_desk, r_staff;
