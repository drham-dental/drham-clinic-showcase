// M2 대화 — DB 없이 시험할 수 있는 규칙: 민감 형태 검사, 누가 어떤 대화를 보나, 실시간 전달 대상. 모든 값은 가짜.
import { describe, expect, it } from 'vitest';
import { ChatHub } from '../src/chat/hub.js';
import { orderPair, readerOf, toViewer, type Viewer } from '../src/chat/identity.js';
import { findSensitive } from '../src/chat/sensitive.js';
import { canSee, toMessageView, type ConversationRow, type MessageRow } from '../src/chat/store.js';

/** 화면(apps/web/test/sensitive.test.ts)과 같은 예시 */
export const SENSITIVE_CASES: [string, string[]][] = [
  ['010-1234-5678 로 연락 주세요', ['phone']],
  ['01012345678', ['phone']],
  ['010 1234 5678', ['phone']],
  ['032-123-4567 데스크', ['phone']],
  ['02-1234-5678', ['phone']],
  ['1588-1234', ['phone']],
  ['900101-1234567', ['rrn']],
  ['주민번호 900101-1', ['rrn']],
  ['9001011234567', ['rrn']],
  ['체어3 김○○님 마취 확인', []],
  ['오후 2시 신환 두 분 차트 미리 출력해 주세요', []],
  ['2026-10-24 10:30 예약', []],
  ['임플란트 36번 2차', []],
  ['수납 125000원', []],
];

describe('민감 형태(전화·주민번호) 검사', () => {
  it.each(SENSITIVE_CASES)('%j → %j', (text, kinds) => {
    expect(findSensitive(text).sort()).toEqual([...kinds].sort());
  });
});

const D_CHAIR = '01900000-0000-7000-8000-00000000c003';
const D_DESK = '01900000-0000-7000-8000-00000000d001';
const P_A = '01900000-0000-7000-8000-00000000a001';
const P_B = '01900000-0000-7000-8000-00000000b001';
const CH = '01900000-0000-7000-8000-0000000000c1';

const shared: Viewer = { mode: 'place', deviceId: D_CHAIR, placeLabel: '체어 3', person: null };
const personAtChair: Viewer = { mode: 'place', deviceId: D_CHAIR, placeLabel: '체어 3', person: null };
personAtChair.mode = 'person';
personAtChair.person = { personId: P_A, accountId: 'acc-a', name: '진료 스탭 A', role: 'staff' };
const deskB: Viewer = { mode: 'person', deviceId: D_DESK, placeLabel: '데스크', person: { personId: P_B, accountId: 'acc-b', name: '직원 A', role: 'desk' } };

const conv = (over: Partial<ConversationRow>): ConversationRow => ({
  id: 'conv', kind: 'place', channel_id: null, a_kind: null, a_id: null, b_kind: null, b_id: null, last_message_at: null, ...over,
});
const placeToPlace = conv({ kind: 'place', a_kind: 'place', a_id: D_CHAIR, b_kind: 'place', b_id: D_DESK });
const personToChair = conv({ kind: 'place', a_kind: 'person', a_id: P_B, b_kind: 'place', b_id: D_CHAIR });
const direct = conv({ kind: 'direct', a_kind: 'person', a_id: P_A, b_kind: 'person', b_id: P_B });
const channel = conv({ kind: 'channel', channel_id: CH });

describe('누가 어떤 대화를 보나', () => {
  it('공용 상태(체어 3): 자기 자리 대화·구성원 채널만, 1:1 없음', () => {
    expect(canSee(shared, placeToPlace, new Set())).toBe(true);
    expect(canSee(shared, personToChair, new Set())).toBe(true); // 사람 → 자리: 받는 자리에서 봄
    expect(canSee(shared, direct, new Set())).toBe(false);
    expect(canSee(shared, channel, new Set([CH]))).toBe(true);
    expect(canSee(shared, channel, new Set())).toBe(false);
  });

  it('개인 로그인: 자기 1:1, 자기가 보낸 사람→자리 대화도 본다', () => {
    expect(canSee(personAtChair, direct, new Set())).toBe(true);
    expect(canSee(deskB, personToChair, new Set())).toBe(true); // 직원 B 가 체어 3 으로 보낸 대화
    expect(canSee(deskB, direct, new Set())).toBe(true);
    const other = conv({ kind: 'direct', a_kind: 'person', a_id: P_A, b_kind: 'person', b_id: '01900000-0000-7000-8000-00000000e001' });
    expect(canSee(deskB, other, new Set())).toBe(false);
  });

  it('대화방 쌍은 늘 같은 순서', () => {
    const x = { kind: 'place' as const, id: D_DESK };
    const y = { kind: 'person' as const, id: P_A };
    expect(orderPair(x, y)).toEqual(orderPair(y, x));
  });

  it('읽음 기준: 공용 상태는 자리, 개인 로그인은 사람', () => {
    expect(readerOf(shared)).toEqual({ kind: 'place', id: D_CHAIR });
    expect(readerOf(deskB)).toEqual({ kind: 'person', id: P_B });
  });

  it('직원 기록 없는 원장(포털 이름 null): 사람 id = 계정 id, 이름은 "대표원장"(포털 0022 기본 표시 이름)', () => {
    const v = toViewer({
      mode: 'person', placeLabel: '원장실', devicePurpose: 'owner', deviceId: 'dev-owner',
      session: { accountId: 'acc-owner', staffId: null, name: null, role: 'owner', deviceId: 'dev-owner', devicePurpose: 'owner', location: '원장실', expiresAt: new Date(), idleExpiresAt: null, isPortalAdmin: true },
    });
    expect(v?.person).toEqual({ personId: 'acc-owner', accountId: 'acc-owner', name: '대표원장', role: 'owner' });
  });

  it('대기실 TV 는 대화 당사자가 될 수 없다', () => {
    expect(toViewer({ mode: 'display', placeLabel: '대기실', devicePurpose: 'display', deviceId: 'tv', session: null })).toBeNull();
  });
});

const msg = (over: Partial<MessageRow>): MessageRow => ({
  id: 'm1', conversation_id: 'conv', sender_kind: 'place', sender_device_id: D_CHAIR, sender_person_id: null, sender_label: '체어 3',
  body: '환자 입실했습니다', sensitive_confirmed: false, created_at: new Date(), deleted_at: null, ...over,
});

describe('메시지 보기·지우기 권한', () => {
  it('공용 상태에서 보낸 자리 메시지: 같은 자리에서 5분 안에만 지울 수 있다', () => {
    expect(toMessageView(shared, msg({})).deletable).toBe(true);
    expect(toMessageView(shared, msg({ created_at: new Date(Date.now() - 6 * 60_000) })).deletable).toBe(false);
    expect(toMessageView(deskB, msg({})).deletable).toBe(false);
  });

  it('사람이 보낸 메시지: 같은 기기 + 같은 사람만', () => {
    const m = msg({ sender_kind: 'person', sender_person_id: P_A, sender_label: '진료 스탭 A' });
    expect(toMessageView(personAtChair, m)).toMatchObject({ mine: true, deletable: true });
    expect(toMessageView(shared, m)).toMatchObject({ mine: false, deletable: false }); // 같은 기기라도 공용 상태는 못 지움
  });

  it('지운 메시지는 본문 없이', () => {
    expect(toMessageView(shared, msg({ body: null, deleted_at: new Date() }))).toMatchObject({ body: null, deleted: true, deletable: false });
  });
});

describe('실시간 전달(hub)', () => {
  it('볼 수 있는 연결에만, 각자 기준의 mine 으로 보낸다', () => {
    const hub = new ChatHub();
    const got: Record<string, unknown[]> = { shared: [], deskB: [], stranger: [] };
    hub.add({ viewer: shared, channelIds: new Set(), send: (d) => got.shared!.push(d) });
    hub.add({ viewer: deskB, channelIds: new Set(), send: (d) => got.deskB!.push(d) });
    hub.add({ viewer: { ...deskB, deviceId: 'elsewhere', person: { ...deskB.person!, personId: 'someone' } }, channelIds: new Set(), send: (d) => got.stranger!.push(d) });
    const n = hub.publish({ type: 'message.new', conversation: personToChair, row: msg({ sender_kind: 'person', sender_device_id: D_DESK, sender_person_id: P_B, sender_label: '데스크 직원 A' }) });
    expect(n).toBe(2);
    expect(got.stranger).toHaveLength(0);
    expect((got.deskB![0] as { message: { mine: boolean } }).message.mine).toBe(true);
    expect((got.shared![0] as { message: { mine: boolean } }).message.mine).toBe(false);
  });

  it('1:1 은 공용 상태 연결에 가지 않는다', () => {
    const hub = new ChatHub();
    const got: unknown[] = [];
    hub.add({ viewer: shared, channelIds: new Set(), send: (d) => got.push(d) });
    hub.publish({ type: 'message.new', conversation: direct, row: msg({}) });
    expect(got).toHaveLength(0);
  });
});
