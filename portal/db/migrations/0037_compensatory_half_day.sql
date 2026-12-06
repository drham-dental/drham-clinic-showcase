-- 0037 보상반차(오버타임 수당 상쇄용 오전 반차).
-- 연차 통장(leave.ledger)·연차 신청(leave.request)·잔여 계산은 바꾸지 않는다. 보상반차는 별도 표다.
-- 대상은 직원별 플래그(기본 꺼짐). 기공·페이닥터·아르바이트는 원장이 켜지 않으면 제외다.
-- 입력은 원장과 can_request_leave_for_others 가 켜진 직원. 승인은 없다(입력이 확정).
-- 그 주에 나중에 공휴일·휴진·본인 연차 승인이 생기면 보상반차를 소프트 삭제하고 접속 기록과 알림을 남긴다.
-- 실패하면 이 파일 전체가 되돌아간다(migrate.ts 가 BEGIN/ROLLBACK). 이미 적용된 파일을 고치지 않는다.
--
-- 되돌릴 때(참고, 이 파일은 자동으로 실행하지 않음):
--   출퇴근판 함수를 0037 이전 반환 칸으로 다시 만들고,
--   leave.compensatory_half_day · core.kr_public_holiday 를 지우고,
--   core.staff.compensatory_half_day_eligible 을 지우고,
--   접속 기록 이벤트 제약을 0036 목록으로 되돌린다.
--   연차 통장 행은 이 마이그레이션이 만들지 않으므로 잔여는 그대로다.

-- ── 대상 플래그 ──────────────────────────────────────────────
ALTER TABLE core.staff ADD COLUMN compensatory_half_day_eligible boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN core.staff.compensatory_half_day_eligible IS
  '보상반차 대상(주 40시간 정규, 오버타임 수당 상쇄). 기본 꺼짐. 연차에서 빼지 않음. 기공·페이닥터·아르바이트는 켜지 않는다';

-- ── 한국 공휴일(대체공휴일·임시공휴일) ─────────────────────────
-- 보상반차 자격만 본다. core.calendar_day(연차의 소정근로일)는 그대로 둔다.
-- 나중에 공공데이터포털 특일정보(SpcdeInfoService)로 넣을 때는 source=data_go_kr, external_key=locdate 로
-- 이 표에 upsert 하면 된다. 이번 마이그레이션은 외부 API를 호출하지 않는다.
CREATE TABLE core.kr_public_holiday (
  day          date PRIMARY KEY,
  name         text NOT NULL CHECK (btrim(name) <> ''),
  kind         text NOT NULL CHECK (kind IN ('statutory', 'substitute', 'election', 'temporary')),
  source       text NOT NULL CHECK (source IN ('kasi_wolryeok', 'owner', 'data_go_kr')),
  source_note  text,
  external_key text,
  created_by   uuid REFERENCES core.account (id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE core.kr_public_holiday IS
  '한국 공휴일(대체·선거·임시 포함). 보상반차 주 자격용. 연차 소정근로일은 core.calendar_day. 특일정보 API는 source=data_go_kr 로 나중에 확장';
COMMENT ON COLUMN core.kr_public_holiday.external_key IS '나중에 공공데이터포털 특일정보 locdate 등. 이번 범위에서는 비움';

-- 출처:
-- · 우주항공청 「2026년 월력요항」 발표(2025-06-30), 관보(gwanbo.go.kr) 및
--   https://www.kasa.go.kr/bbs/BBSMSTR_000000000010/view.do?nttId=B000000001860Pe2zT3
--   한국천문연구원 천문우주지식정보(https://astro.kasi.re.kr) 2026년 국경일·공휴일 표와 같다.
--   설 2/16~18, 삼일절 3/1(일)·대체 3/2, 어린이날 5/5, 부처님오신날 5/24(일)·대체 5/25,
--   전국동시지방선거 6/3, 현충일 6/6, 광복절 8/15(토)·대체 8/17, 추석 9/24~26, 개천절 10/3(토)·대체 10/5,
--   한글날 10/9, 기독탄신일 12/25.
-- · 노동절(5/1)·제헌절(7/17)은 2026년 4월 관공서 공휴일 지정으로 2026년부터 적용.
--   우주항공청 「2027년 월력요항」 발표(2026-06-29)가 그렇게 밝힌다.
--   https://www.kasa.go.kr/prog/plcyBrf/brief/kor/sub01_01_04/view.do?plcyBrfNo=431
-- · 2027년 날짜는 같은 2027년 월력요항 보도자료와 한국천문연구원 2027년 달력자료의 국경일·공휴일 표.
CREATE FUNCTION core.guard_kr_public_holiday() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.kind <> 'temporary' OR OLD.source <> 'owner' THEN
      RAISE EXCEPTION '공식 공휴일은 지울 수 없습니다. 임시공휴일만 지울 수 있습니다.' USING ERRCODE = 'check_violation';
    END IF;
    IF current_user IS DISTINCT FROM 'r_owner' THEN
      RAISE EXCEPTION '임시공휴일은 원장님만 지울 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.kind = 'temporary' THEN
    IF current_user IS DISTINCT FROM 'r_owner' THEN
      RAISE EXCEPTION '임시공휴일은 원장님만 추가할 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.source := 'owner';
    RETURN NEW;
  END IF;
  IF current_user NOT IN ('migrator', 'postgres') THEN
    RAISE EXCEPTION '공식 공휴일은 마이그레이션으로만 넣습니다.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kr_public_holiday_guard BEFORE INSERT OR DELETE ON core.kr_public_holiday
  FOR EACH ROW EXECUTE FUNCTION core.guard_kr_public_holiday();

INSERT INTO core.kr_public_holiday (day, name, kind, source, source_note) VALUES
  ('2026-01-01', '신정', 'statutory', 'kasi_wolryeok', '2026년 월력요항(우주항공청, 2025-06-30)'),
  ('2026-02-16', '설날 연휴', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-02-17', '설날', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-02-18', '설날 연휴', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-03-01', '삼일절', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-03-02', '대체공휴일(삼일절)', 'substitute', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-05-01', '노동절', 'statutory', 'kasi_wolryeok', '2026년 4월 관공서 공휴일 지정. 2027년 월력요항(2026-06-29)이 2026년부터 적용이라고 밝힘'),
  ('2026-05-05', '어린이날', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-05-24', '부처님오신날', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-05-25', '대체공휴일(부처님오신날)', 'substitute', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-06-03', '전국동시지방선거', 'election', 'kasi_wolryeok', '2026년 월력요항·공직선거법상 선거일'),
  ('2026-06-06', '현충일', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-07-17', '제헌절', 'statutory', 'kasi_wolryeok', '2026년 4월 관공서 공휴일 지정. 2027년 월력요항이 2026년부터 적용이라고 밝힘'),
  ('2026-08-15', '광복절', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-08-17', '대체공휴일(광복절)', 'substitute', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-09-24', '추석 연휴', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-09-25', '추석', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-09-26', '추석 연휴', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-10-03', '개천절', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-10-05', '대체공휴일(개천절)', 'substitute', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-10-09', '한글날', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2026-12-25', '기독탄신일', 'statutory', 'kasi_wolryeok', '2026년 월력요항'),
  ('2027-01-01', '신정', 'statutory', 'kasi_wolryeok', '2027년 월력요항(우주항공청, 2026-06-29)'),
  ('2027-02-06', '설날 연휴', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-02-07', '설날', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-02-08', '설날 연휴', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-02-09', '대체공휴일(설날)', 'substitute', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-03-01', '삼일절', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-05-01', '노동절', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-05-03', '대체공휴일(노동절)', 'substitute', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-05-05', '어린이날', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-05-13', '부처님오신날', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-06-06', '현충일', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-07-17', '제헌절', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-07-19', '대체공휴일(제헌절)', 'substitute', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-08-15', '광복절', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-08-16', '대체공휴일(광복절)', 'substitute', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-09-14', '추석 연휴', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-09-15', '추석', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-09-16', '추석 연휴', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-10-03', '개천절', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-10-04', '대체공휴일(개천절)', 'substitute', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-10-09', '한글날', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-10-11', '대체공휴일(한글날)', 'substitute', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-12-25', '기독탄신일', 'statutory', 'kasi_wolryeok', '2027년 월력요항'),
  ('2027-12-27', '대체공휴일(기독탄신일)', 'substitute', 'kasi_wolryeok', '2027년 월력요항');

GRANT SELECT ON core.kr_public_holiday TO r_owner, r_desk, r_staff;
GRANT INSERT, DELETE ON core.kr_public_holiday TO r_owner;
SELECT ops.enable_audit('core.kr_public_holiday', 'day');

-- ── 보상반차 ────────────────────────────────────────────────
CREATE TABLE leave.compensatory_half_day (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id      uuid NOT NULL REFERENCES core.staff (id),
  day           date NOT NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  -- manual=사람이 취소, holiday/closure/leave=그 주 충돌로 자동 소프트 삭제
  cancel_reason text CHECK (cancel_reason IS NULL OR cancel_reason IN ('manual', 'holiday', 'closure', 'leave')),
  entered_by    uuid NOT NULL REFERENCES core.account (id),
  entered_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid REFERENCES core.account (id),
  updated_at    timestamptz,
  cancelled_by  uuid REFERENCES core.account (id),
  cancelled_at  timestamptz,
  CHECK (EXTRACT(ISODOW FROM day) BETWEEN 1 AND 5),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL)),
  CHECK (status = 'active' OR cancel_reason IS NOT NULL)
);
COMMENT ON TABLE leave.compensatory_half_day IS
  '보상반차(오전). 연차 통장에 넣지 않는다. 한 주(월~금) 1회. 나중에 그 주에 연차 승인·휴진·공휴일이 생기면 소프트 삭제(cancel_reason)하고 알림을 남긴다. 행은 지우지 않는다';
CREATE UNIQUE INDEX compensatory_one_active_day ON leave.compensatory_half_day (staff_id, day) WHERE status = 'active';
CREATE UNIQUE INDEX compensatory_one_active_week ON leave.compensatory_half_day (staff_id, ((day - (EXTRACT(ISODOW FROM day)::integer - 1)))) WHERE status = 'active';
CREATE INDEX compensatory_day ON leave.compensatory_half_day (day) WHERE status = 'active';

-- 달력용. 활성만. 뷰 주인은 행 수준 보안을 우회하므로 동료 달력에 이름이 보인다(연차 달력과 같음).
CREATE VIEW leave.compensatory_calendar WITH (security_invoker = false) AS
  SELECT c.day AS leave_date, s.name
  FROM leave.compensatory_half_day c
  JOIN core.staff s ON s.id = c.staff_id
  WHERE c.status = 'active';
COMMENT ON VIEW leave.compensatory_calendar IS '보상반차 달력: 활성 건의 이름·날짜. 잔여 연차 없음. 자동 취소된 건은 빠진다';

-- 자동 취소 알림. 원장·입력 권한자가 확인할 때까지 남고, 확인은 계정마다.
CREATE TABLE leave.compensatory_notice (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  compensatory_id  uuid NOT NULL REFERENCES leave.compensatory_half_day (id),
  staff_id         uuid NOT NULL REFERENCES core.staff (id),
  staff_name       text NOT NULL,
  day              date NOT NULL,
  reason           text NOT NULL CHECK (reason IN ('holiday', 'closure', 'leave')),
  created_at       timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE leave.compensatory_notice IS '보상반차 자동 취소 알림. 확인(ack)하면 그 계정 화면에서 사라진다';
CREATE TABLE leave.compensatory_notice_ack (
  notice_id  uuid NOT NULL REFERENCES leave.compensatory_notice (id),
  account_id uuid NOT NULL REFERENCES core.account (id),
  acked_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notice_id, account_id)
);
GRANT SELECT ON leave.compensatory_calendar TO r_owner, r_desk, r_staff;

-- 그 주 월요일
CREATE FUNCTION leave.week_monday(p_day date) RETURNS date
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT p_day - (EXTRACT(ISODOW FROM p_day)::integer - 1)
$$;

-- 사후 충돌 문구. 없으면 NULL. 월~금이 아니면 NULL(행 제약이 이미 막음).
CREATE FUNCTION leave.compensatory_conflict(p_staff uuid, p_day date) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, core, leave AS $$
  SELECT CASE
    WHEN EXTRACT(ISODOW FROM p_day) NOT BETWEEN 1 AND 5 THEN NULL
    ELSE NULLIF(concat_ws(' ',
      CASE WHEN EXISTS (
        SELECT 1 FROM core.kr_public_holiday h
        WHERE h.day BETWEEN leave.week_monday(p_day) AND leave.week_monday(p_day) + 4
      ) THEN '그 주에 공휴일이 있어 보상반차가 없습니다.' END,
      CASE WHEN EXISTS (
        SELECT 1 FROM core.calendar_day c
        WHERE c.kind = 'clinic_closed'
          AND c.day BETWEEN leave.week_monday(p_day) AND leave.week_monday(p_day) + 4
      ) THEN '그 주에 치과 휴진일이 있어 보상반차가 없습니다.' END,
      CASE WHEN EXISTS (
        SELECT 1 FROM leave.request r
        WHERE r.staff_id = p_staff AND r.status = 'approved'
          AND r.leave_date BETWEEN leave.week_monday(p_day) AND leave.week_monday(p_day) + 4
      ) THEN '그 주에 본인 연차 또는 반차가 있어 보상반차가 없습니다.' END
    ), '')
  END
$$;
REVOKE ALL ON FUNCTION leave.compensatory_conflict(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.compensatory_conflict(uuid, date) TO r_owner, r_desk, r_staff;

-- 그 주 활성 보상반차를 소프트 삭제하고 알림·접속 기록을 남긴다. 행은 지우지 않는다.
CREATE FUNCTION leave.auto_cancel_compensatory(p_day date, p_staff uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core, leave, ops AS $$
DECLARE
  r record;
  label text;
BEGIN
  IF p_reason NOT IN ('holiday', 'closure', 'leave') THEN
    RAISE EXCEPTION '알 수 없는 취소 사유입니다.' USING ERRCODE = 'check_violation';
  END IF;
  label := CASE p_reason WHEN 'holiday' THEN '공휴일' WHEN 'closure' THEN '휴진' ELSE '연차 승인' END;
  FOR r IN
    SELECT c.id, c.staff_id, c.day, s.name
    FROM leave.compensatory_half_day c
    JOIN core.staff s ON s.id = c.staff_id
    WHERE c.status = 'active'
      AND leave.week_monday(c.day) = leave.week_monday(p_day)
      AND (p_staff IS NULL OR c.staff_id = p_staff)
  LOOP
    UPDATE leave.compensatory_half_day
    SET status = 'cancelled',
        cancel_reason = p_reason,
        cancelled_at = now(),
        cancelled_by = core.current_account_id(),
        updated_at = now()
    WHERE id = r.id;
    INSERT INTO leave.compensatory_notice (compensatory_id, staff_id, staff_name, day, reason)
    VALUES (r.id, r.staff_id, r.name, r.day, p_reason);
    PERFORM ops.log_access(
      'compensatory_half_day_auto_cancelled',
      'leave.compensatory_half_day:' || r.id::text,
      jsonb_build_object('staff_id', r.staff_id, 'name', r.name, 'day', r.day, 'reason', p_reason, 'reason_label', label)
    );
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION leave.auto_cancel_compensatory(date, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave.auto_cancel_compensatory(date, uuid, text) TO r_owner, r_desk, r_staff;

CREATE FUNCTION leave.compensatory_cancel_on_leave() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core, leave AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.status = 'approved'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved' OR OLD.leave_date IS DISTINCT FROM NEW.leave_date) THEN
    PERFORM leave.auto_cancel_compensatory(NEW.leave_date, NEW.staff_id, 'leave');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER compensatory_cancel_on_leave
  AFTER INSERT OR UPDATE OF status, leave_date ON leave.request
  FOR EACH ROW EXECUTE FUNCTION leave.compensatory_cancel_on_leave();

CREATE FUNCTION leave.compensatory_cancel_on_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core, leave AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.kind = 'clinic_closed'
     AND (TG_OP = 'INSERT' OR OLD.kind IS DISTINCT FROM 'clinic_closed' OR OLD.day IS DISTINCT FROM NEW.day) THEN
    PERFORM leave.auto_cancel_compensatory(NEW.day, NULL, 'closure');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER compensatory_cancel_on_closure
  AFTER INSERT OR UPDATE OF kind, day ON core.calendar_day
  FOR EACH ROW EXECUTE FUNCTION leave.compensatory_cancel_on_closure();

CREATE FUNCTION leave.compensatory_cancel_on_holiday() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core, leave AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM leave.auto_cancel_compensatory(NEW.day, NULL, 'holiday');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER compensatory_cancel_on_holiday
  AFTER INSERT ON core.kr_public_holiday
  FOR EACH ROW EXECUTE FUNCTION leave.compensatory_cancel_on_holiday();

-- 입력 권한자(플래그)는 치과 휴진일만 넣고 지운다. 공휴일·제62조는 원장 기존 권한 그대로.
CREATE FUNCTION core.guard_calendar_day_write() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user IN ('r_owner', 'migrator', 'postgres') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF current_user IN ('r_staff', 'r_desk') AND core.staff_may_proxy_leave() THEN
    IF TG_OP = 'INSERT' AND NEW.kind = 'clinic_closed' THEN RETURN NEW; END IF;
    IF TG_OP = 'DELETE' AND OLD.kind = 'clinic_closed' THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION '치과 휴진일만 등록하거나 지울 수 있습니다.' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER calendar_day_staff_write BEFORE INSERT OR DELETE ON core.calendar_day
  FOR EACH ROW EXECUTE FUNCTION core.guard_calendar_day_write();

GRANT EXECUTE ON FUNCTION core.staff_may_proxy_leave() TO r_desk;
GRANT INSERT, DELETE ON core.calendar_day TO r_staff, r_desk;

GRANT SELECT, INSERT, UPDATE ON leave.compensatory_half_day TO r_owner, r_desk, r_staff;
GRANT SELECT ON leave.compensatory_notice TO r_owner, r_desk, r_staff;
GRANT SELECT, INSERT ON leave.compensatory_notice_ack TO r_owner, r_desk, r_staff;
SELECT ops.enable_audit('leave.compensatory_half_day');

ALTER TABLE leave.compensatory_half_day ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON leave.compensatory_half_day TO r_owner USING (true) WITH CHECK (true);
CREATE POLICY desk_read_own ON leave.compensatory_half_day FOR SELECT TO r_desk
  USING (staff_id = core.current_staff_id() OR core.staff_may_proxy_leave());
CREATE POLICY desk_write ON leave.compensatory_half_day FOR INSERT TO r_desk
  WITH CHECK (core.staff_may_proxy_leave() AND entered_by = core.current_account_id());
CREATE POLICY desk_update ON leave.compensatory_half_day FOR UPDATE TO r_desk
  USING (core.staff_may_proxy_leave()) WITH CHECK (core.staff_may_proxy_leave());
CREATE POLICY staff_read_own ON leave.compensatory_half_day FOR SELECT TO r_staff
  USING (staff_id = core.current_staff_id() OR core.staff_may_proxy_leave());
CREATE POLICY staff_write ON leave.compensatory_half_day FOR INSERT TO r_staff
  WITH CHECK (core.staff_may_proxy_leave() AND entered_by = core.current_account_id());
CREATE POLICY staff_update ON leave.compensatory_half_day FOR UPDATE TO r_staff
  USING (core.staff_may_proxy_leave()) WITH CHECK (core.staff_may_proxy_leave());

ALTER TABLE leave.compensatory_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE leave.compensatory_notice_ack ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_read_notice ON leave.compensatory_notice FOR SELECT TO r_owner USING (true);
CREATE POLICY desk_read_notice ON leave.compensatory_notice FOR SELECT TO r_desk USING (core.staff_may_proxy_leave());
CREATE POLICY staff_read_notice ON leave.compensatory_notice FOR SELECT TO r_staff USING (core.staff_may_proxy_leave());
CREATE POLICY owner_ack ON leave.compensatory_notice_ack FOR ALL TO r_owner USING (account_id = core.current_account_id()) WITH CHECK (account_id = core.current_account_id());
CREATE POLICY desk_ack ON leave.compensatory_notice_ack FOR ALL TO r_desk
  USING (account_id = core.current_account_id() AND core.staff_may_proxy_leave())
  WITH CHECK (account_id = core.current_account_id() AND core.staff_may_proxy_leave());
CREATE POLICY staff_ack ON leave.compensatory_notice_ack FOR ALL TO r_staff
  USING (account_id = core.current_account_id() AND core.staff_may_proxy_leave())
  WITH CHECK (account_id = core.current_account_id() AND core.staff_may_proxy_leave());

-- 출퇴근판·메신저 오늘 연차 줄이 읽는 함수. leave_unit(연차)은 그대로 두고 보상반차 칸만 뒤에 더한다.
DROP FUNCTION attendance.leave_login_board(date);
DROP FUNCTION attendance.kiosk_board(date);

CREATE FUNCTION attendance.kiosk_board(p_day date DEFAULT (now() AT TIME ZONE 'Asia/Seoul')::date)
RETURNS TABLE (staff_id uuid, name text, clock_in timestamptz, clock_out timestamptz, leave_unit text, pin_locked boolean, compensatory boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, attendance, core, leave AS $$
  SELECT s.id, s.name,
         (SELECT min(p.punched_at) FROM attendance.punch p WHERE p.staff_id = s.id AND p.work_date = p_day AND p.direction = 'in'
            AND NOT EXISTS (SELECT 1 FROM attendance.punch_cancel c WHERE c.punch_id = p.id)),
         (SELECT max(p.punched_at) FROM attendance.punch p WHERE p.staff_id = s.id AND p.work_date = p_day AND p.direction = 'out'
            AND NOT EXISTS (SELECT 1 FROM attendance.punch_cancel c WHERE c.punch_id = p.id)),
         (SELECT r.unit FROM leave.request r WHERE r.staff_id = s.id AND r.leave_date = p_day AND r.status = 'approved'),
         EXISTS (SELECT 1 FROM core.account a WHERE a.staff_id = s.id AND a.role = 'staff' AND a.disabled_at IS NULL AND a.locked_at IS NOT NULL),
         EXISTS (SELECT 1 FROM leave.compensatory_half_day h WHERE h.staff_id = s.id AND h.day = p_day AND h.status = 'active')
  FROM core.staff s
  WHERE s.status = 'active' AND (s.last_work_date IS NULL OR s.last_work_date >= p_day) AND s.hire_date <= p_day
  ORDER BY s.name
$$;
REVOKE ALL ON FUNCTION attendance.kiosk_board(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attendance.kiosk_board(date) TO app_login;

CREATE FUNCTION attendance.leave_login_board(p_day date DEFAULT (now() AT TIME ZONE 'Asia/Seoul')::date)
RETURNS TABLE (staff_id uuid, name text, clock_in timestamptz, clock_out timestamptz, leave_unit text, pin_locked boolean, compensatory boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, attendance, core, leave AS $$
  SELECT b.* FROM attendance.kiosk_board(p_day) b
  JOIN core.staff s ON s.id = b.staff_id
  WHERE NOT s.leave_exempt
  ORDER BY b.name
$$;
REVOKE ALL ON FUNCTION attendance.leave_login_board(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attendance.leave_login_board(date) TO app_login;

ALTER TABLE ops.access_log DROP CONSTRAINT access_log_event_check;
ALTER TABLE ops.access_log ADD CONSTRAINT access_log_event_check CHECK (event IN (
  'login', 'logout', 'login_failed', 'account_locked', 'account_unlocked',
  'view_sensitive', 'view_photo', 'export', 'unregistered_device', 'device_registered', 'device_revoked',
  'setting_changed', 'monthly_review_checked', 'leave_past_entry', 'leave_past_entry_cancelled', 'leave_exempt_changed',
  'work_term_deleted', 'pin_changed', 'daily_attendance_changed', 'leave_overlap_exempt_changed', 'attendance_day_marked',
  'hourly_hours_sum_changed', 'leave_owner_entry', 'leave_owner_entry_changed',
  'can_request_leave_for_others_changed',
  'compensatory_half_day_eligible_changed',
  'compensatory_half_day_entered', 'compensatory_half_day_changed', 'compensatory_half_day_cancelled',
  'compensatory_half_day_auto_cancelled',
  'temporary_holiday_added', 'temporary_holiday_removed'));
