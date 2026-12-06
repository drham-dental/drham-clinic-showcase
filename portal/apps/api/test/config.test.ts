import { describe, expect, it } from 'vitest';
import { CADDY_PROXY_IP, ConfigError, loadConfig, parseEnvFile, PREVIEW_INTROSPECT_TOKEN, PREVIEW_REPORTS_ASSERTION_KEY, sha256Hex, type ConfigDeps } from '../src/config.ts';
import { matchClient } from '../src/internal.ts';

const GOOD = [
  'DB_PASSWORD=' + 'a'.repeat(40),
  'SESSION_SECRET=' + 'b'.repeat(40),
  'DEVICE_TOKEN_KEY=' + 'c'.repeat(40),
].join('\n');

function fakeFs(files: Record<string, { text: string; mode: number }>): ConfigDeps {
  return {
    readFile: (p) => {
      const f = files[p];
      if (!f) throw new Error('없음');
      return f.text;
    },
    fileMode: (p) => files[p]?.mode ?? null,
  };
}

describe('기동 모드 (ToDo 1.3)', () => {
  it('아무 설정이 없으면 미리보기 모드(가짜 데이터 전용)로 켜진다', () => {
    const c = loadConfig({}, fakeFs({}));
    expect(c.mode).toBe('preview');
    expect(c).toMatchObject({ data: 'fake-only' });
    expect(c.holidayApiKey).toBeNull();
    expect(c.holidayFetchNetwork).toBe(false);
    expect(c.holidayFeedDir).toBe('/var/lib/dental/holidays');
    expect(c.dentwebLeaveSync).toBe(false);
    expect(c.dentwebLeaveSyncDir).toBe('/var/lib/dental/leave-sync');
    expect(c.dentwebLeaveHistoryDays).toBe(100);
    expect(c.commandTriggerDir).toBe('/var/lib/dental/command-queue');
    expect(c.opsAgentTriggerDir).toBe('/var/lib/dental/ops-agent/trigger');
    expect(c.opsAgentRefreshWaitMs).toBe(15_000);
  });

  it('덴트웹 연차 표시는 on일 때만 켜지고, 일수·경로는 그 값만 받는다', () => {
    const on = loadConfig(
      { DENTWEB_LEAVE_SYNC: 'on', DENTWEB_LEAVE_HISTORY_DAYS: '30', DENTWEB_LEAVE_SYNC_DIR: '/tmp/leave-sync' },
      fakeFs({}),
    );
    expect(on.dentwebLeaveSync).toBe(true);
    expect(on.dentwebLeaveHistoryDays).toBe(30);
    expect(on.dentwebLeaveSyncDir).toBe('/tmp/leave-sync');
    expect(loadConfig({ DENTWEB_LEAVE_SYNC: '1' }, fakeFs({})).dentwebLeaveSync).toBe(false);
    expect(() => loadConfig({ DENTWEB_LEAVE_HISTORY_DAYS: '0' }, fakeFs({}))).toThrow(/DENTWEB_LEAVE_HISTORY_DAYS/);
    expect(() => loadConfig({ DENTWEB_LEAVE_SYNC_DIR: 'relative' }, fakeFs({}))).toThrow(/DENTWEB_LEAVE_SYNC_DIR/);
    expect(loadConfig({ COMMAND_TRIGGER_DIR: '' }, fakeFs({})).commandTriggerDir).toBeNull();
    expect(() => loadConfig({ OPS_AGENT_TRIGGER_DIR: 'relative' }, fakeFs({}))).toThrow(/OPS_AGENT_TRIGGER_DIR/);
    expect(loadConfig({ OPS_AGENT_REFRESH_WAIT_MS: '0' }, fakeFs({})).opsAgentRefreshWaitMs).toBe(0);
    expect(() => loadConfig({ OPS_AGENT_REFRESH_WAIT_MS: '60001' }, fakeFs({}))).toThrow(/OPS_AGENT_REFRESH_WAIT_MS/);
  });

  it('공휴일 키가 있으면 읽고, 비어 있으면 키 없는 출처를 쓴다', () => {
    expect(loadConfig({ KASI_HOLIDAY_API_KEY: '  test-key  ' }, fakeFs({})).holidayApiKey).toBe('test-key');
    expect(loadConfig({ KASI_HOLIDAY_API_KEY: '   ' }, fakeFs({})).holidayApiKey).toBeNull();
  });

  it('미리보기 모드는 DATABASE_URL·운영 DB 설정을 무시하고 미리보기 DB에만 접속한다', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://app_login:x@운영서버/dental', DATABASE_NAME: 'dental' }, fakeFs({}));
    expect(c.databaseUrl).not.toContain('운영서버');
    expect(new URL(c.databaseUrl).pathname).toBe('/dental_preview');
  });

  it('미리보기 모드에서 운영 DB 이름(dental)으로 바꾸려 하면 시작 거부(P14)', () => {
    expect(() => loadConfig({ PREVIEW_DATABASE_URL: 'postgres://app_login:x@127.0.0.1:5432/dental' }, fakeFs({}))).toThrow(/미리보기·테스트용 DB/);
  });

  it('P14: PRODUCTION=1인데 비밀값 파일이 없으면 시작을 거부한다', () => {
    expect(() => loadConfig({ PRODUCTION: '1' }, fakeFs({}))).toThrow(ConfigError);
    expect(() => loadConfig({ PRODUCTION: '1' }, fakeFs({}))).toThrow(/비밀값 파일/);
  });

  it('비밀값 파일을 다른 사용자도 읽을 수 있으면 거부한다', () => {
    const fs = fakeFs({ '/etc/dental/secrets.env': { text: GOOD, mode: 0o644 } });
    expect(() => loadConfig({ PRODUCTION: '1' }, fs)).toThrow(/600/);
  });

  it('비밀값이 빠졌거나 너무 짧으면 거부한다', () => {
    const fs = fakeFs({ '/s.env': { text: 'DB_PASSWORD=short', mode: 0o600 } });
    expect(() => loadConfig({ PRODUCTION: '1', DENTAL_SECRETS_FILE: '/s.env' }, fs)).toThrow(
      /DB_PASSWORD가 너무 짧음.*SESSION_SECRET 없음.*DEVICE_TOKEN_KEY 없음/,
    );
  });

  it('비밀값 파일이 올바르면 운영 모드로 켜진다', () => {
    const fs = fakeFs({ '/etc/dental/secrets.env': { text: GOOD, mode: 0o600 } });
    const c = loadConfig({ PRODUCTION: '1' }, fs);
    expect(c.mode).toBe('production');
    expect(new URL(c.databaseUrl)).toMatchObject({ username: 'app_login', hostname: 'db', pathname: '/dental' });
  });

  it('X-Forwarded-For 를 믿을 앞단: 운영은 Caddy 고정 주소 하나, 미리보기는 없음. 대역·0.0.0.0·틀린 주소는 거부(리뷰 수정 1차 PR-1)', () => {
    const fs = fakeFs({ '/etc/dental/secrets.env': { text: GOOD, mode: 0o600 } });
    expect(CADDY_PROXY_IP).toBe('172.30.3.2');
    expect(loadConfig({ PRODUCTION: '1' }, fs).trustedProxies).toEqual([CADDY_PROXY_IP]);
    expect(loadConfig({ PRODUCTION: '1', TRUSTED_PROXY: '172.30.3.2' }, fs).trustedProxies).toEqual(['172.30.3.2']);
    expect(loadConfig({}, fakeFs({})).trustedProxies).toEqual([]);
    expect(loadConfig({ TRUSTED_PROXY: '' }, fakeFs({})).trustedProxies).toEqual([]);
    for (const bad of ['172.30.0.0/16', '0.0.0.0', '10.0.0', '999.1.1.1', 'caddy', 'true']) {
      expect(() => loadConfig({ PRODUCTION: '1', TRUSTED_PROXY: bad }, fs), bad).toThrow(/TRUSTED_PROXY/);
    }
  });

  it('PRODUCTION=true 같은 애매한 값은 실수로 보고 거부한다', () => {
    expect(() => loadConfig({ PRODUCTION: 'true' }, fakeFs({}))).toThrow(/PRODUCTION=1/);
  });

  it('잘못된 PORT는 거부한다', () => {
    expect(() => loadConfig({ PORT: '99999' }, fakeFs({}))).toThrow(/PORT/);
  });

  it('비밀값 파일 형식: 주석·빈 줄·따옴표를 처리한다', () => {
    const m = parseEnvFile('# 주석\n\nA="x y"\nB=\'z\'\nC = 1\n잘못된줄');
    expect(Object.fromEntries(m)).toEqual({ A: 'x y', B: 'z', C: '1' });
  });
});

describe('내부 세션 확인 설정 (ADR 006 §7)', () => {
  const H = 'd'.repeat(64);
  const prodFs = (extra: Record<string, { text: string; mode: number }> = {}) =>
    fakeFs({ '/etc/dental/secrets.env': { text: GOOD, mode: 0o600 }, ...extra });

  it('미리보기: 내부 리스너는 127.0.0.1:8081, 미리보기 전용 토큰만', () => {
    const c = loadConfig({}, fakeFs({}));
    expect(c).toMatchObject({ internalHost: '127.0.0.1', internalPort: 8081 });
    expect(c.introspectClients).toEqual({ messenger: sha256Hex(PREVIEW_INTROSPECT_TOKEN) });
    expect(c.reportsAssertionKey).toBe(PREVIEW_REPORTS_ASSERTION_KEY);
  });

  it('운영: 0.0.0.0:8081(compose 내부 망에만, 바깥 게시 없음), 열쇠 파일이 없으면 꺼짐(null)', () => {
    const c = loadConfig({ PRODUCTION: '1' }, prodFs());
    expect(c).toMatchObject({ internalHost: '0.0.0.0', internalPort: 8081, introspectClients: null, reportsAssertionKey: null });
  });

  it('운영: 열쇠 파일의 해시만 읽는다', () => {
    const c = loadConfig({ PRODUCTION: '1', INTROSPECT_CLIENTS_FILE: '/i.env' }, prodFs({ '/i.env': { text: `INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256=${H}\n`, mode: 0o600 } }));
    expect(c.introspectClients).toEqual({ messenger: H });
  });

  it('운영: 열쇠 파일 권한이 600이 아니거나 해시 형식이 틀리면 시작 거부', () => {
    expect(() => loadConfig({ PRODUCTION: '1', INTROSPECT_CLIENTS_FILE: '/i.env' }, prodFs({ '/i.env': { text: `INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256=${H}`, mode: 0o640 } }))).toThrow(/600/);
    expect(() => loadConfig({ PRODUCTION: '1', INTROSPECT_CLIENTS_FILE: '/i.env' }, prodFs({ '/i.env': { text: 'INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256=raw-token', mode: 0o600 } }))).toThrow(/SHA-256/);
  });

  it('운영: 보고서 단언 열쇠는 600·16진수 64자만. 없거나 빈 파일이면 앱은 켜지고 열쇠는 null', () => {
    const hex = 'a'.repeat(64);
    expect(loadConfig({ PRODUCTION: '1' }, prodFs()).reportsAssertionKey).toBeNull();
    expect(loadConfig({ PRODUCTION: '1', REPORTS_ASSERTION_KEY_FILE: '/r.key' }, prodFs({ '/r.key': { text: '\n', mode: 0o600 } })).reportsAssertionKey).toBeNull();
    expect(loadConfig({ PRODUCTION: '1', REPORTS_ASSERTION_KEY_FILE: '/r.key' }, prodFs({ '/r.key': { text: `${hex}\n`, mode: 0o600 } })).reportsAssertionKey).toBe(hex);
    expect(() => loadConfig({ PRODUCTION: '1', REPORTS_ASSERTION_KEY_FILE: '/r.key' }, prodFs({ '/r.key': { text: hex, mode: 0o644 } }))).toThrow(/600/);
    expect(() => loadConfig({ PRODUCTION: '1', REPORTS_ASSERTION_KEY_FILE: '/r.key' }, prodFs({ '/r.key': { text: 'short', mode: 0o600 } }))).toThrow(/16진수/);
  });

  it('INTERNAL_PORT가 잘못됐거나 PORT와 같으면 거부', () => {
    expect(() => loadConfig({ INTERNAL_PORT: '0' }, fakeFs({}))).toThrow(/INTERNAL_PORT/);
    expect(() => loadConfig({ PORT: '8081' }, fakeFs({}))).toThrow(/INTERNAL_PORT/);
    expect(loadConfig({ INTERNAL_PORT: '9000' }, fakeFs({})).internalPort).toBe(9000);
  });

  it('matchClient: Bearer + 해시가 맞는 토큰만, 해시 자체·공백·다른 방식은 거부', () => {
    const clients = { messenger: sha256Hex('tok-123') };
    expect(matchClient('Bearer tok-123', clients)).toBe('messenger');
    for (const h of [undefined, '', 'Bearer', 'Bearer ', 'bearer tok-123', 'Basic tok-123', 'Bearer tok-1234', `Bearer ${sha256Hex('tok-123')}`, 'Bearer tok-123 ', 'Bearer tok 123', `Bearer ${'a'.repeat(513)}`]) {
      expect(matchClient(h, clients)).toBeNull();
    }
    expect(matchClient('Bearer tok-123', {})).toBeNull();
  });
});
