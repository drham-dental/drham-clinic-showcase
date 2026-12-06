// PortalIntrospectVerifier — 포털 ADR 006 §7.1 확정 규격을 가짜 응답으로 시험한다. 토큰·id 는 모두 가짜.
import { describe, expect, it, vi } from 'vitest';
import { isPlausibleToken, parseRetryAfter, PortalError, PortalIntrospectVerifier } from '../src/auth/session-verifier.js';

const URL_ = 'http://app:8081/internal/session/introspect';
const BEARER = 'dev-fake-bearer-for-test-000000000000';
const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const DEVICE = 'DeViCeToKeN0123456789_-abcdefghijklmnopqrs';
const T0 = Date.parse('2026-10-24T02:00:00.000Z');

const person = (over: Record<string, unknown> = {}) => ({
  active: true,
  kind: 'person',
  account_id: '01900000-0000-7000-8000-000000000001',
  staff_id: '01900000-0000-7000-8000-000000000002',
  name: '직원 A',
  role: 'desk',
  device_id: '01900000-0000-7000-8000-000000000003',
  device_purpose: 'desk',
  location: '데스크',
  expires_at: '2026-10-24T14:00:00.000Z',
  idle_expires_at: '2026-10-24T02:05:00.000Z',
  is_portal_admin: false,
  ...over,
});
const device = {
  active: true, kind: 'device', device_id: '01900000-0000-7000-8000-000000000009', device_purpose: 'display', location: '대기실',
  account_id: null, staff_id: null, name: null, role: null, is_portal_admin: false,
};

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;
function fakeFetch(...replies: Reply[]) {
  let i = 0;
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const r = replies[Math.min(i++, replies.length - 1)]!;
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? 'not json' : JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers ?? {} });
  });
}
function make(f: ReturnType<typeof fakeFetch>, clock = { t: T0 }) {
  return new PortalIntrospectVerifier({ url: URL_, bearerToken: BEARER, fetch: f as typeof fetch, now: () => clock.t });
}
const bodyOf = (f: ReturnType<typeof fakeFetch>, n = 0) => JSON.parse(String(f.mock.calls[n]![1]?.body));

describe('요청 모양(§7.1)', () => {
  it('POST + Bearer + {token, device_token, touch}', async () => {
    const f = fakeFetch({ body: person() });
    await make(f).verify({ token: TOKEN, deviceToken: DEVICE, touch: true });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(URL_);
    expect(init?.method).toBe('POST');
    const h = new Headers(init?.headers);
    expect(h.get('authorization')).toBe(`Bearer ${BEARER}`);
    expect(h.get('content-type')).toBe('application/json');
    expect(bodyOf(f)).toEqual({ token: TOKEN, device_token: DEVICE, touch: true });
  });

  it('백그라운드 확인은 touch:false 를 그대로 보낸다', async () => {
    const f = fakeFetch({ body: person() });
    await make(f).verify({ token: TOKEN, deviceToken: DEVICE, touch: false });
    expect(bodyOf(f).touch).toBe(false);
  });

  it('기기만 확인(TV)은 {device_token} 만 보낸다(touch 없음)', async () => {
    const f = fakeFetch({ body: device });
    await make(f).verify({ token: null, deviceToken: DEVICE, touch: false });
    expect(bodyOf(f)).toEqual({ device_token: DEVICE });
  });

  it('모양이 이상한 토큰은 포털에 묻지 않는다', async () => {
    const f = fakeFetch({ body: person() });
    await expect(make(f).verify({ token: 'bad token', deviceToken: DEVICE, touch: true })).resolves.toEqual({ kind: 'inactive' });
    await expect(make(f).verify({ token: TOKEN, deviceToken: 'x', touch: true })).resolves.toEqual({ kind: 'inactive' });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('응답 해석(칸 이름 그대로)', () => {
  it('kind:person → 세션(이름·두 만료 시각·관리자)', async () => {
    const r = await make(fakeFetch({ body: person({ role: 'owner', device_purpose: 'owner', is_portal_admin: true, staff_id: null, name: null }) })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true });
    expect(r).toEqual({
      kind: 'person',
      session: {
        accountId: '01900000-0000-7000-8000-000000000001', staffId: null, name: null, role: 'owner',
        deviceId: '01900000-0000-7000-8000-000000000003', devicePurpose: 'owner', location: '데스크',
        expiresAt: new Date('2026-10-24T14:00:00.000Z'), idleExpiresAt: new Date('2026-10-24T02:05:00.000Z'), isPortalAdmin: true,
      },
    });
  });

  it('모르는 칸이 더 와도 무시한다', async () => {
    const r = await make(fakeFetch({ body: person({ something_new: 1 }) })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true });
    expect(r.kind).toBe('person');
  });

  it('kind:device + display → 대기실 TV', async () => {
    await expect(make(fakeFetch({ body: device })).verify({ token: null, deviceToken: DEVICE, touch: false })).resolves.toEqual({
      kind: 'device',
      device: { deviceId: device.device_id, devicePurpose: 'display', location: '대기실' },
    });
  });

  it('{active:false} → inactive', async () => {
    await expect(make(fakeFetch({ body: { active: false } })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).resolves.toEqual({ kind: 'inactive' });
  });

  it('사람 세션을 물었는데 TV 공용 응답이 오면 TV 로(끝난 세션 폴백)', async () => {
    await expect(make(fakeFetch({ body: device })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).resolves.toMatchObject({ kind: 'device', device: { devicePurpose: 'display' } });
  });

  it('kind:device + station → 공용 상태(장소 모드) 기기', async () => {
    await expect(make(fakeFetch({ body: { ...device, device_purpose: 'station', location: '체어 3' } })).verify({ token: null, deviceToken: DEVICE, touch: false })).resolves.toEqual({
      kind: 'device',
      device: { deviceId: device.device_id, devicePurpose: 'station', location: '체어 3' },
    });
  });

  it('끝난 세션 + 공용 기기 → 포털이 kind:device 로 폴백하면 공용 상태', async () => {
    const r = await make(fakeFetch({ body: { ...device, device_purpose: 'station', location: '체어 3' } })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true });
    expect(r).toMatchObject({ kind: 'device', device: { devicePurpose: 'station' } });
  });

  it('kind:device 데스크·원장실(위치 비어 있음)도 공용 상태로 들여보낸다 (10/28 자리 PC 첫 화면)', async () => {
    for (const purpose of ['desk', 'owner'] as const) {
      await expect(make(fakeFetch({ body: { ...device, device_purpose: purpose, location: null } })).verify({ token: null, deviceToken: DEVICE, touch: false })).resolves.toEqual({
        kind: 'device',
        device: { deviceId: device.device_id, devicePurpose: purpose, location: null },
      });
    }
  });

  it('pin_is_initial:true → pinIsInitial', async () => {
    const r = await make(fakeFetch({ body: person({ pin_is_initial: true }) })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true });
    expect(r).toMatchObject({ kind: 'person', session: { pinIsInitial: true } });
  });

  it('kind:device 인데 쓸 수 없는 용도면 들여보내지 않는다', async () => {
    for (const purpose of ['kiosk', 'robot']) {
      await expect(make(fakeFetch({ body: { ...device, device_purpose: purpose } })).verify({ token: null, deviceToken: DEVICE, touch: false })).resolves.toEqual({ kind: 'inactive' });
    }
  });

  it('idle_expires_at:null → 무조작 만료 없음(최대 시각만)', async () => {
    const r = await make(fakeFetch({ body: person({ idle_expires_at: null }) })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true });
    expect(r).toMatchObject({ kind: 'person', session: { idleExpiresAt: null, expiresAt: new Date('2026-10-24T14:00:00.000Z') } });
  });

  it('메신저가 모르는 역할·용도는 들여보내지 않는다(기본은 막힘)', async () => {
    await expect(make(fakeFetch({ body: person({ role: 'superuser' }) })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).resolves.toEqual({ kind: 'inactive' });
    await expect(make(fakeFetch({ body: person({ device_purpose: 'display' }) })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).resolves.toEqual({ kind: 'inactive' });
  });

  it('이른 만료 시각이 이미 지났으면 inactive', async () => {
    const clock = { t: Date.parse('2026-10-24T02:06:00.000Z') };
    await expect(make(fakeFetch({ body: person() }), clock).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).resolves.toEqual({ kind: 'inactive' });
  });

  it('칸이 빠졌거나 JSON 이 아니면 bad_response 오류', async () => {
    await expect(make(fakeFetch({ body: { active: true, role: 'desk' } })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).rejects.toMatchObject({ code: 'bad_response' });
    await expect(make(fakeFetch({ body: undefined })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).rejects.toMatchObject({ code: 'bad_response' });
  });
});

describe('다시 확인 — 두 만료 시각 중 이른 쪽', () => {
  it('백그라운드(touch:false)는 잠깐(최대 10초, 이른 만료 전까지) 앞 결과를 다시 쓴다', async () => {
    const clock = { t: T0 };
    const f = fakeFetch({ body: person() });
    const v = make(f, clock);
    await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: false });
    clock.t += 5_000;
    await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: false });
    expect(f).toHaveBeenCalledTimes(1);
    clock.t += 6_000; // 10초 넘음
    await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: false });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('이른 만료 시각이 10초보다 가까우면 그때 다시 묻는다', async () => {
    const clock = { t: Date.parse('2026-10-24T02:04:57.000Z') }; // 무조작 만료 3초 전
    const f = fakeFetch({ body: person() }, { body: { active: false } });
    const v = make(f, clock);
    expect((await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: false })).kind).toBe('person');
    clock.t += 4_000; // 만료 지남
    expect((await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: false })).kind).toBe('inactive');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('사람 조작(touch:true)은 늘 포털에 묻는다(세션 연장)', async () => {
    const f = fakeFetch({ body: person() });
    const v = make(f);
    await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: true });
    await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: true });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('idle_expires_at:null 이면 백그라운드 다시 쓰기는 10초까지만(최대 시각은 멂)', async () => {
    const clock = { t: T0 };
    const f = fakeFetch({ body: person({ idle_expires_at: null }) });
    const v = make(f, clock);
    await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: false });
    clock.t += 9_000;
    await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: false });
    clock.t += 2_000;
    await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: false });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('공용 상태(기기만 확인)는 다시 쓰지 않고 매번 묻는다', async () => {
    const f = fakeFetch({ body: device });
    const v = make(f);
    await v.verify({ token: null, deviceToken: DEVICE, touch: false });
    await v.verify({ token: null, deviceToken: DEVICE, touch: false });
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe('오류 코드별 처리', () => {
  it('429 → Retry-After 동안 포털에 묻지 않고 바로 오류(남은 초를 알려 줌)', async () => {
    const clock = { t: T0 };
    const f = fakeFetch({ status: 429, body: { code: 'rate_limited', message: '' }, headers: { 'retry-after': '30' } }, { body: person() });
    const v = make(f, clock);
    await expect(v.verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).rejects.toMatchObject({ code: 'rate_limited', retryAfterSeconds: 30 });
    clock.t += 10_000;
    await expect(v.verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).rejects.toMatchObject({ code: 'rate_limited', retryAfterSeconds: 20 });
    expect(f).toHaveBeenCalledTimes(1);
    clock.t += 21_000;
    expect((await v.verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).kind).toBe('person');
  });

  it('401(메신저 bearer 토큰 틀림) → 잠시 묻지 않음(포털의 인증 실패 잠금을 피함)', async () => {
    const f = fakeFetch({ status: 401, body: { code: 'unauthorized', message: '' } });
    const v = make(f);
    await expect(v.verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(v.verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).rejects.toMatchObject({ code: 'unauthorized' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('500 → 한 번만 다시 시도', async () => {
    const f = fakeFetch({ status: 500, body: { code: 'server_error', message: '' } }, { body: person() });
    expect((await make(f).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).kind).toBe('person');
    const g = fakeFetch({ status: 500, body: { code: 'server_error', message: '' } });
    await expect(make(g).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).rejects.toMatchObject({ code: 'server_error' });
    expect(g).toHaveBeenCalledTimes(2);
  });

  it.each([
    [400, 'bad_request'],
    [404, 'not_found'],
    [413, 'payload_too_large'],
    [415, 'unsupported_media_type'],
    [503, 'introspect_not_configured'],
  ])('%i → 포털 code(%s) 그대로 오류', async (status, code) => {
    await expect(make(fakeFetch({ status, body: { code, message: '' } })).verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).rejects.toMatchObject({ code });
  });

  it('연결이 안 되면 unreachable, 오류 문구에 토큰을 넣지 않는다', async () => {
    const err = await make(fakeFetch(new TypeError(`fetch failed ${TOKEN} ${DEVICE}`))).verify({ token: TOKEN, deviceToken: DEVICE, touch: true }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(PortalError);
    expect((err as PortalError).code).toBe('unreachable');
    for (const secret of [TOKEN, DEVICE, BEARER]) expect((err as Error).message).not.toContain(secret);
  });

  it('응답이 늦으면 시간 초과로 포기한다', async () => {
    const slow = vi.fn((_u: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))),
    );
    const v = new PortalIntrospectVerifier({ url: URL_, bearerToken: BEARER, fetch: slow as typeof fetch, timeoutMs: 50 });
    await expect(v.verify({ token: TOKEN, deviceToken: DEVICE, touch: true })).rejects.toMatchObject({ code: 'unreachable' });
  });
});

describe('도우미', () => {
  it('Retry-After: 초·HTTP 날짜·없음', () => {
    expect(parseRetryAfter('15', T0)).toBe(15);
    expect(parseRetryAfter(new Date(T0 + 30_000).toUTCString(), T0)).toBe(30);
    expect(parseRetryAfter(null, T0)).toBe(60);
    expect(parseRetryAfter('99999', T0)).toBe(600);
  });
  it('토큰 모양: 16~512자 base64url', () => {
    expect(isPlausibleToken('x'.repeat(43))).toBe(true);
    expect(isPlausibleToken('x'.repeat(512))).toBe(true);
    for (const t of ['', 'short', 'has space here 0000', 'x'.repeat(513)]) expect(isPlausibleToken(t)).toBe(false);
  });
});
