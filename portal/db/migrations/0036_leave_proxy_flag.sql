-- 0036 다른 직원 연차 대리 신청(직원 개인 플래그).
-- 데스크 PC(purpose=desk)는 있으나 활성 desk 역할 계정이 없고, 그 PC에서는 staff 계정으로 로그인한다.
-- 역할 전체가 아니라 직원 한 명씩 core.staff.can_request_leave_for_others 를 켠다(기본 false).
-- 켠 직원은 어느 기기에서 로그인해도 기존 데스크 대리 신청(channel=desk_proxy, 상태 대기, 신청자=본인 계정)만 할 수 있다.
-- 승인·원장 입력은 그대로 원장만. 기존 desk 역할 정책은 바꾸지 않는다.
-- 플래그가 꺼진 직원은 행 수준 보안이 다른 직원 행을 보여 주지 않고, 대리 INSERT 도 거부한다.

ALTER TABLE core.staff ADD COLUMN can_request_leave_for_others boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN core.staff.can_request_leave_for_others IS '다른 직원 연차 대리 신청: 본인 로그인으로 다른 직원 연차를 대기 신청(desk_proxy)할 수 있다. 승인은 불가';

-- 지금 로그인한 직원이 대리 신청 권한을 가졌는지. 정책 안에서 core.staff 를 다시 읽으면 재귀가 나므로 정의자 권한으로 읽는다.
CREATE FUNCTION core.staff_may_proxy_leave() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
  SELECT COALESCE(
    (SELECT s.can_request_leave_for_others
     FROM core.staff s
     WHERE s.id = core.current_staff_id() AND s.status = 'active'),
    false)
$$;
REVOKE ALL ON FUNCTION core.staff_may_proxy_leave() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.staff_may_proxy_leave() TO r_staff;

-- 퇴사 여부는 직원 역할의 행 수준 보안이 퇴사 행을 숨기므로, 신청 API가 구분할 수 있게 정의자 권한으로 상태를 읽는다.
CREATE FUNCTION core.staff_employment_status(p_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
  SELECT s.status FROM core.staff s WHERE s.id = p_id
$$;
REVOKE ALL ON FUNCTION core.staff_employment_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.staff_employment_status(uuid) TO r_staff, r_desk, r_owner;

-- 승인 화면에 '누가 대리 신청했는지'. 계정 표는 원장만 직접 볼 수 있어 이름만 정의자 권한으로 꺼낸다.
CREATE FUNCTION leave.requester_name(p_account uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
  SELECT COALESCE(
    (SELECT s.name FROM core.account a JOIN core.staff s ON s.id = a.staff_id WHERE a.id = p_account),
    (SELECT '원장' FROM core.account a WHERE a.id = p_account AND a.role = 'owner')
  )
$$;
REVOKE ALL ON FUNCTION leave.requester_name(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.requester_name(uuid) TO r_owner, r_desk, r_staff;

-- 재직 중인 동료의 연차 계산에 필요한 행만. 민감 정보(staff_private)·승인은 열지 않는다.
CREATE POLICY staff_proxy_read_active ON core.staff FOR SELECT TO r_staff
  USING (status = 'active' AND core.staff_may_proxy_leave());

CREATE POLICY staff_proxy_read_term ON core.work_term FOR SELECT TO r_staff
  USING (
    core.staff_may_proxy_leave()
    AND EXISTS (SELECT 1 FROM core.staff s WHERE s.id = staff_id AND s.status = 'active')
  );

CREATE POLICY staff_proxy_read_request ON leave.request FOR SELECT TO r_staff
  USING (
    core.staff_may_proxy_leave()
    AND EXISTS (SELECT 1 FROM core.staff s WHERE s.id = staff_id AND s.status = 'active')
  );

-- 본인 신청은 기존 staff_self_insert(channel=self). 대리만 desk_proxy·대기·신청자=본인 계정·대상은 다른 재직 직원.
CREATE POLICY staff_proxy_insert ON leave.request FOR INSERT TO r_staff
  WITH CHECK (
    core.staff_may_proxy_leave()
    AND status = 'pending'
    AND channel = 'desk_proxy'
    AND requested_by = core.current_account_id()
    AND staff_id IS DISTINCT FROM core.current_staff_id()
    AND EXISTS (SELECT 1 FROM core.staff s WHERE s.id = staff_id AND s.status = 'active')
  );

CREATE POLICY staff_proxy_read_ledger ON leave.ledger FOR SELECT TO r_staff
  USING (
    core.staff_may_proxy_leave()
    AND EXISTS (SELECT 1 FROM core.staff s WHERE s.id = staff_id AND s.status = 'active')
  );

CREATE POLICY staff_proxy_read_exception ON leave.attendance_exception FOR SELECT TO r_staff
  USING (
    core.staff_may_proxy_leave()
    AND EXISTS (SELECT 1 FROM core.staff s WHERE s.id = staff_id AND s.status = 'active')
  );

CREATE POLICY staff_proxy_read_promotion ON leave.use_promotion FOR SELECT TO r_staff
  USING (
    core.staff_may_proxy_leave()
    AND EXISTS (SELECT 1 FROM core.staff s WHERE s.id = staff_id AND s.status = 'active')
  );

ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled', 'leave_exempt_changed',
  'work_term_deleted', 'pin_changed', 'daily_attendance_changed', 'leave_overlap_exempt_changed', 'attendance_day_marked',
  'hourly_hours_sum_changed', 'leave_owner_entry', 'leave_owner_entry_changed',
  'can_request_leave_for_others_changed'));
