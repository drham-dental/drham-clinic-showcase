// 지금 메신저를 보는 쪽(viewer) — 포털 세션 확인 결과(MessengerContext)를 대화 규칙에 맞게 바꾼다.
//   공용 상태(장소 모드): 자리(device_id)로만. 보낸 사람 표시는 자리 이름. 1:1 대화 없음.
//   개인 로그인: 사람(person_id = staff_id, 직원에 연결되지 않은 원장 계정은 account_id) + 지금 앉은 자리(device_id).
//     보낸 사람 표시는 이름. 자기 자리로 온 대화도 본다(원장실이 로그아웃 중 받은 메시지 → 다음 로그인 때 보임).
import { OWNER_DEFAULT_NAME, type MessengerContext } from '../auth/context.js';

export type Party = { kind: 'place' | 'person'; id: string };

export type Viewer = {
  mode: 'place' | 'person';
  /** 지금 기기 = 이 자리 */
  deviceId: string;
  placeLabel: string;
  person: { personId: string; accountId: string; name: string; role: 'owner' | 'desk' | 'staff' } | null;
};

export function toViewer(ctx: MessengerContext): Viewer | null {
  if (ctx.mode === 'display') return null; // 대기실 TV 는 대화가 없다
  const s = ctx.session;
  return {
    mode: ctx.mode === 'person' ? 'person' : 'place',
    deviceId: ctx.deviceId,
    placeLabel: ctx.placeLabel,
    person:
      ctx.mode === 'person' && s
        ? { personId: s.staffId ?? s.accountId, accountId: s.accountId, name: s.name?.trim() || (s.role === 'owner' ? OWNER_DEFAULT_NAME : '근무자'), role: s.role }
        : null,
  };
}

/** 이 사람·자리가 대화 당사자 중 하나인가 */
export function isMe(viewer: Viewer, p: Party): boolean {
  if (p.kind === 'place') return p.id === viewer.deviceId;
  return viewer.person !== null && p.id === viewer.person.personId;
}

/** 대화방 쌍은 늘 같은 순서로 저장한다(같은 두 당사자 = 한 방) */
export function orderPair(x: Party, y: Party): [Party, Party] {
  return `${x.kind}:${x.id}` < `${y.kind}:${y.id}` ? [x, y] : [y, x];
}

/** 읽음 기준: 공용 상태는 자리, 개인 로그인은 사람 */
export function readerOf(viewer: Viewer): Party {
  return viewer.person ? { kind: 'person', id: viewer.person.personId } : { kind: 'place', id: viewer.deviceId };
}
