import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  deviceReportsSid,
  issueReportsAssertion,
  labLedgerReportsAllowed,
  REPORTS_ASSERTION_TTL_SEC,
  signReportsPayload,
  surgeryReportsAllowed,
  todayAppointmentsReportsAllowed,
  verifyReportsAssertion,
} from '../src/reports-assertion.ts';

const KEY = 'ab'.repeat(32);
const SUB = '11111111-1111-4111-8111-111111111111';
const SID = '22222222-2222-4222-8222-222222222222';
const PATH = '/reports/?kind=lab&id=fake:r2';
const NOW = 1_700_000_000;
const PY = fileURLToPath(new URL('../../../ops/reports/verify_assertion.py', import.meta.url));

function expectOk(token: string, method = 'GET', path = PATH, now = NOW) {
  const got = verifyReportsAssertion(KEY, token, { method, path, now });
  expect(got).toEqual({ ok: true, sub: SUB, sid: SID });
}

describe('보고서 단언', () => {
  it('원장·경로·60초에 묶이고 파이썬 검사와 같다', () => {
    const token = issueReportsAssertion(KEY, { sub: SUB, sid: SID, method: 'get', path: PATH, now: NOW });
    expectOk(token);
    expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: PATH, now: NOW + REPORTS_ASSERTION_TTL_SEC - 1 })).toMatchObject({ ok: true });
    const dir = mkdtempSync(join(tmpdir(), 'dental-assert-'));
    const file = join(dir, 'key');
    writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
    const py = execFileSync('python3', [PY, 'issue', '--key-file', file, '--sub', SUB, '--sid', SID, '--method', 'GET', '--path', PATH, '--now', String(NOW)], {
      encoding: 'utf8',
    }).trim();
    expect(py).toBe(token);
    const checked = execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'GET', '--path', PATH, '--now', String(NOW)], {
      encoding: 'utf8',
      input: token,
    }).trim();
    expect(checked).toBe('ok');
    expect(token).not.toContain(KEY);
  });

  it('변조·만료·다른 경로·다른 메서드·다른 역할·너무 긴 수명을 거부한다', () => {
    const token = issueReportsAssertion(KEY, { sub: SUB, sid: SID, method: 'GET', path: PATH, now: NOW });
    expect(verifyReportsAssertion(KEY, `${token}x`, { method: 'GET', path: PATH, now: NOW })).toMatchObject({ ok: false, reason: 'mac' });
    const mac = token.split('.')[2] ?? '';
    const mid = Math.floor(mac.length / 2);
    const flipped = `${token.slice(0, token.length - mac.length + mid)}${mac[mid] === 'A' ? 'B' : 'A'}${token.slice(token.length - mac.length + mid + 1)}`;
    expect(flipped).not.toBe(token);
    expect(verifyReportsAssertion(KEY, flipped, { method: 'GET', path: PATH, now: NOW })).toMatchObject({ ok: false, reason: 'mac' });
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(mac.at(-1) ?? 'A');
    const nonCanonical = `${token.slice(0, -1)}${alphabet[last ^ 1]}`;
    expect(nonCanonical).not.toBe(token);
    expect(verifyReportsAssertion(KEY, nonCanonical, { method: 'GET', path: PATH, now: NOW })).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyReportsAssertion('cd'.repeat(32), token, { method: 'GET', path: PATH, now: NOW })).toMatchObject({ ok: false, reason: 'mac' });
    expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: PATH, now: NOW + REPORTS_ASSERTION_TTL_SEC })).toMatchObject({ ok: false, reason: 'expired' });
    expect(verifyReportsAssertion(KEY, token, { method: 'POST', path: PATH, now: NOW })).toMatchObject({ ok: false, reason: 'method' });
    expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: '/reports/api/open', now: NOW })).toMatchObject({ ok: false, reason: 'path' });
    const desk = signReportsPayload(KEY, {
      v: 1,
      aud: 'dentweb-reports',
      sub: SUB,
      sid: SID,
      role: 'desk',
      iat: NOW,
      exp: NOW + 60,
      method: 'GET',
      path: PATH,
    });
    expect(verifyReportsAssertion(KEY, desk, { method: 'GET', path: PATH, now: NOW })).toMatchObject({ ok: false, reason: 'role' });
    const longLived = signReportsPayload(KEY, {
      v: 1,
      aud: 'dentweb-reports',
      sub: SUB,
      sid: SID,
      role: 'owner',
      iat: NOW,
      exp: NOW + 121,
      method: 'GET',
      path: PATH,
    });
    expect(verifyReportsAssertion(KEY, longLived, { method: 'GET', path: PATH, now: NOW })).toMatchObject({ ok: false, reason: 'lifetime' });
    expect(verifyReportsAssertion(KEY, 'v1.not-a-token', { method: 'GET', path: PATH, now: NOW })).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('수술일정 주소만 lab·desk·staff 를 받고, 기기 sid는 토큰 해시가 바뀔 때만 바뀐다', () => {
    const dev = '33333333-3333-4333-8333-333333333333';
    const hash = Buffer.alloc(32, 7);
    const sid = deviceReportsSid(dev, hash);
    expect(sid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(deviceReportsSid(dev, hash)).toBe(sid);
    expect(deviceReportsSid(dev, Buffer.alloc(32, 8))).not.toBe(sid);
    expect(sid).not.toContain(hash.toString('hex'));
    const surgery = '/reports/surgery';
    const token = issueReportsAssertion(KEY, { sub: dev, sid, role: 'lab', method: 'GET', path: surgery, now: NOW });
    const payload = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['v', 'aud', 'sub', 'sid', 'role', 'iat', 'exp', 'method', 'path']);
    expect(payload).toMatchObject({ role: 'lab', sub: dev, sid, path: surgery });
    expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: surgery, now: NOW })).toMatchObject({ ok: true, sub: dev, sid });
    expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: '/reports/', now: NOW })).toMatchObject({ ok: false, reason: 'role' });
    expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: surgery, now: NOW + REPORTS_ASSERTION_TTL_SEC })).toMatchObject({
      ok: false,
      reason: 'expired',
    });
    const macPart = token.split('.')[2] ?? '';
    const mid = Math.floor(macPart.length / 2);
    const flipped = `${token.slice(0, token.length - macPart.length + mid)}${macPart[mid] === 'A' ? 'B' : 'A'}${token.slice(token.length - macPart.length + mid + 1)}`;
    expect(verifyReportsAssertion(KEY, flipped, { method: 'GET', path: surgery, now: NOW })).toMatchObject({ ok: false, reason: 'mac' });
    for (const role of ['lab', 'desk', 'staff'] as const) {
      const api = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'GET', path: '/reports/api/surgery?day=1', now: NOW });
      expect(verifyReportsAssertion(KEY, api, { method: 'GET', path: '/reports/api/surgery?day=1', now: NOW })).toMatchObject({ ok: true });
      const check = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'POST', path: '/reports/api/surgery/check', now: NOW });
      expect(verifyReportsAssertion(KEY, check, { method: 'POST', path: '/reports/api/surgery/check', now: NOW })).toMatchObject({ ok: true });
      const asset = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'GET', path: '/reports/static/app.css', now: NOW });
      expect(verifyReportsAssertion(KEY, asset, { method: 'GET', path: '/reports/static/app.css', now: NOW })).toMatchObject({ ok: true });
    }
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'lab', method: 'GET', path: '/reports/lab-stats', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'desk', method: 'POST', path: '/reports/api/surgery', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path: '/reports/api/surgery/check', now: NOW })).toThrow();
    const other = signReportsPayload(KEY, {
      v: 1,
      aud: 'dentweb-reports',
      sub: dev,
      sid,
      role: 'lab',
      iat: NOW,
      exp: NOW + 60,
      method: 'GET',
      path: '/reports/lab-stats',
    });
    expect(verifyReportsAssertion(KEY, other, { method: 'GET', path: '/reports/lab-stats', now: NOW })).toMatchObject({ ok: false, reason: 'role' });
    expect(surgeryReportsAllowed('GET', '/reports/static/')).toBe(false);
    expect(surgeryReportsAllowed('GET', '/reports/static')).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), 'dental-assert-seat-'));
    const file = join(dir, 'key');
    writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
    const checked = execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'GET', '--path', surgery, '--now', String(NOW)], {
      encoding: 'utf8',
      input: token,
    }).trim();
    expect(checked).toBe('ok');
    let denied = '';
    try {
      execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'GET', '--path', '/reports/', '--now', String(NOW)], {
        encoding: 'utf8',
        input: token,
      });
    } catch (e) {
      denied = String((e as { stdout?: string }).stdout ?? '');
    }
    expect(denied.trim()).toBe('deny role');
  });

  it('기공장부 단언은 GET 두 주소와 정적 파일만 맞고, 경영·수술일정 주소로는 넘어가지 않는다', () => {
    const dev = '33333333-3333-4333-8333-333333333333';
    const sid = deviceReportsSid(dev, Buffer.alloc(32, 9));
    for (const role of ['lab', 'desk', 'staff'] as const) {
      for (const path of ['/reports/lab-ledger', '/reports/api/lab-ledger', '/reports/lab-ledger?room=1'] as const) {
        const token = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'GET', path, now: NOW });
        expect(verifyReportsAssertion(KEY, token, { method: 'GET', path, now: NOW }), `${role} ${path}`).toMatchObject({ ok: true, sub: dev, sid });
        expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: '/reports/lab-stats', now: NOW })).toMatchObject({ ok: false, reason: 'role' });
        expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: '/reports/', now: NOW })).toMatchObject({ ok: false, reason: 'role' });
        expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: '/reports/surgery', now: NOW })).toMatchObject({ ok: false, reason: 'path' });
      }
      const asset = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'GET', path: '/reports/static/app.css', now: NOW });
      expect(verifyReportsAssertion(KEY, asset, { method: 'GET', path: '/reports/static/app.css', now: NOW })).toMatchObject({ ok: true });
    }
    const check = '/reports/api/lab-ledger/check';
    for (const role of ['lab', 'desk', 'staff'] as const) {
      const token = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'post', path: check, now: NOW });
      expect(verifyReportsAssertion(KEY, token, { method: 'POST', path: check, now: NOW }), role).toMatchObject({ ok: true, sub: dev, sid });
      const withQuery = `${check}?id=fake`;
      const queried = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'POST', path: withQuery, now: NOW });
      expect(verifyReportsAssertion(KEY, queried, { method: 'POST', path: withQuery, now: NOW })).toMatchObject({ ok: true });
      expect(verifyReportsAssertion(KEY, queried, { method: 'POST', path: check, now: NOW })).toMatchObject({ ok: false, reason: 'path' });
    }
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path: check, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path: `${check}/`, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path: `${check}/extra`, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'lab', method: 'POST', path: '/reports/api/lab-ledger/Check', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'desk', method: 'POST', path: '/reports/api/lab-ledger%2fcheck', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path: '/reports/api/lab-ledger/check/../check', now: NOW })).toThrow();
    expect(labLedgerReportsAllowed('POST', check)).toBe(true);
    expect(labLedgerReportsAllowed('POST', `${check}?id=fake`)).toBe(true);
    expect(labLedgerReportsAllowed('GET', check)).toBe(false);
    expect(labLedgerReportsAllowed('POST', `${check}/`)).toBe(false);
    expect(labLedgerReportsAllowed('POST', '/reports/api/lab-ledger/check%2f..')).toBe(false);
    const posted = issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path: check, now: NOW });
    const pyDir = mkdtempSync(join(tmpdir(), 'dental-assert-check-'));
    const pyFile = join(pyDir, 'key');
    writeFileSync(pyFile, `${KEY}\n`, { mode: 0o600 });
    const pyOk = execFileSync('python3', [PY, 'check', '--key-file', pyFile, '--method', 'POST', '--path', check, '--now', String(NOW)], {
      encoding: 'utf8',
      input: posted,
    }).trim();
    expect(pyOk).toBe('ok');
    const note = '/reports/api/lab-ledger/note';
    const exportPath = '/reports/api/lab-ledger/export';
    for (const role of ['lab', 'desk', 'staff'] as const) {
      const token = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'POST', path: note, now: NOW });
      expect(verifyReportsAssertion(KEY, token, { method: 'POST', path: note, now: NOW }), role).toMatchObject({ ok: true, sub: dev, sid });
      const withQuery = `${note}?id=fake`;
      const queried = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'POST', path: withQuery, now: NOW });
      expect(verifyReportsAssertion(KEY, queried, { method: 'POST', path: withQuery, now: NOW })).toMatchObject({ ok: true });
      expect(verifyReportsAssertion(KEY, queried, { method: 'POST', path: note, now: NOW })).toMatchObject({ ok: false, reason: 'path' });
    }
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path: note, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path: `${note}/`, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path: `${note}/extra`, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'lab', method: 'POST', path: '/reports/api/lab-ledger/Note', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'desk', method: 'POST', path: '/reports/api/lab-ledger%2fnote', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path: '/reports/api/lab-ledger/note/../note', now: NOW })).toThrow();
    for (const method of ['GET', 'POST'] as const) {
      expect(labLedgerReportsAllowed(method, exportPath)).toBe(false);
      expect(labLedgerReportsAllowed(method, `${exportPath}/`)).toBe(false);
      expect(labLedgerReportsAllowed(method, '/reports/api/lab-ledger/Export')).toBe(false);
      expect(labLedgerReportsAllowed(method, '/reports/api/lab-ledger%2fexport')).toBe(false);
      expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method, path: exportPath, now: NOW })).toThrow();
      expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'lab', method, path: `${exportPath}?day=1`, now: NOW })).toThrow();
    }
    expect(labLedgerReportsAllowed('POST', note)).toBe(true);
    expect(labLedgerReportsAllowed('POST', `${note}?id=fake`)).toBe(true);
    expect(labLedgerReportsAllowed('GET', note)).toBe(false);
    expect(labLedgerReportsAllowed('POST', `${note}/`)).toBe(false);
    expect(labLedgerReportsAllowed('POST', '/reports/api/lab-ledger/note%2f..')).toBe(false);
    const noted = issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path: note, now: NOW });
    const noteOk = execFileSync('python3', [PY, 'check', '--key-file', pyFile, '--method', 'POST', '--path', note, '--now', String(NOW)], {
      encoding: 'utf8',
      input: noted,
    }).trim();
    expect(noteOk).toBe('ok');
    let exportDenied = '';
    try {
      execFileSync('python3', [PY, 'check', '--key-file', pyFile, '--method', 'GET', '--path', exportPath, '--now', String(NOW)], {
        encoding: 'utf8',
        input: noted,
      });
    } catch (e) {
      exportDenied = String((e as { stdout?: string }).stdout ?? '');
    }
    expect(exportDenied.trim()).toBe('deny role');
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path: '/reports/lab-ledger', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path: '/reports/lab-stats', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'desk', method: 'GET', path: '/reports/', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'lab', method: 'GET', path: '/reports/lab-ledger/extra', now: NOW })).toThrow();
    expect(labLedgerReportsAllowed('GET', '/reports/lab-ledger')).toBe(true);
    expect(labLedgerReportsAllowed('GET', '/reports/api/lab-ledger?day=1')).toBe(true);
    expect(labLedgerReportsAllowed('HEAD', '/reports/lab-ledger')).toBe(false);
    expect(labLedgerReportsAllowed('GET', '/reports/lab-ledger/')).toBe(false);
    expect(labLedgerReportsAllowed('GET', '/reports/api/lab-ledger/export')).toBe(false);
    expect(labLedgerReportsAllowed('GET', '/reports/lab-stats')).toBe(false);
    expect(labLedgerReportsAllowed('GET', '/reports/surgery')).toBe(false);
    expect(labLedgerReportsAllowed('GET', '/reports/static/')).toBe(false);
    expect(surgeryReportsAllowed('GET', '/reports/lab-ledger')).toBe(false);
    const token = issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path: '/reports/lab-ledger', now: NOW });
    const dir = mkdtempSync(join(tmpdir(), 'dental-assert-lab-'));
    const file = join(dir, 'key');
    writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
    const checked = execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'GET', '--path', '/reports/lab-ledger', '--now', String(NOW)], {
      encoding: 'utf8',
      input: token,
    }).trim();
    expect(checked).toBe('ok');
    let denied = '';
    try {
      execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'GET', '--path', '/reports/lab-stats', '--now', String(NOW)], {
        encoding: 'utf8',
        input: token,
      });
    } catch (e) {
      denied = String((e as { stdout?: string }).stdout ?? '');
    }
    expect(denied.trim()).toBe('deny role');
  });

  it('픽스처 POST 는 fixture 와 그 아래만 맞고, 환자·알 수 없는 역할과 내보내기는 거부한다', () => {
    const dev = '33333333-3333-4333-8333-333333333333';
    const sid = deviceReportsSid(dev, Buffer.alloc(32, 13));
    const fixture = '/reports/api/lab-ledger/fixture';
    const exportPath = '/reports/api/lab-ledger/export';
    const opened = [fixture, `${fixture}?id=fake`, `${fixture}/`, `${fixture}/record`, `${fixture}/record/save`, `${fixture}/fake-1`] as const;
    for (const role of ['lab', 'desk', 'staff'] as const) {
      for (const path of opened) {
        const token = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'POST', path, now: NOW });
        expect(verifyReportsAssertion(KEY, token, { method: 'POST', path, now: NOW }), `${role} ${path}`).toMatchObject({ ok: true, sub: dev, sid });
      }
    }
    const owner = issueReportsAssertion(KEY, { sub: SUB, sid: SID, role: 'owner', method: 'POST', path: `${fixture}/record`, now: NOW });
    expect(verifyReportsAssertion(KEY, owner, { method: 'POST', path: `${fixture}/record`, now: NOW })).toMatchObject({ ok: true, sub: SUB, sid: SID });
    const deniedPaths = [
      '/reports/api/lab-ledger/Fixture',
      '/reports/api/lab-ledger/fixtures',
      '/reports/api/lab-ledger/fixture-extra',
      '/reports/api/lab-ledger/%66ixture',
      '/reports/api/lab-ledger/fixture%2frecord',
      '/reports/api/lab-ledger/fixture/%2e%2e/export',
      '/reports/api/lab-ledger/fixture/%2E%2E',
      '/reports/api/lab-ledger/fixture/%2fexport',
      '/reports/api/lab-ledger/fixture/%5cexport',
      '/reports/api/lab-ledger/fixture/../fixture',
      exportPath,
      `${exportPath}?day=1`,
    ];
    for (const path of deniedPaths) {
      expect(labLedgerReportsAllowed('POST', path), path).toBe(false);
      expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path, now: NOW }), path).toThrow();
    }
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE'] as const) {
      expect(labLedgerReportsAllowed(method, fixture)).toBe(false);
      expect(labLedgerReportsAllowed(method, `${fixture}/record`)).toBe(false);
      expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'lab', method, path: fixture, now: NOW })).toThrow();
    }
    expect(labLedgerReportsAllowed('POST', fixture)).toBe(true);
    expect(labLedgerReportsAllowed('POST', `${fixture}/record?id=fake`)).toBe(true);
    expect(labLedgerReportsAllowed('GET', exportPath)).toBe(false);
    const posted = issueReportsAssertion(KEY, { sub: dev, sid, role: 'desk', method: 'POST', path: `${fixture}/record`, now: NOW });
    const dir = mkdtempSync(join(tmpdir(), 'dental-assert-fixture-'));
    const file = join(dir, 'key');
    writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
    const pyOk = execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'POST', '--path', `${fixture}/record`, '--now', String(NOW)], {
      encoding: 'utf8',
      input: posted,
    }).trim();
    expect(pyOk).toBe('ok');
    for (const role of ['patient', 'unknown'] as const) {
      const forged = signReportsPayload(KEY, {
        v: 1,
        aud: 'dentweb-reports',
        sub: dev,
        sid,
        role,
        iat: NOW,
        exp: NOW + 60,
        method: 'POST',
        path: fixture,
      });
      expect(verifyReportsAssertion(KEY, forged, { method: 'POST', path: fixture, now: NOW }), role).toMatchObject({ ok: false, reason: 'role' });
      let denied = '';
      try {
        execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'POST', '--path', fixture, '--now', String(NOW)], {
          encoding: 'utf8',
          input: forged,
        });
      } catch (e) {
        denied = String((e as { stdout?: string }).stdout ?? '');
      }
      expect(denied.trim(), role).toBe('deny role');
    }
    let exportDenied = '';
    try {
      execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'POST', '--path', exportPath, '--now', String(NOW)], {
        encoding: 'utf8',
        input: posted,
      });
    } catch (e) {
      exportDenied = String((e as { stdout?: string }).stdout ?? '');
    }
    expect(exportDenied.trim()).toBe('deny role');
  });

  it('오늘 예약 단언은 데스크·직원 GET 한 주소만 맞고, 기공·다른 메서드·경로 변형은 거부한다', () => {
    const dev = '33333333-3333-4333-8333-333333333333';
    const sid = deviceReportsSid(dev, Buffer.alloc(32, 11));
    const path = '/reports/api/today-appointments';
    for (const role of ['desk', 'staff'] as const) {
      const token = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'get', path, now: NOW });
      expect(verifyReportsAssertion(KEY, token, { method: 'GET', path, now: NOW }), role).toMatchObject({ ok: true, sub: dev, sid });
      const withQuery = `${path}?day=2026-11-17`;
      const queried = issueReportsAssertion(KEY, { sub: dev, sid, role, method: 'GET', path: withQuery, now: NOW });
      expect(verifyReportsAssertion(KEY, queried, { method: 'GET', path: withQuery, now: NOW })).toMatchObject({ ok: true });
      expect(verifyReportsAssertion(KEY, queried, { method: 'GET', path, now: NOW })).toMatchObject({ ok: false, reason: 'path' });
      expect(verifyReportsAssertion(KEY, token, { method: 'GET', path: '/reports/lab-ledger', now: NOW })).toMatchObject({ ok: false, reason: 'path' });
      expect(verifyReportsAssertion(KEY, token, { method: 'POST', path, now: NOW })).toMatchObject({ ok: false, reason: 'role' });
    }
    const owner = issueReportsAssertion(KEY, { sub: SUB, sid: SID, role: 'owner', method: 'GET', path, now: NOW });
    expect(verifyReportsAssertion(KEY, owner, { method: 'GET', path, now: NOW })).toMatchObject({ ok: true, sub: SUB, sid: SID });
    const ownerPost = issueReportsAssertion(KEY, { sub: SUB, sid: SID, role: 'owner', method: 'POST', path, now: NOW });
    expect(verifyReportsAssertion(KEY, ownerPost, { method: 'POST', path, now: NOW })).toMatchObject({ ok: true });
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'lab', method: 'GET', path, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'POST', path, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'desk', method: 'HEAD', path, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path: `${path}/`, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path: `${path}/extra`, now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'desk', method: 'GET', path: '/reports/api/Today-Appointments', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path: '/reports/api/today-appointments%2f..', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'desk', method: 'GET', path: '/reports/api/%74oday-appointments', now: NOW })).toThrow();
    expect(() => issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path: `${path}/../today-appointments`, now: NOW })).toThrow();
    expect(todayAppointmentsReportsAllowed('GET', path)).toBe(true);
    expect(todayAppointmentsReportsAllowed('GET', `${path}?day=1`)).toBe(true);
    expect(todayAppointmentsReportsAllowed('POST', path)).toBe(false);
    expect(todayAppointmentsReportsAllowed('HEAD', path)).toBe(false);
    expect(todayAppointmentsReportsAllowed('GET', `${path}/`)).toBe(false);
    expect(todayAppointmentsReportsAllowed('GET', `${path}/extra`)).toBe(false);
    expect(todayAppointmentsReportsAllowed('GET', '/reports/api/Today-Appointments')).toBe(false);
    expect(todayAppointmentsReportsAllowed('GET', '/reports/api/today-appointments%2f..')).toBe(false);
    expect(todayAppointmentsReportsAllowed('GET', '/reports/api/%74oday-appointments')).toBe(false);
    expect(todayAppointmentsReportsAllowed('GET', `${path}/../today-appointments`)).toBe(false);
    expect(labLedgerReportsAllowed('GET', path)).toBe(false);
    expect(surgeryReportsAllowed('GET', path)).toBe(false);
    const lab = signReportsPayload(KEY, {
      v: 1,
      aud: 'dentweb-reports',
      sub: dev,
      sid,
      role: 'lab',
      iat: NOW,
      exp: NOW + 60,
      method: 'GET',
      path,
    });
    expect(verifyReportsAssertion(KEY, lab, { method: 'GET', path, now: NOW })).toMatchObject({ ok: false, reason: 'role' });
    const token = issueReportsAssertion(KEY, { sub: dev, sid, role: 'staff', method: 'GET', path, now: NOW });
    const dir = mkdtempSync(join(tmpdir(), 'dental-assert-today-'));
    const file = join(dir, 'key');
    writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
    const checked = execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'GET', '--path', path, '--now', String(NOW)], {
      encoding: 'utf8',
      input: token,
    }).trim();
    expect(checked).toBe('ok');
    let denied = '';
    try {
      execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'GET', '--path', path, '--now', String(NOW)], {
        encoding: 'utf8',
        input: lab,
      });
    } catch (e) {
      denied = String((e as { stdout?: string }).stdout ?? '');
    }
    expect(denied.trim()).toBe('deny role');
    let posted = '';
    try {
      execFileSync('python3', [PY, 'check', '--key-file', file, '--method', 'POST', '--path', path, '--now', String(NOW)], {
        encoding: 'utf8',
        input: token,
      });
    } catch (e) {
      posted = String((e as { stdout?: string }).stdout ?? '');
    }
    expect(posted.trim()).toBe('deny role');
  });
});
