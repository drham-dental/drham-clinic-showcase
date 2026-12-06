-- 0016 시스템 알림(2026-10-24, 메신저 봇 합의): 다른 앱(재고·사무 등)이 메신저로 보내는 알림 한 건 = 한 줄.
-- (요청 이름은 0015_system_notice였으나 0015는 queue_align이 써서 0016)
--
-- - 다른 앱은 이 표에 직접 쓰지 않는다. 메신저 API(앱별 토큰 + HMAC 서명, Docker 내부망에서만)로 보내면
--   메신저 서버(messenger_app)가 넣는다. 그래서 권한은 messenger_app의 INSERT·SELECT·DELETE뿐, 다른 역할은 없음
--   (NAS 백업용 backup_reader는 pg_read_all_data로 모든 표를 읽음 — 다른 표와 같음).
-- - 같은 알림을 두 번 보내도 한 줄: UNIQUE(source, external_id) — 메신저는 INSERT … ON CONFLICT DO NOTHING.
-- - 읽음 표시 칸은 없다(읽음은 메신저 쪽 일반 메시지 방식).
-- - 환자 정보 없음 → NAS 백업 포함(ops.backup_scope). 보관 기간은 메신저 일반 메시지와 같고 지우는 일은 메신저 쪽 몫
--   (포털에는 메신저 메시지 보관 장치가 없음 — ADR 006 §6).
-- - 소유 규칙(ADR 006 §5): messenger 스키마의 표·역할·RLS는 포털 마이그레이션에서만 만든다.

CREATE TABLE messenger.system_notice (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source       text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_-]{0,31}$'),        -- 보낸 앱(inventory·office …)
  external_id  text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 200),    -- 보낸 앱 쪽 알림 번호(중복 막기)
  kind         text NOT NULL CHECK (length(btrim(kind)) BETWEEN 1 AND 40),     -- 알림 종류(예: stock_low)
  level        smallint NOT NULL DEFAULT 1 CHECK (level BETWEEN 0 AND 3),      -- 0 참고 · 1 보통 · 2 중요 · 3 긴급
  title        varchar(40) NOT NULL CHECK (length(btrim(title)) >= 1),
  body         varchar(300),
  target_type  text NOT NULL CHECK (target_type IN ('channel', 'role', 'staff')),
  target_value jsonb NOT NULL,                                                  -- 채널 이름·역할·직원 id 목록 등(메신저가 해석)
  link         text CHECK (link IS NULL OR length(link) <= 500),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT system_notice_source_external UNIQUE (source, external_id)
);
CREATE INDEX system_notice_created ON messenger.system_notice (created_at);
COMMENT ON TABLE messenger.system_notice IS
  '다른 앱 → 메신저 시스템 알림. 다른 앱은 직접 쓰지 않고 메신저 API(앱별 토큰+HMAC, Docker 내부망)로만. messenger_app만 INSERT·SELECT·DELETE. 읽음 칸 없음. NAS 백업 포함(환자 정보 없음), 보관은 메신저 일반 메시지와 같게(메신저 쪽)';

ALTER TABLE messenger.system_notice ENABLE ROW LEVEL SECURITY;
CREATE POLICY system_notice_messenger ON messenger.system_notice TO messenger_app USING (true) WITH CHECK (true);
REVOKE ALL ON messenger.system_notice FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON messenger.system_notice TO messenger_app;

INSERT INTO ops.backup_scope (kind, name, nas, nas_retention_days, structure_only, note) VALUES
  ('table', 'messenger.system_notice', true, NULL, false, '시스템 알림(다른 앱 → 메신저) — 환자 정보 없음, NAS 백업 포함(결정 2026-10-24). 보관 기간은 메신저 일반 메시지와 같음(메신저 쪽)');
