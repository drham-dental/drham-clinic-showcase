-- 0050 자격 증명이 바뀌면 그 계정의 다른 세션을 모두 끝낸다 + 원장 OTP 재확인 실패 잠금 (리뷰 수정 1차 PR-1, 확인표 4).
--
-- 1) 비밀번호(password_hash)·PIN(pin_hash)·OTP 비밀(totp_secret)이 바뀌면, 바꾼 그 요청의 세션(app.session_id)만 남기고
--    같은 계정의 끝나지 않은 세션을 모두 revoked_at 으로 끝낸다.
--    - 본인이 바꿈(원장 비밀번호·OTP 다시 등록, 데스크 비밀번호, 직원 PIN): 지금 쓰는 기기만 남고 다른 기기는 401.
--    - 원장이 직원 PIN을 초기화: app.session_id 는 원장 세션이라 그 직원의 세션은 전부 끝난다.
--    - 첫 원장 계정 CLI·마이그레이션처럼 app.session_id 가 없는 곳에서 바꿔도 전부 끝난다.
--    앱의 어느 경로에서 바꾸든 DB가 같은 규칙을 지킨다(경로마다 앱 코드에 의존하지 않음).
-- 2) 원장 OTP 다시 등록 시작·확인과 복구 코드 재발급은 이미 로그인한 세션에서 OTP·복구 코드를 다시 확인한다.
--    로그인 잠금(failed_attempts·locked_until)과 섞으면 잘못 누른 원장의 세션까지 끊기므로 칸을 따로 둔다.
--    5번 틀리면 15분 동안 이 세 기능만 막는다(앱 routes/auth.ts, OWNER_LOCK_MINUTES).
-- 앞으로만 진행. 기존 마이그레이션은 고치지 않는다.

ALTER TABLE core.account
  ADD COLUMN otp_reauth_failures integer NOT NULL DEFAULT 0 CHECK (otp_reauth_failures >= 0),
  ADD COLUMN otp_reauth_locked_until timestamptz;
COMMENT ON COLUMN core.account.otp_reauth_failures IS '원장 OTP 다시 등록·복구 코드 재발급에서 OTP·복구 코드를 연속으로 틀린 횟수(로그인 실패 횟수와 별개)';
COMMENT ON COLUMN core.account.otp_reauth_locked_until IS '이 시각까지 OTP 다시 등록·복구 코드 재발급을 막는다(5번 틀리면 15분). 로그인은 막지 않는다';

CREATE FUNCTION core.revoke_sessions_on_credential_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core AS $$
DECLARE
  keep uuid := nullif(current_setting('app.session_id', true), '')::uuid;
BEGIN
  UPDATE core.session
     SET revoked_at = now()
   WHERE account_id = NEW.id
     AND revoked_at IS NULL
     AND id IS DISTINCT FROM keep;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION core.revoke_sessions_on_credential_change() FROM PUBLIC;

CREATE TRIGGER account_credential_revoke_sessions
  AFTER UPDATE OF password_hash, pin_hash, totp_secret ON core.account
  FOR EACH ROW
  WHEN (OLD.password_hash IS DISTINCT FROM NEW.password_hash
     OR OLD.pin_hash IS DISTINCT FROM NEW.pin_hash
     OR OLD.totp_secret IS DISTINCT FROM NEW.totp_secret)
  EXECUTE FUNCTION core.revoke_sessions_on_credential_change();

-- 3) 원장 설정 "다른 모든 기기에서 로그아웃"의 접속 기록 이름.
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
  'sessions_revoked'));
