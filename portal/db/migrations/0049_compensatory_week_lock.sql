-- 0049 Compensatory half-day cancel / reschedule / edit.
-- Proxy staff (can_request_leave_for_others) may still INSERT any weekday.
-- UPDATE of a row whose date is in the current Asia/Seoul week (Monday–Sunday) or earlier
-- is owner-only. A reschedule also requires the new date to be on or after next Monday.
-- Ordinary staff still cannot update (RLS still requires the proxy flag). Owner is unchanged.
-- Automatic cancels run as the table owner inside SECURITY DEFINER functions and are not this rule.
-- Forward-only. Re-run is a no-op once applied (migrate records the checksum).

-- First date a non-owner may cancel or move. Monday after the week that contains p_at (Asia/Seoul).
-- Sunday 23:59 +09 opens the next calendar day; Monday 00:00 +09 opens seven days later.
CREATE FUNCTION leave.compensatory_open_from(p_at timestamptz) RETURNS date
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT leave.week_monday((p_at AT TIME ZONE 'Asia/Seoul')::date) + 7
$$;
REVOKE ALL ON FUNCTION leave.compensatory_open_from(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.compensatory_open_from(timestamptz) TO r_owner, r_desk, r_staff;

-- App clock when the request set app.as_of (preview tests freeze it). Otherwise the database clock.
CREATE FUNCTION leave.as_of() RETURNS timestamptz
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(current_setting('app.as_of', true), '')::timestamptz, now())
$$;
REVOKE ALL ON FUNCTION leave.as_of() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.as_of() TO r_owner, r_desk, r_staff;

CREATE FUNCTION leave.guard_compensatory_week() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, leave AS $$
BEGIN
  -- Table owner (migrator) and r_owner keep full update rights, including auto-cancel.
  IF current_user NOT IN ('r_staff', 'r_desk') THEN
    RETURN NEW;
  END IF;
  IF OLD.day < leave.compensatory_open_from(leave.as_of()) OR NEW.day < leave.compensatory_open_from(leave.as_of()) THEN
    RAISE EXCEPTION '이번 주와 그 전 보상반차는 원장님만 취소하거나 날짜를 바꿀 수 있습니다.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION leave.guard_compensatory_week() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.guard_compensatory_week() TO r_owner, r_desk, r_staff;

CREATE TRIGGER compensatory_week_guard
  BEFORE UPDATE ON leave.compensatory_half_day
  FOR EACH ROW EXECUTE FUNCTION leave.guard_compensatory_week();

-- Same date window on the policies that already allow proxy updates.
-- INSERT policies are left as they are, so entry on any weekday stays allowed.
DROP POLICY desk_update ON leave.compensatory_half_day;
CREATE POLICY desk_update ON leave.compensatory_half_day FOR UPDATE TO r_desk
  USING (core.staff_may_proxy_leave() AND day >= leave.compensatory_open_from(leave.as_of()))
  WITH CHECK (core.staff_may_proxy_leave() AND day >= leave.compensatory_open_from(leave.as_of()));

DROP POLICY staff_update ON leave.compensatory_half_day;
CREATE POLICY staff_update ON leave.compensatory_half_day FOR UPDATE TO r_staff
  USING (core.staff_may_proxy_leave() AND day >= leave.compensatory_open_from(leave.as_of()))
  WITH CHECK (core.staff_may_proxy_leave() AND day >= leave.compensatory_open_from(leave.as_of()));
