-- 0033 원장 연차 넣기·바꾸기(2026-11-04 15:37 원장님 "내가 당일 수정도 가능하게 해줘" / "바로적용해"):
-- 접속 기록 이벤트 leave_owner_entry, leave_owner_entry_changed 추가.
ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled', 'leave_exempt_changed',
  'work_term_deleted', 'pin_changed', 'daily_attendance_changed', 'leave_overlap_exempt_changed', 'attendance_day_marked',
  'hourly_hours_sum_changed', 'leave_owner_entry', 'leave_owner_entry_changed'));
