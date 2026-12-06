-- 0022 메신저 메시지 보관 설정 + 사람 목록 표시(2026-10-25, 원장 답 Q27·Q28 — 2026-10-25 08:52 메신저 봇 전달).
--      0021(메신저 main 9290f7e 사본)의 뒤를 잇는다. 소유 규칙(ADR 006 §5): messenger 스키마 변경은 포털 마이그레이션에서만.
--
-- Q27 원장 답: 보관은 설정 하나 — 90일(기본) 또는 '영구 보관'. 원장만 바꾸고(설정 화면, 자동 로그아웃 옆), 바꿀 때마다 기록.
--   1. core.setting 'messenger_message_retention_days' = 90(기본) | null(영구 보관). PUT /api/settings(원장만) → ops.access_log 'setting_changed'.
--   2. purge_after 기본값 = messenger.message_purge_after_default(): 넣는 그 순간 설정을 읽어 now()+N일, 영구 보관이면 NULL.
--      트리거가 아니라 DEFAULT로 둔 까닭: 백업 복원(pg_restore COPY)은 기본값을 안 쓰므로 이미 있는 행의 기한이 그대로 돌아온다.
--      messenger_app은 여전히 purge_after 칸 INSERT·UPDATE 권한이 없다(0021 칸 단위 권한 그대로) → 늘 이 기본값.
--   3. 설정을 바꿔도 이미 있는 메시지의 purge_after는 그대로(새 메시지부터). 이 마이그레이션도 기존 행을 고치지 않는다.
--   4. CHECK: purge_after IS NULL OR purge_after > created_at. 지우는 쪽(메신저 M11)은 purge_after <= now() 조건이라 NULL 행은 저절로 빠진다.
--      색인 message_purge는 NULL을 빼는 부분 색인으로 다시 만든다.
-- Q28 원장 답: 재직 직원끼리 이름은 보임(그대로). 직종은 기본 숨김, 원장 설정으로 켬(같은 방식으로 기록).
--   5. core.setting 'messenger_directory_show_job_title' = false(기본).
--   6. '팀장'·'데스크' 접두어, 원장 두 분 '대표원장'·'보존과 원장': 포털에 직책 칸이 없어서(직종 job_title은 Q28로 숨김 대상)
--      사람별 표시 라벨 표 core.person_label(원장만 고침)을 더한다. 라벨 행이 없을 때만 자동: 쓰는 데스크 계정이 있는 직원 → '데스크'.
--      라벨 행이 있으면 그것이 우선(빈 접두어 = 접두어 없음). 직원 없는 원장 계정은 라벨이 없으면 '대표원장'(0021의 '원장' 대신).
--   7. messenger.v_person_directory 칸: person_id, name, display_prefix, display_name, job_title(설정이 꺼져 있으면 NULL).
--      security_barrier, 소유 migrator, PUBLIC 회수, messenger_app SELECT만, 연락처·민감 정보 없음(0021 그대로).

-- ── 1·5. 설정 두 개(0014와 같은 꼴: 이미 있으면 그대로) ─────────────────
INSERT INTO core.setting (key, value, description) VALUES
  ('messenger_message_retention_days', '90',
   '메신저 메시지 보관 기간(일). 90 = 기본, null = 영구 보관. 바꾸면 새 메시지부터 적용(이미 있는 메시지 기한은 그대로). 원장만(Q27)'),
  ('messenger_directory_show_job_title', 'false',
   '메신저 사람 목록에 직종을 보일지. 기본 false(숨김). 원장만(Q28)')
ON CONFLICT (key) DO NOTHING;

-- 설정 값 검사(0008 판에 위 두 키 검사를 더함)
CREATE OR REPLACE FUNCTION core.check_setting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  minimum numeric;
  cap integer;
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
  IF NEW.key = 'attendance_photo_retention_days' THEN
    SELECT coalesce(min(retention_days), 30) INTO cap FROM core.privacy_consent
    WHERE purpose = 'attendance_photo' AND decision = 'consented' AND withdrawn_on IS NULL;
    IF jsonb_typeof(NEW.value) <> 'number' OR (NEW.value #>> '{}')::numeric < 1 OR (NEW.value #>> '{}')::numeric > cap THEN
      RAISE EXCEPTION '출퇴근 사진 보관 기간은 1일 이상, 동의서에 적힌 기간(%일) 이하로만 정할 수 있습니다. 늘리려면 다시 동의를 받아야 합니다.', cap
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.key = 'attendance_photo_enabled' AND NEW.value = 'true'::jsonb
     AND NOT EXISTS (SELECT 1 FROM core.privacy_consent c
                     WHERE c.purpose = 'attendance_photo' AND c.decision = 'consented' AND c.withdrawn_on IS NULL) THEN
    RAISE EXCEPTION '출퇴근 사진 기능은 직원 동의서(docs/출퇴근사진_동의서_초안.md)를 받아 한 명 이상 등록한 뒤에 켤 수 있습니다.'
      USING ERRCODE = 'check_violation';
  END IF;
  -- 0022: 메신저 메시지 보관(Q27) — 일수(1~3650 정수) 또는 null(영구 보관). 화면·API는 90 또는 null만 보낸다.
  IF NEW.key = 'messenger_message_retention_days' AND jsonb_typeof(NEW.value) <> 'null'
     AND (jsonb_typeof(NEW.value) <> 'number' OR (NEW.value #>> '{}')::numeric <> trunc((NEW.value #>> '{}')::numeric)
          OR (NEW.value #>> '{}')::numeric < 1 OR (NEW.value #>> '{}')::numeric > 3650) THEN
    RAISE EXCEPTION '메신저 메시지 보관 기간은 1~3650일 정수 또는 null(영구 보관)만 됩니다.' USING ERRCODE = 'check_violation';
  END IF;
  -- 0022: 메신저 사람 목록 직종 보이기(Q28) — true/false만
  IF NEW.key = 'messenger_directory_show_job_title' AND jsonb_typeof(NEW.value) <> 'boolean' THEN
    RAISE EXCEPTION 'messenger_directory_show_job_title은 true 또는 false만 됩니다.' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ── 2·3·4. purge_after 기본값을 넣는 순간의 설정에서 ─────────────────────
-- 설정 행이 없거나 숫자가 아니면 90일(안전한 쪽: 영구 보관으로 새지 않음).
CREATE FUNCTION messenger.message_purge_after_default() RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE
           WHEN s.value IS NULL THEN now() + interval '90 days'
           WHEN jsonb_typeof(s.value) = 'null' THEN NULL
           WHEN jsonb_typeof(s.value) = 'number' THEN now() + make_interval(days => (s.value #>> '{}')::numeric::integer)
           ELSE now() + interval '90 days'
         END
  FROM (SELECT 1) AS one
  LEFT JOIN core.setting s ON s.key = 'messenger_message_retention_days'
$$;
ALTER FUNCTION messenger.message_purge_after_default() OWNER TO migrator;
REVOKE ALL ON FUNCTION messenger.message_purge_after_default() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION messenger.message_purge_after_default() TO messenger_app;
COMMENT ON FUNCTION messenger.message_purge_after_default() IS
  '메신저 메시지 purge_after 기본값(0022, Q27): 넣는 순간 core.setting messenger_message_retention_days를 읽어 now()+N일, null(영구 보관)이면 NULL, 설정 없으면 90일';

ALTER TABLE messenger.message ALTER COLUMN purge_after DROP NOT NULL;
ALTER TABLE messenger.message ALTER COLUMN purge_after SET DEFAULT messenger.message_purge_after_default();
ALTER TABLE messenger.message DROP CONSTRAINT message_purge_after_created;
ALTER TABLE messenger.message ADD CONSTRAINT message_purge_after_created CHECK (purge_after IS NULL OR purge_after > created_at);
DROP INDEX messenger.message_purge;
CREATE INDEX message_purge ON messenger.message (purge_after) WHERE purge_after IS NOT NULL;
COMMENT ON COLUMN messenger.message.purge_after IS
  '보관 기한(0022, Q27 원장 결정). 기본값 messenger.message_purge_after_default(): 넣는 순간 설정이 90일이면 now()+90일, 영구 보관이면 NULL. 설정을 바꿔도 이미 있는 행은 그대로. NULL = 지우지 않음 — 지우는 쪽은 purge_after <= now() 조건만 쓴다(NULL은 빠짐). messenger_app은 INSERT·UPDATE 권한 없음';

-- ── 6. 사람별 표시 라벨(원장만 고침) ──────────────────────────────────
CREATE TABLE core.person_label (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_id       uuid UNIQUE REFERENCES core.staff (id),
  account_id     uuid UNIQUE REFERENCES core.account (id),     -- 직원에 연결되지 않은 원장 계정만(트리거가 막음)
  display_prefix text CHECK (display_prefix IS NULL OR (display_prefix = btrim(display_prefix) AND char_length(display_prefix) BETWEEN 1 AND 10)),
  display_name   text CHECK (display_name IS NULL OR (display_name = btrim(display_name) AND char_length(display_name) BETWEEN 1 AND 20)),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid REFERENCES core.account (id),
  CONSTRAINT person_label_one_person CHECK (num_nonnulls(staff_id, account_id) = 1),
  CONSTRAINT person_label_owner_no_prefix CHECK (account_id IS NULL OR display_prefix IS NULL)
);
COMMENT ON TABLE core.person_label IS
  '메신저 사람 목록 표시 라벨(0022, Q28). 직원(staff_id) 또는 직원 없는 원장 계정(account_id) 하나. display_prefix = 이름 앞 접두어(팀장·데스크), display_name = 이름 대신 쓸 표시 이름(대표원장·보존과 원장). 행이 있으면 자동 접두어(데스크)보다 우선. 원장만 고침, 삭제 없음';

CREATE FUNCTION core.person_label_check() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core AS $$
BEGIN
  IF NEW.account_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM core.account a WHERE a.id = NEW.account_id AND a.role = 'owner' AND a.staff_id IS NULL) THEN
    RAISE EXCEPTION '계정 라벨은 직원에 연결되지 않은 원장 계정에만 붙일 수 있습니다.' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION core.person_label_check() FROM PUBLIC;
CREATE TRIGGER person_label_check BEFORE INSERT OR UPDATE ON core.person_label FOR EACH ROW EXECUTE FUNCTION core.person_label_check();
SELECT ops.enable_audit('core.person_label');

ALTER TABLE core.person_label ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON core.person_label TO r_owner USING (true) WITH CHECK (true);
REVOKE ALL ON core.person_label FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON core.person_label TO r_owner;   -- 삭제 없음(포털 관례). 빈 칸으로 저장 = 접두어 없음

-- ── 7. 사람 목록 뷰 다시 만들기(칸 추가) ────────────────────────────────
DROP VIEW messenger.v_person_directory;
CREATE VIEW messenger.v_person_directory WITH (security_barrier) AS
  SELECT p.person_id, p.name, p.display_prefix,
         coalesce(p.name_override, concat_ws(' ', p.display_prefix, p.name)) AS display_name,
         p.job_title
  FROM (
    SELECT st.id AS person_id, st.name,
           l.display_name AS name_override,
           CASE
             WHEN l.display_name IS NOT NULL THEN NULL                  -- 표시 이름을 통째로 정했으면 접두어는 쓰지 않음
             WHEN l.id IS NOT NULL THEN l.display_prefix                -- 라벨 행이 있으면 그것(NULL = 접두어 없음)
             WHEN EXISTS (SELECT 1 FROM core.account d
                          WHERE d.staff_id = st.id AND d.role = 'desk' AND d.disabled_at IS NULL) THEN '데스크'
           END AS display_prefix,
           CASE WHEN show.job_title_on THEN st.job_title END AS job_title
    FROM core.staff st
    LEFT JOIN core.person_label l ON l.staff_id = st.id
    CROSS JOIN (SELECT coalesce((SELECT s.value = 'true'::jsonb FROM core.setting s WHERE s.key = 'messenger_directory_show_job_title'), false) AS job_title_on) show
    WHERE st.status = 'active'
      AND (st.last_work_date IS NULL OR st.last_work_date >= (now() AT TIME ZONE 'Asia/Seoul')::date)
      AND EXISTS (SELECT 1 FROM core.account a WHERE a.staff_id = st.id AND a.disabled_at IS NULL)
    UNION ALL
    SELECT a.id, coalesce(l.display_name, '대표원장'), NULL::text, NULL::text, NULL::text
    FROM core.account a
    LEFT JOIN core.person_label l ON l.account_id = a.id
    WHERE a.role = 'owner' AND a.staff_id IS NULL AND a.disabled_at IS NULL
  ) p
  ORDER BY 4, p.person_id;
ALTER VIEW messenger.v_person_directory OWNER TO migrator;
REVOKE ALL ON messenger.v_person_directory FROM PUBLIC;
GRANT SELECT ON messenger.v_person_directory TO messenger_app;
COMMENT ON VIEW messenger.v_person_directory IS
  '메신저 1:1 상대 목록(0022, Q28 원장 결정). 행: 재직 중이고 쓰는 계정이 있는 직원 + 직원 없는 원장 계정. 칸: person_id(staff_id, 원장은 account_id), name(실명, 원장은 표시 이름), display_prefix(팀장·데스크 등, 없으면 NULL), display_name(화면에 그대로 쓸 최종 문자열), job_title(설정 messenger_directory_show_job_title이 켜져 있을 때만, 아니면 NULL). 연락처·민감 정보 없음. messenger_app은 SELECT만';
COMMENT ON COLUMN messenger.v_person_directory.display_name IS
  '최종 표시: 라벨 표시 이름이 있으면 그것, 아니면 접두어 + 공백 + name(접두어 없으면 name). 원장 계정 기본 대표원장';
