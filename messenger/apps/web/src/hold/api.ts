import { call } from '../chat/api';

/** 체어 '진료 중 · 정리 금지' 표시. 그 체어 동선에 접수 환자가 있으면 켤 때의 이름·메모(원장님 2026-11-02 18:30) */
export type ChairHold = { chair: string; since: string; patientName?: string; note?: string };
export const NOTE_SHORT_MAX = 12;
/** 표(badge)용 짧은 메모 */
export const shortNote = (note: string) => { const t = note.trim(); return t.length > NOTE_SHORT_MAX ? `${t.slice(0, NOTE_SHORT_MAX)}…` : t; };
export const HOLD_EVENT = 'messenger:hold-changed';

export const holdApi = {
  list: () => call<{ holds: ChairHold[]; canSet: boolean; myChair?: string | null }>('GET', '/holds'),
  set: (chair: string) => call<{ hold: ChairHold }>('PUT', `/holds/${encodeURIComponent(chair)}`),
  clear: (chair: string) => call<{ holds: ChairHold[] }>('DELETE', `/holds/${encodeURIComponent(chair)}`).then((r) => r.holds),
};

/** "14분째" · "1시간 5분째" */
export function elapsedText(since: string, now: number): string {
  const m = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (m < 1) return '방금';
  if (m < 60) return `${m}분째`;
  return `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}째`;
}
