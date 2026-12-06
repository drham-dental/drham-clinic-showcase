// 알림 방식(원장님 2026-11-06). 진료실 PC 는 소리가 안 나므로 '눈에 보이는' 알림이 기본.
// PC 종류별 기본값 + 이 PC 에서 바꾼 값(localStorage). 포털 설정 키는 아직 없음 → docs/requests/alert-prefs.md
import type { PcKind } from '../todo/api';

export type AlertPrefs = {
  /** 화면 전체 깜빡이는 테두리·띠(확인 누를 때까지) */
  flash: boolean;
  /** Windows 알림(브라우저 Notification, 사라지지 않게) */
  system: boolean;
  /** 탭 제목 깜빡임·숫자 */
  title: boolean;
  /** 아이콘 숫자 배지 */
  favicon: boolean;
  /** 소리 — 데스크만 기본 켜짐 */
  sound: boolean;
};

export const KIND_DEFAULTS: Record<PcKind, AlertPrefs> = {
  데스크: { flash: true, system: true, title: true, favicon: true, sound: true },
  진료실: { flash: true, system: true, title: true, favicon: true, sound: false },
  체어: { flash: true, system: true, title: true, favicon: true, sound: false },
  원장: { flash: true, system: true, title: true, favicon: true, sound: false },
  기공사: { flash: true, system: true, title: true, favicon: true, sound: false },
};

const KEY = 'messenger.alert.prefs';
const ASKED = 'messenger.alert.notifyAsked';

export function loadPrefs(kind: PcKind): AlertPrefs {
  const base = KIND_DEFAULTS[kind];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...base };
    const o = JSON.parse(raw) as Partial<AlertPrefs>;
    return { ...base, ...o };
  } catch {
    return { ...base };
  }
}

export function savePrefs(p: AlertPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* 저장 못 해도 이번 화면에서는 동작 */
  }
}

export function wasNotifyAsked(): boolean {
  try {
    return localStorage.getItem(ASKED) === '1';
  } catch {
    return false;
  }
}

export function markNotifyAsked() {
  try {
    localStorage.setItem(ASKED, '1');
  } catch {
    /* ignore */
  }
}
