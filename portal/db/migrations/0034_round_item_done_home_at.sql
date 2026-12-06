-- 0034 원장 동선 진료 마무리·귀가 시각 + 오늘 동선 엑셀 준비
-- (2026-11-06 17:04–17:09 원장님: "원장 동선 귀가 처리 되면 7시 이후에 자동으로 엑셀파일 만들어주기
--  이름 / 진료 내용 / 접수시간 / 진료 마무리 시간 / 귀가 시간"; 메신저 docs/requests/rounds-done-home-export.md).
-- messenger_app 은 0031에서 round_item 표 단위 UPDATE → 열 GRANT 불필요.
--
-- 배포 순서 위험: 서버에 메신저 0.2.6이 돌고 있으면 V 체크 때 done만 바꾸고 done_at은 안 씀.
-- CHECK(done = (done_at IS NOT NULL))만 넣으면 0.2.6의 V 체크가 막힌다.
-- 그래서 BEFORE 트리거로 0.2.6도 done↔done_at을 맞추고, 그다음 CHECK를 건다.
-- 0.2.7은 done_at·home_at을 직접 쓰며 트리거와 겹쳐도 안전하다.

ALTER TABLE messenger.round_item
  ADD COLUMN done_at timestamptz,
  ADD COLUMN home_at timestamptz;

UPDATE messenger.round_item SET done_at = created_at WHERE done AND done_at IS NULL;

CREATE FUNCTION messenger.round_item_sync_done_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  -- 0.2.6 호환: done만 바뀌고 done_at이 비면 지금 시각으로 채움. 해제면 done_at·home_at 비움.
  IF NEW.done AND NEW.done_at IS NULL THEN
    NEW.done_at := COALESCE(OLD.done_at, now());
  ELSIF NOT NEW.done THEN
    NEW.done_at := NULL;
    NEW.home_at := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION messenger.round_item_sync_done_at() FROM PUBLIC;
CREATE TRIGGER round_item_sync_done_at
  BEFORE INSERT OR UPDATE OF done, done_at, home_at ON messenger.round_item
  FOR EACH ROW EXECUTE FUNCTION messenger.round_item_sync_done_at();

ALTER TABLE messenger.round_item
  ADD CONSTRAINT round_item_done_at_matches_done CHECK (done = (done_at IS NOT NULL)),
  ADD CONSTRAINT round_item_home_needs_done CHECK (home_at IS NULL OR done);

COMMENT ON COLUMN messenger.round_item.done_at IS '진료 마무리(V) 시각. 체크를 해제하면 NULL(0034, 메신저 0.2.7·0.2.6은 트리거가 맞춤)';
COMMENT ON COLUMN messenger.round_item.home_at IS '귀가 시각. 있으면 오늘 동선 목록에서 숨김(줄은 지우지 않음)(0034)';
COMMENT ON FUNCTION messenger.round_item_sync_done_at() IS
  '0034: done↔done_at 맞춤(0.2.6이 done만 쓸 때 CHECK 위반 방지). 0.2.7이 둘 다 쓰면 그대로 통과';
