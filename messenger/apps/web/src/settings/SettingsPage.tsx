// 원장 전용 메신저 설정. 포털 톱니의 '메신저'가 /messenger/settings 로 연다.
import { useEffect, useState } from 'react';
import { ApiError } from '../chat/api';
import { doctorLabel, fetchKioskBoard, type BoardStaff } from '../todo/twoDoc';
import { PC_KINDS, todoApi, type AssistantExclude, type DeviceOption, type PcKind, type TodoSettings, type WorkflowItem } from '../todo/api';

const defaultKind = (purpose: string): PcKind => (purpose === 'owner' ? '원장' : purpose === 'desk' ? '데스크' : '진료실');

const errText = (e: unknown) => (e instanceof ApiError ? e.message : '잠시 후 다시 시도해 주세요.');

export function SettingsPage({ owner }: { owner: boolean }) {
  if (!owner) {
    return (
      <section className="set-403" role="alert" aria-label="403">
        <p className="set-403__code">403</p>
        <h1>원장님만 볼 수 있습니다.</h1>
      </section>
    );
  }
  return <OwnerSettings />;
}

function OwnerSettings() {
  const [s, setS] = useState<TodoSettings | null>(null);
  const [chairs, setChairs] = useState('');
  const [devices, setDevices] = useState<DeviceOption[]>([]);
  const [staff, setStaff] = useState<BoardStaff[]>([]);
  const [ex, setEx] = useState<AssistantExclude | null>(null);
  const [exChanged, setExChanged] = useState(false);
  const [reasons, setReasons] = useState<{ list: string[]; defaults: string[] } | null>(null);
  const [flows, setFlows] = useState<WorkflowItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    todoApi.settings().then((r) => {
      if (!alive) return;
      setS(r.settings);
      setChairs(r.settings.chairs.join(', '));
    }, (e) => { if (alive) setError(errText(e)); });
    todoApi.devices().then((d) => { if (alive) setDevices(d); }, () => {});
    fetchKioskBoard().then((b) => { if (alive) setStaff(b); }, () => {});
    todoApi.assistants().then((a) => { if (alive) setEx(a); }, () => {});
    todoApi.waitReasons().then((r) => { if (alive) setReasons({ list: r.reasons, defaults: r.defaults }); }, () => {});
    todoApi.workflows().then((r) => { if (alive) setFlows(r.available ? r.items : []); }, () => { if (alive) setFlows([]); });
    return () => { alive = false; };
  }, []);

  const save = async () => {
    if (!s) return;
    setError(null);
    setSaved(false);
    try {
      const known = new Set(staff.map((x) => x.id));
      const second = s.secondDoctorStaffId && (staff.length === 0 || known.has(s.secondDoctorStaffId)) ? s.secondDoctorStaffId : null;
      const chairDefaultDoctor = Object.fromEntries(Object.entries(s.chairDefaultDoctor).filter(([, d]) => d === 'owner' || d === second));
      const next = await todoApi.saveSettings({ chairs: chairs.split(',').map((x) => x.trim()).filter(Boolean), deviceKinds: s.deviceKinds, secondDoctorStaffId: second, chairDefaultDoctor });
      setS(next);
      setChairs(next.chairs.join(', '));
      if (ex && exChanged) setEx(await todoApi.saveAssistantExclude(ex.chosen));
      setExChanged(false);
      setSaved(true);
    } catch (e) {
      setError(errText(e));
    }
  };

  const setKind = (id: string, k: PcKind) => setS((p) => (p ? { ...p, deviceKinds: { ...p.deviceKinds, [id]: k } } : p));
  const learned = reasons ? reasons.list.filter((r) => !reasons.defaults.includes(r)) : [];

  return (
    <div className="setpage">
      <a className="set-back" href="/messenger/">메신저</a>
      <h1>메신저 설정</h1>

      <section className="set-sec" aria-label="동선">
        <h2>동선</h2>
        <label className="dlg__f">
          체어
          <input aria-label="체어 이름" value={chairs} onChange={(e) => setChairs(e.target.value)} />
        </label>
        <label className="dlg__f">
          두 번째 원장
          <select aria-label="두 번째 원장" value={s?.secondDoctorStaffId ?? ''} onChange={(e) => setS((p) => (p ? { ...p, secondDoctorStaffId: e.target.value || null } : p))}>
            <option value="">없음</option>
            {s?.secondDoctorStaffId && !staff.some((x) => x.id === s.secondDoctorStaffId) && <option value={s.secondDoctorStaffId}>목록에 없음</option>}
            {staff.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
        {s?.secondDoctorStaffId && (s.chairs ?? []).map((c) => (
          <label key={c} className="dlg__dev">
            <span>{c}</span>
            <select aria-label={`${c} 기본 원장`} value={s.chairDefaultDoctor[c] === s.secondDoctorStaffId ? 'second' : 'owner'} onChange={(e) => setS((p) => (p ? { ...p, chairDefaultDoctor: { ...p.chairDefaultDoctor, [c]: e.target.value === 'second' && p.secondDoctorStaffId ? p.secondDoctorStaffId : 'owner' } } : p))}>
              <option value="owner">대표원장</option>
              <option value="second">{doctorLabel(staff.find((x) => x.id === s.secondDoctorStaffId)?.name, '두 번째 원장')}</option>
            </select>
          </label>
        ))}
        <div className="dlg__f">
          <span className="set-label">담당 어시에서 빼기</span>
          {ex && !ex.editable && <p className="muted">여기서는 저장할 수 없습니다.</p>}
          {staff.filter((x) => x.id !== s?.secondDoctorStaffId).map((x) => {
            const fixed = ex?.fixed.includes(x.id) ?? false;
            return (
              <label key={x.id} className="dlg__dev">
                <input
                  type="checkbox"
                  aria-label={`${x.name} 빼기`}
                  checked={fixed || (ex?.chosen.includes(x.id) ?? false)}
                  disabled={!ex || fixed || !ex.editable}
                  onChange={(e) => {
                    setExChanged(true);
                    setEx((p) => (p ? { ...p, chosen: e.target.checked ? [...p.chosen, x.id] : p.chosen.filter((y) => y !== x.id) } : p));
                  }}
                />
                <span>{x.name}{fixed ? ' (서버)' : ''}</span>
              </label>
            );
          })}
        </div>
        <div className="dlg__f">
          <span className="set-label">대기 사유</span>
          <ul className="set-reasons">
            {reasons?.defaults.map((r) => <li key={r}>{r}</li>)}
            {learned.map((r) => (
              <li key={r}>
                {r}
                <button type="button" className="link" aria-label={`'${r}' 사유 지우기`} onClick={() => void todoApi.removeWaitReason(r).then((x) => setReasons({ list: x.reasons, defaults: x.defaults })).catch((e) => setError(errText(e)))}>지우기</button>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="set-sec" aria-label="PC">
        <h2>PC</h2>
        {devices.map((d) => (
          <label key={d.deviceId} className="dlg__dev">
            <span>{d.location}</span>
            <select aria-label={`${d.location} PC 종류`} value={s?.deviceKinds[d.deviceId] ?? defaultKind(d.purpose)} onChange={(e) => setKind(d.deviceId, e.target.value as PcKind)}>
              {PC_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
          </label>
        ))}
        {devices.length === 0 && <p className="empty">기기 없음</p>}
      </section>

      {flows && flows.length > 0 && (
        <section className="set-sec" aria-label="할 일">
          <h2>할 일</h2>
          <ul className="set-flows">
            {flows.map((w) => (
              <li key={w.key}>
                <b>{w.name}</b>
                <span>{w.steps.map((st) => st.title).join(' › ')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {error && <p className="err" role="alert">{error}</p>}
      <div className="set-save">
        <button type="button" className="set-save__btn" onClick={() => void save()}>저장</button>
        {saved && <span role="status">저장됨</span>}
      </div>
    </div>
  );
}
