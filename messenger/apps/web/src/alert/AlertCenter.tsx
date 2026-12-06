// 새 할 일·대화·빠른 호출 알림(원장님 2026-11-06).
// 진료실 PC: 소리 없이 — 화면 테두리·띠(확인까지), 탭 제목, 아이콘 숫자, Windows 알림(requireInteraction).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PcKind } from '../todo/api';
import { loadPrefs, markNotifyAsked, savePrefs, wasNotifyAsked, type AlertPrefs } from './settings';
import { PortalOpenButton } from '../home/portal-open';

export type AlertItem = {
  id: string;
  title: string;
  body: string;
  level: 'normal' | 'high';
  /** 화면 안 알림에만. Windows 알림 본문에는 넣지 않는다. */
  link?: { href: string; label: string };
};

type Ctx = {
  prefs: AlertPrefs;
  setPrefs: (p: AlertPrefs) => void;
  push: (a: AlertItem) => void;
  unread: number;
  ackAll: () => void;
  requestSystemPermission: () => void;
};

const AlertCtx = createContext<Ctx | null>(null);
const BASE_TITLE = '원내 메신저';

export function useAlerts(): Ctx {
  const c = useContext(AlertCtx);
  if (!c) {
    return {
      prefs: { flash: false, system: false, title: false, favicon: false, sound: false },
      setPrefs: () => {},
      push: () => {},
      unread: 0,
      ackAll: () => {},
      requestSystemPermission: () => {},
    };
  }
  return c;
}

function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ac = new Ctx();
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.type = 'sine';
    o.frequency.value = 880;
    g.gain.value = 0.08;
    o.connect(g);
    g.connect(ac.destination);
    o.start();
    setTimeout(() => {
      o.stop();
      void ac.close();
    }, 220);
  } catch {
    /* 소리 없는 PC */
  }
}

let originalIcon: string | null = null;
function setFaviconBadge(n: number) {
  try {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    if (originalIcon === null) originalIcon = link.href;
    if (n <= 0) {
      link.href = originalIcon;
      return;
    }
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const x = c.getContext('2d');
    if (!x) return;
    x.fillStyle = '#1E2A4A';
    x.fillRect(0, 0, 64, 64);
    x.fillStyle = '#dc2626';
    x.beginPath();
    x.arc(46, 18, 16, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = '#fff';
    x.font = 'bold 20px sans-serif';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(n > 9 ? '9+' : String(n), 46, 19);
    link.href = c.toDataURL('image/png');
  } catch {
    /* 캔버스 없음(시험 등) */
  }
}

export function AlertProvider({ kind, children }: { kind: PcKind; children: ReactNode }) {
  const [prefs, setPrefsState] = useState<AlertPrefs>(() => loadPrefs(kind));
  const [queue, setQueue] = useState<AlertItem[]>([]);
  const seen = useRef(new Set<string>());
  const blink = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    setPrefsState(loadPrefs(kind));
  }, [kind]);

  const setPrefs = useCallback((p: AlertPrefs) => {
    savePrefs(p);
    setPrefsState(p);
  }, []);

  const requestSystemPermission = useCallback(() => {
    if (typeof Notification === 'undefined') return;
    markNotifyAsked();
    if (Notification.permission === 'default') void Notification.requestPermission();
  }, []);

  // 첫 알림 전에 한 번만 권한 묻기(데스크·진료실 모두)
  useEffect(() => {
    if (!prefs.system || typeof Notification === 'undefined') return;
    if (wasNotifyAsked() || Notification.permission !== 'default') return;
    const t = setTimeout(() => requestSystemPermission(), 1500);
    return () => clearTimeout(t);
  }, [prefs.system, requestSystemPermission]);

  const push = useCallback(
    (a: AlertItem) => {
      if (seen.current.has(a.id)) return;
      seen.current.add(a.id);
      setQueue((q) => [a, ...q].slice(0, 30));
      if (prefs.sound) beep();
      if (prefs.system && typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
        try {
          const n = new Notification(a.title, { body: a.body, requireInteraction: true, tag: a.id });
          n.onclick = () => {
            window.focus();
            n.close();
          };
        } catch {
          /* ignore */
        }
      } else if (prefs.system && typeof Notification !== 'undefined' && Notification.permission === 'granted' && a.level === 'high') {
        try {
          const n = new Notification(a.title, { body: a.body, requireInteraction: true, tag: a.id });
          n.onclick = () => {
            window.focus();
            n.close();
          };
        } catch {
          /* ignore */
        }
      }
    },
    [prefs.sound, prefs.system],
  );

  const ackAll = useCallback(() => setQueue([]), []);
  const unread = queue.length;

  // 탭 제목 깜빡임
  useEffect(() => {
    if (blink.current) clearInterval(blink.current);
    if (!prefs.title || unread === 0) {
      document.title = BASE_TITLE;
      return;
    }
    let on = false;
    blink.current = setInterval(() => {
      on = !on;
      document.title = on ? `(${unread}) 새 알림 · ${BASE_TITLE}` : `● ${BASE_TITLE}`;
    }, 900);
    return () => {
      if (blink.current) clearInterval(blink.current);
      document.title = BASE_TITLE;
    };
  }, [prefs.title, unread]);

  useEffect(() => {
    setFaviconBadge(prefs.favicon ? unread : 0);
  }, [prefs.favicon, unread]);

  const value = useMemo(() => ({ prefs, setPrefs, push, unread, ackAll, requestSystemPermission }), [prefs, setPrefs, push, unread, ackAll, requestSystemPermission]);

  const top = queue[0];
  const high = queue.some((x) => x.level === 'high');

  return (
    <AlertCtx.Provider value={value}>
      {children}
      {prefs.flash && top && (
        <div className={`alert-flash ${high ? 'alert-flash--high' : ''}`} role="alertdialog" aria-label="새 알림">
          <div className="alert-flash__bar">
            <strong className="alert-flash__title">{top.title}</strong>
            {top.body ? <span className="alert-flash__body">{top.body}</span> : null}
            {top.link ? <PortalOpenButton href={top.link.href} className="alert-flash__link">{top.link.label}</PortalOpenButton> : null}
            {queue.length > 1 && <span className="alert-flash__more">외 {queue.length - 1}건</span>}
            <button type="button" className="alert-flash__ok" onClick={ackAll}>
              확인
            </button>
          </div>
        </div>
      )}
    </AlertCtx.Provider>
  );
}

export function AlertSettingsPanel({ onClose }: { onClose: () => void }) {
  const { prefs, setPrefs, requestSystemPermission } = useAlerts();
  const row = (k: keyof AlertPrefs, label: string) => (
    <label className="alert-set__row">
      <input type="checkbox" checked={prefs[k]} onChange={(e) => setPrefs({ ...prefs, [k]: e.target.checked })} />
      {label}
    </label>
  );
  return (
    <div className="dlg" role="dialog" aria-label="알림 설정">
      <div className="dlg__card">
        <h3>알림 설정 (이 PC)</h3>
        <p className="muted">진료실처럼 소리가 안 나는 PC는 화면 알림을 켜 두세요.</p>
        {row('flash', '화면 테두리·띠 (확인 누를 때까지)')}
        {row('system', 'Windows 알림 (오른쪽 아래, 사라지지 않음)')}
        {row('title', '탭 제목 깜빡임·숫자')}
        {row('favicon', '아이콘 숫자')}
        {row('sound', '소리')}
        <div className="actions">
          {typeof Notification !== 'undefined' && Notification.permission !== 'granted' && (
            <button type="button" className="button button--neutral" onClick={requestSystemPermission}>
              Windows 알림 허용하기
            </button>
          )}
          <button type="button" className="button button--primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
