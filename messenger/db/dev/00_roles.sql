-- [개발 DB 전용] 포털 마이그레이션이 전제로 하는 DB 역할(클러스터 단위)을 만든다.
-- 운영에서는 포털 설치 과정이 만든다. 이 파일은 운영에 적용하지 않는다.
-- 이름은 docs/portal-schema 사본에 나오는 것 그대로. messenger_app 의 비밀번호는 스크립트가 .env 의 DB_PASSWORD 로 정한다.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_login', 'r_owner', 'r_desk', 'r_staff', 'r_display', 'ops_writer', 'backup_reader', 'messenger_app'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
  -- 마이그레이션을 돌리는 역할(포털과 같이 표·뷰·함수의 주인). 0022부터 사본이 OWNER TO migrator 를 직접 쓴다.
  -- 포털처럼 슈퍼유저·역할 만들기 권한이 없다 — 개발 DB도 마이그레이션을 이 역할로 돌려(reset-dev-db.ts) 운영과 같은 주인·권한으로 시험한다.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migrator') THEN
    CREATE ROLE migrator NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB;
  END IF;
END $$;

-- 대기실 TV 경로: messenger_app 은 r_display 의 멤버(INHERIT FALSE, SET TRUE) — 포털 0018·bootstrap.ts와 같은 옵션.
-- 평소에는 r_display 권한이 없고, TV 화면을 만들 때만 SET LOCAL ROLE r_display 로 messenger.v_queue_display 하나만 읽는다
-- (apps/server/src/db.ts readDisplayQueue). 역할 멤버십은 클러스터 단위라 마이그레이션이 아니라 여기(운영은 bootstrap.ts)서 준다.
-- 0018 은 이 멤버십이 맞는지 확인만 하고, 틀리면 중단한다. 이미 있으면 옵션만 고친다(PG16+).
GRANT r_display TO messenger_app WITH INHERIT FALSE, SET TRUE;

-- core 권한 회수(messenger_session·is_portal_admin 실행, v_staff_directory 읽기, core USAGE)는 DB 단위라
-- 포털 0018 사본이 개발 DB에도 그대로 적용한다. 메신저 서버는 core 를 읽지 않는다(세션 확인은 포털 introspect).
-- 시드·개발 스크립트는 관리자(postgres)로 돈다.
