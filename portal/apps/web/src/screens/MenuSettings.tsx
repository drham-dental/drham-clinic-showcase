// 오른쪽 톱니. 목록은 서버의 정적 등록부(GET /api/nav/settings)만 그린다.
// 다른 앱 줄은 주소로 바로 이동한다. 이 포털 줄만 /settings/<key> 화면을 연다.
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { get } from '../lib/api';
import { ErrorBox, Loading } from '../components/ui';
import { LanSettings } from './LanSettings';
import { NavSettings } from './NavSettings';
import { CompensatoryTargets, IdleLogout, MessengerSettings, OwnerSessions, PinUnlock, readIdle, type SettingRow } from './Settings';

interface SettingsRow {
  key: string;
  title: string;
  href: string;
  external: boolean;
  group: string;
}

function useSettingsRows() {
  return useQuery({
    queryKey: ['nav-settings'],
    queryFn: () => get<{ rows: SettingsRow[] }>('/api/nav/settings'),
  });
}

export function SettingsHome() {
  const q = useSettingsRows();
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? new Error('설정을 읽지 못했습니다.')} />;
  const groups: string[] = [];
  for (const row of q.data.rows) if (!groups.includes(row.group)) groups.push(row.group);
  return (
    <main className="page" style={{ maxWidth: 640 }}>
      <h1 className="title-l" style={{ margin: 0 }}>설정</h1>
      {groups.map((group) => (
        <section key={group} className="settings-group" aria-label={group}>
          <h2>{group}</h2>
          <div className="settings-list">
            {q.data.rows.filter((row) => row.group === group).map((row) =>
              row.external ? (
                <a key={row.key} className="settings-row" href={row.href}>
                  <span>{row.title}</span>
                  <span className="settings-chevron" aria-hidden="true">›</span>
                </a>
              ) : (
                <Link key={row.key} className="settings-row" to={row.href}>
                  <span>{row.title}</span>
                  <span className="settings-chevron" aria-hidden="true">›</span>
                </Link>
              ),
            )}
          </div>
        </section>
      ))}
    </main>
  );
}

export function SettingsDetail() {
  const menu = useParams().menu ?? '';
  const nav = useNavigate();
  const rowsQ = useSettingsRows();
  const settingsQ = useQuery({
    queryKey: ['settings'],
    queryFn: () => get<{ settings: SettingRow[] }>('/api/settings'),
  });
  if (rowsQ.isLoading || settingsQ.isLoading) return <Loading />;
  if (rowsQ.error || !rowsQ.data) return <ErrorBox error={rowsQ.error ?? new Error('설정을 읽지 못했습니다.')} />;
  if (settingsQ.error || !settingsQ.data) return <ErrorBox error={settingsQ.error ?? new Error('설정을 읽지 못했습니다.')} />;
  const row = rowsQ.data.rows.find((item) => !item.external && (item.key === menu || item.href === `/settings/${menu}`));
  if (!row) return <Navigate to="/settings" replace />;
  const idle = readIdle(settingsQ.data.settings);
  return (
    <main className="page" style={{ maxWidth: 640 }}>
      <button type="button" className="btn text" onClick={() => nav('/settings')}>설정</button>
      <h1 className="title-l" style={{ margin: 0 }}>{row.title}</h1>
      {menu === 'portal' && (
        <>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn" type="button" onClick={() => nav('/owner/system')}>대시보드</button>
            <button className="btn" type="button" onClick={() => nav('/owner/devices')}>기기</button>
          </div>
          {idle && <IdleLogout saved={idle} />}
          <OwnerSessions />
          <NavSettings part="menu" />
          <NavSettings part="landing" />
        </>
      )}
      {menu === 'attendance' && (
        <>
          <CompensatoryTargets />
          <LanSettings settings={settingsQ.data.settings} />
          <PinUnlock />
        </>
      )}
      {menu === 'messenger' && <MessengerSettings settings={settingsQ.data.settings} />}
    </main>
  );
}
