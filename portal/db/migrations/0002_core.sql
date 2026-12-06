-- 0002 공통(core): 직원, 민감 정보, 근로조건 이력, 계정, 세션, 기기, 설정, 달력, 동의서 — ToDo 3.3
-- 주민등록번호는 어떤 표에도 저장하지 않는다(Concept §7.2, §8.2).

-- ── 직원 (모든 역할이 볼 수 있는 기본 정보 + 연락처) ────────────
CREATE TABLE core.staff (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  name           text NOT NULL CHECK (btrim(name) <> ''),
  job_title      text NOT NULL CHECK (btrim(job_title) <> ''),   -- 직종
  hire_date      date NOT NULL,
  phone          text,                                           -- 연락처(데스크도 열람, 결정 ⑥)
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  last_work_date date,                                           -- 마지막 근무일(퇴사 시 필수)
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (last_work_date IS NULL OR last_work_date >= hire_date),
  CHECK (status = 'active' OR last_work_date IS NOT NULL)
);
COMMENT ON TABLE core.staff IS '직원 기본 정보. 주민등록번호 저장 금지';

-- ── 민감 정보 (원장과 본인만, ToDo 3.7·P7) ────────────────────
-- 근로자명부 필수 기재사항 중 성별·생년월일·주소·이력과 퇴직 사유(령 제20조)
CREATE TABLE core.staff_private (
  staff_id          uuid PRIMARY KEY REFERENCES core.staff (id),
  gender            text CHECK (gender IN ('female', 'male', 'other')),
  birth_date        date,
  address           text,
  career            text,             -- 이력
  retirement_reason text
);

-- ── 근로조건 이력 (같은 직원의 기간 겹침 금지) ─────────────────
-- 요일별 배열은 [월, 화, 수, 목, 금, 토, 일] 순서(ISO 요일 1~7), 단위는 분.
CREATE TABLE core.work_term (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id            uuid NOT NULL REFERENCES core.staff (id),
  period              daterange NOT NULL,                        -- [시작일, 종료일 다음 날)
  employment_type     text NOT NULL CHECK (employment_type IN ('regular', 'part_time', 'fixed_term')),
  daily_minutes       smallint[] NOT NULL,                       -- 요일별 소정근로시간
  daily_break_minutes smallint[],                                -- 요일별 근무표상 휴게(없으면 법정 최소 공제)
  weekly_minutes      integer GENERATED ALWAYS AS (
                        daily_minutes[1] + daily_minutes[2] + daily_minutes[3] + daily_minutes[4]
                        + daily_minutes[5] + daily_minutes[6] + daily_minutes[7]) STORED,
  contract_end        date,                                      -- 기간제 계약 종료일
  contract_issued     boolean NOT NULL DEFAULT false,            -- 근로계약서 작성·교부 확인(법 제17조)
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT isempty(period) AND lower_inc(period) AND NOT lower_inf(period)),
  CHECK (array_length(daily_minutes, 1) = 7 AND array_position(daily_minutes, NULL) IS NULL
         AND 0 <= ALL (daily_minutes) AND 1440 >= ALL (daily_minutes) AND 0 < ANY (daily_minutes)),
  CHECK (daily_break_minutes IS NULL OR (array_length(daily_break_minutes, 1) = 7
         AND array_position(daily_break_minutes, NULL) IS NULL AND 0 <= ALL (daily_break_minutes))),
  CHECK (employment_type <> 'fixed_term' OR contract_end IS NOT NULL),
  CONSTRAINT work_term_no_overlap EXCLUDE USING gist (staff_id WITH =, period WITH &&)
);
CREATE INDEX work_term_staff ON core.work_term (staff_id);

-- ── 계정 ──────────────────────────────────────────────────
-- 원장: 아이디+비밀번호+OTP / 데스크: 아이디+비밀번호 / 직원: 이름 선택+PIN 6자리 (ToDo 0.2 C1·C2)
CREATE TABLE core.account (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id             uuid REFERENCES core.staff (id),           -- 원장은 직원이 아닐 수 있음
  role                 text NOT NULL CHECK (role IN ('owner', 'desk', 'staff')),
  login_id             text UNIQUE,
  password_hash        text,                                     -- argon2id
  pin_hash             text,                                     -- argon2id
  totp_secret          bytea,                                    -- 서버 비밀값으로 암호화한 OTP 비밀
  must_change_password boolean NOT NULL DEFAULT false,           -- 첫 설치 admin/12345 흐름(C3)
  failed_attempts      smallint NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_at            timestamptz,                              -- 5회 실패 시 잠금, 원장만 해제
  disabled_at          timestamptz,                              -- 퇴사 등으로 비활성
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (role = 'staff' OR (login_id IS NOT NULL AND password_hash IS NOT NULL)),
  CHECK (role <> 'staff' OR (staff_id IS NOT NULL AND pin_hash IS NOT NULL)),
  CHECK (role = 'owner' OR staff_id IS NOT NULL)
);
CREATE UNIQUE INDEX account_one_per_staff_role ON core.account (staff_id, role) WHERE disabled_at IS NULL;
CREATE UNIQUE INDEX account_single_owner ON core.account ((true)) WHERE role = 'owner' AND disabled_at IS NULL;

-- 원장 비상 복구 코드 10개(해시만 저장)
CREATE TABLE core.recovery_code (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  account_id uuid NOT NULL REFERENCES core.account (id),
  code_hash  text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at    timestamptz
);

-- ── 기기 (등록된 병원 기기만 접속, P1) ────────────────────────
CREATE TABLE core.device (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  name          text NOT NULL CHECK (btrim(name) <> ''),
  purpose       text NOT NULL CHECK (purpose IN ('kiosk', 'desk', 'owner')),   -- kiosk = 출퇴근 전용 태블릿
  token_hash    bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  registered_at timestamptz NOT NULL DEFAULT now(),
  registered_by uuid REFERENCES core.account (id),
  revoked_at    timestamptz
);

-- 일회용 기기 등록 코드(설치 코드 포함). 한 번 쓰면 끝(O4)
CREATE TABLE core.device_enrollment (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  code_hash  bytea NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),
  purpose    text NOT NULL CHECK (purpose IN ('kiosk', 'desk', 'owner')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  device_id  uuid REFERENCES core.device (id),
  CHECK ((used_at IS NULL) = (device_id IS NULL))
);

-- ── 세션 (서버 저장) ─────────────────────────────────────────
CREATE TABLE core.session (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash   bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  account_id   uuid NOT NULL REFERENCES core.account (id),
  device_id    uuid NOT NULL REFERENCES core.device (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
CREATE INDEX session_account ON core.session (account_id);

-- ── 설정 ──────────────────────────────────────────────────
CREATE TABLE core.setting (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]*$'),
  value       jsonb NOT NULL,
  description text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES core.account (id)
);

INSERT INTO core.setting (key, value, description) VALUES
  ('clinic_name', '""', '병원명'),
  ('normal_weekly_minutes', '2400', '통상 근로자 주 소정근로시간(분), 결정 ③'),
  ('normal_daily_minutes', '480', '통상 근로자 1일 소정근로시간(분), 결정 ③'),
  ('week_starts_on', '1', '주 시작 요일(1=월 … 7=일)'),
  ('half_day_annual_cap_days', 'null', '반차 연간 상한(일). null = 상한 없음(결정 E 권고)'),
  ('half_day_legal_minimum_days', '5', '반차 상한의 법정 최소(연 5일분, 2027.6.10. 대비, S10)'),
  ('parttime_leave_enabled', 'false', '알바 연차 계산·표시(1차 버전 끔, ToDo 결정 2026-10-19)'),
  ('parttime_monthly_rounding', '"per_grant"', '알바 월 개근분 1시간 미만 올림: per_grant | cumulative'),
  ('punch_duplicate_window_seconds', '60', '같은 카드 중복 스캔을 무시하는 시간(초)'),
  ('punch_cancel_seconds', '5', '출퇴근 기록 직후 취소할 수 있는 시간(초)'),
  ('attendance_photo_enabled', 'false', '출퇴근 사진 확인(동의서 등록 전에는 끔)'),
  ('attendance_photo_retention_days', '30', '출퇴근 사진 보관 일수(지나면 자동 파기)'),
  ('auto_logout_seconds', '{"kiosk": 60, "desk": 300, "owner": 600}', '기기 종류별 무조작 자동 로그아웃(결정 J)'),
  ('auto_return_seconds', '3', '완료 화면에서 첫 화면으로 돌아가는 시간(초)'),
  ('access_log_retention_days', '730', '접속 기록 보관 일수(2년)'),
  ('data_kind', '"empty"', 'empty | fake(미리보기 가짜 데이터) | production');

-- 반차 상한은 법정 최소(연 5일분) 미만으로 저장할 수 없다(S10)
CREATE FUNCTION core.check_setting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  minimum numeric;
BEGIN
  IF NEW.key = 'half_day_annual_cap_days' AND jsonb_typeof(NEW.value) <> 'null' THEN
    SELECT (value #>> '{}')::numeric INTO minimum FROM core.setting WHERE key = 'half_day_legal_minimum_days';
    IF jsonb_typeof(NEW.value) <> 'number' OR (NEW.value #>> '{}')::numeric < minimum THEN
      RAISE EXCEPTION '반차 연간 상한은 법정 최소(연 %일분)보다 적게 정할 수 없습니다.', minimum USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.key = 'parttime_monthly_rounding' AND NEW.value NOT IN ('"per_grant"', '"cumulative"') THEN
    RAISE EXCEPTION 'parttime_monthly_rounding은 per_grant 또는 cumulative만 됩니다.' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER setting_check BEFORE INSERT OR UPDATE ON core.setting FOR EACH ROW EXECUTE FUNCTION core.check_setting();

CREATE FUNCTION core.setting_int(p_key text) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core AS $$ SELECT (value #>> '{}')::integer FROM core.setting WHERE key = p_key $$;
CREATE FUNCTION core.setting_bool(p_key text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core AS $$ SELECT (value #>> '{}')::boolean FROM core.setting WHERE key = p_key $$;
REVOKE ALL ON FUNCTION core.setting_int(text), core.setting_bool(text) FROM PUBLIC;

-- 알바 판단: 그날 근로조건의 '계약상' 주 소정근로시간이 통상 근로자(기본 40시간) 미만 (Q16 결정 2026-10-19)
CREATE FUNCTION core.is_part_time(p_staff uuid, p_on date) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
  SELECT w.weekly_minutes < core.setting_int('normal_weekly_minutes')
  FROM core.work_term w WHERE w.staff_id = p_staff AND w.period @> p_on
$$;
REVOKE ALL ON FUNCTION core.is_part_time(uuid, date) FROM PUBLIC;

-- ── 달력: 공휴일, 약정 휴무일, 제62조 연차 대체 휴무일 ──────────
-- public_holiday·clinic_closed = 소정근로일 아님 / art62_substitution = 원래 근로일(연차 사용으로 처리, Q13)
CREATE TABLE core.calendar_day (
  day          date PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('public_holiday', 'clinic_closed', 'art62_substitution')),
  name         text NOT NULL,
  agreement_id uuid                                              -- 제62조 합의서(0003에서 외래키 연결)
);

-- ── 개인정보 수집·이용 동의서 (출퇴근 사진, ToDo 결정 2026-10-19) ──
-- 동의서가 등록되지 않은 직원은 출퇴근 사진을 저장할 수 없다(0004 트리거).
CREATE TABLE core.privacy_consent (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id          uuid NOT NULL REFERENCES core.staff (id),
  purpose           text NOT NULL CHECK (purpose IN ('attendance_photo')),
  consented_on      date NOT NULL,
  document_location text NOT NULL CHECK (btrim(document_location) <> ''),   -- 종이 원본 보관 장소
  withdrawn_on      date,                                                  -- 동의 철회일
  recorded_by       uuid REFERENCES core.account (id),
  recorded_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (withdrawn_on IS NULL OR withdrawn_on >= consented_on)
);
CREATE UNIQUE INDEX privacy_consent_active ON core.privacy_consent (staff_id, purpose) WHERE withdrawn_on IS NULL;

CREATE FUNCTION core.has_consent(p_staff uuid, p_purpose text, p_on date) RETURNS boolean LANGUAGE sql STABLE
SECURITY DEFINER SET search_path = pg_catalog, core AS $$
  SELECT EXISTS (SELECT 1 FROM core.privacy_consent c WHERE c.staff_id = p_staff AND c.purpose = p_purpose
                 AND c.consented_on <= p_on AND (c.withdrawn_on IS NULL OR c.withdrawn_on > p_on))
$$;
REVOKE ALL ON FUNCTION core.has_consent(uuid, text, date) FROM PUBLIC;

-- 동료 이름 목록(직원 본인 화면의 연차 달력·출퇴근 타일용, 결정 D): 이름만 공개
CREATE VIEW core.staff_names AS SELECT id, name, status FROM core.staff;

-- ── 감사 트리거 연결 ──────────────────────────────────────────
SELECT ops.enable_audit('core.staff');
SELECT ops.enable_audit('core.staff_private', 'staff_id');
SELECT ops.enable_audit('core.work_term');
SELECT ops.enable_audit('core.account');
SELECT ops.enable_audit('core.device');
SELECT ops.enable_audit('core.setting', 'key');
SELECT ops.enable_audit('core.calendar_day', 'day');
SELECT ops.enable_audit('core.privacy_consent');
