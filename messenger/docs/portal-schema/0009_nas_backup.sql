-- 0009 하드웨어 최소 구성(원장 결정 2026-10-21): 서버 PC 1대(ASUS NUC 14 Essential NUC14MNK15, 16GB, NVMe 512GB)만.
--      외장 SSD(T7)·UPS·예비기 없음.
--
-- 1. 매일 백업의 로컬 사본: 서버에 꽂은 SSD → 원내 NAS 공유 폴더(SMB 또는 NFS, 주소·계정은 설치 때 원장이 입력하는
--    서버 로컬 설정값 — DB에 넣지 않음). age로 암호화한 뒤 복사. 국내 리전 클라우드 암호화 백업은 그대로.
-- 2. 출퇴근 사진(스키마·파일)은 클라우드에도 NAS에도 넣지 않는다. 서버 디스크에만 두고 30일 뒤 파기.
-- 3. 원장 필수 요청: 마지막 성공 백업 시각을 보여 주고 24시간이 넘으면 경고, 백업 실패·NAS 연결 끊김 경고.

-- ── 백업 대상: ssd → nas ─────────────────────────────────────────
-- 기존 기록(추가 전용이라 고칠 수 없음)은 그대로 두고 새 기록부터 적용(NOT VALID). 운영 서버에는 아직 기록이 없다.
ALTER TABLE ops.backup_run DROP CONSTRAINT backup_run_target_check;
ALTER TABLE ops.backup_run ADD CONSTRAINT backup_run_target_check CHECK (target IN ('nas', 'cloud')) NOT VALID;
ALTER TABLE ops.restore_test DROP CONSTRAINT restore_test_source_check;
ALTER TABLE ops.restore_test ADD CONSTRAINT restore_test_source_check CHECK (source IN ('nas', 'cloud', 'rehearsal')) NOT VALID;
COMMENT ON COLUMN ops.backup_run.target IS 'nas = 원내 NAS 공유 폴더(암호화 사본), cloud = 국내 리전 클라우드(암호화, Object Lock)';

-- ── 백업 범위 표: SSD 칸 → NAS 칸, 사진은 NAS에도 넣지 않음 ──────────────
ALTER TABLE ops.backup_scope DROP CONSTRAINT photo_ssd_30_days;
ALTER TABLE ops.backup_scope RENAME COLUMN ssd TO nas;
ALTER TABLE ops.backup_scope RENAME COLUMN ssd_retention_days TO nas_retention_days;
ALTER TABLE ops.backup_scope RENAME CONSTRAINT backup_scope_ssd_retention_days_check TO backup_scope_nas_retention_days_check;
UPDATE ops.backup_scope SET nas = false, nas_retention_days = NULL,
  note = '출퇴근 사진 참조 — 클라우드·NAS 모두 제외, 서버 디스크에만 30일(결정 2026-10-21)' WHERE name = 'photo';
UPDATE ops.backup_scope SET nas = false, nas_retention_days = NULL,
  note = '서버 photos/ 폴더의 사진 파일 — 클라우드·NAS 모두 제외, 서버 디스크에만 30일 뒤 파기' WHERE name = 'attendance_photos';
ALTER TABLE ops.backup_scope ADD CONSTRAINT photo_never_nas CHECK (NOT (name IN ('photo', 'attendance_photos') AND nas));
COMMENT ON TABLE ops.backup_scope IS 'backup.sh(ToDo 8.1)가 읽는 모듈별 백업 범위. cloud = 국내 리전 클라우드, nas = 원내 NAS 암호화 사본';

-- ── 마지막 성공 백업과 24시간 경고 ───────────────────────────────
-- NAS 연결 상태는 호스트 감시(ops-agent, ToDo 6.1)가 ops.health_snapshot.metrics의 "nas": {"connected": true|false}로 남긴다.
CREATE FUNCTION ops.backup_status(p_now timestamptz DEFAULT now())
RETURNS TABLE (target text, last_success timestamptz, last_run timestamptz, last_ok boolean, stale boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
  SELECT t.target,
         (SELECT max(coalesce(b.finished_at, b.started_at)) FROM ops.backup_run b WHERE b.target = t.target AND b.ok),
         (SELECT max(b.started_at) FROM ops.backup_run b WHERE b.target = t.target),
         (SELECT b.ok FROM ops.backup_run b WHERE b.target = t.target ORDER BY b.started_at DESC, b.id DESC LIMIT 1),
         coalesce((SELECT max(coalesce(b.finished_at, b.started_at)) FROM ops.backup_run b WHERE b.target = t.target AND b.ok) < p_now - interval '24 hours', true)
  FROM (VALUES ('nas'), ('cloud')) AS t (target)
$$;
REVOKE ALL ON FUNCTION ops.backup_status(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.backup_status(timestamptz) TO r_owner;

-- 최근 감시 기록 기준 NAS 연결(10분 안 기록이 없으면 알 수 없음 = null)
CREATE FUNCTION ops.nas_connected(p_now timestamptz DEFAULT now()) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
  SELECT (h.metrics -> 'nas' ->> 'connected')::boolean
  FROM ops.health_snapshot h
  WHERE h.at > p_now - interval '10 minutes' AND h.metrics ? 'nas'
  ORDER BY h.at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION ops.nas_connected(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.nas_connected(timestamptz) TO r_owner;

-- 데스크·원장 화면 경고 문구: 마지막 실행이 실패했거나, 마지막 성공이 24시간을 넘었거나, NAS 연결이 끊김
DROP FUNCTION ops.backup_warning(timestamptz);
CREATE FUNCTION ops.backup_warning(p_now timestamptz DEFAULT now())
RETURNS TABLE (ok boolean, message text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
DECLARE
  problems text[] := '{}';
  r record;
BEGIN
  FOR r IN SELECT * FROM ops.backup_status(p_now) LOOP
    IF r.last_ok IS FALSE THEN
      problems := problems || format('%s 백업 실패', CASE r.target WHEN 'nas' THEN 'NAS' ELSE '클라우드' END);
    ELSIF r.stale THEN
      problems := problems || format('%s 백업이 24시간 넘게 성공하지 않음', CASE r.target WHEN 'nas' THEN 'NAS' ELSE '클라우드' END);
    END IF;
  END LOOP;
  IF ops.nas_connected(p_now) IS FALSE THEN
    problems := problems || 'NAS 연결 끊김'::text;
  END IF;
  IF cardinality(problems) = 0 THEN
    RETURN QUERY SELECT true, '백업 정상'::text;
  ELSE
    RETURN QUERY SELECT false, array_to_string(problems, ', ') || '. 원장님께 알려 주세요.';
  END IF;
END $$;
REVOKE ALL ON FUNCTION ops.backup_warning(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.backup_warning(timestamptz) TO r_owner, r_desk;
