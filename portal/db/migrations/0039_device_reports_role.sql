-- 0039 지정 좌석의 수술일정 보기.
-- 0038은 다른 작업(업무망 출석, cursor/lan-attendance-205e)이 이미 쓴다. 번호가 겹치지 않게 0039.
-- core.account.role 에는 lab 를 넣지 않는다. 좌석(core.device)에만 수술일정 역할이 있다.
-- purpose(kiosk·desk·owner·station·display)는 바꾸지 않는다. 체어·대기실 TV·그 밖은 NULL.
-- 실패하면 이 파일 전체가 되돌아간다(migrate.ts 가 BEGIN/ROLLBACK). 이미 적용된 파일을 고치지 않는다.
--
-- 되돌릴 때(참고, 이 파일은 자동으로 실행하지 않음):
--   ALTER TABLE core.device DROP COLUMN reports_role;

ALTER TABLE core.device
  ADD COLUMN reports_role text;

ALTER TABLE core.device
  ADD CONSTRAINT device_reports_role_check
  CHECK (reports_role IS NULL OR reports_role IN ('lab', 'desk', 'staff'));

COMMENT ON COLUMN core.device.reports_role IS
  '수술일정(/reports/surgery)만 여는 좌석 역할. lab=기공실, desk=데스크, staff=진료실. NULL이면 원장 세션만. purpose와 별개. 계정 역할이 아니다';

-- 이름 한 글자까지 같은 기기만. 체어(체어 *), 대기실 TV, 그 밖은 비운다.
UPDATE core.device SET reports_role = 'lab' WHERE name = '기공실장 CAD PC';
UPDATE core.device SET reports_role = 'desk' WHERE name = '데스크 1번';
UPDATE core.device SET reports_role = 'staff' WHERE name = '진료실 1';
UPDATE core.device SET reports_role = 'staff' WHERE name = '진료실 2';
UPDATE core.device SET reports_role = 'staff' WHERE name = '진료실 3';
