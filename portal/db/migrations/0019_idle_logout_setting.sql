-- 0019 무조작 자동 로그아웃: 기본 '없음', 원장이 설정에서 조절 — 결정 J 변경(ADR 006 §9.1).
--  · 2026-10-24 22:10 원장: "데스크는 데스크 직원만 pc를 쓰니" / "데스크 PC는 데스크 직원 로그인을 계속 유지(자동 로그아웃 없음)"
--  · 2026-10-24 22:20 원장(위를 대체·확장): "원장실이든 체어든 개인이든 로그아웃 타임을 설정으로 조절할수있게 해줘 /
--    기본 로그아웃 타임은 0(자동로그아웃 방지) / 원장실 컴은 내가 일어날때마다 윈도우 화면잠금해서 자동로그아웃 필요 없어"
--  · 2026-10-24 22:21 원장: "공용 PC의 개인 로그인만 기본 1분 뒤 공용 상태로 돌아가게"
--
-- - 설정 auto_logout_seconds = {"owner": 0, "desk": 0, "station": 60, "kiosk": 60}(초). **0 = 무조작 자동 로그아웃 없음**
--   (이 함수·포털 API auth.ts·화면이 같은 뜻으로 읽음). owner·desk·station은 원장 설정 화면에서 0~43200초(화면은 분),
--   출퇴근 태블릿(kiosk) 60초는 이번 지시 범위 밖이라 그대로(화면에 없음).
-- - 이 설정이 결정 J(공용 60초/데스크 5분/원장 10분)와 기기 용도별 옛 값보다 우선한다(옛 값은 이 UPDATE로 덮어씀).
--   설정에 칸이 없을 때의 기본값: kiosk·station·display 60초, 나머지(owner·desk) 0.
-- - 최대 수명(로그인 + 12시간, core.session.expires_at)은 모든 개인 세션 그대로 — 설정으로 바꾸지 않는다.
-- - session_introspect: 무조작 시간 0이면 무조작 검사를 건너뛰고 idle_expires_at = NULL.
UPDATE core.setting
   SET value = '{"owner": 0, "desk": 0, "station": 60, "kiosk": 60}'::jsonb,
       description = '기기 종류별 무조작 자동 로그아웃(초). 0 = 자동 로그아웃 안 함. 원장 설정에서 owner·desk·station 0~43200초. 최대 12시간은 그대로(2026-10-24 원장 결정, 결정 J 변경)'
 WHERE key = 'auto_logout_seconds';

CREATE OR REPLACE FUNCTION core.session_introspect(p_token_hash bytea, p_now timestamptz)
RETURNS TABLE (session_id uuid, account_id uuid, staff_id uuid, name text, role text, device_id uuid, device_purpose text,
               location text, expires_at timestamptz, idle_expires_at timestamptz, is_portal_admin boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT s.id, a.id, a.staff_id, st.name, a.role, d.id, d.purpose, s.location, s.expires_at,
         CASE WHEN i.secs = 0 THEN NULL ELSE s.last_seen_at + make_interval(secs => i.secs) END,
         a.role = 'owner'
  FROM core.session s
  JOIN core.account a ON a.id = s.account_id
  JOIN core.device d ON d.id = s.device_id
  LEFT JOIN core.staff st ON st.id = a.staff_id
  CROSS JOIN LATERAL (SELECT coalesce(
          (SELECT (v.value ->> d.purpose)::int FROM core.setting v WHERE v.key = 'auto_logout_seconds'),
          CASE WHEN d.purpose IN ('kiosk', 'station', 'display') THEN 60 ELSE 0 END) AS secs) i
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL AND s.expires_at > p_now AND d.revoked_at IS NULL
    AND (i.secs = 0 OR p_now - s.last_seen_at <= make_interval(secs => i.secs))
    AND a.disabled_at IS NULL AND a.locked_at IS NULL AND (a.locked_until IS NULL OR a.locked_until <= p_now)
    AND (a.staff_id IS NULL OR st.status = 'active')
    AND (a.role <> 'owner' OR a.setup_completed_at IS NOT NULL)
    AND (a.role <> 'desk' OR NOT a.must_change_password)
$$;
COMMENT ON FUNCTION core.session_introspect(bytea, timestamptz) IS
  '포털 내부 세션 확인(POST /internal/session/introspect)용. 읽기만 한다. is_portal_admin = 첫 설치를 마친 원장 세션. 무조작 시간 0(설정 auto_logout_seconds, 0019) = 무조작 만료 없음, idle_expires_at = NULL';
