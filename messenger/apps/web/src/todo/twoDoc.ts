// 두 원장 동선 (원장님 2026-10-31 21:04 요청, 21:19 출근만으로 결정).
//   - 2번째 원장(보존과, 설정 secondDoctorStaffId)이 오늘 출근(포털 GET /api/kiosk/board 의 staff[].clockIn)한 날만 두 칸. 손으로 켜는 스위치 없음.
//   - 퇴근하면 그 원장 칸은 끝나지 않은 줄이 남아 있는 동안만 남고, 새로 넣을 수 없다.
//   - 원장 칸이 비어 있는(null) 줄 = 대표원장.
import type { RoundItem } from './api';

/** 출퇴근판 직원(이름·출퇴근 시각만 쓴다) */
export type BoardStaff = { id: string; name: string; clockIn: string | null; clockOut: string | null };
export const KIOSK_BOARD_URL = '/api/kiosk/board';

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** 포털 응답을 넉넉히 받는다: {staff:[…]} / {items:[…]} / […], 항목 {id|staffId|staff_id, name|displayName, clockIn|clock_in, clockOut|clock_out} */
export function parseKioskBoard(json: unknown): BoardStaff[] {
  const arr = Array.isArray(json) ? json : json && typeof json === 'object' ? ((json as Record<string, unknown>).staff ?? (json as Record<string, unknown>).items) : null;
  if (!Array.isArray(arr)) return [];
  const out: BoardStaff[] = [];
  for (const x of arr) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const id = o.id ?? o.staffId ?? o.staff_id;
    const name = str(o.name ?? o.displayName ?? o.display_name);
    if ((typeof id !== 'string' && typeof id !== 'number') || !name) continue;
    out.push({ id: String(id), name, clockIn: str(o.clockIn ?? o.clock_in), clockOut: str(o.clockOut ?? o.clock_out) });
  }
  return out;
}

export async function fetchKioskBoard(): Promise<BoardStaff[]> {
  const res = await fetch(KIOSK_BOARD_URL, { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseKioskBoard(await res.json());
}

const seoulDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const seoulHm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });

/** 시각 값이 오늘(서울) 것인가. 'HH:MM' 처럼 날짜가 없으면 오늘 판의 값으로 본다 */
export function isToday(v: string | null, now: number): boolean {
  if (!v) return false;
  if (/^\d{1,2}:\d{2}/.test(v)) return true;
  const t = Date.parse(v);
  return Number.isFinite(t) && seoulDay.format(new Date(t)) === seoulDay.format(new Date(now));
}

/** 화면에 쓸 'HH:MM' */
export function hm(v: string): string {
  if (/^\d{1,2}:\d{2}/.test(v)) return v.slice(0, 5);
  const t = Date.parse(v);
  return Number.isFinite(t) ? seoulHm.format(new Date(t)) : v;
}

export type TwoDoc =
  | { split: false }
  | { split: true; secondId: string; secondName: string; clockedOut: string | null; canAddSecond: boolean };

/** 이 줄이 2번째 원장 줄인가(그 밖은 모두 대표원장) */
export const isSecond = (it: RoundItem, secondId: string | null) => !!secondId && it.doctorStaffId === secondId;

/**
 * 두 칸으로 나눌지. board 를 못 읽었으면(null) 출근을 모르는 것 — 2번째 원장 줄이 남아 있을 때만 칸을 두고 새로 넣지는 않는다.
 * 출퇴근판을 읽었는데 설정된 id 가 없으면(없는·퇴사 직원 — 설정 id 는 DB 가 모양만 봄) 한 칸.
 */
export function twoDocState(a: { secondId: string | null; board: BoardStaff[] | null; items: RoundItem[]; now: number }): TwoDoc {
  if (!a.secondId) return { split: false };
  const s = a.board?.find((x) => x.id === a.secondId) ?? null;
  if (a.board && !s) return { split: false };
  const inToday = !!s && isToday(s.clockIn, a.now);
  const outToday = inToday && !!s?.clockOut && isToday(s.clockOut, a.now) ? s!.clockOut : null;
  const working = inToday && !outToday;
  const openLeft = a.items.some((i) => !i.done && isSecond(i, a.secondId));
  if (!working && !openLeft) return { split: false };
  return { split: true, secondId: a.secondId, secondName: s?.name ?? '2번째 원장', clockedOut: outToday ? hm(outToday) : null, canAddSecond: working };
}

/**
 * '추가할 곳' 원장(null = 대표원장). 직접 고른 값 → 고른 체어의 기본 원장(rounds.chair_default_doctor) → 이 PC 기본(myDoctor).
 * 2번째 원장이 지금 받을 수 없으면(출근 전·퇴근·한 칸) 대표원장.
 */
export function addTarget(a: { picked: string | null | undefined; chair: string | null; chairDefault: Record<string, string>; myDoctor: string | null; two: TwoDoc }): string | null {
  if (!a.two.split || !a.two.canAddSecond) return null;
  const byChair = a.chair ? a.chairDefault[a.chair] : undefined;
  const want = a.picked !== undefined ? a.picked : byChair !== undefined ? (byChair === 'owner' ? null : byChair) : a.myDoctor;
  return want === a.two.secondId ? want : null;
}

/** 이름 앞 성 + '원장' (가짜 예: 김보존 → 김원장). 대표원장은 이름을 모르면 '대표원장' */
export const doctorLabel = (name: string | null | undefined, fallback: string) => (name ? `${Array.from(name)[0]}원장` : fallback);
