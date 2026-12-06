import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadEnvFile, parseConfig } from '../src/config.js';

// 가짜 값만 쓴다.
const valid = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '3000',
  LOG_LEVEL: 'silent',
  DB_HOST: '127.0.0.1',
  DB_PORT: '5433',
  DB_NAME: 'messenger_test',
  DB_USER: 'messenger_app',
  DB_PASSWORD: 'fake-password-for-test',
  PORTAL_INTROSPECT_URL: 'http://127.0.0.1:8081/internal/session/introspect',
  PORTAL_INTROSPECT_TOKEN: 'dev-fake-0123456789abcdef0123456789',
};

describe('parseConfig', () => {
  it('모든 필수 항목이 있으면 설정을 만든다', () => {
    const c = parseConfig(valid);
    expect(c.port).toBe(3000);
    expect(c.db).toMatchObject({ host: '127.0.0.1', port: 5433, database: 'messenger_test' });
    expect(c.exportDir).toBe('/var/lib/dental/exports');
    expect(c.dentwebIngressToken).toBeNull();
  });

  it('덴트웹 토큰이 없거나 빈 값이면 수신을 열지 않고, 짧은 값은 시작을 거부한다', () => {
    expect(parseConfig({ ...valid, DENTWEB_INGRESS_TOKEN: '' }).dentwebIngressToken).toBeNull();
    const token = 'dentweb-test-token-0123456789abcd';
    expect(parseConfig({ ...valid, DENTWEB_INGRESS_TOKEN: token }).dentwebIngressToken).toBe(token);
    const short = 'too-short';
    expect(() => parseConfig({ ...valid, DENTWEB_INGRESS_TOKEN: short })).toThrowError(/DENTWEB_INGRESS_TOKEN/);
    try {
      parseConfig({ ...valid, DENTWEB_INGRESS_TOKEN: short });
    } catch (err) {
      expect((err as Error).message).not.toContain(short);
    }
  });

  it('ROUNDS_EXPORT_DIR 을 주면 그 폴더를 쓴다', () => {
    expect(parseConfig({ ...valid, ROUNDS_EXPORT_DIR: '/tmp/clinic-exports' }).exportDir).toBe('/tmp/clinic-exports');
  });

  it('비어 있는 필수 항목이 있으면 시작을 거부하고 항목 이름을 알려 준다', () => {
    const { DB_PASSWORD: _omit, ...rest } = valid;
    expect(() => parseConfig({ ...rest, DB_HOST: '' })).toThrowError(ConfigError);
    try {
      parseConfig({ ...rest, DB_HOST: '' });
    } catch (err) {
      expect((err as Error).message).toContain('DB_PASSWORD');
      expect((err as Error).message).toContain('DB_HOST');
    }
  });

  it('설정이 하나도 없으면 시작을 거부한다', () => {
    expect(() => parseConfig({})).toThrowError(/NODE_ENV.*DB_PASSWORD|DB_PASSWORD.*NODE_ENV/s);
  });

  it('값이 틀리면 거부하되, 오류 문구에 값(비밀번호 등)을 적지 않는다', () => {
    const secret = 'do-not-print-this';
    try {
      parseConfig({ ...valid, PORT: 'abc', DB_PASSWORD: secret, NODE_ENV: 'prod' });
      expect.unreachable();
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain('PORT');
      expect(msg).toContain('NODE_ENV');
      expect(msg).not.toContain(secret);
      expect(msg).not.toContain('abc');
    }
  });
});

describe('loadEnvFile', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msg-env-'));
  const file = path.join(dir, 'test.env');
  writeFileSync(file, 'PORT=4000\nDB_NAME=from_file\n');

  it('env 파일 값으로 빈 항목만 채우고, 이미 있는 환경 변수는 그대로 둔다', () => {
    const env: Record<string, string | undefined> = { PORT: '5000' };
    expect(loadEnvFile(env, file)).toBe(file);
    expect(env.PORT).toBe('5000');
    expect(env.DB_NAME).toBe('from_file');
  });

  it('기본 파일이 없으면 아무것도 하지 않는다', () => {
    expect(loadEnvFile({}, path.join(dir, 'none.env'))).toBeNull();
  });

  it('MESSENGER_ENV_FILE로 지정한 파일이 없으면 시작을 거부한다', () => {
    expect(() => loadEnvFile({ MESSENGER_ENV_FILE: path.join(dir, 'missing.env') })).toThrowError(ConfigError);
  });
});

describe('포털 세션 확인 API·개발 도구 설정', () => {
  const base = {
    NODE_ENV: 'production', HOST: '0.0.0.0', PORT: '3000', LOG_LEVEL: 'info',
    DB_HOST: 'db', DB_PORT: '5432', DB_NAME: 'dental', DB_USER: 'messenger_app', DB_PASSWORD: 'fake-password-for-test',
    PORTAL_INTROSPECT_URL: 'http://portal:8080/internal/session/introspect',
  };
  const realLooking = 'x'.repeat(40); // 가짜 값(테스트용)
  it('세션 확인 주소·토큰이 없으면 시작 거부', () => {
    const { PORTAL_INTROSPECT_URL: _u, ...noUrl } = base;
    expect(() => parseConfig({ ...noUrl, NODE_ENV: 'development' })).toThrowError(/PORTAL_INTROSPECT_URL.*PORTAL_INTROSPECT_TOKEN|PORTAL_INTROSPECT_TOKEN.*PORTAL_INTROSPECT_URL/s);
  });
  it('주소가 http(s) 가 아니면 거부', () => {
    expect(() => parseConfig({ ...base, PORTAL_INTROSPECT_URL: 'ftp://portal/x', PORTAL_INTROSPECT_TOKEN: realLooking })).toThrowError(/PORTAL_INTROSPECT_URL/);
  });
  it('운영에서는 개발용 가짜 토큰(dev-fake-)과 DEV_TOOLS=true 를 거부', () => {
    expect(() => parseConfig({ ...base, PORTAL_INTROSPECT_TOKEN: 'dev-fake-0123456789abcdef0123456789' })).toThrowError(/개발용 가짜 토큰/);
    expect(() => parseConfig({ ...base, PORTAL_INTROSPECT_TOKEN: realLooking, DEV_TOOLS: 'true' })).toThrowError(/DEV_TOOLS/);
    const fakeDentweb = 'dev-fake-dentweb-token-should-not-print';
    expect(() => parseConfig({ ...base, PORTAL_INTROSPECT_TOKEN: realLooking, DENTWEB_INGRESS_TOKEN: fakeDentweb })).toThrowError(/DENTWEB_INGRESS_TOKEN/);
    try {
      parseConfig({ ...base, PORTAL_INTROSPECT_TOKEN: realLooking, DENTWEB_INGRESS_TOKEN: fakeDentweb });
    } catch (err) {
      expect((err as Error).message).not.toContain(fakeDentweb);
    }
  });
  it('오류 문구에 토큰 값을 적지 않는다', () => {
    const secret = 'dev-fake-never-print-this-0000000000';
    try {
      parseConfig({ ...base, PORTAL_INTROSPECT_TOKEN: secret });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain(secret);
    }
  });
  it('기본값: 로그인 주소 /, 개발 도구 꺼짐', () => {
    const c = parseConfig({ ...base, PORTAL_INTROSPECT_TOKEN: realLooking });
    expect(c.session.loginUrl).toBe('/');
    expect(c.devTools).toBe(false);
  });
});
