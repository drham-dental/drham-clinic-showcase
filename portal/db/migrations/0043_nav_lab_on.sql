-- 0043 기공 메뉴를 모든 좌석에서 켠다.
-- 원장 기본 줄(device_id NULL)과 기기 줄 모두 lab 을 visible true.
-- 이미 있는 lab 은 자리와 다른 항목 순서를 유지한 채 보이기만 켠다.
-- 없는 lab 은 등록부 순서에서 lab 보다 앞인 항목 중, 그 줄에 있는 마지막 항목 바로 뒤에 넣는다.
-- 앞에 해당하는 항목이 없으면 lab 보다 뒤인 항목 중 첫 항목 앞에 넣는다.
-- landing_id 는 바꾸지 않는다. reports_role 도 바꾸지 않는다(체어는 그대로 NULL).
-- 줄이 아직 없는 새 좌석은 앱 기본값(lab hidden 아님, deviceSeat)으로 기공이 켜진다.
--
-- 되돌릴 때(참고, 이 파일은 자동으로 실행하지 않음):
--   UPDATE core.nav_config SET items = (
--     SELECT COALESCE(jsonb_agg(
--       CASE WHEN elem->>'id' = 'lab' THEN jsonb_set(elem, '{visible}', 'false'::jsonb) ELSE elem END
--       ORDER BY ord
--     ), '[]'::jsonb)
--     FROM jsonb_array_elements(items) WITH ORDINALITY AS t(elem, ord)
--   );

UPDATE core.nav_config AS n
SET items = (
  WITH catalog AS (
    SELECT * FROM (VALUES
      (1, 'messenger'),
      (2, 'patients'),
      (3, 'surgery'),
      (4, 'lab'),
      (5, 'inventory'),
      (6, 'attendance'),
      (7, 'manual'),
      (8, 'management'),
      (9, 'settings')
    ) AS c(ord, id)
  ),
  src AS (
    SELECT elem, ord::int AS ord
    FROM jsonb_array_elements(n.items) WITH ORDINALITY AS t(elem, ord)
  ),
  has_lab AS (
    SELECT EXISTS (SELECT 1 FROM src WHERE elem->>'id' = 'lab') AS yes
  ),
  insert_at AS (
    SELECT CASE
      WHEN (SELECT yes FROM has_lab) THEN NULL
      ELSE COALESCE(
        (SELECT max(s.ord) FROM src s WHERE s.elem->>'id' IN (SELECT id FROM catalog WHERE ord < 4)),
        (SELECT min(s.ord) - 1 FROM src s WHERE s.elem->>'id' IN (SELECT id FROM catalog WHERE ord > 4)),
        0
      )
    END AS pos
  ),
  rows AS (
    SELECT
      CASE
        WHEN elem->>'id' = 'lab' THEN jsonb_set(elem, '{visible}', 'true'::jsonb)
        ELSE elem
      END AS elem,
      ord::numeric AS ord
    FROM src
    UNION ALL
    SELECT jsonb_build_object('id', 'lab', 'visible', true), (SELECT pos FROM insert_at)::numeric + 0.5
    WHERE NOT (SELECT yes FROM has_lab)
  )
  SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb) FROM rows
);
