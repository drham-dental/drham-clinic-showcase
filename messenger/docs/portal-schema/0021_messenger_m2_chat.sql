-- 0021 메신저 M2 채널·대화방·메시지·읽음 + 1:1 상대 목록 뷰(2026-10-25, 메신저 봇 요청 — dental-clinic-messenger
--      feature/m2-chat bce0842 db/dev/m2-portal-request.md·m2_chat_draft.sql). 소유 규칙(ADR 006 §5): messenger 스키마의
--      표·역할·RLS는 포털 마이그레이션에서만 만든다. 메신저는 이 파일 사본을 docs/portal-schema 에 받고 초안을 지운다.
--
-- 근거(원장 2026-10-24 22:13~22:14, 메신저 docs/portal-reference/README.md): 자리끼리, 개인 아이디에서 자리로 메시지.
--   받는 쪽 자리 키는 core.device.id(v_place_directory.device_id, ADR 006 §9.2), 사람 키는 core.staff.id
--   (직원에 연결되지 않은 원장 계정만 core.account.id). 보이는지 여부는 메신저 서버가 정한다.
--
-- 요청과 다르게 한 것(포털 규칙·보안 쪽으로 — ADR 006 §10):
--   1. channel_device.device_id → core.device(id) 외래키(ON DELETE CASCADE). 외래키 검사는 PostgreSQL이 참조되는 표
--      주인(migrator) 권한으로 돌리므로 messenger_app에 core USAGE를 주지 않아도 된다(시험으로 확인). 기기는 지우지 않고
--      해제(revoked_at)만 하므로 행은 남는다 — 자리 목록은 메신저가 v_place_directory로 걸러 본다.
--   2. message INSERT는 칸 단위: purge_after(보관 기한)는 메신저가 정하지 못하고 늘 기본값(지금 + 90일).
--      UPDATE(body, deleted_at)는 '부드러운 삭제'(본문 지움 + 삭제 시각) 한 방향만 — 본문 고치기·되살리기는 트리거가 거부.
--      purge_after > created_at CHECK.
--   3. conversation_read UPDATE는 last_read_at 한 칸만(요청은 표 전체 UPDATE). 메신저의 upsert(DO UPDATE SET last_read_at)는 그대로 된다.
--   4. v_person_directory '재직 중' = status 'active' 이고 마지막 근무일이 오늘(서울) 이전이 아님(core.v_staff_directory의 active와
--      같은 뜻 — 퇴사 처리 전 마지막 근무일이 지난 직원도 빠짐). 칸은 person_id·name·job_title 세 개뿐(연락처·민감 정보 없음).
--   5. messenger.todo(M7 미리 보기)는 만들지 않는다 — M7에서 칸을 확정해 다시 요청.
--
-- 원장 확인 필요(docs/questions.md Q27·Q28): 메시지 보관 90일(포털 문서에 정해진 값 없음 — 기본값으로 둠, 바꾸려면
--   purge_after 기본값 한 줄을 새 마이그레이션에서 ALTER), 직원 이름·직종을 메신저에 보여 주는 뷰(ADR 006 §8은 'API로,
--   필요해지면 정함'이라 적어 둠).

-- ── 채널(팀·장소 대화방) ─────────────────────────────────────
CREATE TABLE messenger.channel (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  key         text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_-]{0,31}$'),                -- notice·desk·clinic·lab
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 20),                   -- 공지·데스크·진료실·기공실
  post_policy text NOT NULL DEFAULT 'all' CHECK (post_policy IN ('all', 'owner_desk')),      -- owner_desk = 원장·데스크 개인 로그인만 쓰기(공지, 메신저 서버가 지킴)
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
COMMENT ON TABLE messenger.channel IS '메신저 팀·장소 대화방(0021). 보는 기기는 channel_device. messenger_app은 SELECT만(만들기·이름 바꾸기는 관리 화면 M12에서 다시 정함)';

-- 채널을 보는 기기와 그 기기의 알림 강도(L0~L3, 메신저 M8)
CREATE TABLE messenger.channel_device (
  channel_id   uuid NOT NULL REFERENCES messenger.channel (id) ON DELETE CASCADE,
  device_id    uuid NOT NULL REFERENCES core.device (id) ON DELETE CASCADE,
  notify_level smallint NOT NULL DEFAULT 1 CHECK (notify_level BETWEEN 0 AND 3),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, device_id)
);
CREATE INDEX channel_device_device ON messenger.channel_device (device_id);
COMMENT ON TABLE messenger.channel_device IS '채널을 보는 기기·알림 강도(0021). device_id → core.device 외래키(검사는 참조 표 주인 권한 — messenger_app에 core 권한 없음)';

-- ── 대화방: channel(팀·장소) / place(자리↔자리, 사람→자리) / direct(직원 1:1) ──────────
CREATE TABLE messenger.conversation (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  kind            text NOT NULL CHECK (kind IN ('channel', 'place', 'direct')),
  channel_id      uuid UNIQUE REFERENCES messenger.channel (id),
  a_kind          text CHECK (a_kind IN ('place', 'person')),
  a_id            uuid,
  b_kind          text CHECK (b_kind IN ('place', 'person')),
  b_id            uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz,
  CHECK ((kind = 'channel') = (channel_id IS NOT NULL)),
  CHECK (kind = 'channel' OR (a_kind IS NOT NULL AND a_id IS NOT NULL AND b_kind IS NOT NULL AND b_id IS NOT NULL)),
  CHECK (kind <> 'channel' OR (a_kind IS NULL AND a_id IS NULL AND b_kind IS NULL AND b_id IS NULL)),
  CHECK (kind <> 'place' OR 'place' IN (a_kind, b_kind)),                                  -- 자리 대화: 한쪽은 꼭 자리
  CHECK (kind <> 'direct' OR (a_kind = 'person' AND b_kind = 'person')),                   -- 1:1: 사람끼리
  CHECK (kind = 'channel' OR (a_kind || ':' || a_id::text) < (b_kind || ':' || b_id::text)) -- 정렬된 쌍(같은 둘 = 한 방, 자기 자신과는 없음)
);
CREATE UNIQUE INDEX conversation_pair ON messenger.conversation (a_kind, a_id, b_kind, b_id) WHERE kind <> 'channel';
CREATE INDEX conversation_a ON messenger.conversation (a_kind, a_id) WHERE kind <> 'channel';
CREATE INDEX conversation_b ON messenger.conversation (b_kind, b_id) WHERE kind <> 'channel';
COMMENT ON TABLE messenger.conversation IS '메신저 대화방(0021): channel(팀·장소) / place(자리↔자리, 사람→자리) / direct(직원 1:1). 같은 두 당사자 = 한 방(conversation_pair)';

-- ── 메시지(텍스트 500자, 첨부 없음) ─────────────────────────────
CREATE TABLE messenger.message (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),                                  -- 바뀌지 않음(할 일·Inbox 링크)
  conversation_id     uuid NOT NULL REFERENCES messenger.conversation (id),
  sender_kind         text NOT NULL CHECK (sender_kind IN ('place', 'person', 'system')),
  sender_device_id    uuid,                                                               -- 보낸 기기(place·person 필수). 기록용이라 외래키 없음
  sender_person_id    uuid,                                                               -- person: staff_id(직원 없는 원장은 account_id)
  sender_account_id   uuid,                                                               -- person: 책임 기록(포털 계정)
  sender_label        text NOT NULL CHECK (length(btrim(sender_label)) BETWEEN 1 AND 40),  -- 보낼 때의 표시 이름(자리 이름 또는 직원 이름)
  body                text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 500),         -- 지우면 NULL
  sensitive_confirmed boolean NOT NULL DEFAULT false,                                     -- 전화·주민번호 형태 경고를 보고도 보냄
  client_id           uuid,                                                               -- 같은 전송이 두 번 와도 한 건
  created_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,                                                        -- 작성 기기에서 5분 안 삭제(본문만 지움)
  purge_after         timestamptz NOT NULL DEFAULT now() + interval '90 days',            -- 보관 기한(Q27 원장 확인 전 기본값). 메신저는 넣지 못함
  CHECK ((deleted_at IS NULL) = (body IS NOT NULL)),
  CHECK (sender_kind = 'system' OR sender_device_id IS NOT NULL),
  CHECK ((sender_kind = 'person') = (sender_person_id IS NOT NULL AND sender_account_id IS NOT NULL)),
  CONSTRAINT message_purge_after_created CHECK (purge_after > created_at)
);
CREATE INDEX message_conversation_created ON messenger.message (conversation_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX message_client_once ON messenger.message (conversation_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX message_purge ON messenger.message (purge_after);
COMMENT ON TABLE messenger.message IS
  '메신저 메시지(0021, 텍스트 500자). 삭제는 본문만 지우는 한 방향(트리거), id 유지. 보관 기한 purge_after 기본 90일(원장 확인 Q27) — 지우는 일은 메신저(M11, DELETE). NAS 백업 포함';
COMMENT ON COLUMN messenger.message.purge_after IS
  '보관 기한. 기본 now() + 90일(원장 확인 전 기본값, docs/questions.md Q27). 바꾸려면 새 마이그레이션에서 ALTER COLUMN purge_after SET DEFAULT 한 줄(이미 있는 행은 그대로). messenger_app은 INSERT·UPDATE 권한 없음';

-- 메시지 고치기는 '부드러운 삭제' 한 방향만: 살아 있는 메시지 → 본문 NULL + 삭제 시각. 본문 고치기·되살리기·삭제 시각 바꾸기 거부
CREATE FUNCTION messenger.message_soft_delete_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (NEW.body IS DISTINCT FROM OLD.body OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at)
     AND NOT (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND NEW.body IS NULL) THEN
    RAISE EXCEPTION '메시지는 고칠 수 없고 지우기(본문 지움)만 됩니다.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER message_soft_delete_only BEFORE UPDATE ON messenger.message
  FOR EACH ROW EXECUTE FUNCTION messenger.message_soft_delete_only();

-- ── 읽음(공용 상태 = 자리 기준, 개인 로그인 = 사람 기준) ───────────────
CREATE TABLE messenger.conversation_read (
  conversation_id uuid NOT NULL REFERENCES messenger.conversation (id) ON DELETE CASCADE,
  reader_kind     text NOT NULL CHECK (reader_kind IN ('place', 'person')),
  reader_id       uuid NOT NULL,
  last_read_at    timestamptz NOT NULL,
  PRIMARY KEY (conversation_id, reader_kind, reader_id)
);
COMMENT ON TABLE messenger.conversation_read IS '메신저 읽음 위치(0021). 공용 상태 = 자리(device_id), 개인 로그인 = 사람(person_id). messenger_app은 last_read_at만 고침';

-- ── 1:1 상대 고르기용 사람 목록(v_place_directory와 같은 방식, core USAGE 없이) ─────────
-- 재직 중(상태 active, 마지막 근무일이 오늘(서울) 전이 아님)이고 쓰는 계정(disabled_at IS NULL)이 있는 직원 +
-- 직원에 연결되지 않은 원장 계정(이름 대신 '원장'). 칸은 person_id·name·job_title뿐 — 연락처·민감 정보·계정 정보 없음.
CREATE VIEW messenger.v_person_directory WITH (security_barrier) AS
  SELECT p.person_id, p.name, p.job_title FROM (
    SELECT st.id AS person_id, st.name, st.job_title
    FROM core.staff st
    WHERE st.status = 'active'
      AND (st.last_work_date IS NULL OR st.last_work_date >= (now() AT TIME ZONE 'Asia/Seoul')::date)
      AND EXISTS (SELECT 1 FROM core.account a WHERE a.staff_id = st.id AND a.disabled_at IS NULL)
    UNION ALL
    SELECT a.id, '원장'::text, '원장'::text
    FROM core.account a
    WHERE a.role = 'owner' AND a.staff_id IS NULL AND a.disabled_at IS NULL
  ) p
  ORDER BY p.name, p.person_id;
COMMENT ON VIEW messenger.v_person_directory IS
  '메신저 1:1 상대 목록(0021): 재직 중이고 쓰는 계정이 있는 직원 + 직원 없는 원장 계정(''원장''). 칸: person_id(staff_id, 직원 없는 원장은 account_id)·name·job_title — 연락처·민감 정보 없음. messenger_app은 SELECT만(원장 확인 Q28)';

-- ── 권한·RLS(다른 messenger 표와 같은 꼴: messenger_app 정책) ───────────────
ALTER TABLE messenger.channel ENABLE ROW LEVEL SECURITY;
ALTER TABLE messenger.channel_device ENABLE ROW LEVEL SECURITY;
ALTER TABLE messenger.conversation ENABLE ROW LEVEL SECURITY;
ALTER TABLE messenger.message ENABLE ROW LEVEL SECURITY;
ALTER TABLE messenger.conversation_read ENABLE ROW LEVEL SECURITY;
CREATE POLICY channel_messenger ON messenger.channel TO messenger_app USING (true) WITH CHECK (true);
CREATE POLICY channel_device_messenger ON messenger.channel_device TO messenger_app USING (true) WITH CHECK (true);
CREATE POLICY conversation_messenger ON messenger.conversation TO messenger_app USING (true) WITH CHECK (true);
CREATE POLICY message_messenger ON messenger.message TO messenger_app USING (true) WITH CHECK (true);
CREATE POLICY conversation_read_messenger ON messenger.conversation_read TO messenger_app USING (true) WITH CHECK (true);
REVOKE ALL ON messenger.channel, messenger.channel_device, messenger.conversation, messenger.message,
  messenger.conversation_read, messenger.v_person_directory FROM PUBLIC;
REVOKE ALL ON FUNCTION messenger.message_soft_delete_only() FROM PUBLIC;

GRANT SELECT ON messenger.channel TO messenger_app;
GRANT SELECT, INSERT, DELETE ON messenger.channel_device TO messenger_app;
GRANT UPDATE (notify_level) ON messenger.channel_device TO messenger_app;
GRANT SELECT, INSERT ON messenger.conversation TO messenger_app;
GRANT UPDATE (last_message_at) ON messenger.conversation TO messenger_app;
GRANT SELECT, DELETE ON messenger.message TO messenger_app;                                  -- DELETE = 보관 기한 파기(M11)
GRANT INSERT (id, conversation_id, sender_kind, sender_device_id, sender_person_id, sender_account_id, sender_label,
              body, sensitive_confirmed, client_id, created_at, deleted_at) ON messenger.message TO messenger_app;  -- purge_after 빼고
GRANT UPDATE (body, deleted_at) ON messenger.message TO messenger_app;                       -- 작성자 삭제(본문만, 트리거가 한 방향만)
GRANT SELECT, INSERT ON messenger.conversation_read TO messenger_app;
GRANT UPDATE (last_read_at) ON messenger.conversation_read TO messenger_app;
GRANT SELECT ON messenger.v_person_directory TO messenger_app;

-- ── 기본 채널 4개와 각 채널의 대화방 한 줄. 어느 기기가 보는지(channel_device)는 관리 화면(S7, M12)에서 정함 ──────
INSERT INTO messenger.channel (key, name, post_policy, sort_order) VALUES
  ('notice', '공지', 'owner_desk', 0),
  ('desk', '데스크', 'all', 1),
  ('clinic', '진료실', 'all', 2),
  ('lab', '기공실', 'all', 3);
INSERT INTO messenger.conversation (kind, channel_id) SELECT 'channel', id FROM messenger.channel ORDER BY sort_order;

-- ── 백업: 운영 기록이라 NAS 백업에 포함(messenger 스키마 nas=true, 0010 그대로). 표 행은 기록용(structure_only 아님) ──────
INSERT INTO ops.backup_scope (kind, name, nas, nas_retention_days, structure_only, note) VALUES
  ('table', 'messenger.message', true, NULL, false,
   '메신저 메시지(텍스트, 환자 이름이 섞일 수 있음) — 운영 기록이라 NAS 암호화 백업 포함(0010 messenger nas=true). 보관 기한 purge_after 기본 90일(원장 확인 Q27), 지우기는 메신저(M11)');
