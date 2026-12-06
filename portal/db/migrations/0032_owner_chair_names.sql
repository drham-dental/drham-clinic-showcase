-- 0032 원장 기기 화면에서 체어 이름 고르기(2026-11-02 원장님 승인 "기기 자리 이름 바꾸기 버튼").
-- 메신저가 체어 PC를 알아보려면 core.device.location 이 messenger.todo_setting 'chairs' 값과 똑같아야 한다.
-- 포털 역할엔 messenger.todo_setting 권한이 없으므로, 체어 이름 배열만 내보내는 읽기 전용 뷰를 r_owner에게만 준다.
CREATE VIEW messenger.v_chair_names WITH (security_barrier) AS
  SELECT value AS chairs FROM messenger.todo_setting WHERE key = 'chairs';
COMMENT ON VIEW messenger.v_chair_names IS '체어 이름 배열(todo_setting chairs)만 — 원장 기기 화면의 자리 고르기용(0032). r_owner 읽기 전용';
REVOKE ALL ON messenger.v_chair_names FROM PUBLIC;
GRANT SELECT ON messenger.v_chair_names TO r_owner;
