import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeTriggerFile } from '../src/services/hostTrigger.ts';

describe('호스트 알림 파일', () => {
  it('폴더에 파일을 하나 만들고, 폴더가 없거나 접두가 이상하면 만들지 않는다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'trig-'));
    try {
      expect(await writeTriggerFile(dir, 'q')).toBe(true);
      expect(await writeTriggerFile(dir, 'force')).toBe(true);
      const names = await readdir(dir);
      expect(names.filter((n) => n.startsWith('q-'))).toHaveLength(1);
      expect(names.filter((n) => n.startsWith('force-'))).toHaveLength(1);
      expect(await writeTriggerFile(null, 'q')).toBe(false);
      expect(await writeTriggerFile(dir, '../x')).toBe(false);
      expect(await writeTriggerFile(join(dir, 'missing'), 'q')).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
