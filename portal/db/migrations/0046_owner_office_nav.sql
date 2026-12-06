-- 0046 원장실 자리 메뉴를 원장(device_id NULL)으로 합친다.
-- 0045는 공휴일·진료일(cursor/holiday-clinic-days-leave-cdeb)이 쓴다. 그 다음 번호.
-- 자리 목록의 '원장'은 기기가 아니다. core.nav_config.device_id NULL 한 줄이고, 원장 세션의 메뉴다.
-- '원장실'은 purpose = owner 인 기기(또는 이름·위치가 원장실)다. 로그인하면 NULL 줄을, 로그아웃하면 기기 줄을 읽어 메뉴가 갈렸다.
-- 기기 행은 지우지 않는다. 메신저 자리(location 원장실)·기기 쿠키·reports_role 은 그대로다. 경영 보고서는 원장 세션만.
-- 원장 줄이 0041+0043 시드 그대로이고 기기 줄이 다르면 가장 최근 기기 줄을 원장으로 옮긴다. 원장을 이미 고쳤으면 원장을 유지한다.
-- 다시 실행해도 같다.
--
-- 적용 전에 서버에서 읽기만 할 때:
--   SELECT d.id, d.name, d.location, d.purpose, d.reports_role, d.revoked_at,
--          n.landing_id, n.items, n.updated_at
--   FROM core.device d
--   LEFT JOIN core.nav_config n ON n.device_id = d.id
--   WHERE d.purpose = 'owner'
--      OR core.location_key(d.name) IN ('원장실', '원장실pc')
--      OR core.location_key(coalesce(d.location, '')) IN ('원장실', '원장실pc');
--   SELECT landing_id, items, updated_at FROM core.nav_config WHERE device_id IS NULL;
--
-- 되돌릴 때(참고, 이 파일은 자동으로 실행하지 않음):
--   DROP FUNCTION core.fold_owner_office_nav();

CREATE FUNCTION core.fold_owner_office_nav() RETURNS void
LANGUAGE plpgsql
SET search_path = core, pg_catalog
AS $$
DECLARE
  stock jsonb := '[
    {"id":"messenger","visible":true},
    {"id":"patients","visible":false},
    {"id":"surgery","visible":true},
    {"id":"lab","visible":true},
    {"id":"inventory","visible":false},
    {"id":"attendance","visible":true},
    {"id":"manual","visible":false},
    {"id":"management","visible":true},
    {"id":"settings","visible":true}
  ]'::jsonb;
  def_id uuid;
  def_items jsonb;
  def_landing text;
  src_id uuid;
  src_items jsonb;
  src_landing text;
  src_updated timestamptz;
  src_by uuid;
BEGIN
  SELECT id, items, landing_id INTO def_id, def_items, def_landing
  FROM core.nav_config
  WHERE device_id IS NULL;

  SELECT n.id, n.items, n.landing_id, n.updated_at, n.updated_by
  INTO src_id, src_items, src_landing, src_updated, src_by
  FROM core.nav_config n
  JOIN core.device d ON d.id = n.device_id
  WHERE d.revoked_at IS NULL
    AND (
      d.purpose = 'owner'
      OR core.location_key(d.name) IN ('원장실', '원장실pc')
      OR core.location_key(coalesce(d.location, '')) IN ('원장실', '원장실pc')
    )
  ORDER BY n.updated_at DESC, n.id DESC
  LIMIT 1;

  IF src_id IS NOT NULL
     AND (def_id IS NULL OR (def_items = stock AND def_landing = 'messenger'))
     AND NOT (src_items = stock AND src_landing = 'messenger') THEN
    IF def_id IS NULL THEN
      UPDATE core.nav_config
      SET device_id = NULL
      WHERE id = src_id;
    ELSE
      UPDATE core.nav_config
      SET items = src_items,
          landing_id = src_landing,
          updated_at = src_updated,
          updated_by = src_by
      WHERE id = def_id;
    END IF;
  END IF;

  DELETE FROM core.nav_config n
  USING core.device d
  WHERE n.device_id = d.id
    AND (
      d.purpose = 'owner'
      OR core.location_key(d.name) IN ('원장실', '원장실pc')
      OR core.location_key(coalesce(d.location, '')) IN ('원장실', '원장실pc')
    );
END
$$;

COMMENT ON FUNCTION core.fold_owner_office_nav() IS
  '원장실(purpose owner 또는 이름·위치 원장실) 메뉴 줄을 원장 기본 줄로 합치고 기기 줄은 지운다. 기기는 남긴다. 멱등.';

REVOKE ALL ON FUNCTION core.fold_owner_office_nav() FROM PUBLIC;

SELECT core.fold_owner_office_nav();
