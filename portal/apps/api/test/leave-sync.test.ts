// 덴트웹 연차 표시. 날짜는 고정 시계·고정 오늘만 쓴다.
import { readdir, readFile, stat } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDays, d } from '@dental/engine';
import type { AppDeps } from '../src/auth.ts';
import type { AppConfig } from '../src/config.ts';
import { LEAVE_HISTORY_HOUR, LEAVE_HISTORY_MINUTE, msUntilNextRun, startScheduler } from '../src/scheduler.ts';
import * as schedulerExports from '../src/scheduler.ts';
import {
  LEAVE_MARK_KIND,
  MARK_ID_RE,
  buildClosedDays,
  buildLeaveMarks,
  closedDaysDocument,
  desiredDocument,
  dentwebStatusLabel,
  historyDocument,
  historyRange,
  isRelayWeekend,
  isSyncClinicDay,
  parseLeaveStatus,
  seoulStamp,
  validStaffName,
  writeLeaveSyncFile,
  type MarkSources,
} from '../src/services/leaveSync.ts';

const TODAY = '2026-11-19';
const LEAVE = '11111111-1111-4111-8111-111111111111';
const HALF = '22222222-2222-4222-8222-222222222222';
const PM = '33333333-3333-4333-8333-333333333333';
const COMP = '44444444-4444-4444-8444-444444444444';
const PAST = '55555555-5555-4555-8555-555555555555';
const CONVERTED = '66666666-6666-4666-8666-666666666666';
const CLOSED = '77777777-7777-4777-8777-777777777777';

const empty = (): MarkSources => ({ leaves: [], compensatory: [], holidays: new Set(), closures: new Set() });

describe('덴트웹에 쓸 표시 목록', () => {
  it('종일·오전반차·오후반차·보상반차를 표시 이름으로 바꾼다', () => {
    const marks = buildLeaveMarks(
      {
        ...empty(),
        leaves: [
          { id: LEAVE, date: '2026-11-20', unit: 'full', status: 'approved', staffName: '가짜연차' },
          { id: HALF, date: '2026-11-20', unit: 'half_am', status: 'approved', staffName: '가짜오전' },
          { id: PM, date: '2026-11-23', unit: 'half_pm', status: 'approved', staffName: '가짜오후' },
        ],
        compensatory: [{ id: COMP, date: '2026-11-24', status: 'active', cancelReason: null, staffName: '가짜보상' }],
      },
      { start: TODAY, end: null },
    );
    expect(marks.map((m) => m.kind)).toEqual(['연차', '오전반차', '오후반차', '보상반차']);
    expect(marks.map((m) => m.staff_name)).toEqual(['가짜연차', '가짜오전', '가짜오후', '가짜보상']);
    expect(marks.map((m) => m.id)).toEqual([`lr-${LEAVE}`, `lr-${HALF}`, `lr-${PM}`, `ch-${COMP}`]);
    for (const mark of marks) {
      expect(mark.id).toMatch(MARK_ID_RE);
      expect(mark.id.length).toBeLessThanOrEqual(64);
      expect(mark.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(LEAVE_MARK_KIND).toEqual({ full: '연차', half_am: '오전반차', half_pm: '오후반차', compensatory: '보상반차' });
  });

  it('지난 날짜는 빼고 오늘(고정)은 넣는다', () => {
    const marks = buildLeaveMarks(
      {
        ...empty(),
        leaves: [
          { id: PAST, date: '2026-11-18', unit: 'full', status: 'approved', staffName: '가짜어제' },
          { id: LEAVE, date: TODAY, unit: 'full', status: 'approved', staffName: '가짜오늘' },
          { id: HALF, date: '2026-11-20', unit: 'half_am', status: 'approved', staffName: '가짜내일' },
        ],
      },
      { start: TODAY, end: null },
    );
    expect(marks.map((m) => m.date)).toEqual([TODAY, '2026-11-20']);
  });

  it('휴진·공휴일·일요일은 빠지고, 토요일 연차·반차·보상반차는 남는다', () => {
    const friday = '2026-11-20';
    const saturday = '2026-11-21';
    const sunday = '2026-11-22';
    const monday = '2026-11-23';
    const nextSaturday = '2026-11-28';
    const closedSaturday = '2026-12-05';
    const holidaySaturday = '2026-12-12';
    const marks = buildLeaveMarks(
      {
        leaves: [
          { id: CLOSED, date: friday, unit: 'full', status: 'approved', staffName: '가짜휴진' },
          { id: PAST, date: saturday, unit: 'full', status: 'approved', staffName: '가짜토요' },
          { id: LEAVE, date: sunday, unit: 'full', status: 'approved', staffName: '가짜일요' },
          { id: HALF, date: monday, unit: 'half_am', status: 'approved', staffName: '가짜공휴' },
          { id: PM, date: nextSaturday, unit: 'half_pm', status: 'approved', staffName: '가짜토요오후' },
          { id: '88888888-8888-4888-8888-888888888888', date: closedSaturday, unit: 'half_am', status: 'approved', staffName: '가짜토요휴진' },
          { id: '99999999-9999-4999-8999-999999999999', date: holidaySaturday, unit: 'full', status: 'approved', staffName: '가짜토요공휴' },
          { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', date: '2026-11-24', unit: 'half_am', status: 'approved', staffName: '가짜평일' },
        ],
        compensatory: [{ id: COMP, date: saturday, status: 'active', cancelReason: null, staffName: '가짜토요보상' }],
        holidays: new Set([monday, holidaySaturday]),
        closures: new Set([friday, closedSaturday]),
      },
      { start: TODAY, end: null },
    );
    expect(marks.map((m) => `${m.date}:${m.kind}:${m.staff_name}`)).toEqual([
      '2026-11-21:연차:가짜토요',
      '2026-11-21:보상반차:가짜토요보상',
      '2026-11-24:오전반차:가짜평일',
      '2026-11-28:오후반차:가짜토요오후',
    ]);
    expect(isSyncClinicDay(nextSaturday, { holidays: new Set(), closures: new Set(), saturdayClinic: new Set([nextSaturday]) })).toBe(true);
    expect(isSyncClinicDay(nextSaturday, { holidays: new Set(), closures: new Set() })).toBe(false);
    expect(isSyncClinicDay(holidaySaturday, { holidays: new Set([holidaySaturday]), closures: new Set(), saturdayClinic: new Set([holidaySaturday]) })).toBe(false);
  });

  it('converted·취소된 보상반차와 취소된 연차는 목록에 없다', () => {
    const day = '2026-11-20';
    const marks = buildLeaveMarks(
      {
        ...empty(),
        leaves: [
          { id: LEAVE, date: day, unit: 'full', status: 'cancelled_by_owner', staffName: '가짜취소' },
          { id: HALF, date: '2026-11-23', unit: 'half_am', status: 'approved', staffName: '가짜남음' },
          { id: PM, date: '2026-11-24', unit: 'half_pm', status: 'pending', staffName: '가짜대기' },
          { id: PAST, date: '2026-11-25', unit: 'full', status: 'reschedule_requested', staffName: '가짜시기' },
        ],
        compensatory: [
          { id: COMP, date: '2026-11-26', status: 'cancelled', cancelReason: 'converted', staffName: '가짜전환' },
          { id: CONVERTED, date: '2026-11-27', status: 'active', cancelReason: 'converted', staffName: '가짜전환활성' },
          { id: CLOSED, date: '2026-11-30', status: 'cancelled', cancelReason: 'manual', staffName: '가짜수동' },
        ],
      },
      { start: TODAY, end: null },
    );
    expect(marks).toEqual([{ id: `lr-${HALF}`, date: '2026-11-23', kind: '오전반차', staff_name: '가짜남음' }]);
  });

  it('이름이 형식이 아니면 그 항목만 뺀다', () => {
    expect(validStaffName('가짜직원')).toBe(true);
    expect(validStaffName(' 가짜 ')).toBe(false);
    expect(validStaffName('가짜\n직원')).toBe(false);
    expect(validStaffName('')).toBe(false);
    expect(validStaffName('가'.repeat(41))).toBe(false);
    const marks = buildLeaveMarks(
      {
        ...empty(),
        leaves: [
          { id: LEAVE, date: '2026-11-20', unit: 'full', status: 'approved', staffName: '가짜\n직원' },
          { id: HALF, date: '2026-11-23', unit: 'full', status: 'approved', staffName: '가짜정상' },
        ],
      },
      { start: TODAY, end: null },
    );
    expect(marks.map((m) => m.staff_name)).toEqual(['가짜정상']);
  });
});

describe('지난 구간 대조 목록', () => {
  const range = historyRange(TODAY, 100);

  it('고정 오늘 기준 100일 전부터 어제까지고, 오늘은 없다', () => {
    expect(range.range_end).toBe('2026-11-18');
    expect(range.range_start).toBe(addDays(d(TODAY), -100).toString());
    const before = addDays(d(range.range_start), -1).toString();
    const marks = buildLeaveMarks(
      {
        ...empty(),
        leaves: [
          { id: PAST, date: before, unit: 'full', status: 'approved', staffName: '가짜밖' },
          { id: LEAVE, date: range.range_start, unit: 'full', status: 'approved', staffName: '가짜시작' },
          { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', date: '2026-11-14', unit: 'full', status: 'approved', staffName: '가짜토요' },
          { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', date: '2026-11-15', unit: 'full', status: 'approved', staffName: '가짜일요' },
          { id: HALF, date: range.range_end, unit: 'half_am', status: 'approved', staffName: '가짜어제' },
          { id: PM, date: TODAY, unit: 'half_pm', status: 'approved', staffName: '가짜오늘' },
        ],
        compensatory: [
          { id: COMP, date: '2026-11-17', status: 'active', cancelReason: null, staffName: '가짜사용' },
          { id: CONVERTED, date: '2026-11-16', status: 'cancelled', cancelReason: 'converted', staffName: '가짜전환' },
          { id: CLOSED, date: '2026-11-13', status: 'cancelled', cancelReason: 'leave', staffName: '가짜취소보상' },
        ],
      },
      { start: range.range_start, end: range.range_end },
    );
    expect(marks.map((m) => m.staff_name)).toEqual(['가짜시작', '가짜토요', '가짜사용', '가짜어제']);
    expect(marks.map((m) => m.kind)).toEqual(['연차', '연차', '보상반차', '오전반차']);
  });

  it('휴진이었던 날은 대조 목록에도 없다', () => {
    const marks = buildLeaveMarks(
      {
        leaves: [{ id: LEAVE, date: '2026-11-18', unit: 'full', status: 'approved', staffName: '가짜휴진' }],
        compensatory: [],
        holidays: new Set(),
        closures: new Set(['2026-11-18']),
      },
      { start: range.range_start, end: range.range_end },
    );
    expect(marks).toEqual([]);
  });

  it('파일에는 구간과 만든 시각이 들어간다', () => {
    const now = new Date('2026-11-18T18:10:00.000Z');
    const doc = historyDocument([], now, range);
    expect(doc).toEqual({
      version: 1,
      generated_at: '2026-11-19T03:10:00.000+09:00',
      range_start: range.range_start,
      range_end: range.range_end,
      marks: [],
    });
    expect(seoulStamp(now)).toBe('2026-11-19T03:10:00.000+09:00');
    expect(desiredDocument([], now).generated_at).toBe('2026-11-19T03:10:00.000+09:00');
  });
});

describe('파일 쓰기', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });
  async function dir(): Promise<string> {
    const path = await mkdtemp(join(tmpdir(), 'leave-sync-'));
    dirs.push(path);
    return path;
  }

  it('off이면 desired.json과 history.json과 closed_days.json을 쓰지 않는다', async () => {
    const path = await dir();
    const desired = desiredDocument([], new Date('2026-11-18T18:10:00.000Z'));
    const history = historyDocument([], new Date('2026-11-18T18:10:00.000Z'), historyRange(TODAY, 100));
    const closed = closedDaysDocument(['2026-11-20'], new Date('2026-11-18T18:10:00.000Z'));
    expect(await writeLeaveSyncFile(false, path, 'desired.json', desired)).toBe(false);
    expect(await writeLeaveSyncFile(false, path, 'history.json', history)).toBe(false);
    expect(await writeLeaveSyncFile(false, path, 'closed_days.json', closed)).toBe(false);
    expect(await readdir(path)).toEqual([]);
  });

  it('on이면 원자적으로 갈아 끼우고, desired를 쓸 때 history는 그대로다', async () => {
    const path = await dir();
    const now = new Date('2026-11-18T18:10:00.000Z');
    const history = historyDocument([], now, historyRange(TODAY, 30));
    expect(await writeLeaveSyncFile(true, path, 'history.json', history)).toBe(true);
    const first = desiredDocument([{ id: `lr-${LEAVE}`, date: '2026-11-20', kind: '연차', staff_name: '가짜하나' }], now);
    const second = desiredDocument([{ id: `lr-${HALF}`, date: '2026-11-23', kind: '오전반차', staff_name: '가짜둘' }], now);
    expect(await writeLeaveSyncFile(true, path, 'desired.json', first)).toBe(true);
    expect(await writeLeaveSyncFile(true, path, 'desired.json', second)).toBe(true);
    const names = await readdir(path);
    expect(names.filter((name) => name.includes('tmp'))).toEqual([]);
    expect(names.sort()).toEqual(['desired.json', 'history.json']);
    expect(JSON.parse(await readFile(join(path, 'desired.json'), 'utf8'))).toEqual(second);
    expect(JSON.parse(await readFile(join(path, 'history.json'), 'utf8'))).toEqual(history);
    expect((await stat(join(path, 'desired.json'))).mode & 0o777).toBe(0o640);
    expect((await stat(join(path, 'desired.json'))).gid).toBe((await stat(path)).gid);
  });

  it('generated_at만 다르면 desired와 closed_days를 다시 쓰지 않는다', async () => {
    const path = await dir();
    const earlier = new Date('2026-11-18T18:10:00.000Z');
    const later = new Date('2026-11-20T01:00:00.000Z');
    const marks = [{ id: `lr-${LEAVE}`, date: '2026-11-20', kind: '연차' as const, staff_name: '가짜하나' }];
    const desired = desiredDocument(marks, earlier);
    const desiredLater = desiredDocument(marks, later);
    expect(await writeLeaveSyncFile(true, path, 'desired.json', desired)).toBe(true);
    const desiredBefore = await stat(join(path, 'desired.json'));
    expect(await writeLeaveSyncFile(true, path, 'desired.json', desiredLater)).toBe(false);
    const desiredAfter = await stat(join(path, 'desired.json'));
    expect(desiredAfter.mtimeMs).toBe(desiredBefore.mtimeMs);
    expect(desiredAfter.ino).toBe(desiredBefore.ino);
    expect(desiredAfter.gid).toBe(desiredBefore.gid);
    expect(desiredAfter.mode & 0o777).toBe(0o640);
    expect(JSON.parse(await readFile(join(path, 'desired.json'), 'utf8')).generated_at).toBe(desired.generated_at);
    expect(await writeLeaveSyncFile(true, path, 'desired.json', { marks, version: 1, generated_at: '2026-12-01T00:00:00.000+09:00' })).toBe(false);

    const dates = ['2026-11-23', '2026-11-20'];
    const closed = closedDaysDocument(dates, earlier);
    const closedLater = closedDaysDocument(['2026-11-20', '2026-11-23'], later);
    expect(await writeLeaveSyncFile(true, path, 'closed_days.json', closed)).toBe(true);
    const closedBefore = await stat(join(path, 'closed_days.json'));
    expect(closed.dates).toEqual(['2026-11-20', '2026-11-23']);
    expect(await writeLeaveSyncFile(true, path, 'closed_days.json', closedLater)).toBe(false);
    const closedAfter = await stat(join(path, 'closed_days.json'));
    expect(closedAfter.mtimeMs).toBe(closedBefore.mtimeMs);
    expect(closedAfter.ino).toBe(closedBefore.ino);
    expect(closedAfter.gid).toBe(closedBefore.gid);
    expect(closedAfter.mode & 0o777).toBe(0o640);
    expect(JSON.parse(await readFile(join(path, 'closed_days.json'), 'utf8'))).toEqual(closed);

    const changed = closedDaysDocument(['2026-11-20'], later);
    expect(await writeLeaveSyncFile(true, path, 'closed_days.json', changed)).toBe(true);
    expect(JSON.parse(await readFile(join(path, 'closed_days.json'), 'utf8'))).toEqual(changed);
    expect((await stat(join(path, 'closed_days.json'))).mode & 0o777).toBe(0o640);
    expect((await readdir(path)).filter((name) => name.includes('tmp'))).toEqual([]);
  });
});

describe('휴진·공휴일 날짜', () => {
  it('지난 날은 빼고, 종류를 합치고, 같은 날은 한 번만, 토·일은 넣지 않는다', () => {
    expect(isRelayWeekend('2026-11-21')).toBe(true);
    expect(isRelayWeekend('2026-11-22')).toBe(true);
    expect(isRelayWeekend('2026-11-20')).toBe(false);
    const dates = buildClosedDays({
      today: TODAY,
      publicHolidays: ['2026-11-18', TODAY, '2026-11-21', '2026-11-27'],
      calendarHolidays: [TODAY, '2026-11-22', '2026-11-23'],
      closures: ['2026-11-20', '2026-11-28', '2026-11-20'],
    });
    expect(dates).toEqual([TODAY, '2026-11-20', '2026-11-23', '2026-11-27']);
    expect(dates).not.toContain('2026-11-21');
    expect(dates).not.toContain('2026-11-22');
  });
});

describe('중계 상태 파일', () => {
  it('written·needs_input·pending·error만 읽고 이름은 버린다', () => {
    const parsed = parseLeaveStatus(
      JSON.stringify({
        version: 1,
        items: [
          { id: `lr-${LEAVE}`, state: 'written', updated_at: '2026-11-19T09:31:00.000+09:00', staff_name: '가짜무시' },
          { id: `ch-${COMP}`, state: 'needs_input', updated_at: '2026-11-19T09:32:00+09:00' },
          { id: `lr-${HALF}`, state: 'pending', updated_at: '2026-11-19T09:33:00+09:00' },
          { id: `lr-${PM}`, state: 'error', updated_at: '2026-11-19T09:34:00+09:00' },
          { id: 'not an id', state: 'written', updated_at: '2026-11-19T09:35:00+09:00' },
          { id: `lr-${PAST}`, state: 'other', updated_at: '2026-11-19T09:36:00+09:00' },
        ],
      }),
    );
    expect(parsed?.items.map((item) => item.state)).toEqual(['written', 'needs_input', 'pending', 'error']);
    expect(parsed?.items[0]).toEqual({ id: `lr-${LEAVE}`, state: 'written', updated_at: '2026-11-19T09:31:00.000+09:00' });
    expect(parsed?.sync).toEqual({ failed: false, failed_count: 0, failed_items: [], next_retry_at: null });
    expect(dentwebStatusLabel('written')).toBe('덴트웹 반영됨');
    expect(dentwebStatusLabel('needs_input')).toBe('칸 필요');
    expect(dentwebStatusLabel('pending')).toBe('대기');
    expect(dentwebStatusLabel('error')).toBe('오류');
    expect(parseLeaveStatus('')).toBeNull();
    expect(parseLeaveStatus(JSON.stringify({ version: 2, items: [] }))).toBeNull();
  });

  it('sync 블록이 없거나 옛 형식이면 실패가 아니다', () => {
    const bare = parseLeaveStatus(JSON.stringify({ version: 1, items: [] }));
    expect(bare?.sync).toEqual({ failed: false, failed_count: 0, failed_items: [], next_retry_at: null });
    const old = parseLeaveStatus(JSON.stringify({
      version: 1,
      items: [],
      sync: { last_attempt_at: '2026-11-19T09:40:00+09:00', ok: true, trigger: 'path' },
    }));
    expect(old?.sync.failed).toBe(false);
    expect(old?.sync.failed_items).toEqual([]);
  });

  it('sync 실패는 건수·id·날짜·동작·다음 시도만 남긴다', () => {
    const parsed = parseLeaveStatus(JSON.stringify({
      version: 1,
      items: [],
      sync: {
        last_attempt_at: '2026-11-19T09:40:00.000+09:00',
        trigger: 'path',
        ok: false,
        error_class: 'slot',
        failed: true,
        failed_count: 2,
        failed_items: [
          { id: `lr-${LEAVE}`, date: '2026-11-20', action: 'upsert', state: 'error', reason: '칸 없음' },
          { id: `ch-${COMP}`, date: '2026-11-24', action: 'delete', state: 'error', reason: '잠김' },
          { id: 'not an id', date: '2026-11-25', action: 'upsert' },
        ],
        next_retry_at: '2026-11-20T10:00:00.000+09:00',
        retry_policy: 'morning',
        retry_stopped: false,
        cleared: false,
        cleared_at: null,
        closed_days_warning: '토요일',
      },
    }));
    expect(parsed?.sync).toEqual({
      failed: true,
      failed_count: 2,
      failed_items: [
        { id: `lr-${LEAVE}`, date: '2026-11-20', action: 'upsert' },
        { id: `ch-${COMP}`, date: '2026-11-24', action: 'delete' },
      ],
      next_retry_at: '2026-11-20T10:00:00.000+09:00',
    });
  });

  it('history는 새벽 03:10(서울)이고, desired를 2분마다 다시 쓰지 않는다', () => {
    expect(schedulerExports).not.toHaveProperty('LEAVE_SYNC_INTERVAL_MS');
    expect(LEAVE_HISTORY_HOUR).toBe(3);
    expect(LEAVE_HISTORY_MINUTE).toBe(10);
    // 2026-11-19 03:00 서울 → 10분 뒤
    expect(msUntilNextRun(new Date('2026-11-18T18:00:00Z'), LEAVE_HISTORY_HOUR, LEAVE_HISTORY_MINUTE)).toBe(10 * 60_000);
    const spy = vi.spyOn(global, 'setTimeout');
    spy.mockClear();
    const scheduler = startScheduler(
      {
        db: {} as AppDeps['db'],
        clock: () => new Date('2026-11-19T03:00:00.000Z'),
        config: { dentwebLeaveSync: true, holidayFetchNetwork: true, holidayFeedDir: '/tmp/holidays' } as AppConfig,
      },
      { info() {}, error() {} },
    );
    try {
      const delays = spy.mock.calls.map((call) => Number(call[1]));
      expect(delays.length).toBeGreaterThan(0);
      expect(delays).not.toContain(2 * 60 * 1000);
    } finally {
      scheduler.stop();
      spy.mockRestore();
    }
  });
});
