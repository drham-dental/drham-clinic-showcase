-- 첫 로그인 PIN 변경 강제(2026-10-28 원장님): 직원이 본인 PIN으로 바꾼 기록(접속 기록 pin_changed).
ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled', 'leave_exempt_changed',
  'work_term_deleted', 'pin_changed'));
