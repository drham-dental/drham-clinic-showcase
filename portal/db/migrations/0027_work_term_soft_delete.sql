-- 근로조건 이력 삭제(2026-10-28 원장님). 근로기준법 제42조: 근로계약 서류는 3년 보존해야 하므로 지우지 않고 '삭제 표시'만 한다.
-- 삭제 표시된 이력은 화면·연차/근무시간 계산에서 빠지고, 행은 deleted_at/deleted_by와 함께 남는다(접속 기록 work_term_deleted).
ALTER TABLE core.work_term
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by uuid REFERENCES core.account (id);
COMMENT ON COLUMN core.work_term.deleted_at IS '삭제 표시 시각(행은 보존, 계산·화면에서 제외)';

-- 기간 겹침 금지는 살아 있는 이력끼리만(삭제된 기간은 앞 이력이 이어받는다)
ALTER TABLE core.work_term DROP CONSTRAINT work_term_no_overlap;
ALTER TABLE core.work_term ADD CONSTRAINT work_term_no_overlap EXCLUDE USING gist (staff_id WITH =, period WITH &&) WHERE (deleted_at IS NULL);

CREATE OR REPLACE FUNCTION core.scheduled_minutes_on(p_staff uuid, p_day date) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM core.calendar_day c WHERE c.day = p_day AND c.kind IN ('public_holiday', 'clinic_closed')) THEN 0
              ELSE coalesce((SELECT w.daily_minutes[extract(isodow FROM p_day)::int] FROM core.work_term w
                             WHERE w.staff_id = p_staff AND w.period @> p_day AND w.deleted_at IS NULL), 0) END
$$;

ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled', 'leave_exempt_changed',
  'work_term_deleted'));
