// 쿠키·세션 토큰·기기 토큰은 로그에 남지 않는다(포털 규격 §7.1·README '추가 확정').
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { PortalError } from '../src/auth/session-verifier.js';
import { cookie, DEVICE, fakeVerifier, makeApp } from './helpers/fake-app.js';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(String(chunk)); cb(); } });
  return { stream, text: () => lines.join('') };
}

describe('로그에 비밀값 없음', () => {
  const secrets = ['tokenDeskA0000000000', DEVICE.desk];

  it('보통 요청·세션 끝남·포털 오류 로그에 쿠키 값이 없다', async () => {
    for (const verifier of [fakeVerifier(), fakeVerifier({ fail: new PortalError('unreachable', '연결 안 됨') })]) {
      const log = capture();
      const app = await makeApp({ verifier, logStream: log.stream });
      await app.inject({ url: '/messenger/api/me', headers: { ...cookie('tokenDeskA0000000000'), authorization: 'Bearer should-not-log-000000' } });
      await app.inject({ url: '/messenger/api/me', headers: cookie('tokenUnknown00000000', DEVICE.desk) });
      await app.close();
      const text = log.text();
      expect(text).toContain('/messenger/api/me'); // 로그는 남는다
      for (const s of [...secrets, 'tokenUnknown00000000', 'should-not-log-000000']) expect(text).not.toContain(s);
    }
  });

  it('개발 도구 주소의 ?token=…·?device=… 도 로그에 남지 않는다', async () => {
    const log = capture();
    const app = await makeApp({ devTools: true, logStream: log.stream });
    await app.inject(`/messenger/dev/session?device=${DEVICE.desk}&token=tokenDeskA0000000000`);
    await app.close();
    const text = log.text();
    expect(text).toContain('/messenger/dev/session');
    for (const s of secrets) expect(text).not.toContain(s);
  });
});
