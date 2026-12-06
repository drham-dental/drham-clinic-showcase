// 공식 공휴일 출처. 테스트는 fetch를 주입하고, 이 파일은 스스로 네트워크를 열지 않는다.
// 운영 기본은 호스트가 받아 둔 파일(fileHolidaySource). 네트워크 받기는 HOLIDAY_FETCH_NETWORK=1 일 때만.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  dedupeHolidayDrafts,
  koreanPublicHolidayName,
  type HolidayDraft,
  type HolidayFeedSource,
} from '@dental/engine';

/** 공공데이터포털 특일정보 — 한국천문연구원 SpcdeInfoService getRestDeInfo */
export const DATA_GO_KR_REST_URL = 'https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo';
/** 키 없을 때. 한국 공휴일 공개 달력. 관측일(어버이날 등)은 거르고 공휴일만 남긴다 */
export const GOOGLE_KR_HOLIDAY_ICS =
  'https://calendar.google.com/calendar/ical/ko.south_korea%23holiday%40group.v.calendar.google.com/public/basic.ics';

export interface HolidaySource {
  id: HolidayFeedSource;
  load(years: number[]): Promise<HolidayDraft[]>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function rec(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 특일정보 JSON에서 isHoliday=Y 인 날만. 한 달·한 해 응답 모두 */
export function parseRestDeInfo(body: unknown, source: HolidayFeedSource = 'data_go_kr'): HolidayDraft[] {
  const response = rec(rec(body)?.response);
  const header = rec(response?.header);
  const code = header?.resultCode;
  if (code !== undefined && code !== null && String(code) !== '00') {
    throw new Error(`특일정보 결과 ${String(code)}`);
  }
  const items = rec(rec(response?.body)?.items);
  const raw = items?.item;
  const list = raw === undefined || raw === null || raw === '' ? [] : Array.isArray(raw) ? raw : [raw];
  const drafts: HolidayDraft[] = [];
  for (const row of list) {
    const item = rec(row);
    if (!item) continue;
    if (String(item.isHoliday ?? '').toUpperCase() !== 'Y') continue;
    const loc = String(item.locdate ?? '').replace(/\D/g, '');
    if (loc.length < 8) continue;
    const named = koreanPublicHolidayName(String(item.dateName ?? ''));
    if (!named) continue;
    drafts.push({
      day: `${loc.slice(0, 4)}-${loc.slice(4, 6)}-${loc.slice(6, 8)}`,
      name: named.name,
      kind: named.kind,
      source,
      externalKey: loc.slice(0, 8),
    });
  }
  return dedupeHolidayDrafts(drafts);
}

export function restDeTotal(body: unknown): number {
  const total = rec(rec(rec(body)?.response)?.body)?.totalCount;
  const n = Number(total ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function unescapeIcs(value: string): string {
  return value.replace(/\\n/gi, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim();
}

function icsField(block: string, name: string): string | null {
  for (const line of block.split('\n')) {
    if (line.startsWith(name) && (line[name.length] === ':' || line[name.length] === ';')) {
      const i = line.indexOf(':');
      return i >= 0 ? line.slice(i + 1).trim() : null;
    }
  }
  return null;
}

/** 공개 iCal. years 안이고 공식 공휴일 이름인 일정만 */
export function parseHolidayIcs(text: string, years: readonly number[], source: HolidayFeedSource = 'google_ical'): HolidayDraft[] {
  const unfolded = text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
  const yearSet = new Set(years);
  const drafts: HolidayDraft[] = [];
  for (const block of unfolded.split('BEGIN:VEVENT').slice(1)) {
    const summary = icsField(block, 'SUMMARY');
    const start = icsField(block, 'DTSTART');
    if (!summary || !start) continue;
    const digits = start.replace(/\D/g, '');
    if (digits.length < 8) continue;
    const y = Number(digits.slice(0, 4));
    if (!yearSet.has(y)) continue;
    const named = koreanPublicHolidayName(unescapeIcs(summary));
    if (!named) continue;
    drafts.push({
      day: `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`,
      name: named.name,
      kind: named.kind,
      source,
      externalKey: digits.slice(0, 8),
    });
  }
  return dedupeHolidayDrafts(drafts);
}

function dataGoKrSource(key: string, fetchImpl: FetchLike): HolidaySource {
  return {
    id: 'data_go_kr',
    async load(years) {
      const drafts: HolidayDraft[] = [];
      for (const year of years) {
        for (let month = 1; month <= 12; month++) {
          let page = 1;
          let seen = 0;
          for (;;) {
            const url = new URL(DATA_GO_KR_REST_URL);
            url.searchParams.set('solYear', String(year));
            url.searchParams.set('solMonth', String(month).padStart(2, '0'));
            url.searchParams.set('_type', 'json');
            url.searchParams.set('numOfRows', '100');
            url.searchParams.set('pageNo', String(page));
            if (!key.includes('%')) url.searchParams.set('serviceKey', key);
            const href = key.includes('%') ? `${url.toString()}&serviceKey=${key}` : url.toString();
            const res = await fetchImpl(href, { signal: AbortSignal.timeout(8000) });
            if (!res.ok) throw new Error(`특일정보 응답 ${res.status}`);
            const json: unknown = await res.json();
            const batch = parseRestDeInfo(json);
            drafts.push(...batch);
            seen += batch.length || 100;
            page++;
            if (seen >= restDeTotal(json) || page > 5) break;
          }
        }
      }
      return dedupeHolidayDrafts(drafts.filter((d) => years.includes(Number(d.day.slice(0, 4)))));
    },
  };
}

function googleIcalSource(fetchImpl: FetchLike): HolidaySource {
  return {
    id: 'google_ical',
    async load(years) {
      const res = await fetchImpl(GOOGLE_KR_HOLIDAY_ICS, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`공휴일 달력 응답 ${res.status}`);
      return parseHolidayIcs(await res.text(), years);
    },
  };
}

/** 파일이 있고 이전에 넣은 시각과 다르면 다시 넣는다. 없는 파일은 건너뛴다. */
export function feedStampChanged(previous: string, next: string): boolean {
  return next !== '' && next !== previous;
}

/** 호스트 파일의 수정 시각. 없거나 비어 있으면 빈 문자열. 앱은 이 값만 보고 다시 넣을지 정한다. */
export function holidayFeedStamp(dir: string): string {
  const parts: string[] = [];
  for (const name of ['google.ics', 'data-go-kr.json']) {
    try {
      const st = statSync(join(dir, name));
      if (st.isFile() && st.size > 0) parts.push(`${name}:${st.mtimeMs}`);
    } catch {
      // 아직 없는 파일
    }
  }
  return parts.join('|');
}

/** 호스트가 받아 둔 google.ics · data-go-kr.json. 네트워크를 열지 않는다. 특일정보 파일이 공휴일을 담고 있으면 그것을 쓴다. */
export function fileHolidaySource(dir: string): HolidaySource {
  let id: HolidayFeedSource = 'google_ical';
  return {
    get id() {
      return id;
    },
    async load(years) {
      const inYears = (rows: HolidayDraft[]) => dedupeHolidayDrafts(rows.filter((d) => years.includes(Number(d.day.slice(0, 4)))));
      const jsonPath = join(dir, 'data-go-kr.json');
      if (existsSync(jsonPath)) {
        const rows = inYears(parseRestDeInfo(JSON.parse(readFileSync(jsonPath, 'utf8')) as unknown));
        if (rows.length > 0) {
          id = 'data_go_kr';
          return rows;
        }
      }
      const icsPath = join(dir, 'google.ics');
      if (existsSync(icsPath)) {
        id = 'google_ical';
        const rows = inYears(parseHolidayIcs(readFileSync(icsPath, 'utf8'), years));
        if (rows.length > 0) return rows;
      }
      throw new Error('공휴일 파일이 아직 없습니다. 호스트가 받아 오면 다음 실행에 넣습니다.');
    },
  };
}

/** 키가 있으면 특일정보, 없으면 구글 한국 공휴일 달력. 운영에서는 쓰지 않는다(HOLIDAY_FETCH_NETWORK=1). */
export function createHolidaySource(apiKey: string | null | undefined, fetchImpl: FetchLike = globalThis.fetch): HolidaySource {
  const key = apiKey?.trim() ?? '';
  return key ? dataGoKrSource(key, fetchImpl) : googleIcalSource(fetchImpl);
}
