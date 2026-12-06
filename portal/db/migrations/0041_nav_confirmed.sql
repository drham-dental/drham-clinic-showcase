-- 0041 확정 메뉴. 옛 id 를 새 id 로 바꾸고, 없어진 홈은 뺀다.
-- leave → attendance(근태), reports → management(경영), home 은 삭제(첫 화면은 메신저).
-- 원장 기본 줄은 확정 순서·보임으로 다시 쓴다. 기기 줄은 보임만 유지하고 순서는 등록부 기본에 맡긴다(앱이 없는 id 를 뒤에 붙인다).
--
-- 되돌릴 때(참고, 이 파일은 자동으로 실행하지 않음):
--   UPDATE core.nav_config SET landing_id = 'home', items = '[{"id":"home","visible":true},{"id":"leave","visible":true},{"id":"reports","visible":true},{"id":"surgery","visible":true},{"id":"messenger","visible":true},{"id":"inventory","visible":false}]'::jsonb WHERE device_id IS NULL;

UPDATE core.nav_config AS n
SET
  landing_id = CASE n.landing_id
    WHEN 'home' THEN 'messenger'
    WHEN 'leave' THEN 'attendance'
    WHEN 'reports' THEN 'management'
    ELSE n.landing_id
  END,
  items = (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'visible', m.visible) ORDER BY m.ord), '[]'::jsonb)
    FROM (
      SELECT DISTINCT ON (id) id, visible, ord
      FROM (
        SELECT
          CASE elem->>'id'
            WHEN 'leave' THEN 'attendance'
            WHEN 'reports' THEN 'management'
            WHEN 'home' THEN NULL
            ELSE NULLIF(elem->>'id', '')
          END AS id,
          COALESCE((elem->>'visible')::boolean, false) AS visible,
          ord::int AS ord
        FROM jsonb_array_elements(n.items) WITH ORDINALITY AS t(elem, ord)
      ) raw
      WHERE id IS NOT NULL
      ORDER BY id, ord
    ) m
  )
WHERE n.device_id IS NOT NULL;

UPDATE core.nav_config
SET
  landing_id = 'messenger',
  items = '[
    {"id":"messenger","visible":true},
    {"id":"patients","visible":false},
    {"id":"surgery","visible":true},
    {"id":"lab","visible":false},
    {"id":"inventory","visible":false},
    {"id":"attendance","visible":true},
    {"id":"manual","visible":false},
    {"id":"management","visible":true},
    {"id":"settings","visible":true}
  ]'::jsonb
WHERE device_id IS NULL;
