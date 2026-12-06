// 대기실 TV·출퇴근 태블릿은 자료가 바뀔 때만 알림을 받는다. 알림 본문에는 이름을 넣지 않는다.
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness } from './harness.ts';

let h: Harness;
let port = 0;

beforeAll(async () => {
  h = await setup();
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  await h.app.liveReady;
  const addr = h.app.server.address() as AddressInfo;
  port = addr.port;
});
afterAll(async () => {
  await h?.close();
});

function openSse(path: string, cookie: string) {
  let buf = '';
  let notify = () => {};
  const req = http.request({ hostname: '127.0.0.1', port, path, headers: { cookie } });
  const opened = new Promise<number>((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        notify();
      });
      resolve(res.statusCode ?? 0);
    });
    req.end();
  });
  return {
    opened,
    text: () => buf,
    async waitFor(needle: string, ms = 5000) {
      const start = Date.now();
      while (!buf.includes(needle)) {
        if (Date.now() - start > ms) throw new Error(`알림 없음: ${JSON.stringify(buf)}`);
        await new Promise<void>((resolve) => {
          notify = resolve;
          setTimeout(resolve, 30);
        });
      }
    },
    close() {
      req.destroy();
    },
  };
}

describe('실시간 알림', () => {
  it('대기 순번이 바뀌면 TV만 알림을 받고, 환자 이름은 알림에 없다', async () => {
    const tv = await h.device('display');
    const kiosk = await h.device('kiosk');
    expect((await h.call('GET', '/api/display/events', { cookie: kiosk.cookie })).status).toBe(403);
    expect((await h.call('GET', '/api/kiosk/events', { cookie: tv.cookie })).body.code).toBe('display_read_only');

    const sse = openSse('/api/display/events', tv.cookie);
    expect(await sse.opened).toBe(200);
    await sse.waitFor(':\n');
    const msg = await h.db.connect('messenger_app');
    try {
      await msg.query(
        `INSERT INTO messenger.queue_entry (patient_name, masked_name, department, sort_order, status) VALUES ('가짜순번', '가○번', '보존과', 1, 'waiting')`,
      );
    } finally {
      await msg.end();
    }
    await sse.waitFor('event: changed');
    expect(sse.text()).toContain('data: {}');
    expect(sse.text()).not.toContain('가짜순번');
    expect(sse.text()).not.toContain('가○번');
    sse.close();
  });

  it('다른 태블릿이 출근을 찍으면 켜 둔 출퇴근 태블릿이 알림을 받는다', async () => {
    const watching = await h.device('kiosk');
    const scanning = await h.device('kiosk');
    const staff = await h.addStaff('가짜실시간');
    const token = randomBytes(24).toString('base64url');
    await h.m.query(`INSERT INTO attendance.card (staff_id, token_hash) VALUES ($1, $2)`, [staff.staffId, createHash('sha256').update(token).digest()]);
    const sse = openSse('/api/kiosk/events', watching.cookie);
    expect(await sse.opened).toBe(200);
    await sse.waitFor(':\n');
    const scanned = await h.call('POST', '/api/kiosk/scan', { cookie: scanning.cookie, body: { token } });
    expect(scanned.body.result).toBe('recorded');
    await sse.waitFor('event: changed');
    expect(sse.text()).not.toContain('가짜실시간');
    expect(sse.text()).not.toContain(token);
    sse.close();
  });
});
