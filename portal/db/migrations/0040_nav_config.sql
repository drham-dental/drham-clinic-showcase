-- 0040 좌석별 메뉴(보이는 항목·순서·첫 화면).
-- device_id NULL 한 줄은 원장 세션 기본. 각 기기는 자기 줄. 없는 기기는 코드의 기본값.
-- 항목 id 는 등록부(apps/api/src/nav/registry.ts)가 정한다. 모르는 id 도 줄에 남을 수 있다.
--
-- 되돌릴 때(참고, 이 파일은 자동으로 실행하지 않음):
--   DROP TABLE core.nav_config;

CREATE TABLE core.nav_config (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  device_id   uuid UNIQUE REFERENCES core.device (id) ON DELETE CASCADE,
  items       jsonb NOT NULL,
  landing_id  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);

CREATE UNIQUE INDEX nav_config_one_default ON core.nav_config ((true)) WHERE device_id IS NULL;

COMMENT ON TABLE core.nav_config IS '좌석별 메뉴. device_id NULL 은 원장 세션 기본. items 는 [{id, visible}] 순서';

INSERT INTO core.nav_config (device_id, items, landing_id)
VALUES (
  NULL,
  '[
    {"id":"home","visible":true},
    {"id":"leave","visible":true},
    {"id":"reports","visible":true},
    {"id":"surgery","visible":true},
    {"id":"messenger","visible":true},
    {"id":"inventory","visible":false}
  ]'::jsonb,
  'home'
);

GRANT SELECT ON core.nav_config TO app_login, r_owner, r_desk, r_staff;
GRANT INSERT, UPDATE ON core.nav_config TO r_owner;

SELECT ops.enable_audit('core.nav_config');
