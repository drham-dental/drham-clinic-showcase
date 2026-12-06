// 포털 확인 결과 → 메신저 화면 모드. 원장님 결정(2026-10-24 22:08~22:14, docs/portal-reference/README.md '로그인 구조 확정').
//   - kind:'person'(개인 로그인) → 개인 모드: 데스크·원장실은 물론 체어·진료실 PC에서 PIN 로그인했을 때도. 상단 "근무자: ○○",
//     보낸 사람은 이름, 직원 1:1 대화는 이때만.
//   - kind:'device' + station(체어·진료실·상담실 PC, 공용 상태) → 장소 모드: 보낸 사람은 자리 이름, 자기 자리로 온 것·장소/팀 대화방만.
//   - kind:'device' + display(대기실 TV) → 표시 전용 — 가린 대기 현황만.
//   - 출퇴근 태블릿(kiosk)의 개인 세션: 메신저를 쓰지 않는다.
import type { DevicePurpose, PortalSession, VerifyResult } from './session-verifier.js';

export type MessengerMode = 'place' | 'person' | 'display';

export type MessengerContext = {
  mode: MessengerMode;
  /** 화면 위쪽에 보이는 장소 이름 */
  placeLabel: string;
  devicePurpose: DevicePurpose;
  deviceId: string;
  /** 포털이 준 기기 위치 그대로(앞뒤 공백만 뺌, 없으면 null). 체어 PC 는 '1번'처럼 체어 이름 */
  location?: string | null;
  /** 사람 세션(TV 는 null) */
  session: PortalSession | null;
};

/**
 * 포털이 이름을 주지 않는 원장 세션(직원에 연결되지 않은 원장 계정)의 이름. 포털 0022 사람 목록의 기본 표시 이름과 같다
 * (원장님 2026-10-25: 원장 두 분은 '대표원장'·'보존과 원장' — 다른 이름은 포털 표시 라벨로 정한다)
 */
export const OWNER_DEFAULT_NAME = '대표원장';

const DEFAULT_PLACE: Record<Exclude<DevicePurpose, 'kiosk'>, string> = {
  desk: '데스크',
  owner: '원장실',
  station: '공용 PC',
  display: '대기실',
};

/** 메신저를 쓸 수 없는 기기(kiosk)면 null */
export function toContext(result: Exclude<VerifyResult, { kind: 'inactive' }>): MessengerContext | null {
  if (result.kind === 'device') {
    const d = result.device;
    return {
      mode: d.devicePurpose === 'display' ? 'display' : 'place',
      placeLabel: d.location?.trim() || DEFAULT_PLACE[d.devicePurpose],
      devicePurpose: d.devicePurpose,
      deviceId: d.deviceId,
      location: d.location?.trim() || null,
      session: null,
    };
  }
  const s = result.session;
  if (s.devicePurpose === 'kiosk' || s.devicePurpose === 'display') return null;
  return { mode: 'person', placeLabel: s.location?.trim() || DEFAULT_PLACE[s.devicePurpose], devicePurpose: s.devicePurpose, deviceId: s.deviceId, location: s.location?.trim() || null, session: s };
}
