// 데스크 '가리기' · 원장실 '잠그기'(원장님 2026-11-06). 포털 PIN 검사는 메신저에 없음.
// 데스크: 화면만 가림 → 클릭·Esc·스페이스로 복구(세션 유지).
// 원장: 가린 뒤 포털 로그아웃을 시도하고, 다시 열려면 포털 로그인(PIN)으로 보냄.
import { useEffect, useCallback } from 'react';
import { openPortal, portalLoginUrl } from './portal-open';

const COVER_KEY = 'messenger.desk.covered';

export function useDeskCovered(): [boolean, (v: boolean) => void] {
  const read = () => {
    try {
      return sessionStorage.getItem(COVER_KEY) === '1';
    } catch {
      return false;
    }
  };
  // lazy init via module-level is awkward in hooks — Home holds state
  return [read(), (v: boolean) => {
    try {
      if (v) sessionStorage.setItem(COVER_KEY, '1');
      else sessionStorage.removeItem(COVER_KEY);
    } catch { /* ignore */ }
  }];
}

export function readDeskCovered(): boolean {
  try {
    return sessionStorage.getItem(COVER_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeDeskCovered(v: boolean) {
  try {
    if (v) sessionStorage.setItem(COVER_KEY, '1');
    else sessionStorage.removeItem(COVER_KEY);
  } catch { /* ignore */ }
}

/** 포털 로그아웃(있으면). 실패해도 로그인 화면으로 보냄 — 포털 변경 없이 잠금 효과 */
async function tryPortalLogout(): Promise<void> {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
  } catch {
    /* 포털에 경로가 없거나 막혀 있어도 아래에서 로그인으로 보냄 */
  }
}

export function DeskCover({ onClear }: { onClear: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        onClear();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClear]);
  return (
    <button type="button" className="cover cover--desk" aria-label="가려 둠 — 누르면 다시 보기" onClick={onClear}>
      <span className="cover__title">가려 둠</span>
      <span className="cover__hint">상담이 끝나면 화면을 누르거나 Esc</span>
    </button>
  );
}

export function OwnerLockCover({ onUnlockNav }: { onUnlockNav: () => void }) {
  const unlock = useCallback(() => {
    void (async () => {
      await tryPortalLogout();
      onUnlockNav();
    })();
  }, [onUnlockNav]);
  return (
    <div className="cover cover--owner" role="dialog" aria-label="원장실 잠김">
      <span className="cover__title">잠김</span>
      <span className="cover__hint">다시 보려면 원장 PIN으로 로그인해 주세요</span>
      <button type="button" className="button button--primary cover__btn" onClick={unlock}>
        포털에서 로그인
      </button>
    </div>
  );
}

export function goOwnerUnlock() {
  openPortal(portalLoginUrl());
}
