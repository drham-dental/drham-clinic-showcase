-- 0005 운영(ops) 표 + 권한과 행 수준 보안(RLS) — ToDo 3.1, 3.7
-- 원칙: 화면에서 숨기는 것만으로 막지 않는다. 앱에 버그가 있어도 DB가 막는다(P7·P8).
-- 앱 서버(app_login)는 요청마다 SET LOCAL ROLE r_owner | r_desk | r_staff 로 한 역할만 쓴다.

-- ── 운영 표 (호스트 감시·백업 스크립트가 기록) ────────────────────
CREATE TABLE ops.health_snapshot (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  metrics jsonb NOT NULL                       -- CPU·디스크·SMART·UPS·SSD 연결·인증서 만료 등(ToDo 6.1)
);
CREATE TABLE ops.backup_run (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz,
  kind        text NOT NULL CHECK (kind IN ('daily', 'monthly', 'yearly', 'manual', 'pre_update')),
  target      text NOT NULL CHECK (target IN ('ssd', 'cloud')),
  ok          boolean NOT NULL,
  byte_size   bigint,
  checksum    text,
  message     text
);
CREATE TABLE ops.restore_test (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at               timestamptz NOT NULL DEFAULT now(),
  source           text NOT NULL CHECK (source IN ('ssd', 'cloud', 'rehearsal')),
  ok               boolean NOT NULL,
  duration_seconds integer,
  details          jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE ops.error_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  level      text NOT NULL CHECK (level IN ('error', 'warn')),
  code       text NOT NULL,
  message    text NOT NULL,              -- 개인정보(PIN·생년월일·주소) 금지
  staff_hash text,                       -- 직원 식별자는 해시로만(부록 B7-35)
  context    jsonb NOT NULL DEFAULT '{}'
);
-- 원장 화면의 '지금 백업'·'지금 복원 시험' 요청. 허용 목록 밖 명령은 DB가 아예 받지 않는다(O5)
CREATE TABLE ops.command_queue (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  command      text NOT NULL CHECK (command IN ('backup_now', 'restore_test_now')),
  requested_by uuid REFERENCES core.account (id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  picked_at    timestamptz,
  finished_at  timestamptz,
  ok           boolean,
  message      text
);
CREATE TRIGGER health_snapshot_insert_only BEFORE UPDATE OR DELETE ON ops.health_snapshot FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();
CREATE TRIGGER backup_run_insert_only BEFORE UPDATE OR DELETE ON ops.backup_run FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();
CREATE TRIGGER restore_test_insert_only BEFORE UPDATE OR DELETE ON ops.restore_test FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();
CREATE TRIGGER error_log_insert_only BEFORE UPDATE OR DELETE ON ops.error_log FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();

-- ── 스키마 사용 권한 ───────────────────────────────────────────
GRANT USAGE ON SCHEMA core, leave, attendance TO app_login, r_owner, r_desk, r_staff;
GRANT USAGE ON SCHEMA ops TO app_login, r_owner, ops_writer;
GRANT USAGE ON SCHEMA core, attendance TO ops_writer;

-- ── app_login: 로그인 전 단계에 필요한 최소 권한 ────────────────────
GRANT SELECT ON core.account, core.device, core.setting, core.staff_names, core.recovery_code TO app_login;
GRANT UPDATE (failed_attempts, locked_at) ON core.account TO app_login;   -- 로그인 실패 횟수·잠금
GRANT UPDATE (used_at) ON core.recovery_code TO app_login;
GRANT SELECT, INSERT ON core.session TO app_login;
GRANT UPDATE (last_seen_at, revoked_at) ON core.session TO app_login;
GRANT SELECT ON core.device_enrollment TO app_login;
GRANT UPDATE (used_at, device_id) ON core.device_enrollment TO app_login;
GRANT INSERT ON core.device TO app_login;                                   -- 설치 코드로 첫 기기 등록(ToDo 4.4)
GRANT INSERT ON attendance.rest_waiver, attendance.punch_photo TO app_login;   -- 출퇴근 키오스크
GRANT INSERT ON ops.error_log TO app_login;
GRANT EXECUTE ON FUNCTION attendance.record_punch(text, text, uuid, uuid), attendance.cancel_punch(bigint, uuid),
  ops.log_access(text, text, jsonb) TO app_login;

-- ── 원장(r_owner): 전부 보고 고칠 수 있음. 단, 추가 전용 기록은 추가·조회만, 삭제는 어디에도 없음 ──
GRANT SELECT, INSERT, UPDATE ON
  core.staff, core.staff_private, core.work_term, core.account, core.recovery_code, core.device, core.device_enrollment,
  core.session, core.setting, core.calendar_day, core.privacy_consent,
  leave.art62_agreement, leave.attendance_exception, leave.request, leave.use_promotion,
  attendance.card, attendance.correction
TO r_owner;
GRANT SELECT, INSERT ON leave.ledger, leave.accrual_run TO r_owner;
GRANT UPDATE (finished_at, inserted_count, ok, message) ON leave.accrual_run TO r_owner;
GRANT SELECT ON core.staff_names, leave.balance, leave.calendar,
  attendance.punch, attendance.punch_cancel, attendance.punch_photo, attendance.rest_waiver, attendance.daily_record,
  ops.audit_log, ops.access_log, ops.health_snapshot, ops.backup_run, ops.restore_test, ops.error_log, ops.command_queue
TO r_owner;
GRANT INSERT ON ops.command_queue, ops.error_log TO r_owner;
GRANT EXECUTE ON FUNCTION ops.log_access(text, text, jsonb), ops.verify_access_log_chain(),
  core.is_part_time(uuid, date), core.has_consent(uuid, text, date) TO r_owner;

-- ── 데스크(r_desk): 명부 기본 정보·연락처, 연차 대리 신청, 출퇴근 보정 요청. 민감 정보는 표 자체 권한 없음(P7) ──
GRANT SELECT ON core.staff, core.work_term, core.setting, core.calendar_day, core.staff_names TO r_desk;
GRANT SELECT, INSERT ON leave.request TO r_desk;
GRANT UPDATE (status) ON leave.request TO r_desk;
GRANT SELECT ON leave.ledger, leave.balance, leave.calendar TO r_desk;
GRANT SELECT ON attendance.punch, attendance.punch_cancel, attendance.rest_waiver, attendance.daily_record TO r_desk;
GRANT SELECT, INSERT ON attendance.correction TO r_desk;
GRANT EXECUTE ON FUNCTION ops.log_access(text, text, jsonb) TO r_desk;

-- ── 직원(r_staff): 본인 것만(P8). 동료는 이름·연차 날짜만 ────────────
GRANT SELECT ON core.staff, core.staff_private, core.work_term, core.setting, core.calendar_day, core.staff_names TO r_staff;
GRANT SELECT, INSERT ON leave.request TO r_staff;
GRANT UPDATE (status) ON leave.request TO r_staff;
GRANT SELECT ON leave.ledger, leave.balance, leave.calendar TO r_staff;
GRANT SELECT ON attendance.punch, attendance.punch_cancel, attendance.rest_waiver, attendance.daily_record TO r_staff;
GRANT EXECUTE ON FUNCTION ops.log_access(text, text, jsonb) TO r_staff;

-- ── 호스트 스크립트(ops_writer): ops에 쓰기만, 사진 파기 실행 ──────────
GRANT INSERT ON ops.health_snapshot, ops.backup_run, ops.restore_test, ops.error_log TO ops_writer;
GRANT SELECT ON ops.command_queue TO ops_writer;
GRANT UPDATE (picked_at, finished_at, ok, message) ON ops.command_queue TO ops_writer;
GRANT EXECUTE ON FUNCTION attendance.purge_expired_photos(timestamptz) TO ops_writer;

-- ── 행 수준 보안(RLS) ──────────────────────────────────────────
ALTER TABLE core.staff ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON core.staff TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_read ON core.staff FOR SELECT TO r_desk USING (true);
CREATE POLICY staff_self ON core.staff FOR SELECT TO r_staff USING (id = core.current_staff_id());

-- 민감 정보: 원장 전체, 직원 본인만. 데스크는 권한 자체가 없다.
ALTER TABLE core.staff_private ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON core.staff_private TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY staff_self ON core.staff_private FOR SELECT TO r_staff USING (staff_id = core.current_staff_id());

ALTER TABLE core.work_term ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON core.work_term TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_read ON core.work_term FOR SELECT TO r_desk USING (true);
CREATE POLICY staff_self ON core.work_term FOR SELECT TO r_staff USING (staff_id = core.current_staff_id());

ALTER TABLE leave.request ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON leave.request TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_read ON leave.request FOR SELECT TO r_desk USING (true);
-- 데스크: 본인 신청 또는 다른 직원 대리 신청(오늘 포함 허용, C11). 항상 '대기'로만, 신청자는 본인 계정
CREATE POLICY desk_insert ON leave.request FOR INSERT TO r_desk WITH CHECK (
  status = 'pending' AND requested_by = core.current_account_id()
  AND ((channel = 'self' AND staff_id = core.current_staff_id()) OR channel = 'desk_proxy'));
CREATE POLICY desk_cancel_own ON leave.request FOR UPDATE TO r_desk
  USING (staff_id = core.current_staff_id()) WITH CHECK (status = 'cancelled_by_staff');
CREATE POLICY staff_self_read ON leave.request FOR SELECT TO r_staff USING (staff_id = core.current_staff_id());
CREATE POLICY staff_self_insert ON leave.request FOR INSERT TO r_staff WITH CHECK (
  status = 'pending' AND channel = 'self' AND staff_id = core.current_staff_id() AND requested_by = core.current_account_id());
-- 직원은 본인 신청을 '직원 취소'로만 바꿀 수 있다(대기 → 취소만 허용은 상태 트리거가 막음, S5)
CREATE POLICY staff_self_cancel ON leave.request FOR UPDATE TO r_staff
  USING (staff_id = core.current_staff_id()) WITH CHECK (status = 'cancelled_by_staff');

ALTER TABLE leave.ledger ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON leave.ledger TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_read ON leave.ledger FOR SELECT TO r_desk USING (true);
CREATE POLICY staff_self ON leave.ledger FOR SELECT TO r_staff USING (staff_id = core.current_staff_id());

ALTER TABLE attendance.punch ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON attendance.punch TO r_owner USING (true);
CREATE POLICY desk_read ON attendance.punch FOR SELECT TO r_desk USING (true);
CREATE POLICY staff_self ON attendance.punch FOR SELECT TO r_staff USING (staff_id = core.current_staff_id());

ALTER TABLE attendance.rest_waiver ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON attendance.rest_waiver TO r_owner USING (true);
CREATE POLICY desk_read ON attendance.rest_waiver FOR SELECT TO r_desk USING (true);
CREATE POLICY staff_self ON attendance.rest_waiver FOR SELECT TO r_staff USING (staff_id = core.current_staff_id());
CREATE POLICY kiosk_insert ON attendance.rest_waiver FOR INSERT TO app_login WITH CHECK (true);

ALTER TABLE attendance.correction ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON attendance.correction TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_read ON attendance.correction FOR SELECT TO r_desk USING (true);
-- 데스크 보정은 항상 '확인 대기'로 올라간다(S14: 원장 확인)
CREATE POLICY desk_insert ON attendance.correction FOR INSERT TO r_desk
  WITH CHECK (status = 'pending' AND requested_by = core.current_account_id());
CREATE POLICY staff_self ON attendance.correction FOR SELECT TO r_staff USING (staff_id = core.current_staff_id());
GRANT SELECT ON attendance.correction TO r_staff;

-- 출퇴근 사진: 원장 화면에서만 보인다(데스크·직원은 권한 없음)
ALTER TABLE attendance.punch_photo ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_read ON attendance.punch_photo FOR SELECT TO r_owner USING (true);
CREATE POLICY kiosk_insert ON attendance.punch_photo FOR INSERT TO app_login WITH CHECK (true);
