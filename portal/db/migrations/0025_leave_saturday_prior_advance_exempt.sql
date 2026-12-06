-- 2026-10-28 원장님 결정:
--  · 연차 없음 직원(일당 페이닥터 등): core.staff.leave_exempt. 바꿀 때마다 접속 기록(leave_exempt_changed).
--  · 이미 쓴 연차 넣기: 지난 연차 연도(이번 연차 연도 시작 전 1년 안) 날짜는 실제 날짜 그대로 두고
--    이번 연차 연도 잔액에서 뺀다(종이 연차표와 같게) → leave.request.deduct_on.
--  · 앞당겨 쓴 연차(잔액 부족 허용, 다음 발생분에서 먼저 뺌) → leave.request.advance.
ALTER TABLE core.staff ADD COLUMN leave_exempt boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN core.staff.leave_exempt IS '연차 없음(일당 페이닥터 등). true면 연차를 계산·표시·신청하지 않는다';
ALTER TABLE leave.request ADD COLUMN deduct_on date;
ALTER TABLE leave.request ADD COLUMN advance boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN leave.request.deduct_on IS '잔액에서 빼는 기준 날짜(지난 연차 연도 사용분을 이번 연차 연도에서 뺄 때). 실제 사용일은 leave_date';
COMMENT ON COLUMN leave.request.advance IS '앞당겨 쓴 연차: 잔액이 모자라도 기록, 다음 발생분에서 먼저 뺌';

ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled', 'leave_exempt_changed'));
