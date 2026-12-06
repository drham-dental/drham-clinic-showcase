// 공식 공휴일 갱신 계획. 네트워크는 여기서 부르지 않는다.
// 있는 날짜는 지우지 않고, 새 날짜만 넣거나 비어 있는 이름만 채운다.

export type OfficialHolidayKind = 'statutory' | 'substitute' | 'election' | 'temporary';
export type HolidayFeedSource = 'data_go_kr' | 'google_ical';

export interface HolidayDraft {
  /** YYYY-MM-DD */
  day: string;
  name: string;
  kind: OfficialHolidayKind;
  source: HolidayFeedSource;
  externalKey?: string;
}

export interface StoredHoliday {
  day: string;
  name: string;
}

export interface HolidaySyncPlan {
  /** DB에 없는 날짜 */
  inserts: HolidayDraft[];
  /** 날짜는 있는데 이름이 비어 있을 때만 */
  nameFills: { day: string; name: string }[];
  /** DB에는 있는데 이번에 받은 목록에 없는 날짜. 지우지 않는다 */
  keptMissing: string[];
  /** 그 해에 공휴일이 한 건도 없다가 이번에 처음 생긴 해 */
  newYears: number[];
}

const DENY =
  /이브|전야|발렌타인|화이트데이|블랙데이|빼빼로|할로윈|식목|어버이|스승|성년|바다의날|국군|경찰|정월대보름|한식|단오|초복|중복|말복|입춘|경칩|청명|곡우|입하|소만|망종|하지|소서|대서|입추|처서|백로|추분|한로|상강|입동|소설|대설|동지|소한|대한/;

const ALLOW =
  /신정|설날|추석|삼일절|어린이날|부처님오신날|현충일|광복절|개천절|한글날|기독탄신일|크리스마스|성탄절|대체공휴일|대체휴일|임시공휴일|선거|노동절|근로자의날|제헌절|^공휴일$/;

/** 공백을 뺀 이름. 관측일(어버이날 등)은 null */
export function officialHolidayKind(name: string): OfficialHolidayKind | null {
  const n = name.replace(/\s+/g, '');
  if (!n || DENY.test(n) || !ALLOW.test(n)) return null;
  if (n.includes('대체')) return 'substitute';
  if (n.includes('선거')) return 'election';
  if (n.includes('임시')) return 'temporary';
  return 'statutory';
}

const ENGLISH: { test: RegExp; name: string; kind: OfficialHolidayKind }[] = [
  { test: /christmas eve|new year'?s eve/i, name: '', kind: 'statutory' },
  { test: /substitute/i, name: '대체공휴일', kind: 'substitute' },
  { test: /election/i, name: '선거일', kind: 'election' },
  { test: /temporary/i, name: '임시공휴일', kind: 'temporary' },
  { test: /new year/i, name: '신정', kind: 'statutory' },
  { test: /seollal|lunar new year/i, name: '설날', kind: 'statutory' },
  { test: /children/i, name: '어린이날', kind: 'statutory' },
  { test: /buddha/i, name: '부처님오신날', kind: 'statutory' },
  { test: /memorial/i, name: '현충일', kind: 'statutory' },
  { test: /liberation/i, name: '광복절', kind: 'statutory' },
  { test: /chuseok/i, name: '추석', kind: 'statutory' },
  { test: /national foundation/i, name: '개천절', kind: 'statutory' },
  { test: /hangul|hangeul/i, name: '한글날', kind: 'statutory' },
  { test: /christmas/i, name: '기독탄신일', kind: 'statutory' },
  { test: /independence movement/i, name: '삼일절', kind: 'statutory' },
  { test: /constitution/i, name: '제헌절', kind: 'statutory' },
  { test: /labour|labor day/i, name: '노동절', kind: 'statutory' },
];

/** 영어 관측 이름은 공휴일이 아니면 null. 공휴일이면 한국어 이름 */
export function koreanPublicHolidayName(summary: string): { name: string; kind: OfficialHolidayKind } | null {
  const trimmed = summary.trim();
  if (!trimmed) return null;
  if (/[가-힣]/.test(trimmed)) {
    const kind = officialHolidayKind(trimmed);
    return kind ? { name: trimmed.replace(/\s+/g, ' '), kind } : null;
  }
  for (const row of ENGLISH) {
    if (!row.test.test(trimmed)) continue;
    if (!row.name) return null;
    return { name: row.name, kind: row.kind };
  }
  return null;
}

const KIND_RANK: Record<OfficialHolidayKind, number> = { statutory: 0, temporary: 1, election: 2, substitute: 3 };

function prefer(a: HolidayDraft, b: HolidayDraft): HolidayDraft {
  return KIND_RANK[a.kind] >= KIND_RANK[b.kind] ? a : b;
}

/** 같은 날짜가 여러 번이면 대체·선거·임시를 우선한다 */
export function dedupeHolidayDrafts(rows: readonly HolidayDraft[]): HolidayDraft[] {
  const map = new Map<string, HolidayDraft>();
  for (const row of rows) {
    const prev = map.get(row.day);
    map.set(row.day, prev ? prefer(prev, row) : row);
  }
  return [...map.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

export function planHolidaySync(existing: readonly StoredHoliday[], incoming: readonly HolidayDraft[], years: readonly number[]): HolidaySyncPlan {
  const yearSet = new Set(years);
  const inYear = (day: string) => yearSet.has(Number(day.slice(0, 4)));
  const existingIn = existing.filter((e) => inYear(e.day));
  const byDay = new Map(existingIn.map((e) => [e.day, e]));
  const incomingIn = dedupeHolidayDrafts(incoming.filter((e) => inYear(e.day) && e.name.trim() !== ''));
  const incomingDays = new Set(incomingIn.map((e) => e.day));
  const inserts = incomingIn.filter((e) => !byDay.has(e.day));
  const nameFills = incomingIn
    .filter((e) => {
      const old = byDay.get(e.day);
      return !!old && old.name.trim() === '';
    })
    .map((e) => ({ day: e.day, name: e.name.trim() }));
  const keptMissing = existingIn.filter((e) => !incomingDays.has(e.day)).map((e) => e.day).sort();
  const had = new Set(existingIn.map((e) => Number(e.day.slice(0, 4))));
  const newYears = [...new Set(inserts.map((e) => Number(e.day.slice(0, 4))))].filter((y) => !had.has(y)).sort((a, b) => a - b);
  return { inserts, nameFills, keptMissing, newYears };
}

/** 그 해 공휴일이 처음 들어왔을 때 원장 알림. shortLabels는 '2027년 2월 진료일 18일' */
export function holidayYearNotice(year: number, shortLabels: readonly string[]): string {
  const head = `${year}년 공휴일이 달력에 들어갔어요`;
  if (shortLabels.length === 0) return head;
  return `${head}. ${shortLabels.join(', ')}`;
}
