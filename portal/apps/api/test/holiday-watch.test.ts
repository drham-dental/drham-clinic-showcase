// 공휴일 폴더는 파일이 바뀔 때만 반영한다. 임시 파일을 바꿔 끼워도 감시는 이어진다.
import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startHolidayFeedWatch } from '../src/holidayWatch.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function waitFor(pred: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (pred()) return resolve();
      if (Date.now() - start > ms) return reject(new Error('공휴일 감시가 반응하지 않았습니다'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

describe('공휴일 폴더 감시', () => {
  it('원자적 교체를 두 번 해도 매번 반영하고, 멈추면 더 부르지 않는다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'holiday-'));
    dirs.push(dir);
    const file = join(dir, 'google.ics');
    writeFileSync(file, 'BEGIN:VCALENDAR\n');
    const calls: string[] = [];
    const errors: string[] = [];
    const watch = startHolidayFeedWatch(
      dir,
      async () => {
        calls.push('run');
        return true;
      },
      { error: (o) => errors.push(String((o as { err?: string }).err ?? '')) },
      40,
    );
    const replace = (body: string, atMs: number) => {
      const tmp = join(dir, 'google.ics.next');
      writeFileSync(tmp, body);
      const at = new Date(atMs);
      utimesSync(tmp, at, at);
      renameSync(tmp, file);
    };
    const base = Date.now();
    replace('BEGIN:VCALENDAR\nX:1\n', base + 5_000);
    await waitFor(() => calls.length >= 1);
    replace('BEGIN:VCALENDAR\nX:2\n', base + 10_000);
    await waitFor(() => calls.length >= 2);
    watch.stop();
    const stoppedAt = calls.length;
    replace('BEGIN:VCALENDAR\nX:3\n', base + 15_000);
    await new Promise((r) => setTimeout(r, 120));
    expect(calls.length).toBe(stoppedAt);
    expect(errors).toEqual([]);
  });

  it('공휴일 파일이 아닌 변화는 건너뛰고, 없는 폴더는 서버를 멈추지 않는다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'holiday-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'google.ics'), 'BEGIN:VCALENDAR\n');
    let runs = 0;
    const watch = startHolidayFeedWatch(dir, async () => {
      runs += 1;
      return true;
    }, { error: () => {} }, 40);
    writeFileSync(join(dir, 'notes.txt'), '메모');
    await new Promise((r) => setTimeout(r, 120));
    expect(runs).toBe(0);
    watch.stop();

    const missing = join(dir, '없는폴더');
    const logged: string[] = [];
    expect(() => startHolidayFeedWatch(missing, async () => true, { error: (o) => logged.push(JSON.stringify(o)) }, 40).stop()).not.toThrow();
    expect(logged.length).toBeGreaterThan(0);
  });
});
