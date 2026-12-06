// 오늘 연차 한 줄(원장님 2026-11-06): 포털 GET /api/kiosk/board 를 메신저 서버가 읽어 옴.
// 세션 확인 주소(PORTAL_INTROSPECT_URL)와 같은 호스트의 /api/kiosk/board 를 호출하고, 요청 쿠키를 그대로 넘긴다.
// 실제 연차는 leaveUnit(full|half_am|half_pm). 보상반차는 compensatoryHalfDay===true (포털 kiosk 판, 0037).
// 취소된 보상반차는 포털이 compensatory 를 false 로 두므로 여기 목록에 들어오지 않는다.
export const LEAVE_UNIT_LABEL = { full: '종일', half_am: '오전 반차', half_pm: '오후 반차' } as const;
export type LeaveUnit = keyof typeof LEAVE_UNIT_LABEL;
export type TodayLeave = { name: string; unit: LeaveUnit; compensatory?: true };

const UNITS = new Set<string>(Object.keys(LEAVE_UNIT_LABEL));

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function unitOf(v: unknown): LeaveUnit | null {
  const u = str(v);
  return u && UNITS.has(u) ? (u as LeaveUnit) : null;
}

/** 포털 출퇴근판. true 만 보상반차. 예전 응답(칸 없음)·false 는 아니다. */
function isCompensatory(o: Record<string, unknown>): boolean {
  return o.compensatoryHalfDay === true || o.compensatory_half_day === true || o.compensatory === true;
}

/** 포털 출퇴근판 응답에서 오늘 연차. {staff|items|배열}. 보상반차는 항상 오전(포털 comp_am). */
export function parseTodayLeave(json: unknown): TodayLeave[] {
  const arr = Array.isArray(json)
    ? json
    : json && typeof json === 'object'
      ? ((json as Record<string, unknown>).staff ?? (json as Record<string, unknown>).items)
      : null;
  if (!Array.isArray(arr)) return [];
  const out: TodayLeave[] = [];
  for (const x of arr) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const name = str(o.name ?? o.displayName ?? o.display_name);
    if (!name) continue;
    const unit = unitOf(o.leaveUnit ?? o.leave_unit);
    if (unit) out.push({ name, unit });
    if (isCompensatory(o)) out.push({ name, unit: 'half_am', compensatory: true });
  }
  return out;
}

export function formatTodayLeave(items: TodayLeave[]): string | null {
  if (!items.length) return null;
  const part = (i: TodayLeave) => (i.compensatory ? `★ ${i.name} 보상반차(오전)` : `${i.name}(${LEAVE_UNIT_LABEL[i.unit]})`);
  return `오늘 연차: ${items.map(part).join(', ')}`;
}

/** 세션 확인 주소와 같은 포털에서 출퇴근판을 읽는다 */
export function boardUrlFromIntrospect(url: string): string {
  const u = new URL(url);
  u.pathname = '/api/kiosk/board';
  u.search = '';
  u.hash = '';
  return u.href;
}

export function cookieBoardFetcher(url: string): (cookie?: string) => Promise<unknown> {
  return async (cookie) => {
    const res = await fetch(url, {
      headers: cookie ? { cookie } : {},
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) throw new Error(`board_${res.status}`);
    return res.json();
  };
}
