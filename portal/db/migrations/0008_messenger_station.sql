-- 0008 원내 메신저 연동 준비(ToDo 4.13, docs/서버배치_권고안.md C안) + 2026-10-19 결정 반영
--
-- 1. 공용 PC(진료실·체어) 기기 'station' + 위치(location). 로그인하면 세션에 위치가 남는다.
-- 2. 메신저 서비스 역할 messenger_app: core에는 직원 디렉터리 뷰(읽기 전용)와 세션 확인 함수만. 민감 정보·연차·출퇴근·사진은 권한 없음.
--    메신저 자체 표는 messenger 스키마에 메신저 모듈이 만든다(모든 표 RLS).
-- 3. Q18 결정: QR 카드 재발급 이력(새 카드가 어느 카드를 대신하는지)
-- 4. 출퇴근 사진 기능은 동의서(docs/출퇴근사진_동의서_초안.md)를 받아 등록하기 전에는 켤 수 없다.
-- 큰 파일(구강 스캔 등)은 병원 NAS에 두고 서버에는 텍스트만 저장한다(결정 2026-10-19) — 파일 첨부 표는 만들지 않는다.

-- ── 1. station 기기와 위치 ─────────────────────────────────────
ALTER TABLE core.device DROP CONSTRAINT device_purpose_check;
ALTER TABLE core.device
  ADD CONSTRAINT device_purpose_check CHECK (purpose IN ('kiosk', 'desk', 'owner', 'station')),
  ADD COLUMN location text CHECK (location IS NULL OR (btrim(location) <> '' AND length(location) <= 40)),   -- 예: '진료실 2', '체어 5'
  ADD CONSTRAINT station_needs_location CHECK (purpose <> 'station' OR location IS NOT NULL);
COMMENT ON COLUMN core.device.purpose IS 'kiosk=출퇴근 태블릿, desk=데스크 PC, owner=원장 PC, station=진료실·체어 공용 PC(메신저 좌석)';

-- 등록 코드에 위치를 미리 정해 두면 그 코드로 등록한 기기가 위치를 물려받는다(위치는 원장이 정함)
ALTER TABLE core.device_enrollment DROP CONSTRAINT device_enrollment_purpose_check;
ALTER TABLE core.device_enrollment
  ADD CONSTRAINT device_enrollment_purpose_check CHECK (purpose IN ('kiosk', 'desk', 'owner', 'station')),
  ADD COLUMN location text CHECK (location IS NULL OR (btrim(location) <> '' AND length(location) <= 40)),
  ADD CONSTRAINT station_needs_location CHECK (purpose <> 'station' OR location IS NOT NULL);

-- 세션에 로그인한 기기의 위치를 남긴다(누가 어느 체어 PC에서 썼는지). 앱이 아니라 DB가 기기 표에서 복사한다.
ALTER TABLE core.session ADD COLUMN location text;
CREATE FUNCTION core.session_location() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
BEGIN
  NEW.location := (SELECT d.location FROM core.device d WHERE d.id = NEW.device_id);
  RETURN NEW;
END $$;
CREATE TRIGGER session_location BEFORE INSERT ON core.session FOR EACH ROW EXECUTE FUNCTION core.session_location();

-- 공용 PC의 무조작 자동 로그아웃 = 공용 태블릿과 같은 60초(서버배치 권고안 5.2)
UPDATE core.setting SET value = value || '{"station": 60}'::jsonb WHERE key = 'auto_logout_seconds' AND NOT value ? 'station';

-- ── 2. 메신저 역할: core 읽기 전용(디렉터리 뷰 + 세션 확인)만 ───────────────
CREATE SCHEMA messenger;
REVOKE ALL ON SCHEMA messenger FROM PUBLIC;
COMMENT ON SCHEMA messenger IS '원내 메신저(대화방·참여자·메시지·읽음·봇 클라이언트). 표는 메신저 모듈이 만들고 모두 RLS. 파일 첨부 없음(큰 파일은 병원 NAS)';
GRANT USAGE ON SCHEMA messenger TO messenger_app;

-- 직원 디렉터리: id·이름·직무·재직 여부만. 연락처·민감 정보·근로조건 없음
CREATE VIEW core.v_staff_directory AS
  SELECT s.id, s.name, s.job_title,
         (s.status = 'active' AND (s.last_work_date IS NULL OR s.last_work_date >= (now() AT TIME ZONE 'Asia/Seoul')::date)) AS active
  FROM core.staff s;
COMMENT ON VIEW core.v_staff_directory IS '메신저용 직원 디렉터리(읽기 전용). 민감 정보·연락처 없음';

GRANT USAGE ON SCHEMA core TO messenger_app;
GRANT SELECT ON core.v_staff_directory TO messenger_app;

-- 세션 확인: 메신저는 같은 로그인 쿠키를 받아 지문(HMAC)을 만들고 이 함수로 유효한지만 묻는다.
-- 앱과 같은 규칙: 해제·만료·기기별 무조작 시간·기기 해제·계정 비활성·잠금·퇴사·원장 첫 설치·데스크 첫 비밀번호.
-- 읽기만 한다(마지막 사용 시각을 바꾸지 않음).
CREATE FUNCTION core.messenger_session(p_token_hash bytea)
RETURNS TABLE (account_id uuid, staff_id uuid, role text, device_id uuid, device_purpose text, location text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT a.id, a.staff_id, a.role, d.id, d.purpose, s.location
  FROM core.session s
  JOIN core.account a ON a.id = s.account_id
  JOIN core.device d ON d.id = s.device_id
  LEFT JOIN core.staff st ON st.id = a.staff_id
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL AND s.expires_at > now() AND d.revoked_at IS NULL
    AND now() - s.last_seen_at <= make_interval(secs => coalesce(
          (SELECT (v.value ->> d.purpose)::int FROM core.setting v WHERE v.key = 'auto_logout_seconds'),
          (SELECT (v.value ->> 'kiosk')::int FROM core.setting v WHERE v.key = 'auto_logout_seconds'), 60))
    AND a.disabled_at IS NULL AND a.locked_at IS NULL AND (a.locked_until IS NULL OR a.locked_until <= now())
    AND (a.staff_id IS NULL OR st.status = 'active')
    AND (a.role <> 'owner' OR a.setup_completed_at IS NOT NULL)
    AND (a.role <> 'desk' OR NOT a.must_change_password)
$$;
REVOKE ALL ON FUNCTION core.messenger_session(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.messenger_session(bytea) TO messenger_app;

-- ── 3. QR 카드 재발급 이력(Q18 결정) ──────────────────────────────
-- 분실·파손으로 재발급하면 새 QR(새 토큰)이 생기고 기존 카드는 즉시 무효. 새 카드가 어느 카드를 대신하는지 남긴다.
ALTER TABLE attendance.card ADD COLUMN replaces_id uuid REFERENCES attendance.card (id);
CREATE UNIQUE INDEX card_replaced_once ON attendance.card (replaces_id) WHERE replaces_id IS NOT NULL;

-- ── 4. 사진 기능은 동의서 등록 뒤에만 켤 수 있다 ─────────────────────
CREATE OR REPLACE FUNCTION core.check_setting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  minimum numeric;
  cap integer;
BEGIN
  IF NEW.key = 'half_day_annual_cap_days' AND jsonb_typeof(NEW.value) <> 'null' THEN
    SELECT (value #>> '{}')::numeric INTO minimum FROM core.setting WHERE key = 'half_day_legal_minimum_days';
    IF jsonb_typeof(NEW.value) <> 'number' OR (NEW.value #>> '{}')::numeric < minimum THEN
      RAISE EXCEPTION '반차 연간 상한은 법정 최소(연 %일분)보다 적게 정할 수 없습니다.', minimum USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.key = 'parttime_monthly_rounding' AND NEW.value NOT IN ('"per_grant"', '"cumulative"') THEN
    RAISE EXCEPTION 'parttime_monthly_rounding은 per_grant 또는 cumulative만 됩니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.key = 'attendance_photo_retention_days' THEN
    SELECT coalesce(min(retention_days), 30) INTO cap FROM core.privacy_consent
    WHERE purpose = 'attendance_photo' AND decision = 'consented' AND withdrawn_on IS NULL;
    IF jsonb_typeof(NEW.value) <> 'number' OR (NEW.value #>> '{}')::numeric < 1 OR (NEW.value #>> '{}')::numeric > cap THEN
      RAISE EXCEPTION '출퇴근 사진 보관 기간은 1일 이상, 동의서에 적힌 기간(%일) 이하로만 정할 수 있습니다. 늘리려면 다시 동의를 받아야 합니다.', cap
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.key = 'attendance_photo_enabled' AND NEW.value = 'true'::jsonb
     AND NOT EXISTS (SELECT 1 FROM core.privacy_consent c
                     WHERE c.purpose = 'attendance_photo' AND c.decision = 'consented' AND c.withdrawn_on IS NULL) THEN
    RAISE EXCEPTION '출퇴근 사진 기능은 직원 동의서(docs/출퇴근사진_동의서_초안.md)를 받아 한 명 이상 등록한 뒤에 켤 수 있습니다.'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
