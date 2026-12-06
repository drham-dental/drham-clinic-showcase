-- 이미 쓴 연차 넣기(2026-10-28 원장님 "올해 이미 사용한 연차도 앱 설정 어느정도 되면 입력해야하거든"):
-- 원장이 지난 날짜 사용분을 넣거나 취소할 때 접속 기록에 남긴다.
ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled'));
