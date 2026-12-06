-- 0053 연차 표시 단일 원천(리뷰 수정 1차 PR-3, 확인표 6).
--
-- 1) 한 통장 기록은 한 번만 정정한다: leave.ledger.reverses_id 에 UNIQUE(0003:100 은 참조만 있고 중복을 막지 않았다).
--    대조(앱 services/reconcile.ts, 엔진 planLedgerReconcile)가 같은 기록을 두 번 되돌리려 하면 DB 가 거부한다.
--    이미 중복이 있으면 이 마이그레이션은 쉬운 말로 멈춘다(지우거나 고치지 않는다 — 원장 확인 필요).
-- 2) 휴일 원천 통합: core.calendar_day(공휴일·치과 휴진·제62조 대체일)와 core.kr_public_holiday(공식·임시 공휴일)를
--    합친 core.closed_day 하나를 연차 소정근로일·보상반차 자격·진료일수가 같이 읽는다.
--    kind: public_holiday(두 표 어느 쪽이든) | clinic_closed | art62_substitution. 같은 날이 두 표에 다 있으면 calendar_day 쪽 한 줄.
--    - 연차 계산: public_holiday·clinic_closed 를 소정근로일에서 뺀다. art62_substitution 은 그날 연차를 쓰는 날이라 근로일 그대로.
--    - 보상반차: 그 주에 public_holiday·clinic_closed·art62_substitution 이 있으면 넣을 수 없다(모두 '쉬는 날'이 있는 주).
-- 앞으로만 진행. 기존 마이그레이션은 고치지 않는다.

DO $$
BEGIN
  IF EXISTS (SELECT reverses_id FROM leave.ledger WHERE reverses_id IS NOT NULL GROUP BY reverses_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION '연차 통장에 같은 기록을 두 번 정정한 줄이 있습니다. 원장 확인이 필요합니다(SELECT reverses_id, count(*) FROM leave.ledger GROUP BY 1 HAVING count(*) > 1).'
      USING ERRCODE = 'unique_violation';
  END IF;
END $$;
CREATE UNIQUE INDEX ledger_reverses_once ON leave.ledger (reverses_id) WHERE reverses_id IS NOT NULL;

CREATE VIEW core.closed_day AS
  SELECT c.day, c.kind, c.name, 'calendar_day'::text AS source
  FROM core.calendar_day c
  UNION ALL
  SELECT h.day, 'public_holiday'::text, h.name, 'kr_public_holiday'::text
  FROM core.kr_public_holiday h
  WHERE NOT EXISTS (SELECT 1 FROM core.calendar_day c WHERE c.day = h.day);
COMMENT ON VIEW core.closed_day IS '쉬는 날 한 곳: calendar_day(공휴일·휴진·제62조 대체일) + kr_public_holiday(공식·임시 공휴일). 연차·보상반차·진료일수가 같이 읽는다(0053)';
GRANT SELECT ON core.closed_day TO r_owner, r_desk, r_staff, app_login;
