-- 0035 시스템 알림 본문 백업 제외(구조만).
-- 보고서 문구가 messenger.system_notice.body 에 들어갈 수 있게 되었다(2026-11-09).
-- 0016은 '환자 정보 없음'이라 데이터까지 NAS 백업에 넣었으나, 이제는 대기 순번·공지와 같이
-- 표 구조만 두고 행 내용은 pg_dump --exclude-table-data 로 뺀다.
--
-- 복원(정직하게):
--   - 이 마이그레이션은 서버에 있는 행을 DELETE 하지 않는다. 지우기는 여전히 메신저 쪽이다.
--   - 이미 NAS에 있는 예전 백업 파일은 지우거나 고치지 않는다. 그 파일을 복원하면 그 파일에 들어 있던 행이 돌아온다.
--   - 이 변경 이후 pg_dump(ops.pg_dump_args, --exclude-table-data)를 pg_restore 하면 표는 생기고 행은 0이다.
--     빠져 있던 본문은 되살아나지 않는다. ops.backup_checks()는 구조만인 표를 행 수에서 빼므로
--     확인표가 맞아도 이 본문이 복원됐다는 뜻은 아니다.
--   - messenger.notice · messenger.notice_ack(공지, 0023)의 구조만 복원은 바꾸지 않는다. 클라우드 칸은 없다(0010).

UPDATE ops.backup_scope
SET structure_only = true,
    note = '시스템 알림 — 본문에 보고서 문구가 들어갈 수 있어 NAS 백업은 구조만(데이터 제외, 0035). 서버의 행과 예전 NAS 백업 파일은 지우지 않음. 공지(messenger.notice) 복원과는 별개.'
WHERE kind = 'table' AND name = 'messenger.system_notice';

ALTER TABLE ops.backup_scope ADD CONSTRAINT system_notice_structure_only
  CHECK (name <> 'messenger.system_notice' OR structure_only);

COMMENT ON TABLE messenger.system_notice IS
  '다른 앱 → 메신저 시스템 알림. 다른 앱은 직접 쓰지 않고 메신저 API로만. messenger_app만 INSERT·SELECT·DELETE. 읽음 칸 없음. NAS 백업은 구조만(0035 — 본문에 보고서 문구 가능, 행은 서버에 남김). 공지(messenger.notice)와 다름. 예전 NAS 백업 파일은 지우지 않음.';
