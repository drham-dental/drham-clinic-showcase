import { describe, expect, it } from 'vitest';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DATA_GO_KR_REST_URL, GOOGLE_KR_HOLIDAY_ICS, createHolidaySource, fileHolidaySource, holidayFeedStamp, parseHolidayIcs, parseRestDeInfo } from '../src/services/holidaySource.ts';

const ICS = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20280301',
  'SUMMARY:삼일절',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20280508',
  'SUMMARY:어버이날',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20280505',
  'SUMMARY:어린이날',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20281224',
  'SUMMARY:크리스마스 이브',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20280603',
  'SUMMARY:전국동시지방선거',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\n');

describe('공휴일 출처 파서', () => {
  it('iCal에서는 공식 공휴일만 남긴다', () => {
    const rows = parseHolidayIcs(ICS, [2028]);
    expect(rows.map((r) => [r.day, r.kind, r.source])).toEqual([
      ['2028-03-01', 'statutory', 'google_ical'],
      ['2028-05-05', 'statutory', 'google_ical'],
      ['2028-06-03', 'election', 'google_ical'],
    ]);
  });

  it('특일정보 JSON은 isHoliday=Y 만, 관측일은 뺀다', () => {
    const body = {
      response: {
        header: { resultCode: '00' },
        body: {
          items: {
            item: [
              { dateName: '삼일절', isHoliday: 'Y', locdate: 20280301 },
              { dateName: '식목일', isHoliday: 'N', locdate: 20280405 },
              { dateName: '대체공휴일', isHoliday: 'Y', locdate: '20280506' },
            ],
          },
          totalCount: 3,
        },
      },
    };
    expect(parseRestDeInfo(body).map((r) => [r.day, r.kind, r.externalKey])).toEqual([
      ['2028-03-01', 'statutory', '20280301'],
      ['2028-05-06', 'substitute', '20280506'],
    ]);
  });

  it('키 없으면 구글 달력, 있으면 특일정보. fetch는 주입한 것만 부른다', async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      if (url.includes('calendar.google.com')) {
        return new Response(ICS, { status: 200 });
      }
      return new Response(JSON.stringify({ response: { header: { resultCode: '00' }, body: { items: '', totalCount: 0 } } }), { status: 200 });
    };
    const keyless = await createHolidaySource(null, fetchImpl).load([2028]);
    expect(calls).toEqual([GOOGLE_KR_HOLIDAY_ICS]);
    expect(keyless.map((r) => r.day)).toEqual(['2028-03-01', '2028-05-05', '2028-06-03']);
    calls.length = 0;
    await createHolidaySource('fake-key', fetchImpl).load([2028]);
    expect(calls.length).toBe(12);
    expect(calls.every((u) => u.startsWith(DATA_GO_KR_REST_URL) && u.includes('serviceKey=fake-key'))).toBe(true);
    expect(calls.some((u) => u.includes('calendar.google.com'))).toBe(false);
  });

  it('호스트 파일만 읽고, 파일이 없으면 네트워크를 부르지 않는다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'holiday-'));
    writeFileSync(join(dir, 'google.ics'), ICS);
    const fromFile = await fileHolidaySource(dir).load([2028]);
    expect(fromFile.map((r) => r.day)).toEqual(['2028-03-01', '2028-05-05', '2028-06-03']);
    await expect(fileHolidaySource(join(dir, '없는폴더')).load([2028])).rejects.toThrow(/파일/);
  });

  it('파일 시각이 바뀌면 스탬프가 바뀐다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'holiday-stamp-'));
    expect(holidayFeedStamp(dir)).toBe('');
    const ics = join(dir, 'google.ics');
    writeFileSync(ics, ICS);
    utimesSync(ics, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    const first = holidayFeedStamp(dir);
    expect(first.startsWith('google.ics:')).toBe(true);
    utimesSync(ics, new Date(1_800_000_000_000), new Date(1_800_000_000_000));
    expect(holidayFeedStamp(dir)).not.toBe(first);
  });

  it('원격이 실패하면 던진다', async () => {
    const fetchImpl = async () => new Response('no', { status: 503 });
    await expect(createHolidaySource(null, fetchImpl).load([2028])).rejects.toThrow(/503/);
  });
});
