-- 0017 세션 확인(introspection) 함수(2026-10-24 원장 결정 A, ADR 006 §7).
--
-- 메신저 봇은 SESSION_SECRET을 받지 않는다(같은 키로 TOTP 봉인 열쇠·연차 기록 해시 열쇠도 만들기 때문).
-- 대신 포털 API의 내부 전용 주소 POST /internal/session/introspect 가 쿠키 원본을 받아 포털 안에서
-- tokenDigest(SESSION_SECRET, …)를 계산하고 이 함수로 세션을 확인한다. 그래서 0008의 '메신저가 HMAC을 직접 계산' 경로는 쓰지 않는다.
--
-- - 규칙은 한 곳: core.messenger_session(0008)과 core.is_portal_admin(0012)도 이 함수를 거친다(규칙이 갈라지지 않게).
-- - p_now: 포털 API의 시계(시험에서 시간을 돌릴 수 있게). app_login은 원래 core.session을 직접 읽으므로 권한이 넓어지지 않는다.
-- - 이 함수는 읽기만 한다. 세션 연장(last_seen_at)은 API가 따로 한다(ADR 006 §7 — 보통 요청과 같게, touch=false면 연장 안 함).
-- - name: 직원과 연결된 계정이면 직원 이름, 원장 계정처럼 직원과 연결되지 않은 계정은 NULL.
-- - idle_expires_at: 마지막 사용 + 기기 용도별 자동 로그아웃 시간. expires_at: 로그인 때 정한 최대 시각(12시간).

CREATE FUNCTION core.session_introspect(p_token_hash bytea, p_now timestamptz)
RETURNS TABLE (session_id uuid, account_id uuid, staff_id uuid, name text, role text, device_id uuid, device_purpose text,
               location text, expires_at timestamptz, idle_expires_at timestamptz, is_portal_admin boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT s.id, a.id, a.staff_id, st.name, a.role, d.id, d.purpose, s.location, s.expires_at,
         s.last_seen_at + i.idle, a.role = 'owner'
  FROM core.session s
  JOIN core.account a ON a.id = s.account_id
  JOIN core.device d ON d.id = s.device_id
  LEFT JOIN core.staff st ON st.id = a.staff_id
  CROSS JOIN LATERAL (SELECT make_interval(secs => coalesce(
          (SELECT (v.value ->> d.purpose)::int FROM core.setting v WHERE v.key = 'auto_logout_seconds'),
          (SELECT (v.value ->> 'kiosk')::int FROM core.setting v WHERE v.key = 'auto_logout_seconds'), 60)) AS idle) i
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL AND s.expires_at > p_now AND d.revoked_at IS NULL
    AND p_now - s.last_seen_at <= i.idle
    AND a.disabled_at IS NULL AND a.locked_at IS NULL AND (a.locked_until IS NULL OR a.locked_until <= p_now)
    AND (a.staff_id IS NULL OR st.status = 'active')
    AND (a.role <> 'owner' OR a.setup_completed_at IS NOT NULL)
    AND (a.role <> 'desk' OR NOT a.must_change_password)
$$;
REVOKE ALL ON FUNCTION core.session_introspect(bytea, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.session_introspect(bytea, timestamptz) TO app_login;
COMMENT ON FUNCTION core.session_introspect(bytea, timestamptz) IS
  '포털 내부 세션 확인(POST /internal/session/introspect)용. 규칙은 messenger_session과 같고(그쪽이 이 함수를 부름) 읽기만 한다. is_portal_admin = 첫 설치를 마친 원장 세션';

-- 0008 함수는 같은 결과 칸 그대로, 규칙만 위 함수에서 가져온다(메신저는 이제 토큰 해시를 만들 수 없어 쓰지 않음 — 남겨 두는 것은 호환용)
CREATE OR REPLACE FUNCTION core.messenger_session(p_token_hash bytea)
RETURNS TABLE (account_id uuid, staff_id uuid, role text, device_id uuid, device_purpose text, location text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT i.account_id, i.staff_id, i.role, i.device_id, i.device_purpose, i.location
  FROM core.session_introspect(p_token_hash, now()) i
$$;
