-- 0042 직종을 치과의사·치과기공사·치과위생사·간호조무사·코디네이터·없음 으로 좁힌다.
-- 데스크·실장·진료 보조·소독 보조 등 목록에 없는 값은 없음. 치과의사·기공사·위생사의 짧은 이름만 맞춘다.
--
-- 되돌릴 때(참고, 이 파일은 자동으로 실행하지 않음):
--   ALTER TABLE core.staff DROP CONSTRAINT staff_job_title_known;

UPDATE core.staff
SET job_title = CASE btrim(job_title)
  WHEN '치과의사' THEN '치과의사'
  WHEN '의사' THEN '치과의사'
  WHEN '원장' THEN '치과의사'
  WHEN '치과기공사' THEN '치과기공사'
  WHEN '기공사' THEN '치과기공사'
  WHEN '치과위생사' THEN '치과위생사'
  WHEN '위생사' THEN '치과위생사'
  WHEN '간호조무사' THEN '간호조무사'
  WHEN '코디네이터' THEN '코디네이터'
  WHEN '없음' THEN '없음'
  ELSE '없음'
END
WHERE btrim(job_title) NOT IN ('치과의사', '치과기공사', '치과위생사', '간호조무사', '코디네이터', '없음');

ALTER TABLE core.staff DROP CONSTRAINT IF EXISTS staff_job_title_known;
ALTER TABLE core.staff
  ADD CONSTRAINT staff_job_title_known
  CHECK (job_title IN ('치과의사', '치과기공사', '치과위생사', '간호조무사', '코디네이터', '없음'));

COMMENT ON COLUMN core.staff.job_title IS '직종: 치과의사·치과기공사·치과위생사·간호조무사·코디네이터·없음. 데스크·실장은 직종이 아니다';
