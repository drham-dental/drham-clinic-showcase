-- 2026-10-29 16:26 원장님: "파트타임 문지혜도 황영희 원장님 급여 계산시 근로 시간을 합산해서 알려줘야해"
--  · 근로시간 합산(시급): core.staff.hourly_hours_sum. 켠 직원은 출퇴근 기록(원본 + 확인된 보정)으로 월 근무시간을 합산해
--    원장 홈 급여 칸(출근일수 옆)과 매월 말일(급여일) 맨 위 알림에 보인다. 휴게 공제는 기존 엔진 규칙 그대로
--    (실제 휴게 기록 → 휴게 미사용 요청 → 근무표 휴게 → 법정 최소). 퇴근 기록이 없는 날은 추정하지 않고 0분 + '보정 필요'.
--  · 기본 false(기존 직원 변화 없음). 바꿀 때마다 접속 기록. 보정은 기존 attendance.correction(원본 보존, 감사 기록)을 쓴다.
ALTER TABLE core.staff ADD COLUMN hourly_hours_sum boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN core.staff.hourly_hours_sum IS '근로시간 합산(시급): 출퇴근 기록으로 월 근무시간을 합산해 급여일 보고';

ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled', 'leave_exempt_changed',
  'work_term_deleted', 'pin_changed', 'daily_attendance_changed', 'leave_overlap_exempt_changed', 'attendance_day_marked',
  'hourly_hours_sum_changed'));

-- 2026-10-29 19:09 원장님 결정 "데스크가 고치면 바로 합계에 넣어줘":
-- 근로시간 합산(시급) 직원에 한해 데스크 보정은 바로 확인(confirmed_by = 고친 데스크 계정)으로 들어간다.
-- 원본(punch)은 그대로, 사유 필수, 삭제·변경 불가(기존 트리거)와 감사 기록은 같다. 그 외 직원은 기존처럼 확인 대기.
DROP POLICY desk_insert ON attendance.correction;
CREATE POLICY desk_insert ON attendance.correction FOR INSERT TO r_desk
  WITH CHECK (
    requested_by = core.current_account_id()
    AND (
      status = 'pending'
      OR (status = 'confirmed' AND confirmed_by = core.current_account_id()
          AND EXISTS (SELECT 1 FROM core.staff s WHERE s.id = staff_id AND s.hourly_hours_sum))
    )
  );

-- 2026-10-29 19:10 원장님 "정해진 휴게시간은 매일점심시간 1시간인데 그시간 빼면 8시간일거야":
-- 병원 전체 점심시간. 근로시간 합산(시급)에서 근무표 휴게가 없는 날(체류 4시간 이상) 이 분만큼 뺀다.
INSERT INTO core.setting (key, value, description) VALUES
  ('clinic_lunch_break_minutes', '60', '병원 점심시간(분). 근로시간 합산(시급)에서 근무표 휴게가 없고 체류 4시간 이상인 날 공제, 2026-10-29 원장님')
ON CONFLICT (key) DO NOTHING;
