-- 0054 보관·파기 (원장 결정 Q29, 2026-11-27).
--
-- ① 접속 기록(ops.access_log)은 2년(730일)이 지나면 삭제한다.
--    기간 = core.setting.access_log_retention_days(기본 730, 730 미만이면 730으로 본다). 가장 앞부분만 지운다(중간 줄은 지우지 않음).
--    사슬 검사(ops.verify_access_log_chain)는 남은 첫 줄의 prev_hash 를 믿고 그 뒤부터 잇는다(0001:141) — 지운 뒤에도 통과.
-- ② 변경 기록(ops.audit_log) 안의 주소·생년월일(core.staff_private 의 address·birth_date)은 퇴사 3년 뒤 '가림'으로 바꾼다.
--    다른 칸은 그대로. 접속 기록 detail 은 고치지 않는다(사슬이 끊김).
-- ③ 퇴사자 자료는 퇴사 3년 뒤 원장에게 알리고(ops.staff_retention_case), 원장이 승인하면 지운다(ops.erase_retired_staff).
--    일일 작업은 알림만 만든다. 승인 없이 지워지는 일은 없다.
-- ④ 백업 파일은 건드리지 않는다(ops/lib/nas.sh 보관 기간이 지나면 사본도 없어진 것으로 본다 — 문서만).
--
-- 기준일: 마지막 근무일(core.staff.last_work_date)의 3주년 당일(서울 날짜)부터.
-- 일일 작업(apps/api scheduler 00:10 + 기동 시 한 번)은 ops.run_retention(지금) 하나만 부른다. 여러 번 불러도 결과가 같다.
--
-- 추가 전용 표(prevent_change)의 예외: 이 마이그레이션의 정의자 함수만 '파기 문'(ops.retention_gate)을 연다.
-- 문은 트랜잭션 번호(xid)·허용 동작·허용 표로 묶이고, 앱 역할은 그 표를 쓸 수도 문을 여는 함수를 부를 수도 없다.
-- r_owner 에게 DELETE·UPDATE 권한은 주지 않는다.
-- 앞으로만 진행. 기존 마이그레이션은 고치지 않는다.

-- ── 0) 파기 문 ─────────────────────────────────────────────────
CREATE TABLE ops.retention_gate (
  xid    xid8 PRIMARY KEY,
  op     text NOT NULL CHECK (op IN ('DELETE', 'UPDATE')),
  tables regclass[] NOT NULL
);
REVOKE ALL ON ops.retention_gate FROM PUBLIC;
COMMENT ON TABLE ops.retention_gate IS 'Q29 보관·파기 함수가 자기 트랜잭션 안에서만 여는 예외 문. 함수가 끝나면 닫는다(실패하면 되돌려져 없어짐).';

CREATE FUNCTION ops.retention_gate_allows(p_rel oid, p_op text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
  SELECT EXISTS (SELECT 1 FROM ops.retention_gate g WHERE g.xid = pg_current_xact_id() AND g.op = p_op AND p_rel::regclass = ANY (g.tables))
$$;
-- 트리거(호출자 권한)에서 부르므로 모든 역할이 부를 수 있어야 한다. 읽기만 한다.
GRANT EXECUTE ON FUNCTION ops.retention_gate_allows(oid, text) TO PUBLIC;

CREATE FUNCTION ops.retention_gate_open(p_op text, p_tables regclass[]) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
  INSERT INTO ops.retention_gate (xid, op, tables) VALUES (pg_current_xact_id(), p_op, p_tables)
  ON CONFLICT (xid) DO UPDATE SET op = EXCLUDED.op, tables = EXCLUDED.tables
$$;
CREATE FUNCTION ops.retention_gate_close() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
  DELETE FROM ops.retention_gate WHERE xid = pg_current_xact_id()
$$;
REVOKE ALL ON FUNCTION ops.retention_gate_open(text, regclass[]), ops.retention_gate_close() FROM PUBLIC;

-- 공통 추가 전용 트리거: 파기 문이 열린 표·동작만 통과. 그 밖에는 예전과 같은 문구로 거부. TRUNCATE 는 언제나 거부.
CREATE OR REPLACE FUNCTION ops.prevent_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_LEVEL = 'ROW' AND TG_OP IN ('UPDATE', 'DELETE') AND ops.retention_gate_allows(TG_RELID, TG_OP) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '%.%은(는) 추가만 할 수 있는 기록입니다(수정·삭제 불가). 잘못된 기록은 정정 기록을 새로 추가하세요.',
    TG_TABLE_SCHEMA, TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;

-- 자동 출석 기록도 같은 예외(승인 삭제 때만)
CREATE OR REPLACE FUNCTION attendance.lan_presence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF ops.retention_gate_allows(TG_RELID, 'DELETE') THEN RETURN OLD; END IF;
    RAISE EXCEPTION '출석 기록은 지울 수 없습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (OLD.staff_id, OLD.work_date, OLD.seen_at) IS DISTINCT FROM (NEW.staff_id, NEW.work_date, NEW.seen_at) THEN
    RAISE EXCEPTION '출석 시각 원본은 고칠 수 없습니다. 수정은 수정 칸에 남깁니다.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ── 접속 기록 사건 이름 ─────────────────────────────────────────
ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled',
  'leave_exempt_changed', 'work_term_deleted', 'pin_changed', 'daily_attendance_changed',
  'leave_overlap_exempt_changed', 'attendance_day_marked', 'hourly_hours_sum_changed',
  'leave_owner_entry', 'leave_owner_entry_changed', 'can_request_leave_for_others_changed',
  'compensatory_half_day_eligible_changed', 'compensatory_half_day_entered', 'compensatory_half_day_changed',
  'compensatory_half_day_cancelled', 'compensatory_half_day_auto_cancelled', 'compensatory_half_day_converted',
  'temporary_holiday_added', 'temporary_holiday_removed', 'holiday_calendar_synced',
  'lan_consent_recorded', 'lan_consent_withdrawn', 'lan_device_registered', 'lan_device_removed', 'lan_presence_corrected',
  'sessions_revoked', 'leave_proxy_requested', 'leave_proxy_cancelled', 'leave_owner_cancelled',
  'leave_cancel_requested', 'leave_cancel_request_dismissed',
  -- Q29
  'access_log_purged', 'audit_private_masked', 'retention_notified', 'retention_banner_dismissed', 'retention_staff_erased'));

-- ── ① 접속 기록 기간 삭제 ──────────────────────────────────────
CREATE FUNCTION ops.access_log_retention_days() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT greatest(coalesce(core.setting_int('access_log_retention_days'), 730), 730)
$$;
REVOKE ALL ON FUNCTION ops.access_log_retention_days() FROM PUBLIC;

CREATE FUNCTION ops.purge_access_log(p_as_of timestamptz) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ops, core AS $$
DECLARE
  days integer := ops.access_log_retention_days();
  cutoff timestamptz := p_as_of - make_interval(days => days);
  first_keep bigint;
  n bigint;
BEGIN
  IF p_as_of IS NULL THEN RAISE EXCEPTION '기준 시각이 없습니다.' USING ERRCODE = 'null_value_not_allowed'; END IF;
  PERFORM pg_advisory_xact_lock(7302027);              -- 사슬에 새 줄이 붙는 것과 겹치지 않게(0001 access_log_chain 과 같은 잠금)
  -- 남길 첫 줄 = 기간 안의 가장 앞 줄. 그보다 앞(id 가 작은) 줄만 지운다 → 언제나 사슬의 앞부분만 사라진다.
  SELECT min(id) INTO first_keep FROM ops.access_log WHERE at >= cutoff;
  PERFORM ops.retention_gate_open('DELETE', ARRAY['ops.access_log'::regclass]);
  IF first_keep IS NULL THEN
    DELETE FROM ops.access_log;
  ELSE
    DELETE FROM ops.access_log WHERE id < first_keep;
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM ops.retention_gate_close();
  IF n > 0 THEN
    PERFORM ops.log_access('access_log_purged', 'ops.access_log',
      jsonb_build_object('deleted', n, 'before', cutoff, 'retention_days', days));
  END IF;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION ops.purge_access_log(timestamptz) FROM PUBLIC;

-- ── ③ 퇴사 3년 알림 표 ─────────────────────────────────────────
CREATE TABLE ops.staff_retention_case (
  staff_id            uuid PRIMARY KEY REFERENCES core.staff (id),
  last_work_date      date NOT NULL,
  due_on              date NOT NULL,                       -- 마지막 근무일 + 3년(이날부터 대상)
  notified_at         timestamptz NOT NULL DEFAULT now(),
  audit_masked_at     timestamptz,                         -- ② 변경 기록 주소·생년월일 가림(처음 가린 때)
  banner_dismissed_at timestamptz,                         -- 원장 홈 배너만 닫음. 목록·삭제 대기는 그대로
  status              text NOT NULL DEFAULT 'notified' CHECK (status IN ('notified', 'erased')),
  approved_at         timestamptz,
  approved_by         uuid REFERENCES core.account (id),
  erased_at           timestamptz,
  erased_counts       jsonb,                               -- 표별 지운 줄 수(직원 id 외 개인정보 없음)
  CHECK ((status = 'erased') = (approved_at IS NOT NULL AND approved_by IS NOT NULL AND erased_at IS NOT NULL)),
  CHECK (due_on > last_work_date)
);
COMMENT ON TABLE ops.staff_retention_case IS
  'Q29 ③ 퇴사 3년이 지난 직원 알림과 원장 승인 삭제 기록. 같은 직원은 한 줄. 지운 기록(erased)은 고치거나 지울 수 없다.';
CREATE FUNCTION ops.retention_case_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'erased' THEN
    RAISE EXCEPTION '자료 삭제 기록은 고치거나 지울 수 없습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER retention_case_guard BEFORE UPDATE OR DELETE ON ops.staff_retention_case
  FOR EACH ROW EXECUTE FUNCTION ops.retention_case_guard();
SELECT ops.enable_audit('ops.staff_retention_case', 'staff_id');
REVOKE ALL ON ops.staff_retention_case FROM PUBLIC;
GRANT SELECT ON ops.staff_retention_case TO r_owner;

-- 3주년 당일(서울)부터 대상인 퇴사자
CREATE FUNCTION ops.retention_due_staff(p_on date)
RETURNS TABLE (staff_id uuid, last_work_date date, due_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT s.id, s.last_work_date, (s.last_work_date + interval '3 years')::date
  FROM core.staff s
  WHERE s.status = 'retired' AND s.last_work_date IS NOT NULL
    AND (s.last_work_date + interval '3 years')::date <= p_on
$$;
REVOKE ALL ON FUNCTION ops.retention_due_staff(date) FROM PUBLIC;

-- 알림 만들기: 새 대상은 한 줄 추가, 더는 대상이 아닌 알림(다시 입사·마지막 근무일 수정)은 거둔다. 자료는 지우지 않는다.
CREATE FUNCTION ops.refresh_retention_cases(p_as_of timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ops, core AS $$
DECLARE
  d date := (p_as_of AT TIME ZONE 'Asia/Seoul')::date;
  added uuid[];
BEGIN
  DELETE FROM ops.staff_retention_case c
   WHERE c.status = 'notified'
     AND NOT EXISTS (SELECT 1 FROM ops.retention_due_staff(d) x WHERE x.staff_id = c.staff_id);
  UPDATE ops.staff_retention_case c SET last_work_date = x.last_work_date, due_on = x.due_on
    FROM ops.retention_due_staff(d) x
   WHERE c.staff_id = x.staff_id AND c.status = 'notified'
     AND (c.last_work_date, c.due_on) IS DISTINCT FROM (x.last_work_date, x.due_on);
  WITH ins AS (
    INSERT INTO ops.staff_retention_case (staff_id, last_work_date, due_on, notified_at)
    SELECT x.staff_id, x.last_work_date, x.due_on, p_as_of FROM ops.retention_due_staff(d) x
    ON CONFLICT (staff_id) DO NOTHING
    RETURNING staff_id
  )
  SELECT array_agg(staff_id ORDER BY staff_id) INTO added FROM ins;
  IF added IS NOT NULL THEN
    PERFORM ops.log_access('retention_notified', 'ops.staff_retention_case',
      jsonb_build_object('staff_ids', to_jsonb(added), 'as_of', d));
  END IF;
  RETURN coalesce(cardinality(added), 0);
END $$;
REVOKE ALL ON FUNCTION ops.refresh_retention_cases(timestamptz) FROM PUBLIC;

-- ── ② 변경 기록의 주소·생년월일 가림 ───────────────────────────
-- 값이 있는 칸만 "가림"으로. 이미 가린 칸·빈 칸(null)은 그대로 → 여러 번 돌려도 같은 결과.
CREATE FUNCTION ops.private_unmasked(j jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(
    (j ? 'address' AND jsonb_typeof(j -> 'address') <> 'null' AND j ->> 'address' IS DISTINCT FROM '가림')
    OR (j ? 'birth_date' AND jsonb_typeof(j -> 'birth_date') <> 'null' AND j ->> 'birth_date' IS DISTINCT FROM '가림'),
    false)
$$;
CREATE FUNCTION ops.mask_private(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN j IS NULL THEN NULL ELSE
    j || CASE WHEN j ? 'address' AND jsonb_typeof(j -> 'address') <> 'null' THEN '{"address": "가림"}'::jsonb ELSE '{}'::jsonb END
      || CASE WHEN j ? 'birth_date' AND jsonb_typeof(j -> 'birth_date') <> 'null' THEN '{"birth_date": "가림"}'::jsonb ELSE '{}'::jsonb END
  END
$$;

CREATE FUNCTION ops.mask_staff_private_audit(p_staff uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
DECLARE
  n bigint;
BEGIN
  PERFORM ops.retention_gate_open('UPDATE', ARRAY['ops.audit_log'::regclass]);
  UPDATE ops.audit_log
     SET before = ops.mask_private(before), after = ops.mask_private(after)
   WHERE table_name = 'core.staff_private' AND row_id = p_staff::text
     AND (ops.private_unmasked(before) OR ops.private_unmasked(after));
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM ops.retention_gate_close();
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION ops.mask_staff_private_audit(uuid) FROM PUBLIC;

CREATE FUNCTION ops.mask_retired_audit(p_as_of timestamptz) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ops, core AS $$
DECLARE
  d date := (p_as_of AT TIME ZONE 'Asia/Seoul')::date;
  r record;
  n bigint;
  total bigint := 0;
BEGIN
  FOR r IN SELECT x.staff_id FROM ops.retention_due_staff(d) x ORDER BY x.staff_id LOOP
    n := ops.mask_staff_private_audit(r.staff_id);
    IF n > 0 THEN
      PERFORM ops.log_access('audit_private_masked', 'core.staff:' || r.staff_id, jsonb_build_object('rows', n, 'as_of', d));
      UPDATE ops.staff_retention_case SET audit_masked_at = coalesce(audit_masked_at, p_as_of)
       WHERE staff_id = r.staff_id AND status = 'notified';
      total := total + n;
    END IF;
  END LOOP;
  RETURN total;
END $$;
REVOKE ALL ON FUNCTION ops.mask_retired_audit(timestamptz) FROM PUBLIC;

-- ── 일일 작업 하나로 ①②③(알림까지) ─────────────────────────────
CREATE FUNCTION ops.run_retention(p_as_of timestamptz)
RETURNS TABLE (cases_notified integer, audit_rows_masked bigint, access_log_deleted bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
DECLARE
  c integer;
  m bigint;
  p bigint;
BEGIN
  c := ops.refresh_retention_cases(p_as_of);
  m := ops.mask_retired_audit(p_as_of);
  p := ops.purge_access_log(p_as_of);
  RETURN QUERY SELECT c, m, p;
END $$;
REVOKE ALL ON FUNCTION ops.run_retention(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.run_retention(timestamptz) TO r_owner;

-- 원장 홈 배너만 닫기(목록·삭제 대기는 남음)
CREATE FUNCTION ops.dismiss_retention_banner() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ops, core AS $$
DECLARE
  n integer;
BEGIN
  IF core.current_account_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION '원장만 할 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE ops.staff_retention_case SET banner_dismissed_at = now() WHERE status = 'notified' AND banner_dismissed_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN PERFORM ops.log_access('retention_banner_dismissed', 'ops.staff_retention_case', jsonb_build_object('count', n)); END IF;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION ops.dismiss_retention_banner() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.dismiss_retention_banner() TO r_owner;

-- ── ③ 원장 승인 삭제 ───────────────────────────────────────────
-- 지움: 민감 정보·근로조건·연차(신청·통장·예외·보상반차·촉진·제62조)·출퇴근(원본·취소·보정·리뷰·휴게 미사용·출근 표시·사진 참조)·
--       자동 출석(동의·기기 MAC·출석·원본 확인)·QR 카드·개인 동의·메신저 표시 이름·세션·복구 코드.
-- 비움: core.staff 이름(→'삭제된 직원')·전화, 계정 로그인 정보(행은 남김: 다른 직원 기록의 '처리한 사람' 칸이 가리킴).
-- 남김: 이 삭제 기록, ops.audit_log 행(주소·생년월일은 가림), ops.access_log(① 기간 정책만), 메신저 메시지·할 일(Q27), 백업 파일.
CREATE FUNCTION ops.erase_retired_staff(p_staff uuid, p_as_of timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ops, core, leave, attendance, photo AS $$
DECLARE
  approver uuid := core.current_account_id();
  d date := (p_as_of AT TIME ZONE 'Asia/Seoul')::date;
  c ops.staff_retention_case;
  counts jsonb := '{}'::jsonb;
  accts uuid[];
  n bigint;
BEGIN
  IF core.current_account_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION '원장만 직원 자료를 지울 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO c FROM ops.staff_retention_case WHERE staff_id = p_staff FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '삭제 대기 목록에 없는 직원입니다.' USING ERRCODE = 'no_data_found';
  END IF;
  IF c.status = 'erased' THEN
    RAISE EXCEPTION '이미 자료를 지운 직원입니다.' USING ERRCODE = 'unique_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ops.retention_due_staff(d) x WHERE x.staff_id = p_staff) THEN
    RAISE EXCEPTION '퇴사 3년이 지나지 않았거나 퇴사 상태가 아닙니다.' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM core.staff WHERE id = p_staff FOR UPDATE;
  -- 원장 계정은 비우지 않는다(원장 로그인이 막히지 않게)
  SELECT coalesce(array_agg(id), '{}') INTO accts FROM core.account WHERE staff_id = p_staff AND role <> 'owner';

  PERFORM ops.retention_gate_open('DELETE', ARRAY[
    'leave.ledger', 'attendance.punch', 'attendance.punch_cancel', 'photo.punch_photo', 'attendance.rest_waiver',
    'attendance.correction', 'attendance.punch_review', 'attendance.lan_presence']::regclass[]);

  -- 출퇴근
  DELETE FROM attendance.punch_review WHERE punch_id IN (SELECT id FROM attendance.punch WHERE staff_id = p_staff);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.punch_review', n);
  DELETE FROM attendance.punch_cancel WHERE punch_id IN (SELECT id FROM attendance.punch WHERE staff_id = p_staff);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.punch_cancel', n);
  DELETE FROM photo.punch_photo WHERE punch_id IN (SELECT id FROM attendance.punch WHERE staff_id = p_staff);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('photo.punch_photo', n);
  DELETE FROM attendance.punch WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.punch', n);
  DELETE FROM attendance.card WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.card', n);
  DELETE FROM attendance.rest_waiver WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.rest_waiver', n);
  DELETE FROM attendance.correction WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.correction', n);
  DELETE FROM attendance.day_mark WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.day_mark', n);
  -- 자동 출석
  DELETE FROM attendance.lan_presence WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.lan_presence', n);
  DELETE FROM attendance.lan_observation WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.lan_observation', n);
  DELETE FROM attendance.lan_device WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.lan_device', n);
  DELETE FROM attendance.lan_consent WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('attendance.lan_consent', n);
  -- 연차
  DELETE FROM leave.compensatory_notice_ack WHERE notice_id IN (SELECT id FROM leave.compensatory_notice WHERE staff_id = p_staff)
     OR account_id = ANY (accts);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('leave.compensatory_notice_ack', n);
  DELETE FROM leave.compensatory_notice WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('leave.compensatory_notice', n);
  DELETE FROM leave.ledger WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('leave.ledger', n);
  DELETE FROM leave.compensatory_half_day WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('leave.compensatory_half_day', n);
  DELETE FROM leave.request WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('leave.request', n);
  DELETE FROM leave.attendance_exception WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('leave.attendance_exception', n);
  DELETE FROM leave.use_promotion WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('leave.use_promotion', n);
  DELETE FROM leave.art62_paid_off WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('leave.art62_paid_off', n);
  -- 근로조건·동의·표시 이름·민감 정보
  DELETE FROM core.work_term WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('core.work_term', n);
  DELETE FROM core.privacy_consent WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('core.privacy_consent', n);
  DELETE FROM core.person_label WHERE staff_id = p_staff OR account_id = ANY (accts);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('core.person_label', n);
  DELETE FROM core.staff_private WHERE staff_id = p_staff;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('core.staff_private', n);
  PERFORM ops.retention_gate_close();

  -- 계정: 로그인 정보를 되돌릴 수 없게 비우고 막는다(행은 남김). 세션·복구 코드·알림 확인은 지운다.
  UPDATE core.account
     SET login_id = CASE WHEN role = 'staff' THEN NULL ELSE 'erased-' || id::text END,
         password_hash = CASE WHEN role = 'staff' THEN NULL ELSE '!erased' END,
         pin_hash = CASE WHEN role = 'staff' THEN '!erased' ELSE NULL END,
         totp_secret = NULL, totp_last_step = NULL,
         disabled_at = coalesce(disabled_at, now())
   WHERE id = ANY (accts);
  DELETE FROM core.session WHERE account_id = ANY (accts);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('core.session', n);
  DELETE FROM core.recovery_code WHERE account_id = ANY (accts);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('core.recovery_code', n);
  DELETE FROM core.owner_notice_ack WHERE account_id = ANY (accts);
  counts := counts || jsonb_build_object('core.account_cleared', cardinality(accts));

  -- 식별 정보(행은 남김: 외래키가 깨지지 않게)
  UPDATE core.staff SET name = '삭제된 직원', phone = NULL, updated_at = now() WHERE id = p_staff;

  -- 방금 지우며 생긴 변경 기록(민감 정보 DELETE 줄)까지 주소·생년월일 가림
  n := ops.mask_staff_private_audit(p_staff);
  counts := counts || jsonb_build_object('ops.audit_log_masked', n);

  UPDATE ops.staff_retention_case
     SET status = 'erased', approved_at = clock_timestamp(), approved_by = approver, erased_at = clock_timestamp(),
         audit_masked_at = coalesce(audit_masked_at, clock_timestamp()), erased_counts = counts
   WHERE staff_id = p_staff;
  PERFORM ops.log_access('retention_staff_erased', 'core.staff:' || p_staff, jsonb_build_object('as_of', d));
  RETURN counts;
END $$;
REVOKE ALL ON FUNCTION ops.erase_retired_staff(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.erase_retired_staff(uuid, timestamptz) TO r_owner;
