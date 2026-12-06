-- 0052 연차 권한 정리(리뷰 수정 1차 PR-2, 확인표 3·8·9 + 권한표 B + 정리안 D, 2026-11-26 원장 결정 Q1·Q2).
--
-- 1) 중간관리자(core.staff.can_request_leave_for_others, 화면 이름 '중간관리자')는 **개인 직원 로그인**에서만.
--    데스크 공용 계정(role desk)은 플래그가 켜진 사람의 계정이어도 대리 신청·보상반차·휴진 입력을 못 한다(Q1).
--    core.staff_may_proxy_leave() 가 계정 역할 staff 를 함께 본다 → 이 함수를 쓰는 모든 정책·트리거가 같이 바뀐다.
-- 2) 중간관리자에게 동료 행 전체(전화번호·사유·결근 메모·근로조건 이력)를 열던 정책(0036)을 없앤다.
--    대리 신청·신청 가능 여부 계산에 필요한 칸만 정의자 함수 leave.proxy_leave_input() 이 돌려준다(memo·reschedule_reason·phone 없음).
--    보상반차 자격 계산도 leave.comp_week_facts() 하나로(자격·재직·그 주 승인 연차 날짜만).
-- 3) 데스크(r_desk): 다른 직원 대리 신청 정책을 없애고, 연차 신청·통장·출근율 예외는 본인 것만 읽는다(0005:148, 0007:21).
-- 4) 직원·데스크의 신청 UPDATE 는 '확정 전 취소'만: pending·reschedule_requested → cancelled_by_staff, 오늘(서울) 이후 날짜만.
--    중간관리자는 본인이 신청한 대리 건(requested_by = 본인 계정)만 같은 조건으로 취소한다.
-- 5) 확정·미래 건 '취소 요청'(cancel_requested_at): 직원이 남기면 원장 승인 대기함에 보이고 상태는 그대로.
-- 6) 달력 뷰에 staff_id·channel·requested_by(본인 칩·대리 표시용, API 가 본인 건에만 씀).
-- 7) 무조작 자동 로그아웃: 개인 직원 로그인(role staff)은 출퇴근 태블릿 말고 모든 자리에서 '개인 로그인' 시간(설정 station 칸,
--    0이면 60초). 원장·데스크 공용 계정은 그 자리(기기 용도) 값 그대로. 포털 API(auth.ts idleFor)와 같은 규칙(정리안 D).
-- 8) 접속 기록 이름: 대리 신청·대리 취소·원장의 확정/지난 건 취소·취소 요청.
-- 앞으로만 진행. 기존 마이그레이션은 고치지 않는다.

-- ── 공통 도우미: 지금 요청한 계정의 역할(정의자 함수 안에서는 current_user 가 소유자라 쓸 수 없다) ──
CREATE FUNCTION core.current_account_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT a.role FROM core.account a WHERE a.id = core.current_account_id() AND a.disabled_at IS NULL
$$;
REVOKE ALL ON FUNCTION core.current_account_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.current_account_role() TO r_owner, r_desk, r_staff;

-- ── 1) 중간관리자 = 개인 직원 로그인 + 플래그 ─────────────────────────
CREATE OR REPLACE FUNCTION core.staff_may_proxy_leave() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
  SELECT COALESCE(
    (SELECT s.can_request_leave_for_others
     FROM core.staff s
     JOIN core.account a ON a.staff_id = s.id
     WHERE s.id = core.current_staff_id() AND s.status = 'active'
       AND a.id = core.current_account_id() AND a.role = 'staff' AND a.disabled_at IS NULL),
    false)
$$;

-- ── 2) 동료 행 전체를 열던 대리 정책을 없앤다 ─────────────────────────
DROP POLICY staff_proxy_read_active ON core.staff;
DROP POLICY staff_proxy_read_term ON core.work_term;
DROP POLICY staff_proxy_read_request ON leave.request;
DROP POLICY staff_proxy_read_ledger ON leave.ledger;
DROP POLICY staff_proxy_read_exception ON leave.attendance_exception;
DROP POLICY staff_proxy_read_promotion ON leave.use_promotion;

-- 대리 INSERT: 대상 재직 여부는 정의자 함수로(직원 역할은 동료 core.staff 행을 못 본다)
DROP POLICY staff_proxy_insert ON leave.request;
CREATE POLICY staff_proxy_insert ON leave.request FOR INSERT TO r_staff
  WITH CHECK (
    core.staff_may_proxy_leave()
    AND status = 'pending'
    AND channel = 'desk_proxy'
    AND requested_by = core.current_account_id()
    AND staff_id IS DISTINCT FROM core.current_staff_id()
    AND core.staff_employment_status(staff_id) = 'active'
  );
-- 중간관리자는 본인이 넣은 대리 건만 보고(취소 화면·UPDATE 조건용), 확정 전 취소만 한다(아래 트리거가 날짜·상태를 본다)
CREATE POLICY staff_proxy_read_own_requests ON leave.request FOR SELECT TO r_staff
  USING (channel = 'desk_proxy' AND requested_by = core.current_account_id() AND core.staff_may_proxy_leave());
CREATE POLICY staff_proxy_cancel ON leave.request FOR UPDATE TO r_staff
  USING (channel = 'desk_proxy' AND requested_by = core.current_account_id() AND core.staff_may_proxy_leave())
  WITH CHECK (status = 'cancelled_by_staff');

/**
 * 다른 직원의 신청 가능 여부 계산에 필요한 것만(중간관리자·원장). 이름·입사일·마지막 근무일·연차 없음 표시, 근로조건(기간·요일 시간),
 * 출근율 예외(기간·종류·처리), 대기·승인 신청(날짜·단위·상태·차감 기준일·앞당김·제62조 번호), 처음 잔액, 촉진 완료 발생 건.
 * 전화번호·주소·사유(memo)·시기변경 사유·결근 메모는 넣지 않는다.
 */
CREATE FUNCTION leave.proxy_leave_input(p_staff uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, core, leave AS $$
DECLARE
  out jsonb;
BEGIN
  IF NOT (
       core.current_account_role() = 'owner'
    OR (core.staff_may_proxy_leave() AND p_staff IS DISTINCT FROM core.current_staff_id() AND core.staff_employment_status(p_staff) = 'active')
  ) THEN
    RAISE EXCEPTION '다른 직원의 연차 계산 자료를 볼 수 없습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT jsonb_build_object(
    'staff', jsonb_build_object('id', s.id, 'name', s.name, 'hire_date', s.hire_date, 'last_work_date', s.last_work_date,
                                'leave_exempt', s.leave_exempt, 'registered_on', to_char(s.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD')),
    'terms', COALESCE((SELECT jsonb_agg(jsonb_build_object('period', w.period::text, 'employment_type', w.employment_type,
                                                          'daily_minutes', w.daily_minutes, 'daily_break_minutes', w.daily_break_minutes))
                       FROM core.work_term w WHERE w.staff_id = s.id AND w.deleted_at IS NULL), '[]'::jsonb),
    'exceptions', COALESCE((SELECT jsonb_agg(jsonb_build_object('period', e.period::text, 'kind', e.kind, 'treatment', e.treatment))
                            FROM leave.attendance_exception e WHERE e.staff_id = s.id), '[]'::jsonb),
    'requests', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'leave_date', r.leave_date, 'unit', r.unit, 'status', r.status,
                                                             'deduct_on', r.deduct_on, 'advance', r.advance, 'agreement_no', g.agreement_no))
                          FROM leave.request r LEFT JOIN leave.art62_agreement g ON g.id = r.agreement_id
                          WHERE r.staff_id = s.id AND r.status IN ('pending', 'approved')), '[]'::jsonb),
    'opening', COALESCE((SELECT jsonb_agg(jsonb_build_object('entry_key', l.entry_key, 'effective_date', l.effective_date,
                                                            'minutes', l.minutes, 'expires_on', l.expires_on))
                         FROM leave.ledger l WHERE l.staff_id = s.id AND l.kind = 'opening'), '[]'::jsonb),
    'promoted', COALESCE((SELECT jsonb_agg(p.grant_entry_key) FROM leave.use_promotion p WHERE p.staff_id = s.id AND p.step = 2), '[]'::jsonb)
  ) INTO out
  FROM core.staff s WHERE s.id = p_staff;
  IF out IS NULL THEN RAISE EXCEPTION '직원을 찾을 수 없습니다.' USING ERRCODE = 'no_data_found'; END IF;
  RETURN out;
END $$;
REVOKE ALL ON FUNCTION leave.proxy_leave_input(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.proxy_leave_input(uuid) TO r_owner, r_staff;

/**
 * 중간관리자가 고를 수 있는 대상(재직). 대상 고르기에 필요한 것만(3-e·10-e): 이름·직종,
 * leave_target(대리 연차 대상 = 연차 없음 아님 + 지금 근로조건이 단시간 아님), compensatory_half_day_eligible(보상반차 대상).
 * 주 소정근로시간·연차 없음 값 자체, 전화번호·생년월일·입사일·근로조건 이력은 주지 않는다.
 */
CREATE FUNCTION leave.proxy_targets() RETURNS TABLE (id uuid, name text, job_title text, leave_target boolean, compensatory_half_day_eligible boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, core, leave AS $$
BEGIN
  IF NOT (core.current_account_role() = 'owner' OR core.staff_may_proxy_leave()) THEN
    RAISE EXCEPTION '중간관리자만 볼 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT s.id, s.name, s.job_title,
           (NOT s.leave_exempt AND NOT COALESCE(w.weekly_minutes < core.setting_int('normal_weekly_minutes'), false)),
           s.compensatory_half_day_eligible
    FROM core.staff s
    LEFT JOIN core.work_term w ON w.staff_id = s.id AND w.deleted_at IS NULL AND w.period @> (now() AT TIME ZONE 'Asia/Seoul')::date
    WHERE s.status = 'active'
    ORDER BY s.name;
END $$;
REVOKE ALL ON FUNCTION leave.proxy_targets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.proxy_targets() TO r_owner, r_staff;

/** 보상반차 자격 계산 자료(자격·재직·그 주 승인 연차 날짜). 원장, 본인, 중간관리자만 */
CREATE FUNCTION leave.comp_week_facts(p_staff uuid, p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, core, leave AS $$
DECLARE
  out jsonb;
BEGIN
  IF NOT (core.current_account_role() = 'owner' OR p_staff = core.current_staff_id() OR core.staff_may_proxy_leave()) THEN
    RAISE EXCEPTION '보상반차 자료를 볼 수 없습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT jsonb_build_object(
    'eligible', s.compensatory_half_day_eligible,
    'status', s.status,
    'approved_leave', COALESCE((SELECT jsonb_agg(r.leave_date ORDER BY r.leave_date) FROM leave.request r
                                WHERE r.staff_id = s.id AND r.status = 'approved' AND r.leave_date BETWEEN p_from AND p_to), '[]'::jsonb)
  ) INTO out FROM core.staff s WHERE s.id = p_staff;
  RETURN out;
END $$;
REVOKE ALL ON FUNCTION leave.comp_week_facts(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.comp_week_facts(uuid, date, date) TO r_owner, r_desk, r_staff;

-- ── 3) 데스크: 대리 없음, 본인 것만 ─────────────────────────────────
DROP POLICY desk_insert ON leave.request;
CREATE POLICY desk_insert ON leave.request FOR INSERT TO r_desk WITH CHECK (
  status = 'pending' AND requested_by = core.current_account_id() AND channel = 'self' AND staff_id = core.current_staff_id());
DROP POLICY desk_read ON leave.request;
CREATE POLICY desk_read_own ON leave.request FOR SELECT TO r_desk USING (staff_id = core.current_staff_id());
DROP POLICY desk_read ON leave.ledger;
CREATE POLICY desk_read_own ON leave.ledger FOR SELECT TO r_desk USING (staff_id = core.current_staff_id());
DROP POLICY desk_read ON leave.attendance_exception;
CREATE POLICY desk_read_own ON leave.attendance_exception FOR SELECT TO r_desk USING (staff_id = core.current_staff_id());

-- ── 4) 직원·데스크의 신청 변경 = 확정 전 취소만(오늘 이후) ────────────────
CREATE FUNCTION leave.guard_request_update_by_staff() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, leave AS $$
BEGIN
  IF current_user NOT IN ('r_staff', 'r_desk') THEN RETURN NEW; END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION '직원은 신청을 취소하는 것만 할 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status <> 'cancelled_by_staff' OR OLD.status NOT IN ('pending', 'reschedule_requested') THEN
    RAISE EXCEPTION '확정 전(승인 대기·시기변경 요청) 신청만 취소할 수 있습니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.leave_date < (leave.as_of() AT TIME ZONE 'Asia/Seoul')::date THEN
    RAISE EXCEPTION '지난 날짜의 신청은 원장님만 정리할 수 있습니다.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER request_staff_guard BEFORE UPDATE ON leave.request
  FOR EACH ROW EXECUTE FUNCTION leave.guard_request_update_by_staff();

-- ── 5) 확정·미래 건 취소 요청(상태는 그대로) ───────────────────────────
ALTER TABLE leave.request
  ADD COLUMN cancel_requested_at timestamptz,
  ADD COLUMN cancel_requested_by uuid REFERENCES core.account (id);
COMMENT ON COLUMN leave.request.cancel_requested_at IS '확정된 미래 연차를 직원이 취소해 달라고 요청한 시각. 상태는 그대로이고 원장 승인 대기함에 보인다. 원장이 취소하거나 그대로 두면 지운다';

CREATE FUNCTION leave.request_cancel_by_staff(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core, leave AS $$
DECLARE
  r leave.request;
BEGIN
  SELECT * INTO r FROM leave.request WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.staff_id IS DISTINCT FROM core.current_staff_id() OR core.current_account_role() NOT IN ('staff', 'desk') THEN
    RAISE EXCEPTION '본인 연차만 취소를 요청할 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.status <> 'approved' THEN
    RAISE EXCEPTION '확정된 연차만 취소 요청을 합니다. 확정 전이면 바로 취소하세요.' USING ERRCODE = 'check_violation';
  END IF;
  IF r.leave_date < (leave.as_of() AT TIME ZONE 'Asia/Seoul')::date THEN
    RAISE EXCEPTION '지난 날짜는 취소 요청을 할 수 없습니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF r.cancel_requested_at IS NOT NULL THEN RETURN false; END IF;
  UPDATE leave.request SET cancel_requested_at = now(), cancel_requested_by = core.current_account_id() WHERE id = p_id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION leave.request_cancel_by_staff(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.request_cancel_by_staff(uuid) TO r_staff, r_desk;

-- ── 6) 달력: 본인 칩·대리 표시용 칸(뒤에만 더함) ──────────────────────
CREATE OR REPLACE VIEW leave.calendar AS
  SELECT r.leave_date, s.name, r.unit, r.status, s.leave_overlap_exempt AS overlap_exempt,
         r.staff_id, r.channel, r.requested_by
  FROM leave.request r JOIN core.staff s ON s.id = r.staff_id
  WHERE r.status IN ('pending', 'approved');
CREATE OR REPLACE VIEW leave.compensatory_calendar WITH (security_invoker = false) AS
  SELECT c.day AS leave_date, s.name, c.staff_id
  FROM leave.compensatory_half_day c
  JOIN core.staff s ON s.id = c.staff_id
  WHERE c.status = 'active';

-- ── 7) 무조작 자동 로그아웃: 개인 직원 로그인은 모든 자리에서 ─────────────
CREATE FUNCTION core.idle_seconds_for(p_purpose text, p_role text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  WITH v AS (SELECT value FROM core.setting WHERE key = 'auto_logout_seconds')
  SELECT CASE
    WHEN p_role = 'staff' AND p_purpose <> 'kiosk' THEN
      COALESCE(NULLIF((SELECT (value ->> 'station')::int FROM v), 0), 60)
    ELSE COALESCE((SELECT (value ->> p_purpose)::int FROM v),
                  CASE WHEN p_purpose IN ('kiosk', 'station', 'display') THEN 60 ELSE 0 END)
  END
$$;
REVOKE ALL ON FUNCTION core.idle_seconds_for(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.idle_seconds_for(text, text) TO app_login;

CREATE OR REPLACE FUNCTION core.session_introspect(p_token_hash bytea, p_now timestamptz)
RETURNS TABLE (session_id uuid, account_id uuid, staff_id uuid, name text, role text, device_id uuid, device_purpose text,
               location text, expires_at timestamptz, idle_expires_at timestamptz, is_portal_admin boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT s.id, a.id, a.staff_id, st.name, a.role, d.id, d.purpose, s.location, s.expires_at,
         CASE WHEN i.secs = 0 THEN NULL ELSE s.last_seen_at + make_interval(secs => i.secs) END,
         a.role = 'owner'
  FROM core.session s
  JOIN core.account a ON a.id = s.account_id
  JOIN core.device d ON d.id = s.device_id
  LEFT JOIN core.staff st ON st.id = a.staff_id
  CROSS JOIN LATERAL (SELECT core.idle_seconds_for(d.purpose, a.role) AS secs) i
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL AND s.expires_at > p_now AND d.revoked_at IS NULL
    AND (i.secs = 0 OR p_now - s.last_seen_at <= make_interval(secs => i.secs))
    AND a.disabled_at IS NULL AND a.locked_at IS NULL AND (a.locked_until IS NULL OR a.locked_until <= p_now)
    AND (a.staff_id IS NULL OR st.status = 'active')
    AND (a.role <> 'owner' OR a.setup_completed_at IS NOT NULL)
    AND (a.role <> 'desk' OR NOT a.must_change_password)
$$;

-- ── 8) 접속 기록 이름 ─────────────────────────────────────────────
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
  'lan_consent_recorded', 'lan_consent_withdrawn', 'lan_device_registered', 'lan_device_removed', 'lan_presence_corrected',
  'sessions_revoked',
  'leave_proxy_requested', 'leave_proxy_cancelled', 'leave_owner_cancelled', 'leave_cancel_requested', 'leave_cancel_request_dismissed'));

-- ── 9) 데스크 공용 계정이 읽는 직원 칸 줄이기(3-e·10-e, 2026-11-26) ─────────────
-- 데스크는 직원 명부에서 이름·직종·연락처(결정 ⑥)·재직 상태만 본다. 입사일·근로조건 표시·연차 없음·겹침 제외·보상반차 대상·
-- 중간관리자 표시·마지막 근무일은 표 권한 자체를 뺀다(화면 숨김에만 기대지 않음). daily_attendance·hourly_hours_sum 은
-- 데스크 업무(일당 출근 표시·시급 직원 보정 바로 확정)가 대상 직원을 고르는 데 써서 남긴다.
-- 데스크 계정에 연결된 본인 행(본인 연차·근로조건 화면)은 정의자 함수 core.own_staff_row() 로만 읽는다(본인 한 줄).
REVOKE SELECT ON core.staff FROM r_desk;
GRANT SELECT (id, name, job_title, phone, status, daily_attendance, hourly_hours_sum) ON core.staff TO r_desk;

CREATE FUNCTION core.own_staff_row() RETURNS SETOF core.staff
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT * FROM core.staff WHERE id = core.current_staff_id()
$$;
COMMENT ON FUNCTION core.own_staff_row() IS
  '로그인한 계정에 연결된 직원 본인 행 하나(없으면 0줄). 데스크 공용 계정은 core.staff 의 일부 칸만 읽으므로 본인 연차 계산·본인 화면은 이것으로(3-e·10-e)';
REVOKE ALL ON FUNCTION core.own_staff_row() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.own_staff_row() TO r_desk;

-- ── 10) 데스크는 다른 직원의 근로조건(주 소정근로시간 등)을 읽지 않는다(3-e·10-e 후속, 2026-11-26 원장 답) ─────
-- 데스크 공용 계정의 core.work_term 읽기는 계정에 연결된 본인 행만(본인 홈의 이번 주 근무시간).
-- 데스크 화면(근로시간 합산·출근일수·출퇴근 보정)이 다른 직원 계산에 필요한 값은 원본 표 대신 아래 결과만:
--   attendance.desk_schedule_days: 날마다 '정확히 4시간 소정근로인 날인가'(휴게 미사용 요청 가능 판단)와 근무표 휴게(분)만.
--   attendance.desk_below_fifteen_hours: 그날 근로조건이 주 15시간 미만인가(대상 여부)만. 주 소정근로시간 값은 주지 않는다.
DROP POLICY desk_read ON core.work_term;
CREATE POLICY desk_read_own ON core.work_term FOR SELECT TO r_desk USING (staff_id = core.current_staff_id());

CREATE FUNCTION attendance.desk_schedule_days(p_staff uuid, p_from date, p_to date)
RETURNS TABLE (day date, four_hour_day boolean, break_minutes integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, core, attendance AS $$
BEGIN
  IF core.current_account_role() IS DISTINCT FROM 'owner' AND core.current_account_role() IS DISTINCT FROM 'desk' THEN
    RAISE EXCEPTION '데스크·원장만 쓸 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 62 THEN
    RAISE EXCEPTION '기간은 63일 이내로 주세요.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- 휴일·휴진 판단은 앱(엔진)이 같은 달력으로 한다. 여기서는 근무표에서 나오는 두 값만.
  RETURN QUERY
    SELECT g.d::date,
           COALESCE(w.daily_minutes[extract(isodow FROM g.d)::int], 0) = 240,
           CASE WHEN COALESCE(w.daily_minutes[extract(isodow FROM g.d)::int], 0) > 0
                THEN w.daily_break_minutes[extract(isodow FROM g.d)::int]::integer END
    FROM generate_series(p_from, p_to, interval '1 day') AS g(d)
    LEFT JOIN core.work_term w ON w.staff_id = p_staff AND w.deleted_at IS NULL AND w.period @> g.d::date
    ORDER BY 1;
END $$;
COMMENT ON FUNCTION attendance.desk_schedule_days(uuid, date, date) IS
  '데스크 화면 계산용(0052 10): 날마다 정확히 4시간 소정근로인 날 여부와 근무표 휴게(분)만. 주 소정근로시간·근로조건 이력은 주지 않는다';
REVOKE ALL ON FUNCTION attendance.desk_schedule_days(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attendance.desk_schedule_days(uuid, date, date) TO r_owner, r_desk;

CREATE FUNCTION attendance.desk_below_fifteen_hours(p_staff uuid, p_on date) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, core, attendance AS $$
DECLARE
  total integer;
BEGIN
  IF core.current_account_role() IS DISTINCT FROM 'owner' AND core.current_account_role() IS DISTINCT FROM 'desk' THEN
    RAISE EXCEPTION '데스크·원장만 쓸 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT (SELECT sum(m) FROM unnest(w.daily_minutes) AS m) INTO total
  FROM core.work_term w WHERE w.staff_id = p_staff AND w.deleted_at IS NULL AND w.period @> p_on;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN COALESCE(total, 0) < 900;
END $$;
COMMENT ON FUNCTION attendance.desk_below_fifteen_hours(uuid, date) IS
  '데스크 화면용(0052 10): 그날 근로조건이 주 15시간 미만인가만(근로조건 없으면 NULL). 주 소정근로시간 값은 주지 않는다';
REVOKE ALL ON FUNCTION attendance.desk_below_fifteen_hours(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attendance.desk_below_fifteen_hours(uuid, date) TO r_owner, r_desk;
