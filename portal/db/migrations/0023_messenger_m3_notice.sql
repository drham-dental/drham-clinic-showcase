-- 0023 메신저 M3 공지·공지 확인(2026-10-27, 메신저 봇 요청 — dental-clinic-messenger feature/m3-notice 25dd136
--      db/dev/m3-portal-request.md·m3_notice_draft.sql). 소유 규칙(ADR 006 §5): messenger 스키마의 표·역할·RLS는 포털
--      마이그레이션에서만 만든다. 메신저는 이 파일 사본을 docs/portal-schema 에 받고 초안을 지운다. 0021/0022와 같은 꼴
--      (주인 migrator, RLS messenger_app 정책, PUBLIC 회수, 칸 단위 권한).
--
-- 번호(원장 2026-10-27: 공지를 서버 잠금보다 먼저, 따로 낸다): 처음 초안은 0024(0023은 feat/server-lockdown 몫)였으나
--   실행기는 이미 적용한 마지막 번호보다 작은 새 파일을 거부하므로 공지를 0023으로 당긴다. 서버 잠금의 dentweb 스키마는
--   0024로 바꿔 뒤따른다(feat/server-lockdown-r2). 메신저 docs/portal-schema 사본도 0023 이름으로 받는다.
--
-- 근거(Concept 4.3·8.2·13장 '공지 확인', Design S6, 원장 2026-10-26 답): 공지는 고치지 않고 새로 올린 뒤 옛 공지를 내린다
--   (replaces_id로 이어 둠). 확인은 기기 단위("n대 중 n대"). 작성·고정·내리기는 원장·데스크 개인 로그인(메신저 서버가 정함).
--   보관은 내린 뒤 1년(purge_after, 트리거). '# 공지' 채널(0021)은 채팅용으로 그대로.
--   author_label = 올릴 때의 표시 이름(0022 messenger.v_person_directory.display_name). author_person_id = staff_id
--   (직원 없는 원장은 account_id — 0021 v_person_directory.person_id와 같은 뜻). author_*는 message.sender_*처럼 기록용(외래키 없음).
--
-- 요청과 다르게 한 것(포털 규칙·보안 쪽으로 — ADR 006 §10):
--   1. 내릴 때 archived_at은 트리거가 DB 시각(now())으로 정한다(메신저가 보낸 값은 무시). 메신저가 미래·과거 시각을 넣어
--      보관 기한(purge_after = archived_at + 1년)을 늘리거나 줄이지 못하게. 메신저는 SET archived_at = now() 그대로 쓰면 된다.
--   2. messenger_app DELETE는 RLS로 보관 기한이 지난 행만(purge_after <= now()). 요청한 지우기(M11, DELETE … WHERE
--      purge_after <= now())는 그대로 되고, 게시 중·보관 중 공지는 지워지지 않는다(조용히 0행). 그래서 정책을 명령별로 나눈다.
--   3. notice_ack INSERT는 칸 단위(notice_id, device_id) — acked_at은 늘 DB 기본값(now()). (요청은 표 전체 INSERT)
--   4. CHECK replaces_id <> id(자기 자신을 대신하지 않음).

-- ── 공지 ───────────────────────────────────────────────────
CREATE TABLE messenger.notice (
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  title                  text NOT NULL CHECK (title = btrim(title) AND char_length(title) BETWEEN 1 AND 40),
  body                   text NOT NULL CHECK (length(btrim(body)) >= 1 AND char_length(body) <= 1000),
  pinned                 boolean NOT NULL DEFAULT false,                          -- 상단 고정
  author_device_id       uuid NOT NULL,                                           -- 올린 기기(기록용, 외래키 없음 — message와 같음)
  author_person_id       uuid NOT NULL,                                           -- staff_id(직원 없는 원장은 account_id)
  author_account_id      uuid NOT NULL,                                           -- 책임 기록(포털 계정)
  author_label           text NOT NULL CHECK (length(btrim(author_label)) BETWEEN 1 AND 40), -- 올릴 때의 표시 이름(0022 display_name)
  sensitive_confirmed    boolean NOT NULL DEFAULT false,                          -- 전화·주민번호 형태 경고를 보고도 올림
  client_id              uuid,                                                    -- 같은 전송이 두 번 와도 한 건
  replaces_id            uuid REFERENCES messenger.notice (id) ON DELETE SET NULL, -- 이 공지가 대신하는 옛 공지
  created_at             timestamptz NOT NULL DEFAULT now(),
  archived_at            timestamptz,                                             -- 내린 시각(되돌리지 않음, 트리거가 now())
  archived_by_account_id uuid,
  purge_after            timestamptz,                                             -- 보관 기한 = 내린 뒤 1년(트리거). 게시 중 NULL. 메신저는 못 씀
  CONSTRAINT notice_not_self CHECK (replaces_id IS NULL OR replaces_id <> id),
  CONSTRAINT notice_archived_after_created CHECK (archived_at IS NULL OR archived_at >= created_at),
  CONSTRAINT notice_archived_by CHECK ((archived_at IS NULL) = (archived_by_account_id IS NULL)),
  CONSTRAINT notice_archived_unpinned CHECK (archived_at IS NULL OR NOT pinned),
  CONSTRAINT notice_archived_purge CHECK ((archived_at IS NULL) = (purge_after IS NULL))
);
CREATE UNIQUE INDEX notice_client ON messenger.notice (client_id) WHERE client_id IS NOT NULL;
CREATE INDEX notice_live ON messenger.notice (pinned DESC, created_at DESC) WHERE archived_at IS NULL;
CREATE INDEX notice_archived ON messenger.notice (archived_at DESC) WHERE archived_at IS NOT NULL;
CREATE INDEX notice_purge ON messenger.notice (purge_after) WHERE purge_after IS NOT NULL;
CREATE INDEX notice_replaces ON messenger.notice (replaces_id) WHERE replaces_id IS NOT NULL;  -- ON DELETE SET NULL 찾기
COMMENT ON TABLE messenger.notice IS
  '메신저 공지(0023, S6). 고치지 않음 — 새로 올리고 옛 공지를 내림(replaces_id, 원장 2026-10-26). 작성·고정·내리기는 원장·데스크 개인 로그인(메신저 서버가 판단). 내린 뒤 1년 보관(purge_after, 트리거) — 지우기는 메신저(M11, 기한 지난 행만). NAS 백업은 구조만(데이터 제외, 원장 2026-10-27)';
COMMENT ON COLUMN messenger.notice.purge_after IS
  '보관 기한 = archived_at + 1년(트리거 messenger.notice_guard, Concept 8.2). 게시 중 NULL. messenger_app은 INSERT·UPDATE 권한 없음, DELETE는 purge_after <= now()인 행만(RLS)';

-- 고칠 수 있는 것: 게시 중일 때 고정 켜기·끄기, 내리기(한 번, 고정도 함께 풀림). 그 밖은 거부(check_violation → 메신저 409).
CREATE FUNCTION messenger.notice_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.author_device_id IS DISTINCT FROM OLD.author_device_id OR NEW.author_person_id IS DISTINCT FROM OLD.author_person_id
     OR NEW.author_account_id IS DISTINCT FROM OLD.author_account_id OR NEW.author_label IS DISTINCT FROM OLD.author_label
     OR NEW.sensitive_confirmed IS DISTINCT FROM OLD.sensitive_confirmed OR NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.replaces_id IS DISTINCT FROM OLD.replaces_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    -- 예외: 옛 공지가 지워져 replaces_id가 NULL이 되는 것(ON DELETE SET NULL)만 허용
    IF NOT (NEW.replaces_id IS NULL AND OLD.replaces_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM messenger.notice o WHERE o.id = OLD.replaces_id)
            AND (NEW.id, NEW.title, NEW.body, NEW.author_device_id, NEW.author_person_id, NEW.author_account_id,
                 NEW.author_label, NEW.sensitive_confirmed, NEW.client_id, NEW.created_at)
                IS NOT DISTINCT FROM
                (OLD.id, OLD.title, OLD.body, OLD.author_device_id, OLD.author_person_id, OLD.author_account_id,
                 OLD.author_label, OLD.sensitive_confirmed, OLD.client_id, OLD.created_at)) THEN
      RAISE EXCEPTION '공지는 고칠 수 없습니다. 새 공지를 올리고 옛 공지를 내려 주세요.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.archived_at IS NOT NULL THEN
    IF NEW.archived_at IS DISTINCT FROM OLD.archived_at OR NEW.archived_by_account_id IS DISTINCT FROM OLD.archived_by_account_id
       OR NEW.pinned IS DISTINCT FROM OLD.pinned OR NEW.purge_after IS DISTINCT FROM OLD.purge_after THEN
      RAISE EXCEPTION '내린 공지는 바꿀 수 없습니다.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.archived_at IS NOT NULL THEN
    NEW.archived_at := now();                               -- DB 시각(보관 기한을 메신저가 늘리거나 줄이지 못함)
    NEW.pinned := false;
    NEW.purge_after := NEW.archived_at + interval '1 year';
  ELSIF NEW.purge_after IS NOT NULL THEN
    RAISE EXCEPTION '게시 중인 공지에는 보관 기한이 없습니다.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION messenger.notice_guard() FROM PUBLIC;
CREATE TRIGGER notice_guard BEFORE UPDATE ON messenger.notice FOR EACH ROW EXECUTE FUNCTION messenger.notice_guard();

-- ── 공지 확인(기기 단위) ───────────────────────────────────────
-- device_id → core.device 외래키(0021 channel_device와 같이, 검사는 참조 표 주인 권한 — messenger_app에 core 권한 없음). 한 기기 한 번.
CREATE TABLE messenger.notice_ack (
  notice_id uuid NOT NULL REFERENCES messenger.notice (id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES core.device (id) ON DELETE CASCADE,
  acked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notice_id, device_id)
);
CREATE INDEX notice_ack_device ON messenger.notice_ack (device_id);
COMMENT ON TABLE messenger.notice_ack IS
  '메신저 공지 확인(0023, 기기 단위 — Concept 13장 "공지 확인 | 공지, 기기, 시각"). 개인별 확인은 이후(14.2). 넣기만(고치지 않음), 공지를 지우면 같이 지워짐(CASCADE). NAS 백업은 구조만(공지와 같이)';

-- ── 권한·RLS(0021과 같은 꼴, DELETE만 보관 기한 지난 행) ─────────────────
ALTER TABLE messenger.notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE messenger.notice_ack ENABLE ROW LEVEL SECURITY;
CREATE POLICY notice_messenger_select ON messenger.notice FOR SELECT TO messenger_app USING (true);
CREATE POLICY notice_messenger_insert ON messenger.notice FOR INSERT TO messenger_app WITH CHECK (true);
CREATE POLICY notice_messenger_update ON messenger.notice FOR UPDATE TO messenger_app USING (true) WITH CHECK (true);
CREATE POLICY notice_messenger_purge ON messenger.notice FOR DELETE TO messenger_app USING (purge_after <= now());
CREATE POLICY notice_ack_messenger ON messenger.notice_ack TO messenger_app USING (true) WITH CHECK (true);
REVOKE ALL ON messenger.notice, messenger.notice_ack FROM PUBLIC;

GRANT SELECT, DELETE ON messenger.notice TO messenger_app;                                   -- DELETE = 보관 기한 파기(M11)
GRANT INSERT (id, title, body, pinned, author_device_id, author_person_id, author_account_id, author_label,
              sensitive_confirmed, client_id, replaces_id) ON messenger.notice TO messenger_app;  -- created_at·archived_*·purge_after 빼고
GRANT UPDATE (pinned, archived_at, archived_by_account_id) ON messenger.notice TO messenger_app;
GRANT SELECT ON messenger.notice_ack TO messenger_app;
GRANT INSERT (notice_id, device_id) ON messenger.notice_ack TO messenger_app;                  -- acked_at은 늘 now()

-- ── 백업: 구조만(데이터 제외) — 원장 2026-10-27 ──────────────────────────
-- 내린 공지는 NAS 백업이 필요 없다(내린 공지는 비식별해 매뉴얼로 옮겨 정리). pg_dump는 행 조건(WHERE)으로 일부 행만 뜰 수
-- 없고, 게시 중인 행만 따로 COPY해 넣으면 백업 형식·restore.sh·복원 시험·확인표를 모두 바꿔야 하며 게시 중 공지가 내린 공지를
-- replaces_id로 가리키면 복원 때 외래키가 깨진다. 그래서 공지·공지 확인 표 모두 대기 순번(0012)과 같이 '구조만'으로 둔다
-- (ops.pg_dump_args() → --exclude-table-data, ops.backup_checks() 행 수에서도 빠짐). 복원하면 공지는 비어 있고 다시 올린다.
-- 보관 기한(purge_after = 내린 뒤 1년, 트리거)은 그대로 — 서버 DB 안 보관만 정하고 백업과는 무관.
INSERT INTO ops.backup_scope (kind, name, nas, nas_retention_days, structure_only, note) VALUES
  ('table', 'messenger.notice', true, NULL, true,
   '메신저 공지 — NAS 백업에는 구조만, 데이터 제외(원장 2026-10-27: 내린 공지는 백업하지 않고 비식별해 매뉴얼로). 내린 뒤 1년 보관(purge_after), 지우기는 메신저(M11)'),
  ('table', 'messenger.notice_ack', true, NULL, true,
   '메신저 공지 확인(기기 단위) — 공지와 같이 NAS 백업에는 구조만, 데이터 제외(원장 2026-10-27)');
ALTER TABLE ops.backup_scope ADD CONSTRAINT notice_structure_only
  CHECK (name NOT IN ('messenger.notice', 'messenger.notice_ack') OR structure_only);
