// ToDo 3.2 마이그레이션 실행기 — O1: 틀린 마이그레이션은 통째로 되돌아가고 DB 버전은 그대로.
import { cpSync, mkdtempSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentVersion, loadMigrations, migrate, MIGRATIONS_DIR, MigrationError } from '../src/migrate.ts';
import { createTestDb, type TestDb } from './testdb.ts';

const LATEST = loadMigrations().at(-1)!.version;

function copyMigrations(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'));
  for (const f of readdirSync(MIGRATIONS_DIR)) cpSync(join(MIGRATIONS_DIR, f), join(dir, f));
  return dir;
}

describe('3.2 마이그레이션 실행기', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb({ migrate: false });
  });
  afterAll(async () => db?.drop());

  it('빈 DB에 전부 적용하고, 다시 실행하면 아무것도 하지 않는다', async () => {
    const c = await db.connect('migrator');
    try {
      const first = await migrate(c);
      expect(first).toMatchObject({ before: 0, after: LATEST });
      expect(first.applied).toHaveLength(loadMigrations().length); // 번호 사이가 비어도 됨(갈래마다 번호를 따로 잡을 때)
      expect(await migrate(c)).toEqual({ before: LATEST, after: LATEST, applied: [] });
    } finally {
      await c.end();
    }
  });

  it('O1: 중간에 틀린 마이그레이션은 그 파일 전체가 되돌아가고 DB 버전은 그대로', async () => {
    const dir = copyMigrations();
    const next = String(LATEST + 1).padStart(4, '0');
    writeFileSync(join(dir, `${next}_broken.sql`), 'CREATE TABLE core.half_done (x int);\nINSERT INTO core.half_done VALUES (1);\nSELECT 1 / 0;\n');
    const c = await db.connect('migrator');
    try {
      const err = await migrate(c, dir).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(MigrationError);
      expect((err as Error).message).toContain(`${next}_broken.sql`);
      expect((err as Error).message).toContain(`DB 버전 ${LATEST} 그대로`);
      expect(await currentVersion(c)).toBe(LATEST);
      const t = await c.query(`SELECT to_regclass('core.half_done') AS t`);
      expect(t.rows[0].t).toBeNull(); // 앞부분(CREATE TABLE)도 남지 않음
    } finally {
      await c.end();
    }
  });

  it('이미 적용한 파일을 고치면 실행을 거부한다(전진형)', async () => {
    const dir = copyMigrations();
    appendFileSync(join(dir, '0002_core.sql'), '\n-- 몰래 고침\n');
    const c = await db.connect('migrator');
    try {
      await expect(migrate(c, dir)).rejects.toThrow(/이미 적용한 마이그레이션 파일\(0002_core.sql\)의 내용이 바뀌었습니다/);
    } finally {
      await c.end();
    }
  });

  it('이름 규칙이 틀린 파일, 이미 지난 번호의 새 파일은 거부한다', async () => {
    const bad = copyMigrations();
    writeFileSync(join(bad, '7_oops.sql'), 'SELECT 1;');
    expect(() => loadMigrations(bad)).toThrow(/규칙/);
    const old = mkdtempSync(join(tmpdir(), 'mig-'));
    for (const f of readdirSync(MIGRATIONS_DIR)) if (!f.startsWith('0003')) cpSync(join(MIGRATIONS_DIR, f), join(old, f));
    const c = await db.connect('migrator');
    try {
      await expect(migrate(c, old)).rejects.toThrow(/파일이 없습니다/);
    } finally {
      await c.end();
    }
  });
});
