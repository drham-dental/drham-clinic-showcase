-- 0015 대기실 대기 순번을 메신저 쪽 합의 명세에 맞춤(2026-10-24, 메신저 봇과 합의) — 0012는 고치지 않고 여기서 바꾼다.
--
-- 1. 상태는 세 가지: waiting(대기 중) / in_treatment(진료 중) / done(완료).
--    옛 값 바꾸기: called(진료실로 부름) → in_treatment(부른 순간 대기실을 떠나 진료 쪽으로 넘어간 것으로 봄),
--                 cancelled(취소) → done(대기실 화면에서 사라져야 하는 끝난 상태). 어차피 매일 23:59에 모두 지운다.
-- 2. 새 칸: department(과 — messenger.department의 이름, 기본 '대표원장'·'보존과', 관리자가 이름을 바꾸면 따라 바뀜),
--    sort_order(표시 순서), reception_no(접수 번호, 선택), masked_name(가린 이름 — 메신저 서버가 써 넣음).
-- 3. 이름 가리기는 메신저 서버로 옮김: DB 함수 messenger.mask_name 삭제. 대기실 TV 뷰는 masked_name·status·department·
--    sort_order와, '번호 모드'(설정 display_number_mode, 기본 꺼짐)일 때만 reception_no를 내보낸다.
--    번호 모드 꺼짐: masked_name(비어 있으면 '○○○'), reception_no는 NULL. 켜짐: reception_no만, masked_name은 NULL.
-- 4. 소유: messenger 스키마의 표·역할·RLS는 **포털 db/migrations에서만** 만든다. 메신저 저장소는 마이그레이션을 돌리지 않는다.
-- 5. 매일 23:59(서울) 서버 타이머(dental-queue-purge.timer)가 대기 순번 전체를 지운다. 백업에는 여전히 구조만.

COMMENT ON SCHEMA messenger IS '원내 메신저(대화방·참여자·메시지·읽음·봇 클라이언트·대기 순번). 표·역할·RLS는 포털 db/migrations에서만 만든다(메신저 저장소는 마이그레이션 없음, 2026-10-24 합의). 모두 RLS. 파일 첨부 없음';

-- ── 과(진료과) ───────────────────────────────────────────────
CREATE TABLE messenger.department (
  name       text PRIMARY KEY CHECK (length(btrim(name)) BETWEEN 1 AND 20),
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE messenger.department IS '대기실 TV의 과 이름(관리자가 메신저 관리 화면에서 추가·이름 바꾸기). 이름을 바꾸면 대기 순번의 과도 따라 바뀜(ON UPDATE CASCADE)';
INSERT INTO messenger.department (name, sort_order) VALUES ('대표원장', 1), ('보존과', 2);
ALTER TABLE messenger.department ENABLE ROW LEVEL SECURITY;
CREATE POLICY department_messenger ON messenger.department TO messenger_app USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON messenger.department TO messenger_app;

-- ── 대기 순번 칸 맞추기 ──────────────────────────────────────
ALTER TABLE messenger.queue_entry DROP CONSTRAINT queue_entry_status_check;
UPDATE messenger.queue_entry SET status = 'in_treatment' WHERE status = 'called';
UPDATE messenger.queue_entry SET status = 'done' WHERE status = 'cancelled';
ALTER TABLE messenger.queue_entry ADD CONSTRAINT queue_entry_status_check CHECK (status IN ('waiting', 'in_treatment', 'done'));
COMMENT ON COLUMN messenger.queue_entry.status IS 'waiting=대기 중, in_treatment=진료 중, done=완료(화면에서 사라짐)';

ALTER TABLE messenger.queue_entry
  ADD COLUMN department   text REFERENCES messenger.department (name) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD COLUMN sort_order   int NOT NULL DEFAULT 0,
  ADD COLUMN reception_no text CHECK (reception_no IS NULL OR length(reception_no) BETWEEN 1 AND 20),
  ADD COLUMN masked_name  text CHECK (masked_name IS NULL OR length(masked_name) <= 40);
COMMENT ON COLUMN messenger.queue_entry.masked_name IS '가린 이름 — 메신저 서버가 써 넣는다(규칙: 한글 2자 김○, 3자 이상 첫·끝 글자만 남○○수, 로마자 낱말마다 첫 글자+○, 그 밖의 문자 첫 글자+○○). DB는 가리지 않는다';
COMMENT ON COLUMN messenger.queue_entry.reception_no IS '접수 번호(선택). 대기실 TV에는 번호 모드(display_number_mode)일 때만 보인다';
CREATE INDEX queue_entry_order ON messenger.queue_entry (sort_order, created_at);

REVOKE UPDATE ON messenger.queue_entry FROM messenger_app;
GRANT UPDATE (status, room, called_at, updated_at, department, sort_order, reception_no, masked_name) ON messenger.queue_entry TO messenger_app;

-- ── 번호 모드 ────────────────────────────────────────────────
INSERT INTO core.setting (key, value, description) VALUES
  ('display_number_mode', 'false', '대기실 TV 번호 모드: 켜면 가린 이름 대신 접수 번호만 표시(기본 꺼짐, 2026-10-24)')
ON CONFLICT (key) DO NOTHING;

-- ── 대기실 TV 뷰: 이름 가리기 함수 없이, 정해진 칸만 ───────────
DROP VIEW messenger.v_queue_display;
DROP FUNCTION messenger.mask_name(text);
CREATE VIEW messenger.v_queue_display WITH (security_barrier) AS
  WITH m AS (SELECT coalesce((SELECT value = 'true'::jsonb FROM core.setting WHERE key = 'display_number_mode'), false) AS number_mode)
  SELECT
    CASE WHEN m.number_mode THEN NULL ELSE coalesce(nullif(btrim(q.masked_name), ''), '○○○') END AS masked_name,
    q.status,
    q.department,
    q.sort_order,
    CASE WHEN m.number_mode THEN q.reception_no END AS reception_no
  FROM messenger.queue_entry q CROSS JOIN m
  WHERE q.status IN ('waiting', 'in_treatment')
    AND q.created_at >= ((now() AT TIME ZONE 'Asia/Seoul')::date) AT TIME ZONE 'Asia/Seoul'
  ORDER BY q.sort_order, q.created_at, q.id;
COMMENT ON VIEW messenger.v_queue_display IS '대기실 TV용(오늘·대기 중/진료 중만). 칸: masked_name·status·department·sort_order, 번호 모드일 때만 reception_no. r_display는 이 뷰만 읽는다';
GRANT SELECT ON messenger.v_queue_display TO r_display, r_owner;
