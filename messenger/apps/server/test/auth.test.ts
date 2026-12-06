import { afterEach, describe, expect, it } from 'vitest';
import { PortalError } from '../src/auth/session-verifier.js';
import { cookie, DEVICE, FAKE_QUEUE, fakeVerifier, makeApp } from './helpers/fake-app.js';

const apps: Awaited<ReturnType<typeof makeApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});
async function make(opts: Parameters<typeof makeApp>[0] = {}) {
  const app = await makeApp(opts);
  apps.push(app);
  return app;
}
const me = (app: Awaited<ReturnType<typeof makeApp>>, headers: Record<string, string>) => app.inject({ url: '/messenger/api/me', headers });

describe('세션 확인 훅 — 기본은 막힘', () => {
  it('기기 쿠키가 없으면 등록되지 않은 기기(403), 포털에 묻지 않음', async () => {
    const v = fakeVerifier();
    const res = await me(await make({ verifier: v }), cookie('tokenDeskA0000000000', null));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('unregistered_device');
    expect(v.calls).toHaveLength(0);
  });

  it('사람 세션은 늘 기기 토큰과 함께 묻는다', async () => {
    const v = fakeVerifier();
    await me(await make({ verifier: v }), cookie('tokenDeskA0000000000'));
    expect(v.calls[0]).toMatchObject({ token: 'tokenDeskA0000000000', deviceToken: DEVICE.desk });
  });

  it('세션 쿠키 없이 체어 기기 쿠키만 → 포털이 kind:device(station) → 공용 상태(장소 모드)', async () => {
    const v = fakeVerifier();
    const res = await me(await make({ verifier: v }), cookie(null, DEVICE.chair3));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ mode: 'place', place: { label: '체어 3', purpose: 'station' }, person: null, role: null, isAdmin: false, recheckAt: null, pinChangeRequired: false, deviceId: 'dev-chair3' });
    expect(v.calls[0]).toEqual({ token: null, deviceToken: DEVICE.chair3, touch: false });
  });

  it('세션 쿠키 없이 데스크 기기 쿠키만 → {active:false} → 401 login_required', async () => {
    const res = await me(await make(), cookie(null, DEVICE.desk));
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 'login_required', loginUrl: '/' });
  });

  it('체어 PC에서 끝난 개인 세션 쿠키가 남아 있어도 포털이 공용 상태로 돌려주면 장소 모드', async () => {
    const res = await me(await make(), cookie('tokenEnded0000000000', DEVICE.chair3));
    expect(res.json()).toMatchObject({ mode: 'place', place: { label: '체어 3' }, person: null });
  });

  it('없는 API 주소도 세션이 없으면 401(주소가 있는지 알려 주지 않음)', async () => {
    expect((await (await make()).inject({ url: '/messenger/api/anything', headers: cookie(null, DEVICE.desk) })).statusCode).toBe(401);
  });

  it('포털이 {active:false} 로 답하면(공용 기기가 아님) 401 session_ended', async () => {
    const res = await me(await make(), cookie('tokenUnknown00000000', DEVICE.desk));
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('session_ended');
  });

  it('다른 기기의 세션 쿠키는 포털이 거절 → 401', async () => {
    expect((await me(await make(), cookie('tokenDeskA0000000000', DEVICE.chair3))).statusCode).toBe(401);
  });

  it('깨진 쿠키 값은 쿠키가 없는 것으로 본다', async () => {
    const res = await me(await make(), { cookie: `dco_device=${DEVICE.desk}; dco_session=%E0%A4%A` });
    expect(res.json().error).toBe('login_required');
  });

  it('포털에 물을 수 없으면 503, 429 면 Retry-After 를 그대로 알려 준다', async () => {
    const app = await make({ verifier: fakeVerifier({ fail: new PortalError('rate_limited', '많음', 42) }) });
    const res = await me(app, cookie('tokenDeskA0000000000'));
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('42');
    expect(res.json()).toMatchObject({ error: 'session_check_unavailable', retryAfterSeconds: 42 });
  });

  it('health 는 쿠키 없이 열린다', async () => {
    expect((await (await make()).inject('/messenger/api/health')).statusCode).toBe(200);
  });

  it('다른 사이트에서 온 쓰기 요청은 403', async () => {
    const res = await (await make()).inject({
      method: 'POST',
      url: '/messenger/api/me',
      headers: { ...cookie('tokenDeskA0000000000'), origin: 'https://evil.example', host: 'localhost' },
    });
    expect(res.json().error).toBe('cross_origin');
  });
});

describe('touch — 사람 조작만 포털 세션을 연장', () => {
  it('머리글 없는 GET(백그라운드 확인)은 touch:false', async () => {
    const v = fakeVerifier();
    await me(await make({ verifier: v }), cookie('tokenDeskA0000000000'));
    expect(v.calls[0]!.touch).toBe(false);
  });

  it('X-Messenger-Interaction: user 를 붙인 GET 은 touch:true', async () => {
    const v = fakeVerifier();
    await me(await make({ verifier: v }), { ...cookie('tokenDeskA0000000000'), 'x-messenger-interaction': 'user' });
    expect(v.calls[0]!.touch).toBe(true);
  });

  it('쓰기 요청(POST 등)은 늘 touch:true', async () => {
    const v = fakeVerifier();
    await (await make({ verifier: v })).inject({ method: 'POST', url: '/messenger/api/me', headers: cookie('tokenDeskA0000000000') });
    expect(v.calls[0]!.touch).toBe(true);
  });

  it('다른 값의 머리글은 사람 조작으로 보지 않는다', async () => {
    const v = fakeVerifier();
    await me(await make({ verifier: v }), { ...cookie('tokenDeskA0000000000'), 'x-messenger-interaction': 'background' });
    expect(v.calls[0]!.touch).toBe(false);
  });
});

describe('GET /messenger/api/me — 장소 모드·근무자', () => {
  it('데스크 PC: 근무자 모드, 포털이 준 이름, 다시 확인할 시각(이른 만료)', async () => {
    const res = await me(await make(), cookie('tokenDeskA0000000000'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    expect(body).toMatchObject({ mode: 'person', place: { label: '데스크', purpose: 'desk' }, person: { name: '직원 A' }, role: 'desk', isAdmin: false });
    expect(Date.parse(body.recheckAt)).toBeGreaterThan(Date.now()); // 무조작 만료(5분)가 최대 만료(10시간)보다 이름
    expect(Date.parse(body.recheckAt)).toBeLessThan(Date.now() + 6 * 60_000);
  });

  it('체어 3 PC에서 개인 PIN 로그인(kind:person) → 개인 모드, 자리는 체어 3', async () => {
    const res = await me(await make(), cookie('tokenChair3000000000'));
    expect(res.json()).toMatchObject({ mode: 'person', place: { label: '체어 3', purpose: 'station' }, person: { name: '진료 스탭 A' }, isAdmin: false });
  });

  it('공용 상태(장소 모드)에서는 개인 이름을 내보내지 않는다', async () => {
    const res = await me(await make(), cookie(null, DEVICE.chair3));
    expect(res.body).not.toContain('진료 스탭');
  });

  it('원장실 PC: 포털이 is_portal_admin=true 면 관리자, 직원 기록 없는 원장(포털 이름 null)은 "대표원장"(포털 0022 기본 표시 이름)', async () => {
    const res = await me(await make(), cookie('tokenOwner0000000000'));
    expect(res.json()).toMatchObject({ mode: 'person', place: { label: '원장실' }, person: { name: '대표원장' }, role: 'owner', isAdmin: true });
  });

  it('출퇴근 태블릿(kiosk): 403', async () => {
    expect((await me(await make(), cookie('tokenKiosk0000000000'))).json().error).toBe('device_not_allowed');
  });
});

describe('대기실 TV — 기기만 확인, 가린 대기 현황만', () => {
  it('기기 쿠키만 → kind:device → 표시 전용 모드(사람·관리자·만료 없음)', async () => {
    const v = fakeVerifier();
    const res = await me(await make({ verifier: v }), cookie(null, DEVICE.tv));
    expect(res.json()).toEqual({ mode: 'display', place: { label: '대기실', purpose: 'display' }, person: null, role: null, isAdmin: false, recheckAt: null, pinChangeRequired: false, deviceId: 'dev-tv' });
    expect(v.calls[0]).toEqual({ token: null, deviceToken: DEVICE.tv, touch: false });
  });

  it('GET /display/queue: 가린 이름·상태·과·순서만', async () => {
    const res = await (await make()).inject({ url: '/messenger/api/display/queue', headers: cookie(null, DEVICE.tv) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: FAKE_QUEUE });
  });

  it('TV 는 그 밖의 경로를 쓸 수 없다(403)', async () => {
    const res = await (await make()).inject({ url: '/messenger/api/channels', headers: cookie(null, DEVICE.tv) });
    expect(res.json().error).toBe('display_read_only');
  });

  it('사람 세션(데스크 등)은 TV 전용 대기 현황을 받지 않는다', async () => {
    const res = await (await make()).inject({ url: '/messenger/api/display/queue', headers: cookie('tokenDeskA0000000000') });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('display_only');
  });
});

describe('개발 도구', () => {
  it('DEV_TOOLS 가 꺼져 있으면 /messenger/dev 경로가 없다', async () => {
    expect((await (await make()).inject(`/messenger/dev/session?device=${DEVICE.desk}`)).statusCode).toBe(404);
  });

  it('켜져 있으면 포털과 같은 속성(HttpOnly·Secure·SameSite=Strict)으로 쿠키를 넣는다', async () => {
    const res = await (await make({ devTools: true })).inject(`/messenger/dev/session?device=${DEVICE.desk}&token=tokenDeskA0000000000`);
    expect(res.statusCode).toBe(302);
    const set = res.headers['set-cookie'] as string[];
    expect(set).toEqual([
      `dco_device=${DEVICE.desk}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200`,
      'dco_session=tokenDeskA0000000000; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200',
    ]);
  });

  it('기기 토큰만 주면 세션 쿠키는 지운다(TV·사람 없는 기기 흉내)', async () => {
    const res = await (await make({ devTools: true })).inject(`/messenger/dev/session?device=${DEVICE.tv}`);
    expect((res.headers['set-cookie'] as string[])[1]).toMatch(/^dco_session=; .*Max-Age=0$/);
  });
});

describe('무조작 자동 로그아웃 없음(idle_expires_at:null, 포털 0019)', () => {
  it('recheckAt 은 최대 시각(expires_at)', async () => {
    const expiresAt = new Date(Date.now() + 12 * 3600_000);
    const verifier = {
      verify: async () => ({
        kind: 'person' as const,
        session: { accountId: 'a', staffId: 's', name: '직원 A', role: 'desk' as const, deviceId: 'd', devicePurpose: 'desk' as const, location: '데스크', expiresAt, idleExpiresAt: null, isPortalAdmin: false },
      }),
    };
    const res = await me(await make({ verifier }), cookie('tokenDeskA0000000000'));
    expect(res.json().recheckAt).toBe(expiresAt.toISOString());
  });
});

describe('교차 사이트 WebSocket', () => {
  it('다른 사이트 Origin 의 실시간 연결 요청은 403', async () => {
    const res = await (await make()).inject({
      url: '/messenger/api/ws',
      headers: { ...cookie('tokenDeskA0000000000'), origin: 'https://evil.example', host: 'localhost', upgrade: 'websocket', connection: 'Upgrade' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('cross_origin');
  });
});
