// 직원 명부 파일(staff-roster.json): 실제 PostgreSQL 18 + 실제 서버 경로. 가짜 이름만(가짜·시험 접두어).
// 사건(등록·수정·퇴사·자료 삭제) 뒤에만 쓰고, 커밋 뒤에 쓰고, generated_at만 바뀌면 쓰지 않고, 실패해도 요청은 성공한다.
// 기동 시 한 번은 실제 main.ts 프로세스를 띄워 확인한다.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runRetention } from '../src/services/retention.ts';
import { STAFF_ROSTER_FILE, queueStaffRosterPublish, whenStaffRosterIdle, type StaffRosterFile } from '../src/services/staffRoster.ts';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const SEOUL_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+09:00$/;
const FAKE_PHONE = '010-0000-1234';

let h: Harness;
let owner: string;
let dir: string;
let today: string;
let created: string;
let kept: { staffId: string };
let old: { staffId: string };

const rosterPath = () => join(dir, STAFF_ROSTER_FILE);
async function roster(): Promise<StaffRosterFile> {
  return JSON.parse(await readFile(rosterPath(), 'utf8')) as StaffRosterFile;
}
async function rowOf(id: string) {
  return (await roster()).rows.find((r) => r.id === id);
}
/** 파일이 그대로인지: inode·수정 시각 */
async function fileStamp(path = rosterPath()) {
  const s = await stat(path);
  return `${s.ino}:${s.mtimeMs}`;
}
/** 요청이 커밋 뒤 걸어 둔 쓰기(있으면)가 끝날 때까지. 새로 쓰지는 않는다 */
const settle = () => whenStaffRosterIdle(h.config.staffRosterDir!);
/** DB에서 직접 계산한 기대값(자료 삭제된 직원 제외, 이름 다듬기, 이름·id 순) */
async function expectedRows() {
  const r = await h.m.query(
    `SELECT s.id, btrim(s.name) AS name, s.status, s.job_title FROM core.staff s
      WHERE NOT EXISTS (SELECT 1 FROM ops.staff_retention_case rc WHERE rc.staff_id = s.id AND rc.status = 'erased')`,
  );
  type Row = { id: string; name: string; status: string; job_title: string };
  return (r.rows as Row[]).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
}
const seoulMidnight = (iso: string) => new Date(`${iso}T00:00:00+09:00`);
const plusYears = (iso: string, y: number) => `${Number(iso.slice(0, 4)) + y}${iso.slice(4)}`;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'staff-roster-db-'));
  h = await setup({ staffRosterDir: dir });
  today = seoulToday(h.clock());
  owner = await h.loginOwner((await h.device('owner')).cookie);
  kept = await h.addStaff('가짜유지');
  old = await h.addStaff('가짜오래', { hire: '2019-03-04' });
  // 앞뒤 공백이 있는 이름(예전 자료). 직종은 기공사
  await h.m.query(`UPDATE core.staff SET name = '  가짜공백  ', job_title = '치과기공사' WHERE id = $1`, [kept.staffId]);
});
afterAll(async () => {
  if (h?.config.staffRosterDir) await whenStaffRosterIdle(h.config.staffRosterDir);
  await h?.close();
  await rm(dir, { recursive: true, force: true });
});

describe('직원 명부 파일', () => {
  it('기동 때처럼 한 번 부르면 지금 DB 전체를 쓴다(이름 다듬기, 직종은 화면 값 그대로, 개인 정보 없음)', async () => {
    await expect(stat(rosterPath())).rejects.toThrow(); // 사건 전에는 파일이 없다(타이머가 쓰지 않는다)
    await queueStaffRosterPublish({ db: h.appDb, config: h.config, clock: h.clock }, { error: () => undefined });
    const doc = await roster();
    expect(Object.keys(doc)).toEqual(['version', 'generated_at', 'rows']);
    expect(doc.version).toBe(1);
    expect(doc.generated_at).toMatch(SEOUL_STAMP);
    expect(doc.rows).toEqual(await expectedRows());
    expect(await rowOf(kept.staffId)).toEqual({ id: kept.staffId, name: '가짜공백', status: 'active', job_title: '치과기공사' });
    const text = await readFile(rosterPath(), 'utf8');
    expect(text).not.toContain('010-0000-0000'); // harness 가 넣는 가짜 연락처
    expect(text).not.toMatch(/hire|phone|birth|address|2019-03-04/);
    expect((await stat(rosterPath())).mode & 0o777).toBe(0o640);
  });

  it('등록하면(POST /api/staff) 커밋 뒤 새 직원이 파일에 들어간다', async () => {
    const r = await h.call('POST', '/api/staff', {
      cookie: owner,
      body: { name: '시험등록', jobTitle: '코디네이터', hireDate: '2025-03-03', phone: FAKE_PHONE, term: { employmentType: 'regular', dailyMinutes: [480, 480, 480, 480, 480, 0, 0] } },
    });
    expect(r.status).toBe(200);
    created = r.body.staff.id;
    await vi.waitFor(async () => expect(await rowOf(created)).toEqual({ id: created, name: '시험등록', status: 'active', job_title: '코디네이터' }), { timeout: 5000 });
    await settle();
    expect(await readFile(rosterPath(), 'utf8')).not.toContain(FAKE_PHONE);
    expect((await roster()).rows).toEqual(await expectedRows());
  });

  it('수정하면(PATCH 이름·직종) 바로 바뀐다', async () => {
    const r = await h.call('PATCH', `/api/staff/${created}`, { cookie: owner, body: { name: '시험수정', jobTitle: '없음' } });
    expect(r.status).toBe(200);
    await vi.waitFor(async () => expect(await rowOf(created)).toEqual({ id: created, name: '시험수정', status: 'active', job_title: '없음' }), { timeout: 5000 });
  });

  it('파일 칸이 그대로인 수정(연차 없음 표시·연락처)은 파일을 다시 쓰지 않는다(generated_at도 그대로)', async () => {
    await settle();
    const before = await fileStamp();
    const text = await readFile(rosterPath(), 'utf8');
    h.advance(60_000); // 시계가 가도 generated_at 만 바뀌는 쓰기는 없다
    const r = await h.call('PATCH', `/api/staff/${created}`, { cookie: owner, body: { leaveExempt: true, phone: '010-0000-9999' } });
    expect(r.status).toBe(200);
    await settle();
    expect(await fileStamp()).toBe(before);
    expect(await readFile(rosterPath(), 'utf8')).toBe(text);
  });

  it('요청이 실패해 되돌려지면(없는 직원 404) 파일은 그대로다', async () => {
    const before = await fileStamp();
    const r = await h.call('PATCH', '/api/staff/0190a000-0000-7000-8000-0000000000ff', { cookie: owner, body: { name: '시험없음' } });
    expect(r.status).toBe(404);
    await settle();
    expect(await fileStamp()).toBe(before);
    expect(await readFile(rosterPath(), 'utf8')).not.toContain('시험없음');
  });

  it('퇴사 처리하면 status 가 retired 가 된다(줄은 남는다)', async () => {
    const r = await h.call('POST', `/api/staff/${created}/retire`, { cookie: owner, body: { lastWorkDate: today } });
    expect(r.status).toBe(200);
    await vi.waitFor(async () => expect((await rowOf(created))?.status).toBe('retired'), { timeout: 5000 });
    expect(await rowOf(created)).toEqual({ id: created, name: '시험수정', status: 'retired', job_title: '없음' });
  });

  it('원장이 자료를 지우면(Q29) 그 직원은 파일에서 빠진다("삭제된 직원" 줄도 없음)', async () => {
    const oldLast = addDaysIso(today, -1200);
    const r1 = await h.call('POST', `/api/staff/${old.staffId}/retire`, { cookie: owner, body: { lastWorkDate: oldLast } });
    expect(r1.status).toBe(200);
    await vi.waitFor(async () => expect((await rowOf(old.staffId))?.status).toBe('retired'), { timeout: 5000 });
    expect((await runRetention(h.appDb, seoulMidnight(plusYears(oldLast, 3)))).casesNotified).toBe(1);
    const r2 = await h.call('POST', `/api/owner/retention/${old.staffId}/erase`, { cookie: owner });
    expect(r2.status).toBe(200);
    await vi.waitFor(async () => expect(await rowOf(old.staffId)).toBeUndefined(), { timeout: 5000 });
    await settle();
    expect(await readFile(rosterPath(), 'utf8')).not.toContain('삭제된 직원');
    expect((await roster()).rows).toEqual(await expectedRows());
    expect((await h.m.query(`SELECT name FROM core.staff WHERE id = $1`, [old.staffId])).rows[0].name).toBe('삭제된 직원');
  });

  it('여러 수정이 한꺼번에 와도 마지막 파일은 마지막 DB 상태다', async () => {
    const extra = await Promise.all(['시험동시가', '시험동시나', '시험동시다'].map((n) => h.addStaff(n)));
    const results = await Promise.all(
      extra.flatMap((s, i) => [
        h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: owner, body: { name: `시험바뀜${i}` } }),
        h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: owner, body: { jobTitle: '치과위생사' } }),
      ]),
    );
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    await settle();
    expect((await roster()).rows).toEqual(await expectedRows());
    for (const [i, s] of extra.entries()) expect(await rowOf(s.staffId)).toEqual({ id: s.staffId, name: `시험바뀜${i}`, status: 'active', job_title: '치과위생사' });
  });

  it('파일을 쓰지 못해도 등록·수정·퇴사·자료 삭제는 성공하고, 로그만 남는다. 고친 뒤 다음 사건에 따라잡는다', async () => {
    const good = h.config.staffRosterDir!;
    const blocker = join(good, 'blocker');
    await writeFile(blocker, 'x');
    const broken = join(blocker, 'roster'); // 파일 아래 폴더 → mkdir·쓰기 실패(root 여도)
    const before = await fileStamp();
    h.config.staffRosterDir = broken;
    const logStart = h.logs.length;
    try {
      const c = await h.call('POST', '/api/staff', {
        cookie: owner,
        body: { name: '시험실패', jobTitle: '간호조무사', hireDate: '2025-03-03', term: { employmentType: 'regular', dailyMinutes: [480, 480, 480, 480, 480, 0, 0] } },
      });
      expect(c.status).toBe(200);
      await whenStaffRosterIdle(broken);
      const id: string = c.body.staff.id;
      const p = await h.call('PATCH', `/api/staff/${id}`, { cookie: owner, body: { name: '시험실패수정' } });
      expect(p.status).toBe(200);
      await whenStaffRosterIdle(broken);
      const t = await h.call('POST', `/api/staff/${id}/retire`, { cookie: owner, body: { lastWorkDate: today } });
      expect(t.status).toBe(200);
      await whenStaffRosterIdle(broken);
      const db = (await h.m.query(`SELECT name, status FROM core.staff WHERE id = $1`, [id])).rows[0];
      expect(db).toEqual({ name: '시험실패수정', status: 'retired' });
      const failures = h.logs.slice(logStart).filter((l) => l.includes('직원 명부 파일을 쓰지 못했습니다'));
      expect(failures.length).toBeGreaterThanOrEqual(3);
      for (const line of failures) expect(line).not.toContain('시험실패'); // 이름은 로그에 내지 않는다
      expect(await fileStamp(join(good, STAFF_ROSTER_FILE))).toBe(before); // 좋은 폴더의 파일은 손대지 않음
    } finally {
      h.config.staffRosterDir = good;
      await rm(blocker, { force: true });
    }
    // 고친 뒤 다음 사건 한 번이면 밀린 변경까지 모두 반영
    const r = await h.call('PATCH', `/api/staff/${kept.staffId}`, { cookie: owner, body: { name: '가짜다시' } });
    expect(r.status).toBe(200);
    await vi.waitFor(async () => expect((await rowOf(kept.staffId))?.name).toBe('가짜다시'), { timeout: 5000 });
    await settle();
    expect((await roster()).rows).toEqual(await expectedRows());
    expect((await roster()).rows.some((row) => row.name === '시험실패수정' && row.status === 'retired')).toBe(true);
  });
});

describe('기동 시 한 번(main.ts)', () => {
  it('실제 서버 프로세스를 켜면 직원 명부 파일을 쓴다(사건 없이도)', async () => {
    const bootDir = await mkdtemp(join(tmpdir(), 'staff-roster-boot-'));
    const work = await mkdtemp(join(tmpdir(), 'staff-roster-work-'));
    const port = 41000 + Math.floor(Math.random() * 2000);
    const child = spawn(process.execPath, [MAIN], {
      env: {
        PATH: process.env.PATH,
        PREVIEW_DATABASE_URL: h.db.url('app_login'),
        PREVIEW_DATA_DIR: work,
        STAFF_ROSTER_DIR: bootDir,
        PORT: String(port),
        INTERNAL_PORT: String(port + 1),
        HOLIDAY_FEED_DIR: join(work, 'holidays'),
        COMMAND_TRIGGER_DIR: '',
        OPS_AGENT_TRIGGER_DIR: '',
        LOG_LEVEL: 'warn',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (b) => (output += String(b)));
    child.stderr.on('data', (b) => (output += String(b)));
    try {
      await vi.waitFor(
        async () => {
          const doc = JSON.parse(await readFile(join(bootDir, STAFF_ROSTER_FILE), 'utf8')) as StaffRosterFile;
          expect(doc.rows).toEqual(await expectedRows());
        },
        { timeout: 30_000, interval: 200 },
      );
    } catch (error) {
      throw new Error(`${(error as Error).message}\n--- 서버 출력 ---\n${output}`, { cause: error });
    } finally {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await exited;
      await rm(bootDir, { recursive: true, force: true });
      await rm(work, { recursive: true, force: true });
    }
  });
});
