-- 0020 메신저 자리(장소) — 2026-10-24 원장 결정
--   22:11 "메신저가 장소명으로 메시지를 보내므로(데스크 → 체어 3) 위치는 겹치면 안 됨"
--   22:14 "체어 1, 2, 3... / 진료실 1, 2, 3... / 상담실 / 원장실(원장) / 데스크 이런식으로 나눠서 서로 메신저 소통 가능하고
--          개인 아이디도 각각 자리로 메신저 보낼수있어야해"
--
-- 1. 메시지를 받는 자리 = 쓰는 중인(revoked_at IS NULL) 기기 중 purpose IN ('station','desk','owner')이고 위치가 있는 것.
--    체어 N·진료실 N·상담실 = station, 데스크 = desk, 원장실 = owner. 출퇴근 태블릿(kiosk)·대기실 TV(display)는 자리가 아니다.
--    (위치 칸은 0008부터 모든 기기에 있음. station만 필수, desk·owner는 선택)
-- 2. 자리 이름은 겹치지 않는다. 같다고 보는 기준: 대소문자·띄어쓰기 무시(core.location_key: 소문자 + 공백 전부 제거)
--    — '체어 3', '체어3', ' 체어  3 '은 같은 자리(lower(btrim())보다 조금 더 엄격). 해제한 기기의 위치는 다시 쓸 수 있다.
--    이미 겹친 기록이 있으면(예: 미리보기에서 '체어 1'로 여러 번 등록) 가장 먼저 등록한 기기만 그대로 두고 나머지는
--    위치 뒤에 ' (중복 2)'처럼 붙여 고친다(NOTICE). 원장이 기기 화면에서 바로 바꿀 수 있다.
-- 3. messenger.v_place_directory(device_id, location, purpose): 위 1의 자리 목록만, 세 칸만. messenger_app은 SELECT만
--    (core USAGE는 다시 주지 않는다 — v_queue_display처럼 뷰 주인(migrator) 권한으로 core.device를 읽는다, security_barrier).
CREATE FUNCTION core.location_key(p text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT SET search_path = pg_catalog AS $$
  SELECT regexp_replace(lower(p), '\s', '', 'g')
$$;
COMMENT ON FUNCTION core.location_key(text) IS '자리(위치) 비교용 키: 소문자 + 공백 제거(0020)';

DO $$
DECLARE
  r record;
  fixed text;
BEGIN
  FOR r IN
    SELECT id, location, n FROM (
      SELECT id, location,
             row_number() OVER (PARTITION BY core.location_key(location) ORDER BY registered_at, id) AS n
      FROM core.device
      WHERE purpose IN ('station', 'desk', 'owner') AND revoked_at IS NULL AND location IS NOT NULL
    ) x WHERE n > 1
  LOOP
    fixed := left(r.location, 30) || ' (중복 ' || r.n || ')';
    UPDATE core.device SET location = fixed WHERE id = r.id;
    RAISE NOTICE '0020: 기기 % 위치 "%"가 다른 자리와 겹쳐 "%"로 바꿈', r.id, r.location, fixed;
  END LOOP;
END $$;

CREATE UNIQUE INDEX device_place_location_unique ON core.device (core.location_key(location))
  WHERE purpose IN ('station', 'desk', 'owner') AND revoked_at IS NULL AND location IS NOT NULL;
COMMENT ON INDEX core.device_place_location_unique IS
  '쓰는 중인 자리 기기(station·desk·owner)의 위치는 하나씩(대소문자·띄어쓰기 무시). 메신저가 자리로 보냄 — 0020';

CREATE VIEW messenger.v_place_directory WITH (security_barrier) AS
  SELECT d.id AS device_id, d.location, d.purpose
  FROM core.device d
  WHERE d.purpose IN ('station', 'desk', 'owner') AND d.revoked_at IS NULL AND d.location IS NOT NULL
  ORDER BY d.purpose, d.location;
COMMENT ON VIEW messenger.v_place_directory IS
  '메신저 자리 목록(0020): 쓰는 중인 station·desk·owner 기기 중 위치가 있는 것. 칸: device_id(보낼 때 키로 권장)·location(보이는 이름)·purpose. messenger_app은 SELECT만';
REVOKE ALL ON messenger.v_place_directory FROM PUBLIC;
GRANT SELECT ON messenger.v_place_directory TO messenger_app;
