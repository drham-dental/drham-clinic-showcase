-- 0047 대기 순번·출퇴근이 바뀔 때 알림. 화면이 주기적으로 다시 읽지 않게, 행이 바뀔 때만 알린다.
-- 알림 내용에는 환자 이름·직원 이름을 넣지 않는다. 화면은 알림을 받으면 기존 읽기 경로로 다시 읽는다.
-- messenger.queue_entry 는 메신저가 넣고 고친다. attendance.punch 는 추가만, 취소는 punch_cancel 추가.
-- 다시 실행해도 같다. 실패하면 이 파일 전체가 되돌아간다.

CREATE OR REPLACE FUNCTION messenger.notify_queue_changed() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_notify('dental_queue', '');
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION messenger.notify_queue_changed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION messenger.notify_queue_changed() TO messenger_app;

DROP TRIGGER IF EXISTS queue_entry_live ON messenger.queue_entry;
CREATE TRIGGER queue_entry_live
  AFTER INSERT OR UPDATE OR DELETE ON messenger.queue_entry
  FOR EACH STATEMENT EXECUTE FUNCTION messenger.notify_queue_changed();

CREATE OR REPLACE FUNCTION attendance.notify_punch_changed() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_notify('dental_attendance', '');
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION attendance.notify_punch_changed() FROM PUBLIC;
-- record_punch·cancel_punch 는 SECURITY DEFINER(함수 주인)로 행을 넣는다. 주인 권한으로 실행된다.
-- 앱 역할이 직접 넣는 시험·나중 경로도 알림이 나가게 실행 권한을 준다.
GRANT EXECUTE ON FUNCTION attendance.notify_punch_changed() TO app_login;

DROP TRIGGER IF EXISTS punch_live ON attendance.punch;
CREATE TRIGGER punch_live
  AFTER INSERT ON attendance.punch
  FOR EACH STATEMENT EXECUTE FUNCTION attendance.notify_punch_changed();

DROP TRIGGER IF EXISTS punch_cancel_live ON attendance.punch_cancel;
CREATE TRIGGER punch_cancel_live
  AFTER INSERT ON attendance.punch_cancel
  FOR EACH STATEMENT EXECUTE FUNCTION attendance.notify_punch_changed();
