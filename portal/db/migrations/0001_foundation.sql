-- 0001 기초: 모듈별 스키마, 요청 문맥, 감사 기록, 접속 기록(해시 사슬) — ToDo 3.1, 3.6
-- 이 파일은 migrator 역할로 실행된다(표의 주인 = migrator).

CREATE EXTENSION IF NOT EXISTS btree_gist;   -- 기간 겹침 금지 제약(EXCLUDE)에 필요

-- ── 스키마 ───────────────────────────────────────────────
CREATE SCHEMA core;        -- 계정·직원·기기·설정·달력 (모든 모듈이 함께 씀)
CREATE SCHEMA leave;       -- 연차
CREATE SCHEMA attendance;  -- 출퇴근
CREATE SCHEMA ops;         -- 감사·접속 기록, 백업·상태·에러
-- 향후 모듈: 이름만 예약. 아무 권한도 주지 않는다.
CREATE SCHEMA inventory;
CREATE SCHEMA revenue;
CREATE SCHEMA patient;
COMMENT ON SCHEMA inventory IS '예약: 재고관리(3단계)';
COMMENT ON SCHEMA revenue IS '예약: 매출·지출(4단계)';
COMMENT ON SCHEMA patient IS '예약: 환자관리(5단계). 별도 보안 점검 전 사용 금지. 클라우드 백업 기본 끔(Concept 결정 N)';
REVOKE ALL ON SCHEMA core, leave, attendance, ops, inventory, revenue, patient FROM PUBLIC;

-- ── 요청 문맥 ─────────────────────────────────────────────
-- 앱 서버는 요청마다 트랜잭션 안에서 다음을 설정한다:
--   SET LOCAL ROLE r_owner | r_desk | r_staff;
--   SELECT set_config('app.account_id', '<계정 id>', true), set_config('app.staff_id', '<직원 id>', true),
--          set_config('app.device_id', '<기기 id>', true);
CREATE FUNCTION core.current_account_id() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.account_id', true), '')::uuid $$;
CREATE FUNCTION core.current_staff_id() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.staff_id', true), '')::uuid $$;
CREATE FUNCTION core.current_device_id() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.device_id', true), '')::uuid $$;

-- ── 추가 전용(수정·삭제 금지) 표에 거는 공통 트리거 ─────────
CREATE FUNCTION ops.prevent_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '%.%은(는) 추가만 할 수 있는 기록입니다(수정·삭제 불가). 잘못된 기록은 정정 기록을 새로 추가하세요.',
    TG_TABLE_SCHEMA, TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;

-- ── 감사 기록: 변경 전/후 (Concept §7.10, 부록 B5-25) ─────────
CREATE TABLE ops.audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  db_user     text NOT NULL,             -- 접속 계정(app_login 등)
  db_role     text NOT NULL,             -- 그때의 권한(r_owner 등)
  account_id  uuid,                      -- 앱 사용자
  device_id   uuid,                      -- 기기
  table_name  text NOT NULL,
  operation   text NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  row_id      text,
  before      jsonb,
  after       jsonb
);
CREATE INDEX audit_log_table_at ON ops.audit_log (table_name, at);
CREATE TRIGGER audit_log_insert_only BEFORE UPDATE OR DELETE ON ops.audit_log
  FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON ops.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION ops.prevent_change();

-- 비밀값(해시·OTP 비밀)은 감사 기록에 복사하지 않는다.
CREATE FUNCTION ops.redact(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT j - ARRAY['password_hash', 'pin_hash', 'totp_secret', 'token_hash', 'code_hash']
$$;

-- 공통 트리거 함수 1개 (ToDo 3.6)
CREATE FUNCTION ops.audit_trigger() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ops, core AS $$
DECLARE
  old_j jsonb := CASE WHEN TG_OP <> 'INSERT' THEN ops.redact(to_jsonb(OLD)) END;
  new_j jsonb := CASE WHEN TG_OP <> 'DELETE' THEN ops.redact(to_jsonb(NEW)) END;
BEGIN
  INSERT INTO ops.audit_log (db_user, db_role, account_id, device_id, table_name, operation, row_id, before, after)
  VALUES (session_user, current_setting('role'), core.current_account_id(), core.current_device_id(),
          TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME, TG_OP,
          coalesce(new_j, old_j) ->> coalesce(TG_ARGV[0], 'id'), old_j, new_j);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION ops.audit_trigger() FROM PUBLIC;

-- 표에 감사 트리거를 붙이는 도우미. 두 번째 인자 = 행을 가리키는 열 이름(기본 id)
CREATE FUNCTION ops.enable_audit(tbl regclass, key_column text DEFAULT 'id') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION ops.audit_trigger(%L)',
                 tbl, key_column);
END $$;
REVOKE ALL ON FUNCTION ops.enable_audit(regclass, text) FROM PUBLIC;

-- ── 접속 기록: 추가 전용 + 해시 사슬 (ToDo 3.6, O2) ─────────
-- 각 행의 hash = sha256(직전 행 hash || 이 행 내용). 한 행이라도 몰래 고치면 사슬이 끊긴다.
-- id는 잠금을 잡은 뒤 트리거에서 매기므로 id 순서 = 사슬 순서.
CREATE SEQUENCE ops.access_log_id_seq;
CREATE TABLE ops.access_log (
  id         bigint PRIMARY KEY,
  at         timestamptz NOT NULL,
  account_id uuid,
  device_id  uuid,
  event      text NOT NULL CHECK (event IN (
               'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
               'view_sensitive', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
               'setting_changed', 'monthly_review_checked')),
  target     text,
  detail     jsonb NOT NULL DEFAULT '{}',
  prev_hash  bytea NOT NULL,
  hash       bytea NOT NULL
);
ALTER SEQUENCE ops.access_log_id_seq OWNED BY ops.access_log.id;
CREATE INDEX access_log_at ON ops.access_log (at);

CREATE FUNCTION ops.access_log_payload(r ops.access_log) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$
  SELECT convert_to(concat_ws('|', r.id, extract(epoch FROM r.at), r.account_id, r.device_id, r.event, r.target, r.detail::text), 'UTF8')
$$;

CREATE FUNCTION ops.access_log_chain() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ops AS $$
DECLARE
  prev bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(7302027);              -- 사슬에 한 줄씩만 붙도록
  SELECT l.hash INTO prev FROM ops.access_log l ORDER BY l.id DESC LIMIT 1;
  NEW.id := nextval('ops.access_log_id_seq');
  NEW.at := clock_timestamp();
  NEW.prev_hash := coalesce(prev, '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea);
  NEW.hash := sha256(NEW.prev_hash || ops.access_log_payload(NEW));
  RETURN NEW;
END $$;
CREATE TRIGGER access_log_chain BEFORE INSERT ON ops.access_log FOR EACH ROW EXECUTE FUNCTION ops.access_log_chain();
CREATE TRIGGER access_log_insert_only BEFORE UPDATE OR DELETE ON ops.access_log
  FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();
CREATE TRIGGER access_log_no_truncate BEFORE TRUNCATE ON ops.access_log
  FOR EACH STATEMENT EXECUTE FUNCTION ops.prevent_change();

-- 앱이 접속 기록을 남길 때 쓰는 함수 (계정·기기는 요청 문맥에서 가져옴)
CREATE FUNCTION ops.log_access(p_event text, p_target text DEFAULT NULL, p_detail jsonb DEFAULT '{}')
RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, ops, core AS $$
  INSERT INTO ops.access_log (id, at, account_id, device_id, event, target, detail, prev_hash, hash)
  VALUES (0, now(), core.current_account_id(), core.current_device_id(), p_event, p_target, coalesce(p_detail, '{}'), ''::bytea, ''::bytea)
  RETURNING id
$$;
REVOKE ALL ON FUNCTION ops.log_access(text, text, jsonb) FROM PUBLIC;

-- 사슬 검사: 끊긴 곳이 없으면 ok=true. selfcheck.sh(ToDo 7.10)가 호출한다.
-- 보관 기간이 지나 앞부분을 지운 경우를 위해 첫 행의 prev_hash는 그대로 믿고 그 뒤부터 잇는다.
CREATE FUNCTION ops.verify_access_log_chain()
RETURNS TABLE (ok boolean, checked bigint, broken_id bigint, reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, ops AS $$
DECLARE
  r ops.access_log;
  prev bytea := NULL;
  n bigint := 0;
BEGIN
  FOR r IN SELECT * FROM ops.access_log ORDER BY id LOOP
    n := n + 1;
    IF prev IS NOT NULL AND r.prev_hash <> prev THEN
      RETURN QUERY SELECT false, n, r.id, '직전 기록과 연결이 끊김(앞 기록이 바뀌었거나 지워짐)'; RETURN;
    END IF;
    IF r.hash <> sha256(r.prev_hash || ops.access_log_payload(r)) THEN
      RETURN QUERY SELECT false, n, r.id, '기록 내용이 바뀜(해시 불일치)'; RETURN;
    END IF;
    prev := r.hash;
  END LOOP;
  RETURN QUERY SELECT true, n, NULL::bigint, NULL::text;
END $$;
REVOKE ALL ON FUNCTION ops.verify_access_log_chain() FROM PUBLIC;
