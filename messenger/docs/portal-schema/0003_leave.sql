-- 0003 연차(leave): 제62조 합의서, 출근율 예외, 신청, 연차 통장, 사용 촉진 기록, 매일 작업 기록 — ToDo 3.4

-- ── 제62조 서면 합의서 (Concept §7.8) ─────────────────────────
CREATE TABLE leave.art62_agreement (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  agreement_no       text NOT NULL UNIQUE CHECK (btrim(agreement_no) <> ''),
  agreed_on          date NOT NULL,
  worker_rep_name    text NOT NULL CHECK (btrim(worker_rep_name) <> ''),   -- 근로자대표
  valid_period       daterange NOT NULL CHECK (NOT isempty(valid_period)),
  target_description text NOT NULL,                                        -- 대상 날짜 또는 기준
  original_location  text NOT NULL CHECK (btrim(original_location) <> ''), -- 종이 원본 보관 장소
  registered_by      uuid REFERENCES core.account (id),
  registered_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE core.calendar_day
  ADD CONSTRAINT calendar_day_agreement_fk FOREIGN KEY (agreement_id) REFERENCES leave.art62_agreement (id);

-- ── 출근율 예외 (Concept §7.6) — 같은 직원의 기간 겹침 금지 ─────
CREATE TABLE leave.attendance_exception (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id   uuid NOT NULL REFERENCES core.staff (id),
  period     daterange NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('absence', 'unpaid_leave', 'industrial_accident', 'maternity_leave',
                                           'parental_leave', 'childcare_reduction', 'pregnancy_reduction', 'other')),
  treatment  text NOT NULL CHECK (treatment IN ('absent', 'deemed', 'excluded')),   -- 결근/출근 간주/소정근로일 제외
  note       text,                                                                  -- 병명·진단 등 건강 정보 금지(§8.2)
  created_by uuid REFERENCES core.account (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT isempty(period) AND lower_inc(period) AND NOT lower_inf(period) AND NOT upper_inf(period)),
  CONSTRAINT attendance_exception_no_overlap EXCLUDE USING gist (staff_id WITH =, period WITH &&)
);

-- ── 연차 신청 (Concept §7.5, 부록 B2-8·9) ──────────────────────
-- '거절' 상태는 없다. 원장은 승인 또는 시기변경 요청(사유 필수)만 한다(제60조 제5항→제6항).
CREATE TABLE leave.request (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id          uuid NOT NULL REFERENCES core.staff (id),
  leave_date        date NOT NULL,
  unit              text NOT NULL CHECK (unit IN ('full', 'half_am', 'half_pm')),
  minutes           integer NOT NULL CHECK (minutes > 0),                 -- 차감 분(그날 소정근로시간 기준)
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN (
                      'pending', 'approved', 'reschedule_requested', 'cancelled_by_staff', 'cancelled_by_owner')),
  channel           text NOT NULL CHECK (channel IN ('self', 'desk_proxy', 'art62_bulk')),   -- 본인 / 데스크 대리 / 휴무일 일괄
  requested_by      uuid NOT NULL REFERENCES core.account (id),
  requested_at      timestamptz NOT NULL DEFAULT now(),
  requested_device  uuid REFERENCES core.device (id),
  decided_by        uuid REFERENCES core.account (id),
  decided_at        timestamptz,
  reschedule_reason text,
  memo              text,
  agreement_id      uuid REFERENCES leave.art62_agreement (id),
  CONSTRAINT reschedule_needs_reason CHECK (status <> 'reschedule_requested' OR btrim(coalesce(reschedule_reason, '')) <> ''),
  CHECK (status NOT IN ('approved', 'reschedule_requested', 'cancelled_by_owner') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (channel <> 'art62_bulk' OR agreement_id IS NOT NULL)
);
COMMENT ON COLUMN leave.request.status IS '거절 상태 없음: 연차는 허가 대상이 아니라 근로자의 청구 대상';
CREATE UNIQUE INDEX request_one_active_per_day ON leave.request (staff_id, leave_date) WHERE status IN ('pending', 'approved');
CREATE INDEX request_pending ON leave.request (requested_at) WHERE status = 'pending';

-- 상태는 정해진 방향으로만 바뀐다. 승인된 건의 취소는 원장만(S5).
CREATE FUNCTION leave.check_request_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.staff_id, OLD.leave_date, OLD.unit, OLD.minutes, OLD.channel, OLD.requested_by, OLD.requested_at)
     IS DISTINCT FROM (NEW.staff_id, NEW.leave_date, NEW.unit, NEW.minutes, NEW.channel, NEW.requested_by, NEW.requested_at) THEN
    RAISE EXCEPTION '신청 내용(날짜·단위·신청자)은 바꿀 수 없습니다. 취소 후 새로 신청하세요.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = NEW.status THEN RETURN NEW; END IF;
  IF NOT (
       (OLD.status = 'pending' AND NEW.status IN ('approved', 'reschedule_requested', 'cancelled_by_staff', 'cancelled_by_owner'))
    OR (OLD.status = 'approved' AND NEW.status = 'cancelled_by_owner')
    OR (OLD.status = 'reschedule_requested' AND NEW.status IN ('cancelled_by_staff', 'cancelled_by_owner'))
  ) THEN
    RAISE EXCEPTION '신청 상태를 %에서 %(으)로 바꿀 수 없습니다.', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER request_transition BEFORE UPDATE ON leave.request FOR EACH ROW EXECUTE FUNCTION leave.check_request_transition();

-- ── 연차 통장 (추가 전용, Concept §4.1·§7.4, 부록 B2-6·7) ────────
-- 잔액의 기준은 이 표의 합계다. 잘못된 기록은 지우지 않고 정정(correction) 기록을 추가한다.
-- entry_key는 계산 엔진의 멱등 키(직원·종류·기준기간)라서 같은 기록이 두 번 들어가지 않는다(S15).
CREATE TABLE leave.ledger (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id       uuid NOT NULL REFERENCES core.staff (id),
  entry_key      text NOT NULL UNIQUE,
  kind           text NOT NULL CHECK (kind IN (
                   'opening', 'grant_monthly', 'grant_annual', 'grant_bonus', 'grant_low_attendance', 'grant_prorated',
                   'use', 'expire_payable', 'expire_promoted', 'settle_payable', 'correction')),
  effective_date date NOT NULL,
  minutes        integer NOT NULL,                     -- + 발생, − 사용·소멸·정산
  expires_on     date,                                 -- 발생 건: 사용 가능한 마지막 날
  period         daterange,                            -- 발생의 기준 기간
  allocations    jsonb,                                -- 사용·소멸이 어느 발생 건에서 빠졌는지
  legal_refs     text[] NOT NULL DEFAULT '{}',
  explanation    text NOT NULL,
  needs_review   boolean NOT NULL DEFAULT false,
  review_reasons text[] NOT NULL DEFAULT '{}',
  request_id     uuid REFERENCES leave.request (id),
  agreement_id   uuid REFERENCES leave.art62_agreement (id),
  reverses_id    bigint REFERENCES leave.ledger (id),  -- 정정 대상
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES core.account (id),
  CHECK ((kind = 'correction') = (reverses_id IS NOT NULL)),
  CHECK (kind NOT IN ('opening', 'grant_monthly', 'grant_annual', 'grant_bonus', 'grant_low_attendance', 'grant_prorated')
         OR (minutes > 0 AND expires_on IS NOT NULL)),
  CHECK (kind NOT IN ('use', 'expire_payable', 'expire_promoted', 'settle_payable') OR minutes < 0)
);
CREATE INDEX ledger_staff_date ON leave.ledger (staff_id, effective_date);
CREATE TRIGGER ledger_insert_only BEFORE UPDATE OR DELETE ON leave.ledger
  FOR EACH ROW EXECUTE FUNCTION ops.prevent_change();
CREATE TRIGGER ledger_no_truncate BEFORE TRUNCATE ON leave.ledger
  FOR EACH STATEMENT EXECUTE FUNCTION ops.prevent_change();

-- 정정 기록은 원래 기록의 반대 부호여야 한다
CREATE FUNCTION leave.check_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orig leave.ledger;
BEGIN
  IF NEW.kind <> 'correction' THEN RETURN NEW; END IF;
  SELECT * INTO orig FROM leave.ledger WHERE id = NEW.reverses_id;
  IF orig.staff_id <> NEW.staff_id OR NEW.minutes <> -orig.minutes THEN
    RAISE EXCEPTION '정정 기록은 같은 직원의 원래 기록(%분)과 반대 부호여야 합니다.', orig.minutes USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_correction BEFORE INSERT ON leave.ledger FOR EACH ROW EXECUTE FUNCTION leave.check_correction();

-- 직원별 잔액(통장 합계). 화면은 엔진 결과를 쓰고, 이 뷰는 월간 복원 시험의 대조용(ToDo 8.5)
CREATE VIEW leave.balance WITH (security_invoker = true) AS
  SELECT staff_id, sum(minutes)::integer AS balance_minutes, count(*) AS entries FROM leave.ledger GROUP BY staff_id;

-- ── 제61조 사용 촉진 기록 ────────────────────────────────────
CREATE TABLE leave.use_promotion (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id          uuid NOT NULL REFERENCES core.staff (id),
  grant_entry_key   text NOT NULL,                     -- 촉진 대상 발생 건(엔진 key)
  step              smallint NOT NULL CHECK (step IN (1, 2)),   -- 1 = 사용 촉구, 2 = 사용 시기 지정 통보
  notified_on       date NOT NULL,
  document_location text NOT NULL,
  created_by        uuid REFERENCES core.account (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (grant_entry_key, step)
);

-- ── 매일 발생 작업 실행 기록 (ToDo 4.11) ──────────────────────
CREATE TABLE leave.accrual_run (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_for        date NOT NULL,                        -- 이 날짜까지 따라잡음
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  inserted_count integer,
  ok             boolean,
  message        text
);

-- 동료 연차 달력(결정 D): 이름 + 날짜 + 종일/반차 + 확정/대기만. 사유·잔여는 없음
CREATE VIEW leave.calendar AS
  SELECT r.leave_date, s.name, r.unit, r.status
  FROM leave.request r JOIN core.staff s ON s.id = r.staff_id
  WHERE r.status IN ('pending', 'approved');

SELECT ops.enable_audit('leave.art62_agreement');
SELECT ops.enable_audit('leave.attendance_exception');
SELECT ops.enable_audit('leave.request');
SELECT ops.enable_audit('leave.ledger');
SELECT ops.enable_audit('leave.use_promotion');
