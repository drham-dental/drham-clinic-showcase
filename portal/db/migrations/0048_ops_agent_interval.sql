-- 0048 호스트 감시를 30분·상태 변화로 바꿨다.
-- ops.nas_connected 는 최근 기록만 본다. 1분마다 쓰던 때는 10분이었다.
-- 지금은 30분마다 확인하고, 상태가 같으면 보통 안 쓰며, 60분이 넘으면 한 줄은 남긴다.
-- 한 번 놓쳐도 끊기지 않게 창은 120분. 그 안 기록이 없으면 알 수 없음(null).
-- 다시 실행해도 같다.

CREATE OR REPLACE FUNCTION ops.nas_connected(p_now timestamptz DEFAULT now()) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
  SELECT (h.metrics -> 'nas' ->> 'connected')::boolean
  FROM ops.health_snapshot h
  WHERE h.at > p_now - interval '120 minutes' AND h.metrics ? 'nas'
  ORDER BY h.at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION ops.nas_connected(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.nas_connected(timestamptz) TO r_owner;
