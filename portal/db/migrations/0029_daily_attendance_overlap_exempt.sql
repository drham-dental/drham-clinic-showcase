-- 2026-10-29 원장님 결정:
--  · 출근일수 관리(일당, 예: 보존과 페이닥터): core.staff.daily_attendance. 데스크·원장이 달력에서 출근 예정·출근함을 표시하고,
--    출퇴근 카드·PIN 출근 기록이 있는 날은 자동으로 출근함(카드). 하루 1일, 반일 없음. 매월 말일(급여일) 원장 보고에 출근 N일.
--  · 연차 겹침 알림 제외(예: 기공사): core.staff.leave_overlap_exempt. 이 직원은 같은 날 쉬는 인원 계산에서 빠진다.
--  두 칸 모두 기본 false(기존 직원 변화 없음). 바꿀 때마다 접속 기록. 표시(attendance.day_mark)는 감사 기록(ops.audit_log)에 남고 지우지 않는다.
ALTER TABLE core.staff ADD COLUMN daily_attendance boolean NOT NULL DEFAULT false;
ALTER TABLE core.staff ADD COLUMN leave_overlap_exempt boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN core.staff.daily_attendance IS '출근일수 관리(일당): 데스크 달력 표시 + 카드 출근으로 월 출근일 집계';
COMMENT ON COLUMN core.staff.leave_overlap_exempt IS '연차 겹침 알림 제외: 같은 날 쉬는 인원(겹침 안내) 계산에서 뺀다';

-- 하루 한 줄. status: none(표시 없음·해제) | planned(출근 예정) | attended(출근함, 데스크 입력). 해제도 지우지 않고 none으로 바꾼다
CREATE TABLE attendance.day_mark (
  staff_id   uuid NOT NULL REFERENCES core.staff (id),
  day        date NOT NULL,
  status     text NOT NULL CHECK (status IN ('none', 'planned', 'attended')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES core.account (id),
  PRIMARY KEY (staff_id, day)
);
SELECT ops.enable_audit('attendance.day_mark', 'staff_id');
GRANT SELECT, INSERT, UPDATE ON attendance.day_mark TO r_owner, r_desk;
ALTER TABLE attendance.day_mark ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON attendance.day_mark TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_all ON attendance.day_mark TO r_desk USING (true) WITH CHECK (true);

-- 연차 달력: 겹침 알림 제외 표시를 끝에 더한다(기존 칸·권한 그대로)
CREATE OR REPLACE VIEW leave.calendar AS
  SELECT r.leave_date, s.name, r.unit, r.status, s.leave_overlap_exempt AS overlap_exempt
  FROM leave.request r JOIN core.staff s ON s.id = r.staff_id
  WHERE r.status IN ('pending', 'approved');

ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled', 'leave_exempt_changed',
  'work_term_deleted', 'pin_changed', 'daily_attendance_changed', 'leave_overlap_exempt_changed', 'attendance_day_marked'));
