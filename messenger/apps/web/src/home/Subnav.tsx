// 2차 메뉴: 할 일 · 대화 · 공지. 숫자는 탭 뱃지로만. 0이면 뱃지를 그리지 않는다.
import { useEffect, useState } from 'react';
import { chatApi } from '../chat/api';
import { unreadSum } from '../chat/unread-badge';
import { noticeApi } from '../notice/api';
import { MESSAGE_EVENT, NOTICE_EVENT, RESYNC_EVENT, TODO_EVENT } from '../live';
import { todoApi } from '../todo/api';

export type SubTab = 'tasks' | 'chat' | 'notices';

function Badge({ n, mute }: { n: number; mute?: boolean }) {
  if (n <= 0) return null;
  return <span className={`tab-badge${mute ? ' is-mute' : ''}`}>{n > 99 ? '99+' : n}</span>;
}

export function Subnav({ tab, onTab }: { tab: SubTab; onTab: (tab: SubTab) => void }) {
  const [tasks, setTasks] = useState(0);
  const [chat, setChat] = useState(0);
  const [notices, setNotices] = useState(0);
  useEffect(() => {
    let alive = true;
    let opened = true;
    const load = () => {
      const interaction = opened;
      opened = false;
      todoApi.tasks().then(
        (r) => {
          if (alive) setTasks(Array.isArray(r?.received) ? r.received.filter((t) => !t.done).length : 0);
        },
        () => {
          if (alive) setTasks(0);
        },
      );
      chatApi.conversations(interaction).then(
        (list) => {
          if (alive) setChat(unreadSum(Array.isArray(list) ? list : []));
        },
        () => {
          if (alive) setChat(0);
        },
      );
      noticeApi.list().then(
        (r) => {
          if (alive) setNotices(typeof r?.unacked === 'number' && r.unacked > 0 ? r.unacked : 0);
        },
        () => {
          if (alive) setNotices(0);
        },
      );
    };
    load();
    const onUnread = (e: Event) => {
      const n = (e as CustomEvent<{ count?: number }>).detail?.count;
      if (alive && typeof n === 'number' && n >= 0) setChat(n);
    };
    const again = () => {
      if (alive) load();
    };
    window.addEventListener('clinic:unread', onUnread);
    window.addEventListener(TODO_EVENT, again);
    window.addEventListener(NOTICE_EVENT, again);
    window.addEventListener(MESSAGE_EVENT, again);
    window.addEventListener(RESYNC_EVENT, again);
    return () => {
      alive = false;
      window.removeEventListener('clinic:unread', onUnread);
      window.removeEventListener(TODO_EVENT, again);
      window.removeEventListener(NOTICE_EVENT, again);
      window.removeEventListener(MESSAGE_EVENT, again);
      window.removeEventListener(RESYNC_EVENT, again);
    };
  }, []);
  const item = (id: SubTab, label: string, n: number, mute?: boolean) => (
    <button type="button" className={`subnav-item${tab === id ? ' is-on' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={() => onTab(id)}>
      {label}
      <Badge n={n} {...(mute ? { mute: true } : {})} />
    </button>
  );
  return (
    <nav className="subnav-l2" aria-label="2차 메뉴">
      {item('tasks', '할 일', tasks, true)}
      {item('chat', '대화', chat)}
      {item('notices', '공지', notices)}
    </nav>
  );
}
