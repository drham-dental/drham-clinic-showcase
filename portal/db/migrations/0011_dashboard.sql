-- 0011 관리자 대시보드(ToDo 6장)
--
-- 1. 원장 월간 점검 체크(6.3 '원장 월간 점검 체크 여부', 9.4 정기 점검표): 한 달에 한 줄, 추가만.
-- 2. 분기 복원 리허설 수동 기록(6.5): 원장이 날짜·걸린 시간·결과를 입력. ops.restore_test는 호스트 스크립트(ops_writer)만
--    쓰므로, 원장은 이 함수로만 source='rehearsal' 줄을 더한다(자동 시험 기록을 흉내 낼 수 없음).
-- 3. 호스트 감시(ops-agent, 6.1)가 DB 크기를 함께 남길 수 있게 ops_writer에 pg_database_size 사용을 허용(기본 허용, 명시만).

-- ── 1. 월간 점검 체크 ─────────────────────────────────────────
CREATE TABLE ops.monthly_check (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  month      date NOT NULL UNIQUE CHECK (extract(day FROM month) = 1),   -- 그 달 1일
  checked_by uuid NOT NULL REFERENCES core.account (id),
  checked_at timestamptz NOT NULL DEFAULT now(),
  note       text CHECK (note IS NULL OR length(note) <= 300)
);
CREATE TRIGGER monthly_check_insert_only BEFORE UPDATE OR DELETE ON ops.monthly_check FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();
GRANT SELECT, INSERT ON ops.monthly_check TO r_owner;
SELECT ops.enable_audit('ops.monthly_check');

-- ── 2. 분기 복원 리허설 수동 기록 ───────────────────────────────
CREATE FUNCTION ops.record_rehearsal(p_on date, p_duration_minutes integer, p_ok boolean, p_note text DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
DECLARE
  v_id bigint;
  v_account uuid := nullif(current_setting('app.account_id', true), '')::uuid;
BEGIN
  IF p_on IS NULL OR p_on > (now() AT TIME ZONE 'Asia/Seoul')::date THEN
    RAISE EXCEPTION '리허설 날짜는 오늘이나 그 전이어야 합니다.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_duration_minutes IS NULL OR p_duration_minutes < 1 OR p_duration_minutes > 24 * 60 THEN
    RAISE EXCEPTION '걸린 시간은 1분~24시간 사이로 적어 주세요.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_ok IS NULL THEN
    RAISE EXCEPTION '결과(성공/실패)를 골라 주세요.' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO ops.restore_test (at, source, ok, duration_seconds, details)
  VALUES ((p_on + time '12:00') AT TIME ZONE 'Asia/Seoul', 'rehearsal', p_ok, p_duration_minutes * 60,
          jsonb_build_object('manual', true, 'recorded_by', v_account, 'note', left(coalesce(p_note, ''), 300)))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION ops.record_rehearsal(date, integer, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.record_rehearsal(date, integer, boolean, text) TO r_owner;
