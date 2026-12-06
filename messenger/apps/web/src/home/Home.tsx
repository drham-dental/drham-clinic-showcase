// 메신저 앱 첫 화면 = 모든 등록 PC(원장실·데스크·체어)의 메인 (Concept 19.5, 원장님 2026-10-28 · 10-31 20:32·20:33): 맨 위 바로가기 줄 + 왼쪽 대화 · 오른쪽 할 일.
// 연차·재고·수술일정은 포털 공통 메뉴(#dental-nav)에 있다. 여기 줄에는 알림·잠그기·가리기·엑셀만 남긴다.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Me } from '../api';
import { ChatScreen } from '../chat/ChatScreen';
import { todoApi, type PcKind } from '../todo/api';
import { defaultKind, Rounds, TaskPanel } from '../todo/TodoBoard';
import { ChairHoldControl } from '../hold/ChairHold';
import { DeskCover, OwnerLockCover, goOwnerUnlock, readDeskCovered, writeDeskCovered } from './ScreenCover';
import { AlertProvider, AlertSettingsPanel } from '../alert/AlertCenter';
import { DentwebInbox } from '../dentweb/Inbox';
import { QuickCallBar } from '../alert/QuickCall';
import { NoticeRail } from '../notice/NoticeRail';
import { OwnerSummary } from './owner-summary';
import { Subnav, type SubTab } from './Subnav';
import { loadPortalSubnav } from './subnav-portal';
import { useChatSocket } from '../chat/useChatSocket';

/**
 * 체어 = 대화 | 동선(지금과 같음).
 * 원장 = 동선 | 할 일 | 공지+대화. 기공사 = 할 일 | 공지+대화.
 * 데스크·진료실 = 동선(접수 포함) | 할 일 | 공지+얇은 대화.
 */
export const LAYOUTS: Record<PcKind, readonly ('chat' | 'tasks' | 'rounds' | 'side')[]> = {
  체어: ['chat', 'rounds'],
  진료실: ['rounds', 'tasks', 'side'],
  원장: ['rounds', 'tasks', 'side'],
  데스크: ['rounds', 'tasks', 'side'],
  기공사: ['tasks', 'side'],
};
const KIND_CLASS: Record<PcKind, string> = { 체어: 'chair', 진료실: 'room', 데스크: 'desk', 기공사: 'lab', 원장: 'owner' };

function LiveBridge({ onSession }: { onSession: () => void }) {
  useChatSocket({
    onEvent: (e) => {
      if (e.type === 'session.changed') onSession();
    },
    onSessionEnded: onSession,
    onReconnect: () => window.dispatchEvent(new Event('messenger:resync')),
  });
  return null;
}

export function Home({ me, onSessionChange }: { me: Me; onSessionChange: () => void }) {
  const isOwner = me.place.purpose === 'owner' || me.role === 'owner';
  const [leaveLine, setLeaveLine] = useState<string | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [covered, setCovered] = useState(false);
  const [locked, setLocked] = useState(false);
  const [alertSet, setAlertSet] = useState(false);
  // 서버가 알려주기 전에는 포털 용도로 먼저 그린다
  const [kind, setKind] = useState<PcKind>(me.role === 'owner' ? '원장' : defaultKind(me.place.purpose));
  const [navOn, setNavOn] = useState(false);
  useEffect(() => {
    const onNav = (e: Event) => setNavOn(!!(e as CustomEvent<{ ok?: boolean }>).detail?.ok);
    window.addEventListener('portal-nav', onNav);
    return () => window.removeEventListener('portal-nav', onNav);
  }, []);
  useEffect(() => {
    // 응답이 오기 전에 화면이 내려가면 setState 하지 않는다(CI 'window is not defined' 경합, 2026-11-06)
    let alive = true;
    todoApi.kind().then((k) => {
      if (!alive || !LAYOUTS[k]) return;
      setKind(k);
    }, () => {});
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (kind === '데스크') setCovered(readDeskCovered());
  }, [kind]);
  const clearCover = useCallback(() => {
    writeDeskCovered(false);
    setCovered(false);
  }, []);
  const coverDesk = useCallback(() => {
    writeDeskCovered(true);
    setCovered(true);
  }, []);
  useEffect(() => {
    let alive = true;
    const load = () =>
      todoApi.todayLeave().then(
        (r) => {
          if (alive) setLeaveLine(r.line);
        },
        () => {
          if (alive) setLeaveLine(null);
        },
      );
    void load();
    const onVis = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const onResync = () => void load();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('messenger:resync', onResync);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('messenger:resync', onResync);
    };
  }, []);
  const onExport = useCallback(() => {
    setExportMsg(null);
    void todoApi.downloadTodayExport().catch((e: unknown) => setExportMsg(e instanceof Error ? e.message : '파일을 받지 못했습니다.'));
  }, []);
  // 두 원장 동선이 두 칸이면 데스크는 동선 칸을 넓힌다(대화 .75fr · 동선 1.6fr)
  const [split, setSplit] = useState(false);
  const [tab, setTab] = useState<SubTab>('tasks');
  useEffect(() => {
    let alive = true;
    void loadPortalSubnav(() => alive);
    return () => {
      alive = false;
    };
  }, []);
  const panel: Record<string, ReactNode> = {
    tasks: <TaskPanel key="tasks" />,
    rounds: <Rounds key="rounds" isOwner={isOwner} onSplit={setSplit} kind={kind} />,
  };
  return (
    <AlertProvider kind={kind}>
    <LiveBridge onSession={onSessionChange} />
    <div className="home">
      <nav className={`shortcuts ${navOn ? 'shortcuts--tools' : ''}`} aria-label="바로가기">
        {isOwner && <button type="button" className="shortcut shortcut--export" onClick={onExport}>오늘 동선 엑셀 받기</button>}
        {kind === '데스크' && !covered && <button type="button" className="shortcut" onClick={coverDesk}>가리기</button>}
        {kind === '원장' && !locked && <button type="button" className="shortcut" onClick={() => setLocked(true)}>잠그기</button>}
        {kind === '체어' && <ChairHoldControl />}
        <button type="button" className="shortcut" onClick={() => setAlertSet(true)}>알림</button>
      </nav>
      {me.role === 'owner' && <DentwebInbox />}
      {leaveLine ? <div className="home__leave" role="status" aria-label="오늘 연차">{leaveLine}</div> : null}
      {exportMsg ? <p className="home__export-msg" role="alert">{exportMsg}</p> : null}
      <Subnav tab={tab} onTab={setTab} />
      {kind === '원장' && <OwnerSummary active />}
      <div className={`home__mid home__mid--${KIND_CLASS[kind]}${split ? ' home__mid--two' : ''}${tab !== 'tasks' || LAYOUTS[kind].filter((p) => p === 'rounds' || p === 'tasks').length < 2 ? ' home__mid--one' : ''}`} data-kind={kind}>
        {tab === 'tasks' && LAYOUTS[kind].filter((p) => p === 'rounds' || p === 'tasks').map((p) => panel[p])}
        {tab === 'chat' && (
          <div className="home__chat">
            <ChatScreen me={me} onSessionChange={onSessionChange} kind={kind} />
          </div>
        )}
        {tab === 'notices' && (
          <div className="home__side" data-panel="공지">
            <NoticeRail />
          </div>
        )}
      </div>
      <QuickCallBar kind={kind} />
      {kind === '데스크' && covered && <DeskCover onClear={clearCover} />}
      {kind === '원장' && locked && <OwnerLockCover onUnlockNav={() => { setLocked(false); goOwnerUnlock(); onSessionChange(); }} />}
      {alertSet && <AlertSettingsPanel onClose={() => setAlertSet(false)} />}
    </div>
    </AlertProvider>
  );
}
