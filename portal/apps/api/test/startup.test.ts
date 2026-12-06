// 실제 프로세스를 띄워 확인하는 P14 시험.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';
import { loadConfig } from '../src/config.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

describe('P14: 비밀값 없이 운영 모드로 켜기', () => {
  it('오류 메시지를 보여 주고 종료 코드 1로 끝난다', () => {
    const r = spawnSync(process.execPath, [MAIN], {
      env: { PATH: process.env.PATH, PRODUCTION: '1', DENTAL_SECRETS_FILE: '/없는/경로/secrets.env' },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('[시작 거부]');
    expect(r.stderr).toContain('비밀값 파일');
  });
});

describe('/health', () => {
  it('미리보기 모드에서는 가짜 데이터 전용임을 알린다', async () => {
    const config = loadConfig({});
    const app = buildServer(config, { db: null });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.json()).toMatchObject({ status: 'ok', mode: 'preview', data: 'fake-only' });
    await app.close();
  });
});
