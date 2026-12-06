// 기기 자리 이름 바꾸기(원장 전용, 2026-11-02 원장님 승인). 등록된 기기의 이름·자리(위치)를 바꾼다.
// 체어 PC는 자리 이름이 메신저 체어 이름(todo_setting chairs)과 똑같아야 메신저가 알아보므로 목록에서 고르게 한다.
// 저장은 PATCH /api/devices/:id(원장만, 접속 기록 남음). 겹치는 자리는 서버가 409 location_taken으로 막는다.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch } from '../lib/api';
import { useToast } from '../lib/session';
import { ErrorBox, Header, Loading } from '../components/ui';

type Device = {
  id: string;
  name: string;
  purpose: string;
  location: string | null;
  reports_role: 'lab' | 'desk' | 'staff' | null;
  registered_at: string;
  revoked_at: string | null;
};

const SURGERY_OPTIONS: { value: '' | 'lab' | 'desk' | 'staff'; label: string }[] = [
  { value: '', label: '없음' },
  { value: 'lab', label: '기공실' },
  { value: 'desk', label: '데스크' },
  { value: 'staff', label: '진료실' },
];
type Data = { current: string; devices: Device[]; chairs: string[] };

export const PURPOSE_LABEL: Record<string, string> = {
  station: '진료실·체어 PC',
  desk: '데스크 PC',
  owner: '원장실 PC',
  kiosk: '출퇴근 태블릿',
  display: '대기실 TV',
};
const OTHER = '__other__';

export function Devices() {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['devices'], queryFn: () => get<Data>('/api/devices') });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? new Error('기기 목록을 읽지 못했습니다.')} />;
  const active = q.data.devices.filter((d) => !d.revoked_at);
  return (
    <>
      <Header title="기기 자리 이름 바꾸기" back={() => nav('/owner')} />
      <main className="page stack lg" style={{ maxWidth: 640 }}>
        {active.length === 0 && <span className="sub">등록된 기기가 없습니다.</span>}
        {active.map((d) => (
          <DeviceRow key={d.id} d={d} chairs={q.data.chairs} current={d.id === q.data.current} />
        ))}
      </main>
    </>
  );
}

function DeviceRow({ d, chairs, current }: { d: Device; chairs: string[]; current: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(d.name);
  const isChairList = d.purpose === 'station';
  const startOther = !!d.location && !chairs.includes(d.location);
  const [pick, setPick] = useState(isChairList ? (d.location && !startOther ? d.location : d.location ? OTHER : '') : OTHER);
  const [free, setFree] = useState(startOther || !isChairList ? (d.location ?? '') : '');
  const [reportsRole, setReportsRole] = useState<'' | 'lab' | 'desk' | 'staff'>(d.reports_role ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const location = (pick === OTHER ? free : pick).trim();
  const changed = name.trim() !== d.name || location !== (d.location ?? '') || reportsRole !== (d.reports_role ?? '');
  const needsLocation = d.purpose === 'station' || d.purpose === 'desk';
  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await patch(`/api/devices/${d.id}`, { name: name.trim(), location: location || null, reportsRole: reportsRole || null });
      await qc.invalidateQueries({ queryKey: ['devices'] });
      toast('저장했습니다.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack" aria-label={`기기 ${d.name}`}>
      <div className="row between">
        <b>{PURPOSE_LABEL[d.purpose] ?? d.purpose}{current ? ' · 지금 이 기기' : ''}</b>
        <span className="small sub">등록 {new Date(d.registered_at).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })}</span>
      </div>
      <div className="field">
        <label htmlFor={`name-${d.id}`}>기기 이름</label>
        <input id={`name-${d.id}`} className="input" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`loc-${d.id}`}>자리 이름</label>
        {isChairList && (
          <select id={`loc-${d.id}`} className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">고르세요</option>
            {chairs.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
            <option value={OTHER}>직접 입력(기공실 등)</option>
          </select>
        )}
        {pick === OTHER && (
          <input
            id={isChairList ? `loc-free-${d.id}` : `loc-${d.id}`}
            aria-label={isChairList ? '자리 이름 직접 입력' : undefined}
            className="input"
            maxLength={40}
            value={free}
            placeholder="예: 데스크, 기공실"
            onChange={(e) => setFree(e.target.value)}
          />
        )}
        {isChairList && <span className="small sub">체어는 목록에서 고르세요(메신저 체어 이름과 같아야 함).</span>}
      </div>
      <div className="field">
        <label htmlFor={`surgery-${d.id}`}>수술일정 보기</label>
        <select id={`surgery-${d.id}`} className="input" value={reportsRole} onChange={(e) => setReportsRole(e.target.value as '' | 'lab' | 'desk' | 'staff')}>
          {SURGERY_OPTIONS.map((o) => (
            <option key={o.value || 'none'} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>
      {error && <div className="memo">{error}</div>}
      <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={!changed || !name.trim() || (needsLocation && !location) || busy} onClick={save}>
        저장
      </button>
    </section>
  );
}
