-- 0014 같은 날 여러 명 쉬면 '안내'(2026-10-24 원장님 결정)
-- 신청 중 + 확정, 종일·반차를 모두 세어 이 인원 이상이면 달력·신청·승인 화면에 안내만 한다(막지 않음).
INSERT INTO core.setting (key, value, description) VALUES
  ('leave_overlap_notice_threshold', '2', '같은 날 쉬는 사람(신청 중 포함)이 이 인원 이상이면 안내만 표시(막지 않음), 2026-10-24 원장님')
ON CONFLICT (key) DO NOTHING;
