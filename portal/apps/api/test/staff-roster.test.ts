// 직원 명부 파일(staff-roster.json). 가짜 이름·고정 uuid·고정 시계만 쓴다.
// DB를 거치는 사건(등록·수정·퇴사·자료 삭제)은 test-db/staff-roster.test.ts.
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config.ts';
import { loadConfig } from '../src/config.ts';
import { JOB_TITLES } from '../src/jobs.ts';
import type { Db } from '../src/db/index.ts';
import {
  STAFF_ROSTER_FILE,
  STAFF_ROSTER_VERSION,
  buildStaffRoster,
  publishStaffRoster,
  queueStaffRosterPublish,
  staffRosterDocument,
  whenStaffRosterIdle,
  writeStaffRosterFile,
  type StaffRosterSource,
} from '../src/services/staffRoster.ts';

const A = '0190a000-0000-7000-8000-00000000000a';
const B = '0190a000-0000-7000-8000-00000000000b';
const C = '0190a000-0000-7000-8000-00000000000c';
const NOW = new Date('2026-11-19T00:30:00.000Z'); // 서울 09:30
const LATER = new Date('2026-11-19T05:00:00.000Z');
const SEOUL_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+09:00$/;

const src = (id: string, name: string, status: string, job_title: string): StaffRosterSource => ({ id, name, status, job_title });

describe('형식', () => {
  it('version·generated_at(+09:00)·rows, 줄은 id·name·status·job_title 네 칸만, 이 순서로', () => {
    const doc = staffRosterDocument(buildStaffRoster([src(A, '가짜기공', 'active', '치과기공사')]), NOW);
    expect(Object.keys(doc)).toEqual(['version', 'generated_at', 'rows']);
    expect(doc.version).toBe(1);
    expect(STAFF_ROSTER_VERSION).toBe(1);
    expect(doc.generated_at).toBe('2026-11-19T09:30:00.000+09:00');
    expect(doc.generated_at).toMatch(SEOUL_STAMP);
    expect(doc.rows).toEqual([{ id: A, name: '가짜기공', status: 'active', job_title: '치과기공사' }]);
    expect(Object.keys(doc.rows[0]!)).toEqual(['id', 'name', 'status', 'job_title']);
    expect(JSON.stringify(doc)).toBe(
      `{"version":1,"generated_at":"2026-11-19T09:30:00.000+09:00","rows":[{"id":"${A}","name":"가짜기공","status":"active","job_title":"치과기공사"}]}`,
    );
  });

  it('DB 행에 연락처·입사일 같은 칸이 더 있어도 파일에는 넣지 않는다', () => {
    const withPersonal = { ...src(A, '가짜연락', 'active', '없음'), phone: '010-0000-0000', hire_date: '2024-03-04', birth_date: '1990-01-01' };
    const [row] = buildStaffRoster([withPersonal]);
    expect(row).toEqual({ id: A, name: '가짜연락', status: 'active', job_title: '없음' });
    expect(JSON.stringify(row)).not.toMatch(/010-|2024-03-04|1990/);
  });

  it('이름 앞뒤 공백은 지우고, 직종은 화면에 보이는 값 그대로, 재직·퇴사 모두 넣는다', () => {
    const rows = buildStaffRoster([src(A, '  가짜재직  ', 'active', '치과위생사'), src(B, '\t가짜퇴사\n', 'retired', '간호조무사')]);
    expect(rows).toEqual([
      { id: A, name: '가짜재직', status: 'active', job_title: '치과위생사' },
      { id: B, name: '가짜퇴사', status: 'retired', job_title: '간호조무사' },
    ]);
  });

  it('이름(가나다) 다음 id 순서. 입력 순서가 달라도 결과는 같다', () => {
    const input = [src(C, '나가짜', 'active', '코디네이터'), src(B, '가가짜', 'retired', '없음'), src(A, '나가짜', 'active', '치과의사')];
    const one = buildStaffRoster(input);
    const two = buildStaffRoster([...input].reverse());
    expect(one.map((r) => r.id)).toEqual([B, A, C]);
    expect(two).toEqual(one);
  });

  it('알 수 없는 상태·빈 이름은 넣지 않는다(DB 제약상 생기지 않지만 파일 형식을 지킨다)', () => {
    const rows = buildStaffRoster([src(A, '가짜이상', 'on_leave', '없음'), src(B, '   ', 'active', '없음'), src(C, '가짜정상', 'active', '없음')]);
    expect(rows.map((r) => r.id)).toEqual([C]);
  });
});

describe('파일 쓰기(임시 파일 → rename)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'staff-roster-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const doc = (now: Date, names = ['가짜하나']) => staffRosterDocument(buildStaffRoster(names.map((n, i) => src(i ? B : A, n, 'active', '없음'))), now);

  it('UTF-8 JSON + 줄바꿈 하나, 모드 0640, 임시 파일이 남지 않는다', async () => {
    expect(await writeStaffRosterFile(dir, doc(NOW))).toBe(true);
    const text = await readFile(join(dir, STAFF_ROSTER_FILE), 'utf8');
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.split('\n')).toHaveLength(2);
    expect(JSON.parse(text)).toEqual(doc(NOW));
    expect((await stat(join(dir, STAFF_ROSTER_FILE))).mode & 0o777).toBe(0o640);
    expect(await readdir(dir)).toEqual([STAFF_ROSTER_FILE]);
  });

  it('내용이 바뀌면 새 파일로 갈아 끼운다(제자리 덮어쓰기가 아니라 rename — inode가 바뀐다)', async () => {
    await writeStaffRosterFile(dir, doc(NOW));
    const before = await stat(join(dir, STAFF_ROSTER_FILE));
    expect(await writeStaffRosterFile(dir, doc(LATER, ['가짜하나', '가짜둘']))).toBe(true);
    const after = await stat(join(dir, STAFF_ROSTER_FILE));
    expect(after.ino).not.toBe(before.ino);
    expect(JSON.parse(await readFile(join(dir, STAFF_ROSTER_FILE), 'utf8')).rows).toHaveLength(2);
    expect(await readdir(dir)).toEqual([STAFF_ROSTER_FILE]);
  });

  it('generated_at만 다르면 다시 쓰지 않는다(파일·시각·inode 그대로)', async () => {
    await writeStaffRosterFile(dir, doc(NOW));
    const path = join(dir, STAFF_ROSTER_FILE);
    const before = await stat(path);
    const text = await readFile(path, 'utf8');
    expect(await writeStaffRosterFile(dir, doc(LATER))).toBe(false);
    const after = await stat(path);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    expect(await readFile(path, 'utf8')).toBe(text);
  });

  it('지금 파일이 깨져 있으면(JSON 아님) 다시 쓴다', async () => {
    await writeFile(join(dir, STAFF_ROSTER_FILE), '{깨진', { mode: 0o640 });
    expect(await writeStaffRosterFile(dir, doc(NOW))).toBe(true);
    expect(JSON.parse(await readFile(join(dir, STAFF_ROSTER_FILE), 'utf8'))).toEqual(doc(NOW));
  });

  it('갈아 끼우기가 실패하면 임시 파일을 지우고 던진다', async () => {
    // 그 이름이 폴더면 rename 이 실패한다(root 로 돌려도 같다)
    await mkdir(join(dir, STAFF_ROSTER_FILE));
    await expect(writeStaffRosterFile(dir, doc(NOW))).rejects.toThrow();
    expect(await readdir(dir)).toEqual([STAFF_ROSTER_FILE]);
    expect((await stat(join(dir, STAFF_ROSTER_FILE))).isDirectory()).toBe(true);
  });
});

/** inTx 는 db.transaction().execute(...) 가 돌려준 것을 그대로 돌려준다. 가짜 DB는 콜백 없이 행만 준다 */
function fakeDb(read: () => Promise<StaffRosterSource[]>): { db: Db; calls: () => number } {
  let calls = 0;
  const db = {
    transaction: () => ({
      execute: async () => {
        calls += 1;
        return read();
      },
    }),
  } as unknown as Db;
  return { db, calls: () => calls };
}

function fakeLog() {
  const errors: { obj: object; msg: string }[] = [];
  return { errors, error: (obj: object, msg: string) => errors.push({ obj, msg }) };
}

describe('사건 뒤 쓰기(queueStaffRosterPublish)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'staff-roster-q-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const cfg = (d: string | null) => ({ staffRosterDir: d }) as AppConfig;

  it('폴더가 꺼져 있으면(null) DB도 파일도 건드리지 않는다', async () => {
    const { db, calls } = fakeDb(async () => []);
    expect(await publishStaffRoster({ db, config: cfg(null), clock: () => NOW })).toBe(false);
    await queueStaffRosterPublish({ db, config: cfg(null), clock: () => NOW }, fakeLog());
    expect(calls()).toBe(0);
  });

  it('DB를 읽지 못해도 던지지 않고 로그만 남긴다. 이미 있던 파일은 그대로다', async () => {
    const good = fakeDb(async () => [src(A, '가짜하나', 'active', '없음')]);
    await queueStaffRosterPublish({ db: good.db, config: cfg(dir), clock: () => NOW }, fakeLog());
    const text = await readFile(join(dir, STAFF_ROSTER_FILE), 'utf8');
    const bad = fakeDb(async () => {
      throw new Error('가짜 DB 오류');
    });
    const log = fakeLog();
    await expect(queueStaffRosterPublish({ db: bad.db, config: cfg(dir), clock: () => LATER }, log)).resolves.toBeUndefined();
    expect(log.errors).toEqual([{ obj: { err: '가짜 DB 오류' }, msg: '직원 명부 파일을 쓰지 못했습니다' }]);
    expect(JSON.stringify(log.errors)).not.toContain('가짜하나');
    expect(await readFile(join(dir, STAFF_ROSTER_FILE), 'utf8')).toBe(text);
  });

  it('쓰기가 실패해도(폴더 자리에 파일) 던지지 않고 로그만 남긴다', async () => {
    const blocker = join(dir, 'not-a-dir');
    await writeFile(blocker, 'x');
    const { db } = fakeDb(async () => [src(A, '가짜하나', 'active', '없음')]);
    const log = fakeLog();
    await queueStaffRosterPublish({ db, config: cfg(join(blocker, 'roster')), clock: () => NOW }, log);
    expect(log.errors).toHaveLength(1);
    expect(log.errors[0]!.msg).toBe('직원 명부 파일을 쓰지 못했습니다');
  });

  it('도는 중에 온 요청은 하나로 묶어 끝난 뒤 한 번 더 읽는다. 마지막 파일은 마지막 DB 상태다', async () => {
    let state = [src(A, '가짜첫째', 'active', '없음')];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    const { db, calls } = fakeDb(async () => {
      const snapshot = state;
      if (first) {
        first = false;
        await gate; // 첫 번째 읽기가 늦게 끝난다
      }
      return snapshot;
    });
    const deps = { db, config: cfg(dir), clock: () => NOW };
    const log = fakeLog();
    const p1 = queueStaffRosterPublish(deps, log);
    state = [src(A, '가짜첫째', 'active', '없음'), src(B, '가짜둘째', 'active', '없음')];
    const p2 = queueStaffRosterPublish(deps, log);
    state = [src(A, '가짜첫째', 'retired', '없음'), src(B, '가짜둘째', 'active', '없음')];
    const p3 = queueStaffRosterPublish(deps, log);
    expect(p2).toBe(p1);
    expect(p3).toBe(p1);
    release();
    await Promise.all([p1, p2, p3]);
    await whenStaffRosterIdle(dir);
    expect(calls()).toBe(2); // 처음 한 번 + 묶어서 한 번
    const rows = JSON.parse(await readFile(join(dir, STAFF_ROSTER_FILE), 'utf8')).rows;
    expect(rows).toEqual([
      { id: B, name: '가짜둘째', status: 'active', job_title: '없음' },
      { id: A, name: '가짜첫째', status: 'retired', job_title: '없음' },
    ]);
    expect(log.errors).toEqual([]);
  });
});

describe('설정', () => {
  const files: Record<string, string> = {
    '/etc/dental/secrets.env': ['DB_PASSWORD=' + 'a'.repeat(40), 'SESSION_SECRET=' + 'b'.repeat(40), 'DEVICE_TOKEN_KEY=' + 'c'.repeat(40)].join('\n'),
    '/run/dental/reports-assertion.key': 'd'.repeat(64),
  };
  const prod = {
    readFile: (p: string) => {
      const text = files[p];
      if (text === undefined) throw new Error('없음');
      return text;
    },
    fileMode: (p: string) => (p in files ? 0o600 : null),
  };
  const none = { readFile: () => '', fileMode: () => null };

  it('운영은 기본으로 /var/lib/dental/staff-roster 에 쓰고, 빈 값이면 끈다', () => {
    expect(loadConfig({ PRODUCTION: '1' }, prod).staffRosterDir).toBe('/var/lib/dental/staff-roster');
    expect(loadConfig({ PRODUCTION: '1', STAFF_ROSTER_DIR: '/srv/x' }, prod).staffRosterDir).toBe('/srv/x');
    expect(loadConfig({ PRODUCTION: '1', STAFF_ROSTER_DIR: '' }, prod).staffRosterDir).toBeNull();
  });

  it('미리보기(개발·시험)는 STAFF_ROSTER_DIR을 줄 때만 쓴다. 상대 경로는 거부', () => {
    expect(loadConfig({}, none).staffRosterDir).toBeNull();
    expect(loadConfig({ STAFF_ROSTER_DIR: '/tmp/roster' }, none).staffRosterDir).toBe('/tmp/roster');
    expect(() => loadConfig({ STAFF_ROSTER_DIR: 'relative' }, none)).toThrow(/STAFF_ROSTER_DIR/);
  });
});

describe('문서의 직종 목록(docs/staff-roster.md)', () => {
  it('문서 표의 job_title 값은 앱 목록(JOB_TITLES)·DB 제약(0042)과 정확히 같다', async () => {
    const doc = await readFile(new URL('../../../docs/staff-roster.md', import.meta.url), 'utf8');
    const section = doc.slice(doc.indexOf('### `job_title`에 올 수 있는 값'), doc.indexOf('## 언제 쓰는가'));
    const documented = [...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
    expect(documented).toEqual([...JOB_TITLES]);
    const migration = await readFile(new URL('../../../db/migrations/0042_job_titles.sql', import.meta.url), 'utf8');
    const check = /CHECK \(job_title IN \(([^)]*)\)\)/.exec(migration)![1]!;
    expect([...check.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual([...JOB_TITLES]);
  });
});
