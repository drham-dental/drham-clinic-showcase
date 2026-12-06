// 원장 연차 달력에 붙이는 덴트웹 표시. 중계 status와 달력 칸(날짜·이름·종류)을 맞춘다.
import { useEffect } from 'react';

export interface DentwebItem {
  id: string;
  date: string;
  kind: string;
  name: string;
  state: string;
  label: string;
}

export interface DentwebFailedItem {
  id: string;
  date: string;
  action: string;
}

export interface DentwebSync {
  failed: boolean;
  failed_count: number;
  failed_items: DentwebFailedItem[];
  next_retry_at: string | null;
}

/** 화면을 열 때 한 번. 다시 보임은 refetchOnWindowFocus. 주기 조회는 없다. */
export function dentwebStatusQuery<T>(queryFn: () => Promise<T>) {
  return {
    queryKey: ['dentweb-status'] as const,
    queryFn,
    refetchOnWindowFocus: true as const,
  };
}

/**
 * 이 쿼리 클라이언트는 visibilitychange만 듣는다. 창 focus는 여기서 다시 읽는다.
 * 달력과 승인 목록이 같은 조회를 쓴다.
 */
export function useDentwebStatusFocus(refetch: () => unknown): void {
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      void refetch();
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refetch]);
}

/** 서울 시각 'M월 D일 HH:mm'. 읽지 못하면 null */
export function seoulMonthDayTime(stamp: string): string | null {
  const ms = Date.parse(stamp);
  if (Number.isNaN(ms)) return null;
  const s = new Date(ms + 9 * 3600_000).toISOString();
  return `${Number(s.slice(5, 7))}월 ${Number(s.slice(8, 10))}일 ${s.slice(11, 16)}`;
}

/** 실패가 아니면 null. 다음 시각이 있으면 '예약표 기록 실패 N건 · 다음 시도 M월 D일 HH:mm' */
export function syncFailText(sync: Pick<DentwebSync, 'failed' | 'failed_count' | 'next_retry_at'> | null | undefined): string | null {
  if (!sync?.failed) return null;
  const when = sync.next_retry_at ? seoulMonthDayTime(sync.next_retry_at) : null;
  const head = `예약표 기록 실패 ${sync.failed_count}건`;
  return when ? `${head} · 다음 시도 ${when}` : head;
}

/** 실패한 날. failed가 아니면 빈 집합 */
export function syncFailedDates(sync: Pick<DentwebSync, 'failed' | 'failed_items'> | null | undefined): Set<string> {
  const dates = new Set<string>();
  if (!sync?.failed) return dates;
  for (const item of sync.failed_items) dates.add(item.date);
  return dates;
}

export function dentwebUnitKind(unit: string): string | null {
  if (unit === 'full') return '연차';
  if (unit === 'half_am') return '오전반차';
  if (unit === 'half_pm') return '오후반차';
  if (unit === 'comp_am') return '보상반차';
  return null;
}

export function dentwebLabelMap(items: readonly DentwebItem[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of items) {
    if (!item.label) continue;
    map.set(`${item.date}\t${item.name}\t${item.kind}`, item.label);
  }
  return map;
}

export function lookupDentweb(map: Map<string, string>, date: string, name: string, unit: string): string | null {
  const kind = dentwebUnitKind(unit);
  if (!kind) return null;
  return map.get(`${date}\t${name}\t${kind}`) ?? null;
}
