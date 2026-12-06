// 대기실 TV(기기 용도 display, 2026-10-22): 로그인·입력 없이 대기 순번만. 이름은 메신저 서버가 가린 masked_name(김○수 꼴, 2026-10-24).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PIN, setup, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(async () => {
  await h?.close();
});

describe('대기실 TV(display)', () => {
  it('가린 이름·과로 진료 중과 대기 중을 나눠 보여 주고, 번호 모드면 접수 번호만(원장만 켬)', async () => {
    const tv = await h.device('display');
    await h.m.query(`INSERT INTO messenger.queue_entry (patient_name, masked_name, department, sort_order, reception_no, status) VALUES
      ('홍길동', '홍○동', '대표원장', 2, '103', 'waiting'), ('성춘향', '성○향', '보존과', 1, '102', 'in_treatment'),
      ('남궁민수', '남○○수', '보존과', 3, '104', 'waiting'), ('이름없음', NULL, '대표원장', 4, NULL, 'waiting')`);
    const r = await h.call('GET', '/api/display/queue', { cookie: tv.cookie });
    expect(r.status).toBe(200);
    expect(r.body.numberMode).toBe(false);
    expect(r.body.inTreatment).toEqual([{ label: '성○향', status: 'in_treatment', department: '보존과' }]);
    expect(r.body.waiting.map((x: { label: string; department: string }) => [x.label, x.department])).toEqual([['홍○동', '대표원장'], ['남○○수', '보존과'], ['○○○', '대표원장']]);
    expect(JSON.stringify(r.body)).not.toMatch(/홍길동|성춘향|남궁민수|patient_name|10[234]/);

    const owner = await h.loginOwner((await h.device('owner')).cookie);
    const staff = await h.addStaff('가짜번호모드');
    const sc = await h.loginStaff((await h.device('kiosk')).cookie, staff.staffId);
    expect((await h.call('PUT', '/api/settings/display_number_mode', { cookie: sc, body: { value: true } })).status).toBe(403);
    expect((await h.call('PUT', '/api/settings/display_number_mode', { cookie: owner, body: { value: true } })).status).toBe(200);
    try {
      const n = await h.call('GET', '/api/display/queue', { cookie: tv.cookie });
      expect(n.body.numberMode).toBe(true);
      expect(n.body.inTreatment.map((x: { label: string }) => x.label)).toEqual(['102']);
      expect(n.body.waiting.map((x: { label: string }) => x.label)).toEqual(['103', '104', '○○○']);
      expect(JSON.stringify(n.body)).not.toMatch(/○동|○향|○○수/);
    } finally {
      await h.call('PUT', '/api/settings/display_number_mode', { cookie: owner, body: { value: false } });
    }
  });

  it('로그인·입력은 모두 거부(직원 PIN·관리자 로그인·출퇴근 찍기·다른 화면)', async () => {
    const tv = await h.device('display');
    const s = await h.addStaff('가짜TV로그인');
    for (const [method, url, body] of [
      ['POST', '/api/auth/staff', { staffId: s.staffId, pin: PIN }],
      ['POST', '/api/auth/login', { loginId: 'admin', password: 'x' }],
      ['POST', '/api/kiosk/scan', { token: 'x' }],
      ['GET', '/api/kiosk/board', undefined],
      ['GET', '/api/staff', undefined],
      ['GET', '/api/leave/calendar?from=2026-10-01&to=2026-10-31', undefined],
    ] as const) {
      const r = await h.call(method, url, { cookie: tv.cookie, body });
      expect([url, r.status, r.body.code]).toEqual([url, 403, 'display_read_only']);
    }
    // 자기 기기 정보는 볼 수 있다(화면이 TV 모드로 바뀌는 데 필요)
    const me = await h.call('GET', '/api/auth/me', { cookie: tv.cookie });
    expect(me.body).toMatchObject({ device: { purpose: 'display' }, account: null });
  });

  it('다른 기기는 대기 순번 화면을 쓸 수 없다', async () => {
    const kiosk = await h.device('kiosk');
    expect((await h.call('GET', '/api/display/queue', { cookie: kiosk.cookie })).status).toBe(403);
  });
});
