// DB 없이 도는 단위 시험: 엑셀 작성기, 사진 형식 검사, 사진 위치 검사, 로그 가림, 요청 횟수 제한, 다음 00:10 계산, 쿠키·IP.
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/routes/common.ts';
import { ipAllowed } from '../src/http.ts';
import { scrub } from '../src/logging.ts';
import { readFileSync } from 'node:fs';
import { feedStampChanged, msUntilNextRun, msUntilNextWeekly } from '../src/scheduler.ts';
import { inspectPhoto, PhotoError } from '../src/services/image.ts';
import { photoPath } from '../src/services/photos.ts';
import { isoDate } from '../src/validate.ts';
import { buildXlsx } from '../src/xlsx.ts';

function entries(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    out.set(name, inflateRawSync(buf.subarray(start, start + size)).toString('utf8'));
    p += 46 + nameLen;
  }
  return out;
}

describe('엑셀 작성기', () => {
  it('글자는 텍스트 칸(수식 실행 안 됨), 숫자는 숫자 칸, 특수 문자는 escape', () => {
    const x = entries(buildXlsx([{ name: '연차/대장:1', rows: [['이름', '분'], ['=HYPERLINK("x")', 480], ['<a&b>', null]] }]));
    const sheet = x.get('xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain('t="inlineStr"');
    expect(sheet).toContain('=HYPERLINK(&quot;x&quot;)');
    expect(sheet).not.toContain('<f>');
    expect(sheet).toContain('<c r="B2"><v>480</v></c>');
    expect(sheet).toContain('&lt;a&amp;b&gt;');
    expect(x.get('xl/workbook.xml')).toContain('name="연차 대장 1"'); // 시트 이름 금지 문자 제거
  });

  it('같은 이름 시트는 번호를 붙이고, 같은 내용이면 같은 파일(날짜 고정)', () => {
    const sheets = [{ name: '김', rows: [['a']] }, { name: '김', rows: [['b']] }];
    expect(entries(buildXlsx(sheets)).get('xl/workbook.xml')).toContain('name="김(2)"');
    expect(buildXlsx(sheets).equals(buildXlsx(sheets))).toBe(true);
  });
});

describe('출퇴근 사진 형식 검사(얼굴인식 금지 조건)', () => {
  const jpeg = (w: number, h: number) =>
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  const webpLossless = (w: number, h: number) => {
    const b = Buffer.alloc(30);
    b.write('RIFF', 0);
    b.write('WEBP', 8);
    b.write('VP8L', 12);
    b[20] = 0x2f;
    b.writeUInt32LE(((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), 21);
    return b;
  };

  it('JPEG·WebP 640×480 이하만', () => {
    expect(inspectPhoto(jpeg(320, 240))).toEqual({ contentType: 'image/jpeg', width: 320, height: 240 });
    expect(inspectPhoto(webpLossless(640, 480))).toEqual({ contentType: 'image/webp', width: 640, height: 480 });
    expect(() => inspectPhoto(jpeg(641, 480))).toThrow(PhotoError);
    expect(() => inspectPhoto(webpLossless(800, 600))).toThrow(/640×480/);
    expect(() => inspectPhoto(Buffer.from('\x89PNG\r\n\x1a\n0000000000000000'))).toThrow(/JPEG 또는 WebP/);
    expect(() => inspectPhoto(Buffer.alloc(200_001, 0xff))).toThrow(/200KB/);
  });

  it('사진 위치는 photos/ 폴더 안만', () => {
    expect(photoPath('/data', 'photos/2026/10/a.jpg')).toBe('/data/photos/2026/10/a.jpg');
    expect(() => photoPath('/data', 'photos/../secrets.env')).toThrow();
    expect(() => photoPath('/data', '/etc/passwd')).toThrow();
    expect(() => photoPath('/data', 'other/a.jpg')).toThrow();
  });
});

describe('기타 도우미', () => {
  it('에러 기록 가림: PIN 숫자·날짜·이메일·내부 id', () => {
    expect(scrub('PIN 258147, 1990-05-05, a@b.co, 0199f0a2-1c3d-7e4f-8a9b-0c1d2e3f4a5b')).toBe('PIN [숫자], [날짜], [이메일], [id]');
  });

  it('요청 횟수 제한: 한도를 넘으면 429, 시간이 지나면 다시 허용', () => {
    let now = 0;
    const lim = new RateLimiter(2, 1000, () => new Date(now));
    lim.hit('ip');
    lim.hit('ip');
    expect(() => lim.hit('ip')).toThrow(/너무 많습니다/);
    lim.hit('other');
    now = 1001;
    expect(() => lim.hit('ip')).not.toThrow();
  });

  it('다음 00:10(서울)까지 남은 시간', () => {
    // 서울 2026-10-19 00:05 → 5분 뒤
    expect(msUntilNextRun(new Date('2026-10-18T15:05:00Z'))).toBe(5 * 60_000);
    // 서울 00:10 정각 → 다음 날
    expect(msUntilNextRun(new Date('2026-10-18T15:10:00Z'))).toBe(24 * 3600_000);
    // 서울 23:00 → 1시간 10분 뒤
    expect(msUntilNextRun(new Date('2026-10-19T14:00:00Z'))).toBe(70 * 60_000);
  });

  it('다음 월요일 03:10(서울)까지 남은 시간', () => {
    // 2026-10-19(월) 03:09 서울 → 1분 뒤
    expect(msUntilNextWeekly(new Date('2026-10-18T18:09:00Z'))).toBe(60_000);
    // 정각이면 다음 주
    expect(msUntilNextWeekly(new Date('2026-10-18T18:10:00Z'))).toBe(7 * 24 * 3600_000);
    // 일요일 03:10 서울 → 24시간 뒤
    expect(msUntilNextWeekly(new Date('2026-10-17T18:10:00Z'))).toBe(24 * 3600_000);
  });

  it('공휴일 파일 시각이 바뀌었을 때만 다시 넣는다. 앱은 월요일·한 시간 간격을 돌리지 않는다', () => {
    const scheduler = readFileSync(new URL('../src/scheduler.ts', import.meta.url), 'utf8');
    expect(scheduler).not.toContain('HOLIDAY_FEED_WATCH_MS');
    expect(scheduler).not.toContain('scheduleHoliday');
    expect(scheduler).not.toContain('scheduleLeave');
    expect(scheduler).toContain('startHolidayFeedWatch');
    expect(scheduler).toContain('publishClosedDays');
    expect(scheduler).toContain('scheduleHistory');
    expect(feedStampChanged('google.ics:1', 'google.ics:2')).toBe(true);
    expect(feedStampChanged('google.ics:1', 'google.ics:1')).toBe(false);
    expect(feedStampChanged('', 'google.ics:1')).toBe(true);
    expect(feedStampChanged('google.ics:1', '')).toBe(false);
  });

  it('업무망 IP 허용 목록(보조): 목록이 비면 검사 안 함, 127.0.0.1은 항상 허용', () => {
    expect(ipAllowed('10.0.0.5', [])).toBe(true);
    expect(ipAllowed('192.0.2.23', ['192.0.2.0/24'])).toBe(true);
    expect(ipAllowed('::ffff:192.0.2.23', ['192.0.2.0/24'])).toBe(true);
    expect(ipAllowed('198.51.100.23', ['192.0.2.0/24'])).toBe(false);
    expect(ipAllowed('127.0.0.1', ['192.0.2.0/24'])).toBe(true);
  });

  it('날짜 입력은 달력에 있는 날만', () => {
    expect(isoDate.safeParse('2026-02-28').success).toBe(true);
    expect(isoDate.safeParse('2026-02-31').success).toBe(false);
    expect(isoDate.safeParse('2026-13-01').success).toBe(false);
  });
});
