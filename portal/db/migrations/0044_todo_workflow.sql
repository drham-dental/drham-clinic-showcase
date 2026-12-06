-- 0044 — 연결 할 일 (시안 A: 업무 하나 = 카드 하나).
-- 원본: dental-clinic-messenger 9cb111b8 docs/portal-schema/0044_todo_workflow.sql (PR #36, v0.2.25).
-- 본문은 0.2.23(46430ed, PR #34)과 같다. 포털 주석만 더했다.
-- 포털 0036_leave_proxy_flag 와 번호가 겹쳐 0036 후보를 쓰지 않는다.
-- 포털 최신(0043_nav_lab_on) 다음 번호. 이미 있으면 그대로 두고 시드만 채운다.
-- 포털에 todo_workflow 같은 옛 객체는 없다. 권한은 messenger_app 만(0031 할 일 표와 같은 꼴).
-- SECURITY DEFINER 함수는 만들지 않는다. 메신저는 이 표·chain_step 칸이 없으면 단계 기능만 숨기고 서버는 그대로 돈다.
-- 환자 이름 없음. NAS 백업은 데이터 포함(todo_task 와 같음. 구조만으로 빼지 않음).

CREATE TABLE IF NOT EXISTS messenger.todo_workflow (
  id     uuid PRIMARY KEY DEFAULT uuidv7(),
  key    text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9-]{1,40}$'),
  name   text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS messenger.todo_workflow_step (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  workflow_id      uuid NOT NULL REFERENCES messenger.todo_workflow (id),
  position         integer NOT NULL CHECK (position >= 1),
  title            text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 60),
  assignee_target  text NOT NULL CHECK (assignee_target IN ('requester', '원장', '기공사', '데스크', '진료실', '전체')),
  notify_requester boolean NOT NULL DEFAULT false,
  UNIQUE (workflow_id, position)
);

CREATE TABLE IF NOT EXISTS messenger.todo_workflow_run (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  workflow_id          uuid NOT NULL REFERENCES messenger.todo_workflow (id),
  started_by_device_id uuid REFERENCES core.device (id) ON DELETE SET NULL,
  requester_target     text NOT NULL CHECK (requester_target IN ('원장', '기공사', '데스크', '진료실', '전체')),
  note                 text NOT NULL DEFAULT '' CHECK (char_length(note) <= 60),
  status               text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'cancelled')),
  created_at           timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE messenger.todo_task ADD COLUMN IF NOT EXISTS run_id uuid;
ALTER TABLE messenger.todo_task ADD COLUMN IF NOT EXISTS chain_step integer;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'todo_task_run_id_fkey') THEN
    ALTER TABLE messenger.todo_task
      ADD CONSTRAINT todo_task_run_id_fkey
      FOREIGN KEY (run_id) REFERENCES messenger.todo_workflow_run (id) ON DELETE SET NULL;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS todo_task_one_run ON messenger.todo_task (run_id) WHERE run_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS messenger.todo_chain_event (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  task_id      uuid NOT NULL REFERENCES messenger.todo_task (id) ON DELETE CASCADE,
  position     integer NOT NULL CHECK (position >= 0),
  title        text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 60),
  actor_target text NOT NULL CHECK (actor_target IN ('requester', '원장', '기공사', '데스크', '진료실', '전체')),
  actor_label  text NOT NULL DEFAULT '' CHECK (char_length(actor_label) <= 40),
  note         text NOT NULL DEFAULT '' CHECK (char_length(note) <= 60),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, position)
);

INSERT INTO messenger.todo_workflow (key, name)
SELECT v.key, v.name FROM (VALUES
  ('supply-order', '재료 주문'),
  ('lab-order', '기공 의뢰'),
  ('repair', '수리 요청')
) AS v(key, name)
WHERE NOT EXISTS (SELECT 1 FROM messenger.todo_workflow w WHERE w.key = v.key);

INSERT INTO messenger.todo_workflow_step (workflow_id, position, title, assignee_target, notify_requester)
SELECT w.id, v.position, v.title, v.assignee, v.notify
  FROM (VALUES
    ('supply-order', 1, '주문하기', '원장', false),
    ('supply-order', 2, '수령확인하기', 'requester', true),
    ('lab-order', 1, '기공물 준비', '기공사', false),
    ('lab-order', 2, '도착, 장착 준비', 'requester', true),
    ('repair', 1, '처리', '원장', false),
    ('repair', 2, '수리 완료 확인', 'requester', true)
  ) AS v(key, position, title, assignee, notify)
  JOIN messenger.todo_workflow w ON w.key = v.key
 WHERE NOT EXISTS (
   SELECT 1 FROM messenger.todo_workflow_step s
    WHERE s.workflow_id = w.id AND s.position = v.position
 );

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['todo_workflow', 'todo_workflow_step', 'todo_workflow_run', 'todo_chain_event'] LOOP
    EXECUTE format('ALTER TABLE messenger.%I ENABLE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'messenger' AND tablename = t AND policyname = t || '_messenger'
    ) THEN
      EXECUTE format('CREATE POLICY %I ON messenger.%I TO messenger_app USING (true) WITH CHECK (true)', t || '_messenger', t);
    END IF;
    EXECUTE format('REVOKE ALL ON messenger.%I FROM PUBLIC', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON messenger.%I TO messenger_app', t);
  END LOOP;
END $$;

INSERT INTO ops.backup_scope (kind, name, nas, nas_retention_days, structure_only, note)
SELECT 'table', v.name, true, NULL, false, v.note
  FROM (VALUES
    ('messenger.todo_workflow', '연결 할 일 템플릿'),
    ('messenger.todo_workflow_step', '연결 할 일 단계'),
    ('messenger.todo_workflow_run', '연결 할 일 진행. 환자 이름 없음'),
    ('messenger.todo_chain_event', '연결 할 일 단계 이력. 환자 이름 없음')
  ) AS v(name, note)
 WHERE NOT EXISTS (SELECT 1 FROM ops.backup_scope b WHERE b.name = v.name);
