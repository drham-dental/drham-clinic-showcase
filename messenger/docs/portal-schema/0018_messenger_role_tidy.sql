-- 0018 메신저 역할 정리(2026-10-24, ADR 006 §8).
--
-- 1. 대기실 TV 경로: messenger_app은 r_display의 멤버(INHERIT FALSE, SET TRUE). 평소에는 r_display 권한이 없고,
--    TV 화면을 만들 때만 SET [LOCAL] ROLE r_display 로 messenger.v_queue_display(가린 이름·오늘 것만)를 읽는다.
--    SET ROLE 동안에는 messenger_app 자기 권한이 빠지므로 r_display가 읽는 것(그 뷰 하나)만 읽힌다.
--    역할 멤버십은 DB가 아니라 클러스터 단위이고 migrator는 NOCREATEROLE이라 r_display를 줄 수 없다
--    → db/src/bootstrap.ts(관리자, install.sh·update.sh가 매번 실행)가 준다. 여기서는 맞게 되어 있는지 확인만 하고, 아니면 중단한다.
-- 2. 최소 권한: 메신저는 이제 포털 내부 세션 확인(POST /internal/session/introspect, ADR 006 §7)만 쓴다.
--    core 함수·뷰를 직접 부를 이유가 없으니 거둔다. 함수·뷰 자체는 남긴다(지우지 않음 — 0017 규칙 공유·호환용, 지금 부르는 역할 없음).

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_auth_members am
    WHERE am.roleid = 'r_display'::regrole AND am.member = 'messenger_app'::regrole AND am.set_option AND NOT am.inherit_option
  ) THEN
    RAISE EXCEPTION '0018: messenger_app에 r_display(INHERIT FALSE, SET TRUE)가 없습니다. 먼저 관리자로 "node db/src/cli.ts bootstrap"을 실행하세요(install.sh·update.sh가 함께 실행).';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members am
    WHERE am.member = 'messenger_app'::regrole AND (am.inherit_option OR am.admin_option OR am.roleid <> 'r_display'::regrole)
  ) THEN
    RAISE EXCEPTION '0018: messenger_app의 역할 멤버십이 예상과 다릅니다(r_display 하나, INHERIT FALSE, ADMIN 없음이어야 함).';
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION core.messenger_session(bytea) FROM messenger_app;
REVOKE EXECUTE ON FUNCTION core.is_portal_admin(bytea) FROM messenger_app;
REVOKE SELECT ON core.v_staff_directory FROM messenger_app;
-- core에 남은 messenger_app 권한이 없으므로 스키마 사용권도 거둔다
REVOKE USAGE ON SCHEMA core FROM messenger_app;

COMMENT ON FUNCTION core.messenger_session(bytea) IS '0008 메신저 세션 확인(호환용으로 남김). 0018부터 messenger_app 실행 권한 없음 — 메신저는 포털 POST /internal/session/introspect 사용';
COMMENT ON FUNCTION core.is_portal_admin(bytea) IS '원장 계정(첫 설치 완료) 세션이면 true(호환용으로 남김). 0018부터 messenger_app 실행 권한 없음 — 메신저 관리자 판단은 introspect 응답의 is_portal_admin';
COMMENT ON VIEW core.v_staff_directory IS '직원 디렉터리(id·이름·직무·재직 여부, 읽기 전용). 0018부터 messenger_app 읽기 권한 없음 — 부르는 역할 없음';
