-- 0051 직원 PIN 종류(리뷰 수정 1차 PR-4, 확인표 7, 2026-11-26 원장 결정).
-- 기본·초기 PIN은 숫자 4자리(digit4). 직원이 원하면 숫자 6자리(digit6) 또는 영문+숫자 섞어 6~12자(alnum)로 바꾼다.
-- 로그인·키오스크는 이름을 고른 뒤 이 종류에 맞는 자판(숫자 4칸·6칸, 영문 자판)을 보여 준다. 형식 규칙은 packages/security/src/pin-rules.ts.
-- - 지금까지의 PIN은 모두 숫자 4자리였으므로(2026-10-28부터 4자리) 기본값 digit4 로 채운다.
-- - 본인 PIN 변경 함수가 종류도 함께 저장한다(옛 한 칸짜리 함수는 지운다 — 종류가 어긋난 채 남지 않게).
-- - 원장이 PIN을 초기화하면 앱이 digit4 로 되돌린다(새 무작위 4자리).
-- 앞으로만 진행. 기존 마이그레이션은 고치지 않는다.

ALTER TABLE core.account
  ADD COLUMN pin_kind text NOT NULL DEFAULT 'digit4' CHECK (pin_kind IN ('digit4', 'digit6', 'alnum'));
COMMENT ON COLUMN core.account.pin_kind IS '직원 PIN 종류: digit4(숫자 4자리, 기본·초기) | digit6(숫자 6자리) | alnum(영문+숫자 6~12자). 로그인·키오스크 자판을 정한다';

DROP FUNCTION core.change_own_pin(text);
CREATE FUNCTION core.change_own_pin(p_pin_hash text, p_pin_kind text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, core AS $$
BEGIN
  IF p_pin_hash !~ '^\$argon2id\$' THEN RAISE EXCEPTION 'PIN 해시 형식이 아닙니다.' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_pin_kind IS NULL OR p_pin_kind NOT IN ('digit4', 'digit6', 'alnum') THEN
    RAISE EXCEPTION 'PIN 종류가 올바르지 않습니다.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE core.account SET pin_hash = p_pin_hash, pin_kind = p_pin_kind, pin_is_initial = false, failed_attempts = 0
  WHERE id = core.current_account_id() AND role = 'staff' AND disabled_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '본인 직원 계정만 PIN을 바꿀 수 있습니다.' USING ERRCODE = 'insufficient_privilege'; END IF;
END $$;
REVOKE ALL ON FUNCTION core.change_own_pin(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.change_own_pin(text, text) TO r_staff;
