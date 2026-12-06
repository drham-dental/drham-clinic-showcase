-- 연차 로그인 이름 목록(2026-10-28 원장님: '연차 없음' 직원은 연차 페이지·로그인 이름에서 안 보이게).
-- 출퇴근 태블릿·메신저가 쓰는 attendance.kiosk_board()는 그대로 두고, 진료실 PC·데스크의 직원 로그인 화면용 목록을 따로 둔다.
-- 재직 중(퇴사·마지막 근무일 지남·입사 전 제외)이고 연차 없음이 아닌 직원만.
CREATE FUNCTION attendance.leave_login_board(p_day date DEFAULT (now() AT TIME ZONE 'Asia/Seoul')::date)
RETURNS TABLE (staff_id uuid, name text, clock_in timestamptz, clock_out timestamptz, leave_unit text, pin_locked boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, attendance, core, leave AS $$
  SELECT b.* FROM attendance.kiosk_board(p_day) b
  JOIN core.staff s ON s.id = b.staff_id
  WHERE NOT s.leave_exempt
  ORDER BY b.name
$$;
REVOKE ALL ON FUNCTION attendance.leave_login_board(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attendance.leave_login_board(date) TO app_login;
