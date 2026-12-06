-- 0010 백업 원칙 변경(원장 확정 2026-10-21): 클라우드 백업을 모든 기능에서 없앤다. 백업은 원내 NAS로만.
--
-- 1. 백업 대상은 NAS 하나. 클라우드 기록·칸을 새로 만들 수 없다(기존 기록은 추가 전용이라 그대로, NOT VALID).
-- 2. 백업 범위 표에서 클라우드 칸을 없앤다(사진·환자 '클라우드 금지' 제약도 칸과 함께 사라짐 — 클라우드 자체가 없음).
-- 3. 원내 메신저 데이터: 클라우드 제외 확정, 로컬 암호화 NAS 백업에만 넣는다(범위 표에 없던 칸을 추가).
-- 유지: NAS 매일 자동 백업(age 암호화), 실패·NAS 연결 끊김 경고, 마지막 성공 시각과 24시간 경고, 월 1회 복원 시험.
-- 서버 PC는 NUC14MNK97(Intel N97, 16GB, SSD 512GB)로 확정 — DB에는 영향 없음.

-- ── 백업·복원 시험 대상: NAS만 ───────────────────────────────────
ALTER TABLE ops.backup_run DROP CONSTRAINT backup_run_target_check;
ALTER TABLE ops.backup_run ADD CONSTRAINT backup_run_target_check CHECK (target = 'nas') NOT VALID;
ALTER TABLE ops.restore_test DROP CONSTRAINT restore_test_source_check;
ALTER TABLE ops.restore_test ADD CONSTRAINT restore_test_source_check CHECK (source IN ('nas', 'rehearsal')) NOT VALID;
COMMENT ON COLUMN ops.backup_run.target IS 'nas = 원내 NAS 공유 폴더(age 암호화 사본). 클라우드 백업은 2026-10-21 원장 결정으로 없앰';

-- ── 백업 범위 표: 클라우드 칸 삭제, 메신저 추가 ──────────────────
ALTER TABLE ops.backup_scope DROP COLUMN cloud;
INSERT INTO ops.backup_scope (kind, name, nas, nas_retention_days, note) VALUES
  ('schema', 'messenger', true, NULL, '원내 메신저 — 로컬 암호화 NAS 백업만(클라우드 제외 확정 2026-10-21)');
COMMENT ON TABLE ops.backup_scope IS 'backup.sh(ToDo 8.1)가 읽는 모듈별 백업 범위. nas = 원내 NAS 암호화 사본(유일한 백업 대상)';
COMMENT ON SCHEMA patient IS '예약: 환자관리(5단계). 별도 보안 점검 전 사용 금지. 백업 대상 아님(결정 N), 클라우드는 쓰지 않음';

-- ── 마지막 성공 백업과 24시간 경고: NAS 한 줄 ─────────────────────
CREATE OR REPLACE FUNCTION ops.backup_status(p_now timestamptz DEFAULT now())
RETURNS TABLE (target text, last_success timestamptz, last_run timestamptz, last_ok boolean, stale boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
  SELECT 'nas'::text,
         (SELECT max(coalesce(b.finished_at, b.started_at)) FROM ops.backup_run b WHERE b.target = 'nas' AND b.ok),
         (SELECT max(b.started_at) FROM ops.backup_run b WHERE b.target = 'nas'),
         (SELECT b.ok FROM ops.backup_run b WHERE b.target = 'nas' ORDER BY b.started_at DESC, b.id DESC LIMIT 1),
         coalesce((SELECT max(coalesce(b.finished_at, b.started_at)) FROM ops.backup_run b WHERE b.target = 'nas' AND b.ok) < p_now - interval '24 hours', true)
$$;

CREATE OR REPLACE FUNCTION ops.backup_warning(p_now timestamptz DEFAULT now())
RETURNS TABLE (ok boolean, message text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
DECLARE
  problems text[] := '{}';
  r record;
BEGIN
  SELECT * INTO r FROM ops.backup_status(p_now);
  IF r.last_ok IS FALSE THEN
    problems := problems || 'NAS 백업 실패'::text;
  ELSIF r.stale THEN
    problems := problems || 'NAS 백업이 24시간 넘게 성공하지 않음'::text;
  END IF;
  IF ops.nas_connected(p_now) IS FALSE THEN
    problems := problems || 'NAS 연결 끊김'::text;
  END IF;
  IF cardinality(problems) = 0 THEN
    RETURN QUERY SELECT true, '백업 정상'::text;
  ELSE
    RETURN QUERY SELECT false, array_to_string(problems, ', ') || '. 원장님께 알려 주세요.';
  END IF;
END $$;
