// 원장 전용 덴트웹 보고. 전문은 이 응답에만 있고, 알림·검색에는 넣지 않는다.
export type DentwebReport = {
  id: string;
  kind: string;
  title: string;
  text: string;
  link: string;
  createdAt: string;
};

export function safeReportHref(link: string): string | null {
  if (!link.startsWith('/reports/?')) return null;
  if (link.includes('\\') || link.includes('//') || link.includes('://')) return null;
  return link;
}

export async function fetchDentwebReports(signal?: AbortSignal): Promise<{ ok: true; reports: DentwebReport[] } | { ok: false; status: number }> {
  const res = await fetch('/messenger/api/dentweb/reports', { signal: signal ?? null, cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) return { ok: false, status: res.status };
  const body = (await res.json()) as { reports?: DentwebReport[] };
  return { ok: true, reports: Array.isArray(body.reports) ? body.reports : [] };
}
