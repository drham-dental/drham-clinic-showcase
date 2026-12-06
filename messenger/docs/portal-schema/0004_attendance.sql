-- 0004 출퇴근(attendance): 카드(QR·RFID), 출퇴근 원본, 취소, 사진 참조, 휴게 미사용 요청, 수정 이력 — ToDo 3.5
-- ToDo 결정(2026-10-19): QR 카드 출퇴근, 출퇴근 사진 확인. 모든 시각은 서버 시각(C6).

-- ── 출퇴근 카드 ───────────────────────────────────────────────
-- QR에는 개인정보 없이 무작위 토큰만 담는다. DB에는 토큰의 SHA-256만 저장하므로
-- DB가 유출돼도 카드를 위조할 수 없다. 대신 카드 인쇄는 발급 순간에만 가능하고, 다시 인쇄하려면 재발급한다.
-- 재발급하면 기존 카드는 무효(revoked). RFID 카드(USB 키보드형 리더)도 같은 방식으로 받는다(확장용).
CREATE TABLE attendance.card (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id      uuid NOT NULL REFERENCES core.staff (id),
  medium        text NOT NULL DEFAULT 'qr' CHECK (medium IN ('qr', 'rfid')),
  token_hash    bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  issued_at     timestamptz NOT NULL DEFAULT now(),
  issued_by     uuid REFERENCES core.account (id),
  revoked_at    timestamptz,
  revoke_reason text,
  CHECK (revoked_at IS NULL OR btrim(coalesce(revoke_reason, '')) <> '')
);
CREATE UNIQUE INDEX card_one_active ON attendance.card (staff_id, medium) WHERE revoked_at IS NULL;

-- ── 출퇴근 원본 (추가 전용) ─────────────────────────────────────
-- 원본은 절대 고치지 않는다. 수정은 attendance.correction에 이력으로 남긴다(S14).
CREATE TABLE attendance.punch (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id   uuid NOT NULL REFERENCES core.staff (id),
  work_date  date NOT NULL,                              -- 서울 날짜
  punched_at timestamptz NOT NULL,                       -- 서버 시각
  direction  text NOT NULL CHECK (direction IN ('in', 'out')),
  method     text NOT NULL CHECK (method IN ('qr', 'pin', 'rfid')),   -- PIN은 카드 분실 시 예비 수단
  card_id    uuid REFERENCES attendance.card (id),
  device_id  uuid REFERENCES core.device (id),
  CHECK ((method = 'pin') = (card_id IS NULL)),
  CHECK (work_date = (punched_at AT TIME ZONE 'Asia/Seoul')::date)
);
CREATE INDEX punch_staff_day ON attendance.punch (staff_id, work_date, punched_at);
CREATE TRIGGER punch_insert_only BEFORE UPDATE OR DELETE ON attendance.punch
  FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();
CREATE TRIGGER punch_no_truncate BEFORE TRUNCATE ON attendance.punch
  FOR EACH STATEMENT EXECUTE FUNCTION ops.prevent_change();

-- 찍은 직후 5초 안의 취소(잘못 찍음). 원본은 남기고 취소 표시만 추가
CREATE TABLE attendance.punch_cancel (
  punch_id     bigint PRIMARY KEY REFERENCES attendance.punch (id),
  cancelled_at timestamptz NOT NULL DEFAULT now(),
  device_id    uuid REFERENCES core.device (id)
);
CREATE TRIGGER punch_cancel_insert_only BEFORE UPDATE OR DELETE ON attendance.punch_cancel
  FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();

-- ── 출퇴근 사진 (대리 출퇴근 방지) ────────────────────────────────
-- 사진 파일은 서버 내부 저장소에만 두고, DB에는 파일 위치(내부 상대 경로)와 지문(SHA-256)만 둔다.
-- 외부 전송 금지. 기본 30일 뒤 자동 파기(설정). 동의서가 등록된 직원만, 기능이 켜져 있을 때만 저장된다.
CREATE TABLE attendance.punch_photo (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  punch_id    bigint NOT NULL UNIQUE REFERENCES attendance.punch (id),
  storage_ref text NOT NULL CHECK (storage_ref ~ '^[a-z0-9][a-z0-9/_.-]*$' AND storage_ref !~ '\.\.'),   -- URL·절대 경로 금지
  sha256      bytea NOT NULL CHECK (octet_length(sha256) = 32),
  byte_size   integer NOT NULL CHECK (byte_size > 0),
  captured_at timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  purged_at   timestamptz
);
CREATE INDEX punch_photo_expiry ON attendance.punch_photo (expires_at) WHERE purged_at IS NULL;

CREATE FUNCTION attendance.check_photo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, attendance, core AS $$
DECLARE
  p attendance.punch;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- 파기 표시(purged_at)만 바꿀 수 있다
    IF (OLD.punch_id, OLD.storage_ref, OLD.sha256, OLD.byte_size, OLD.captured_at, OLD.expires_at)
       IS DISTINCT FROM (NEW.punch_id, NEW.storage_ref, NEW.sha256, NEW.byte_size, NEW.captured_at, NEW.expires_at)
       OR OLD.purged_at IS NOT NULL THEN
      RAISE EXCEPTION '출퇴근 사진 기록은 파기 표시 외에는 바꿀 수 없습니다.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO p FROM attendance.punch WHERE id = NEW.punch_id;
  IF NOT coalesce(core.setting_bool('attendance_photo_enabled'), false) THEN
    RAISE EXCEPTION '출퇴근 사진 기능이 꺼져 있습니다(동의서 등록 후 원장이 켜야 함).' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT core.has_consent(p.staff_id, 'attendance_photo', p.work_date) THEN
    RAISE EXCEPTION '이 직원은 출퇴근 사진 수집·이용 동의서가 등록되지 않았습니다.' USING ERRCODE = 'check_violation';
  END IF;
  NEW.expires_at := NEW.captured_at + make_interval(days => core.setting_int('attendance_photo_retention_days'));
  RETURN NEW;
END $$;
CREATE TRIGGER punch_photo_check BEFORE INSERT OR UPDATE ON attendance.punch_photo
  FOR EACH ROW EXECUTE FUNCTION attendance.check_photo();
CREATE TRIGGER punch_photo_no_delete BEFORE DELETE ON attendance.punch_photo
  FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();

-- 보관 기간이 지난 사진: 파기 표시를 하고 지울 파일 위치를 돌려준다(호스트 작업이 파일을 삭제)
CREATE FUNCTION attendance.purge_expired_photos(p_now timestamptz DEFAULT now())
RETURNS TABLE (photo_id uuid, storage_ref text) LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, attendance AS $$
  UPDATE attendance.punch_photo ph SET purged_at = p_now
  WHERE ph.purged_at IS NULL AND ph.expires_at <= p_now
  RETURNING ph.id, ph.storage_ref
$$;
REVOKE ALL ON FUNCTION attendance.purge_expired_photos(timestamptz) FROM PUBLIC;

-- ── 휴게 미사용 요청 (제54조 제1항 단서, 2026.12.10. 시행) ─────────
-- 본인이 출근할 때 PIN으로 직접 확인한 요청만 저장한다. 날마다 따로 기록('항상 요청' 없음).
CREATE TABLE attendance.rest_waiver (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id     uuid NOT NULL REFERENCES core.staff (id),
  work_date    date NOT NULL CHECK (work_date >= DATE '2026-12-10'),
  requested_at timestamptz NOT NULL DEFAULT now(),
  confirmed_by text NOT NULL CHECK (confirmed_by = 'self_pin'),
  device_id    uuid REFERENCES core.device (id),
  UNIQUE (staff_id, work_date)
);
CREATE TRIGGER rest_waiver_insert_only BEFORE UPDATE OR DELETE ON attendance.rest_waiver
  FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();

-- ── 수정 이력 (출퇴근 시각·휴게 기록) ──────────────────────────────
-- 데스크는 '확인 대기'로만 올리고 원장이 확인한다. 원장이 직접 고치면 바로 확인 상태. 사유 필수.
-- 휴게시간 실제 기록(break_minutes)도 여기에 남긴다(공제 순서 1순위, docs/legal-check.md 추가 확인 Q2).
CREATE TABLE attendance.correction (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id          uuid NOT NULL REFERENCES core.staff (id),
  work_date         date NOT NULL,
  field             text NOT NULL CHECK (field IN ('clock_in', 'clock_out', 'break_minutes')),
  new_time          timestamptz,
  new_break_minutes smallint CHECK (new_break_minutes >= 0),
  reason            text NOT NULL CHECK (btrim(reason) <> ''),
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'withdrawn')),
  requested_by      uuid NOT NULL REFERENCES core.account (id),
  requested_at      timestamptz NOT NULL DEFAULT now(),
  confirmed_by      uuid REFERENCES core.account (id),
  confirmed_at      timestamptz,
  CHECK ((field = 'break_minutes') = (new_break_minutes IS NOT NULL)),
  CHECK ((field <> 'break_minutes') = (new_time IS NOT NULL)),
  CHECK (new_time IS NULL OR work_date = (new_time AT TIME ZONE 'Asia/Seoul')::date),
  CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL))
);
CREATE INDEX correction_staff_day ON attendance.correction (staff_id, work_date);

-- 확인된 수정은 다시 바꿀 수 없다(새 수정을 추가). 대기 → 확인/철회만 가능
CREATE FUNCTION attendance.check_correction_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.staff_id, OLD.work_date, OLD.field, OLD.new_time, OLD.new_break_minutes, OLD.reason, OLD.requested_by)
     IS DISTINCT FROM (NEW.staff_id, NEW.work_date, NEW.field, NEW.new_time, NEW.new_break_minutes, NEW.reason, NEW.requested_by)
     OR OLD.status <> 'pending' THEN
    RAISE EXCEPTION '수정 기록은 확인 대기 상태에서 확인 또는 철회만 할 수 있습니다. 다시 고치려면 새 수정을 추가하세요.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER correction_transition BEFORE UPDATE ON attendance.correction
  FOR EACH ROW EXECUTE FUNCTION attendance.check_correction_transition();
CREATE TRIGGER correction_no_delete BEFORE DELETE ON attendance.correction
  FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();

-- ── 하루 기록 보기: 원본 + 확인된 수정 ─────────────────────────────
-- 원본 값(original_*)은 수정 뒤에도 그대로 보인다(ToDo 3.5 확인 방법). 보는 사람의 권한(RLS)을 따른다.
CREATE VIEW attendance.daily_record WITH (security_invoker = true) AS
WITH p AS (
  SELECT pu.staff_id, pu.work_date,
         min(pu.punched_at) FILTER (WHERE pu.direction = 'in')  AS original_in,
         max(pu.punched_at) FILTER (WHERE pu.direction = 'out') AS original_out,
         array_agg(DISTINCT pu.method) AS methods
  FROM attendance.punch pu
  WHERE NOT EXISTS (SELECT 1 FROM attendance.punch_cancel c WHERE c.punch_id = pu.id)
  GROUP BY pu.staff_id, pu.work_date
), c AS (
  SELECT DISTINCT ON (staff_id, work_date, field) staff_id, work_date, field, new_time, new_break_minutes
  FROM attendance.correction WHERE status = 'confirmed'
  ORDER BY staff_id, work_date, field, confirmed_at DESC
), days AS (
  SELECT staff_id, work_date FROM p UNION SELECT staff_id, work_date FROM c
)
SELECT d.staff_id, d.work_date,
       p.original_in, p.original_out,
       coalesce(ci.new_time, p.original_in)  AS clock_in,
       coalesce(co.new_time, p.original_out) AS clock_out,
       cb.new_break_minutes                  AS recorded_break_minutes,   -- null = 기록 없음(근무표 → 법정 최소)
       (ci.new_time IS NOT NULL OR co.new_time IS NOT NULL OR cb.new_break_minutes IS NOT NULL) AS corrected,
       EXISTS (SELECT 1 FROM attendance.rest_waiver w WHERE w.staff_id = d.staff_id AND w.work_date = d.work_date) AS rest_waiver,
       p.methods
FROM days d
LEFT JOIN p  ON p.staff_id = d.staff_id AND p.work_date = d.work_date
LEFT JOIN c ci ON ci.staff_id = d.staff_id AND ci.work_date = d.work_date AND ci.field = 'clock_in'
LEFT JOIN c co ON co.staff_id = d.staff_id AND co.work_date = d.work_date AND co.field = 'clock_out'
LEFT JOIN c cb ON cb.staff_id = d.staff_id AND cb.work_date = d.work_date AND cb.field = 'break_minutes';

-- ── 출퇴근 찍기 (키오스크가 부르는 유일한 쓰기 함수) ────────────────
-- 그날 첫 스캔 = 출근, 다음 스캔 = 퇴근. 같은 직원의 60초 안 재스캔은 무시. 시각은 서버 시각.
-- method: 'qr'·'rfid'는 p_credential = 카드 토큰, 'pin'은 앱이 PIN을 확인한 뒤 p_staff_id를 넘긴다.
-- 결과: recorded / duplicate_ignored / already_complete(출퇴근 모두 끝남, Q17) / unknown_card / inactive_staff
CREATE FUNCTION attendance.record_punch(p_method text, p_credential text, p_staff_id uuid, p_device_id uuid)
RETURNS TABLE (result text, punch_id bigint, staff_id uuid, staff_name text, direction text, punched_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, attendance, core AS $$
#variable_conflict use_column
DECLARE
  v_card attendance.card;
  v_staff core.staff;
  v_now timestamptz := clock_timestamp();
  v_today date := (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date;
  v_last attendance.punch;
  v_dir text;
  v_id bigint;
BEGIN
  IF p_method IN ('qr', 'rfid') THEN
    SELECT * INTO v_card FROM attendance.card c
    WHERE c.token_hash = sha256(convert_to(coalesce(p_credential, ''), 'UTF8')) AND c.medium = p_method AND c.revoked_at IS NULL;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'unknown_card'::text, NULL::bigint, NULL::uuid, NULL::text, NULL::text, NULL::timestamptz; RETURN;
    END IF;
    SELECT * INTO v_staff FROM core.staff s WHERE s.id = v_card.staff_id;
  ELSIF p_method = 'pin' THEN
    SELECT * INTO v_staff FROM core.staff s WHERE s.id = p_staff_id;
  ELSE
    RAISE EXCEPTION '알 수 없는 출퇴근 방식: %', p_method USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_staff.id IS NULL OR v_staff.status <> 'active' OR (v_staff.last_work_date IS NOT NULL AND v_staff.last_work_date < v_today) THEN
    RETURN QUERY SELECT 'inactive_staff'::text, NULL::bigint, v_staff.id, NULL::text, NULL::text, NULL::timestamptz; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_staff.id::text, 0));   -- 같은 직원 동시 스캔 방지
  SELECT * INTO v_last FROM attendance.punch pu
  WHERE pu.staff_id = v_staff.id AND pu.work_date = v_today
    AND NOT EXISTS (SELECT 1 FROM attendance.punch_cancel c WHERE c.punch_id = pu.id)
  ORDER BY pu.punched_at DESC LIMIT 1;

  IF v_last.id IS NOT NULL AND v_now - v_last.punched_at < make_interval(secs => core.setting_int('punch_duplicate_window_seconds')) THEN
    RETURN QUERY SELECT 'duplicate_ignored'::text, v_last.id, v_staff.id, v_staff.name, v_last.direction, v_last.punched_at; RETURN;
  END IF;
  IF v_last.id IS NULL THEN v_dir := 'in';
  ELSIF v_last.direction = 'in' THEN v_dir := 'out';
  ELSE
    RETURN QUERY SELECT 'already_complete'::text, v_last.id, v_staff.id, v_staff.name, v_last.direction, v_last.punched_at; RETURN;
  END IF;

  INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method, card_id, device_id)
  VALUES (v_staff.id, v_today, v_now, v_dir, p_method, v_card.id, p_device_id)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT 'recorded'::text, v_id, v_staff.id, v_staff.name, v_dir, v_now;
END $$;
REVOKE ALL ON FUNCTION attendance.record_punch(text, text, uuid, uuid) FROM PUBLIC;

-- 찍은 직후 취소(기본 5초 안, 같은 기기에서만)
CREATE FUNCTION attendance.cancel_punch(p_punch_id bigint, p_device_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, attendance, core AS $$
DECLARE
  v attendance.punch;
BEGIN
  SELECT * INTO v FROM attendance.punch WHERE id = p_punch_id;
  IF NOT FOUND OR v.device_id IS DISTINCT FROM p_device_id THEN RETURN 'not_found'; END IF;
  IF EXISTS (SELECT 1 FROM attendance.punch_cancel WHERE punch_id = p_punch_id) THEN RETURN 'already_cancelled'; END IF;
  IF clock_timestamp() - v.punched_at > make_interval(secs => core.setting_int('punch_cancel_seconds')) THEN RETURN 'too_late'; END IF;
  INSERT INTO attendance.punch_cancel (punch_id, device_id) VALUES (p_punch_id, p_device_id);
  RETURN 'cancelled';
END $$;
REVOKE ALL ON FUNCTION attendance.cancel_punch(bigint, uuid) FROM PUBLIC;

SELECT ops.enable_audit('attendance.card');
SELECT ops.enable_audit('attendance.punch');
SELECT ops.enable_audit('attendance.punch_cancel', 'punch_id');
SELECT ops.enable_audit('attendance.punch_photo');
SELECT ops.enable_audit('attendance.rest_waiver');
SELECT ops.enable_audit('attendance.correction');
