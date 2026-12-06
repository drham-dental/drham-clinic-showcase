// 오늘 덴트웹 예약. 같은 출처·포털 세션. 응답은 브라우저 메모리에만 두고 저장하지 않는다.

export const TODAY_APPOINTMENTS_URL = '/reports/api/today-appointments';
/** 이 수 이상이면 이름·차트 찾기 칸을 둔다 */
export const APPT_SEARCH_MIN = 8;

export type TodayAppt = { apptId: number; chartNo: string; name: string; time: string; memo: string; doctor: string | null };
export type ApptLoad = { kind: 'hidden' } | { kind: 'down' } | { kind: 'list'; items: TodayAppt[] };

function isItem(x: unknown): x is TodayAppt {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  return typeof o.apptId === 'number' && typeof o.chartNo === 'string' && typeof o.name === 'string' && typeof o.time === 'string' && typeof o.memo === 'string' && (o.doctor === null || typeof o.doctor === 'string');
}

/** 503·dbUnreachable 은 서버 꺼짐. 401/403/404/그 외·네트워크는 목록만 숨김. */
export async function loadTodayAppointments(): Promise<ApptLoad> {
  try {
    const res = await fetch(TODAY_APPOINTMENTS_URL, { credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 503) return { kind: 'down' };
    if (res.status === 401 || res.status === 403 || res.status === 404 || !res.ok) return { kind: 'hidden' };
    const body = (await res.json().catch(() => null)) as { ok?: unknown; dbUnreachable?: unknown; items?: unknown } | null;
    if (!body || typeof body !== 'object') return { kind: 'hidden' };
    if (body.dbUnreachable === true) return { kind: 'down' };
    if (body.ok !== true || !Array.isArray(body.items)) return { kind: 'hidden' };
    return { kind: 'list', items: body.items.filter(isItem) };
  } catch {
    return { kind: 'hidden' };
  }
}

export function filterAppointments(items: TodayAppt[], q: string): TodayAppt[] {
  const s = q.trim().toLowerCase();
  if (!s) return items;
  return items.filter((a) => `${a.time} ${a.name} ${a.chartNo} ${a.memo}`.toLowerCase().includes(s));
}

/** 오늘 이미 접수된 차트번호, 또는 같은 이름이 접수·동선에 있으면 중복 */
export function appointmentTaken(a: { chartNo: string; name: string }, charts: ReadonlySet<string>, names: ReadonlySet<string>): boolean {
  return charts.has(a.chartNo.trim()) || names.has(a.name.trim());
}
