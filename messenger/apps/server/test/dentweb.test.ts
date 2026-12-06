// 덴트웹 원장 전용 보고. 가짜 이름·전화만. 데스크·직원·공용·TV 에는 전문이 나가지 않는다.
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { isOwnerDelivery } from '../src/dentweb/access.js';
import { DENTWEB_INGRESS_PATH, DENTWEB_SAFE_BODY, DENTWEB_TEXT_MAX, toNotice } from '../src/dentweb/contract.js';
import { dentwebMemoryState, MemoryDentwebStore, type DentwebMemoryState } from '../src/dentweb/store.js';
import { SlidingThrottle } from '../src/dentweb/throttle.js';
import { ChatHub } from '../src/chat/hub.js';
import type { Viewer } from '../src/chat/identity.js';
import { cookie, DEVICE, fakeVerifier, makeApp } from './helpers/fake-app.js';
import type { PortalSession, VerifyInput, VerifyResult } from '../src/auth/session-verifier.js';

const TOKEN = 'test-dentweb-ingress-token-00000000';
const PHONE = '010-0000-1111';
const NAME = '김민수';
const TEXT = `${NAME} ${PHONE} 미내원 (가짜)`;

const owner = (): Viewer => ({
  mode: 'person', deviceId: 'dev-owner', placeLabel: '원장실',
  person: { personId: 'acc-owner', accountId: 'acc-owner', name: '대표원장', role: 'owner' },
});
const desk = (): Viewer => ({
  mode: 'person', deviceId: 'dev-desk', placeLabel: '데스크',
  person: { personId: 'staff-desk', accountId: 'acc-desk', name: '직원 A', role: 'desk' },
});

function capture() {
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(String(chunk)); cb(); } });
  return { stream, text: () => lines.join('') };
}

async function appWith(opts: { token?: string | null; state?: DentwebMemoryState; throttle?: SlidingThrottle; notify?: (e: unknown) => void; logStream?: NodeJS.WritableStream } = {}) {
  const state = opts.state ?? dentwebMemoryState();
  const store = new MemoryDentwebStore(state);
  const notify = opts.notify;
  const app = await makeApp({
    ...(opts.logStream ? { logStream: opts.logStream } : {}),
    dentweb: {
      store,
      token: opts.token === undefined ? TOKEN : opts.token,
      ...(notify ? { notify } : {}),
      ...(opts.throttle ? { throttle: opts.throttle } : {}),
    },
  });
  return { app, store, state };
}

const post = (app: Awaited<ReturnType<typeof makeApp>>, body: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: DENTWEB_INGRESS_PATH, headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...headers }, payload: JSON.stringify(body) });

const listBody = { kind: 'missed_visit', external_id: 'fake-missed-2026-11-08', text: TEXT, recipients: ['owner'] };

describe('덴트웹 수신 계약', () => {
  it('토큰이 없으면 입구가 없다', async () => {
    const app = await makeApp();
    const res = await app.inject({ method: 'POST', url: DENTWEB_INGRESS_PATH, headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, payload: '{}' });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('틀린 토큰·주소의 토큰은 거절하고 로그에 토큰·전화가 없다', async () => {
    const log = capture();
    const { app } = await appWith({ logStream: log.stream });
    const bad = await app.inject({ method: 'POST', url: DENTWEB_INGRESS_PATH, headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token-000000000000000000' }, payload: JSON.stringify(listBody) });
    expect(bad.statusCode).toBe(401);
    const leaked = await post(app, listBody, { authorization: `Bearer ${TOKEN}` });
    expect(leaked.statusCode).toBe(201);
    const inUrl = await app.inject({ method: 'POST', url: `${DENTWEB_INGRESS_PATH}?token=${TOKEN}&access_token=${TOKEN}`, headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, payload: JSON.stringify({ ...listBody, external_id: 'other-id-1' }) });
    expect(inUrl.statusCode).toBe(400);
    expect(inUrl.json()).toMatchObject({ error: 'token_in_url' });
    await app.close();
    const text = log.text();
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('wrong-token-000000000000000000');
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain(NAME);
  });

  it('원장이 아닌 수신자·링크·대상 지정은 저장하지 않는다', async () => {
    const notes: unknown[] = [];
    const { app, store } = await appWith({ notify: (e) => notes.push(e) });
    for (const recipients of [['desk'], ['staff'], ['owner', 'desk'], ['원장'], []]) {
      const res = await post(app, { ...listBody, recipients });
      expect(res.statusCode, JSON.stringify(recipients)).toBe(403);
      expect(JSON.stringify(res.json())).not.toContain(PHONE);
    }
    const link = await post(app, { ...listBody, link: 'https://example.invalid/x' });
    expect(link.statusCode).toBe(400);
    const target = await post(app, { ...listBody, target: { role: 'desk' } });
    expect(target.statusCode).toBe(400);
    expect(await store.list()).toEqual([]);
    expect(notes).toEqual([]);
    await app.close();
  });

  it('명단 전문을 자르지 않고 원장에게만 주며, 알림 이벤트에는 이름·전화가 없다', async () => {
    const notes: unknown[] = [];
    const { app } = await appWith({ notify: (e) => notes.push(e) });
    const created = await post(app, { kind: 'missed-visit', external_id: 'fake-missed-2026-11-08', text: `  ${TEXT}  ` });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(created.json()).toEqual({ id, duplicate: false });
    expect(JSON.stringify(notes)).not.toContain(PHONE);
    expect(JSON.stringify(notes)).not.toContain(NAME);
    expect(notes[0]).toMatchObject({ type: 'dentweb.report', id, kind: 'missed_visit', title: '덴트웹 미내원 명단', link: '/reports/?kind=missed_visit&id=fake-missed-2026-11-08' });

    const ownerRes = await app.inject({ url: '/messenger/api/dentweb/reports', headers: cookie('tokenOwner0000000000') });
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.json().reports[0]).toMatchObject({ id, text: TEXT, title: '덴트웹 미내원 명단', link: '/reports/?kind=missed_visit&id=fake-missed-2026-11-08' });

    const one = await app.inject({ url: `/messenger/api/dentweb/reports/${id}`, headers: cookie('tokenOwner0000000000') });
    expect(one.statusCode).toBe(200);
    expect(one.json().report.text).toBe(TEXT);

    for (const headers of [cookie('tokenDeskA0000000000'), cookie('tokenChair3000000000'), cookie(null, DEVICE.chair3), cookie(null, DEVICE.tv), cookie(null, DEVICE.owner)]) {
      const res = await app.inject({ url: '/messenger/api/dentweb/reports', headers });
      expect(res.statusCode).toBeGreaterThanOrEqual(401);
      expect(res.statusCode).toBeLessThan(500);
      expect(JSON.stringify(res.json())).not.toContain(PHONE);
      expect(JSON.stringify(res.json())).not.toContain(NAME);
      const byId = await app.inject({ url: `/messenger/api/dentweb/reports/${id}`, headers });
      expect(byId.statusCode).toBeGreaterThanOrEqual(401);
      expect(JSON.stringify(byId.json())).not.toContain(PHONE);
    }
    await app.close();
  });

  it('원장실 PC에 앉은 직원 계정은 거절한다', async () => {
    const base = fakeVerifier();
    const staffOnOwner: PortalSession = {
      accountId: 'acc-staff', staffId: 'staff-x', name: '직원 A', role: 'staff', deviceId: 'dev-owner-pc', devicePurpose: 'owner', location: '원장실',
      expiresAt: new Date(Date.now() + 60_000), idleExpiresAt: null, isPortalAdmin: false,
    };
    const verifier = {
      calls: base.calls,
      async verify(input: VerifyInput): Promise<VerifyResult> {
        if (input.token === 'tokenStaffOwnerPc00000' && input.deviceToken === 'deviceOwnerPc0000000') return { kind: 'person', session: staffOnOwner };
        return base.verify(input);
      },
    };
    const app2 = await makeApp({
      verifier,
      dentweb: { store: new MemoryDentwebStore(), token: TOKEN },
    });
    await post(app2, listBody);
    const staff = await app2.inject({ url: '/messenger/api/dentweb/reports', headers: cookie('tokenStaffOwnerPc00000', 'deviceOwnerPc0000000') });
    expect(staff.statusCode).toBe(403);
    expect(JSON.stringify(staff.json())).not.toContain(PHONE);
    await app2.close();
  });

  it('같은 external_id 재시도·동시 수신은 한 건이고, 내용이 다르면 409', async () => {
    const state = dentwebMemoryState();
    const store = new MemoryDentwebStore(state);
    const notes: unknown[] = [];
    const app2 = await makeApp({ dentweb: { store, token: TOKEN, notify: (e) => notes.push(e) } });
    const first = await Promise.all([post(app2, listBody), post(app2, listBody), post(app2, listBody)]);
    const codes = first.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 200)).toHaveLength(2);
    expect(new Set(first.map((r) => r.json().id)).size).toBe(1);
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes[0])).not.toContain(PHONE);
    const again = await post(app2, listBody);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ duplicate: true, id: first[0]!.json().id });
    expect(notes).toHaveLength(1);
    const clash = await post(app2, { ...listBody, text: `${TEXT} 추가` });
    expect(clash.statusCode).toBe(409);
    const kept = await store.list();
    expect(kept).toHaveLength(1);
    expect(kept[0]!.text).toBe(TEXT);
    const restarted = new MemoryDentwebStore(state);
    expect((await restarted.list())[0]!.text).toBe(TEXT);
    await app2.close();
  });

  it('너무 긴 본문·분당 제한을 거부한다', async () => {
    const { app, store } = await appWith();
    const huge = await post(app, { ...listBody, external_id: 'fake-long-1', text: `${PHONE}${'가'.repeat(DENTWEB_TEXT_MAX)}` });
    expect(huge.statusCode).toBe(413);
    expect(JSON.stringify(huge.json())).not.toContain(PHONE);
    expect(await store.list()).toEqual([]);
    await app.close();

    let now = 1_000_000;
    const throttle = new SlidingThrottle(2, 60_000, () => now);
    const limited = await appWith({ throttle });
    const a = await post(limited.app, { ...listBody, external_id: 'fake-rate-1', kind: 'daily', text: '요약 1 (가짜)' });
    const b = await post(limited.app, { ...listBody, external_id: 'fake-rate-2', kind: 'weekly', text: '요약 2 (가짜)' });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    const c = await post(limited.app, { ...listBody, external_id: 'fake-rate-3', kind: 'lab', text: '요약 3 (가짜)' });
    expect(c.statusCode).toBe(429);
    expect(c.headers['retry-after']).toBeTruthy();
    now += 60_000;
    const d = await post(limited.app, { ...listBody, external_id: 'fake-rate-3', kind: 'lab', text: '요약 3 (가짜)' });
    expect(d.statusCode).toBe(201);
    await limited.app.close();
  });

  it('소켓은 원장 연결에만 안전한 알림을 보낸다', () => {
    const hub = new ChatHub();
    const ownerMsgs: unknown[] = [];
    const deskMsgs: unknown[] = [];
    hub.add({ viewer: owner(), channelIds: new Set(), send: (d) => ownerMsgs.push(d) });
    hub.add({ viewer: desk(), channelIds: new Set(), send: (d) => deskMsgs.push(d) });
    const notice = toNotice({
      id: '9', kind: 'daily', externalId: 'fake-daily-1', title: '덴트웹 일일 요약', text: TEXT, link: '/reports/?kind=daily&id=fake-daily-1', createdAt: new Date().toISOString(),
    });
    expect(JSON.stringify(notice)).not.toContain(PHONE);
    expect(JSON.stringify(notice)).not.toContain(DENTWEB_SAFE_BODY);
    expect('text' in notice).toBe(false);
    hub.sendWhere((s) => isOwnerDelivery(s.viewer), notice);
    expect(ownerMsgs).toEqual([notice]);
    expect(deskMsgs).toEqual([]);
    expect(isOwnerDelivery(desk())).toBe(false);
  });
});
