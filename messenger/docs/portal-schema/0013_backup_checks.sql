-- 0013 NAS 백업 확인표 (ToDo 8.1 1단계·8.4·8.5)
--
-- 백업 파일 안에 '확인표'를 함께 넣고, 복원한 뒤 같은 함수로 다시 계산해 맞춰 본다.
--   rows:<스키마>.<표>      표별 행 수 — 백업 범위(ops.backup_scope)에서 빠지는 스키마(사진·환자)와
--                           '구조만'인 표(대기 순번)는 넣지 않는다(복원하면 비어 있는 게 정상)
--   leave_balance_sha256    직원별 연차 잔여(분) 합계를 직원 id 순으로 이어 붙인 문자열의 SHA-256
--   leave_balance_staff     통장에 기록이 있는 직원 수
-- backup.sh는 pg_dump와 **같은 시점(스냅숏)** 에서 이 함수를 부른다. 규칙을 스크립트에 따로 적지 않는다.
CREATE FUNCTION ops.backup_checks() RETURNS TABLE (item text, value text)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $$
DECLARE
  r record;
  n bigint;
BEGIN
  FOR r IN
    SELECT ns.nspname AS s, c.relname AS t
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
      AND ns.nspname NOT IN ('information_schema', 'public') AND ns.nspname !~ '^pg_'
      AND ns.nspname NOT IN (SELECT b.name FROM ops.backup_scope b WHERE b.kind = 'schema' AND NOT b.nas)
      AND ns.nspname || '.' || c.relname NOT IN (SELECT b.name FROM ops.backup_scope b WHERE b.kind = 'table' AND b.structure_only)
    ORDER BY ns.nspname COLLATE "C", c.relname COLLATE "C"
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I', r.s, r.t) INTO n;
    item := 'rows:' || r.s || '.' || r.t;
    value := n::text;
    RETURN NEXT;
  END LOOP;

  item := 'leave_balance_sha256';
  SELECT encode(sha256(convert_to(coalesce(string_agg(x.staff_id::text || ':' || x.total::text, ',' ORDER BY x.staff_id), ''), 'UTF8')), 'hex')
    INTO value
    FROM (SELECT l.staff_id, sum(l.minutes) AS total FROM leave.ledger l GROUP BY l.staff_id) x;
  RETURN NEXT;

  item := 'leave_balance_staff';
  SELECT count(DISTINCT l.staff_id)::text INTO value FROM leave.ledger l;
  RETURN NEXT;
END $$;
COMMENT ON FUNCTION ops.backup_checks() IS 'NAS 백업 확인표(표별 행 수·직원별 잔여 합계 해시). backup.sh가 pg_dump와 같은 스냅숏에서, 복원 시험·restore.sh가 복원한 DB에서 불러 비교';
REVOKE ALL ON FUNCTION ops.backup_checks() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.backup_checks() TO backup_reader;
