// 직원 휴대폰 등록. 동의가 있어야 등록된다. 개인 Wi-Fi 주소는 서버가 거절한다.
import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, post, put } from '../lib/api';
import { seoulToday } from '../lib/format';
import { useToast } from '../lib/session';

export function LanPhone({ staffId, retired = false, editable = true }: { staffId: string; retired?: boolean; editable?: boolean }) {
  const q = useQuery({
    queryKey: ['lan-phone', staffId],
    queryFn: () => get<{ consent: { consentedOn: string; active: boolean } | null; mac: string | null }>(`/api/staff/${staffId}/lan`),
  });
  const [date, setDate] = useState(seoulToday());
  const [mac, setMac] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => qc.invalidateQueries({ queryKey: ['lan-phone', staffId] });
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
      toast(done);
      setMac('');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const consent = q.data?.consent;
  return (
    <section className="card stack" aria-label="폰 MAC 주소">
      <div className="row between">
        <h2 className="card-title" style={{ margin: 0 }}>폰 MAC 주소</h2>
        <Link to={`/owner/staff/${staffId}/phone`}>휴대폰</Link>
      </div>
      {q.isLoading && <span className="small sub">불러오는 중</span>}
      {(retired || !editable) && <span className="num">{q.data?.mac ?? '없음'}</span>}
      {!retired && editable && <>
      {consent?.active ? (
        <div className="row between">
          <span>동의 {consent.consentedOn}</span>
          <button className="btn" disabled={busy} onClick={() => run(() => post(`/api/staff/${staffId}/lan-consent/withdraw`), '동의를 철회했습니다.')}>철회</button>
        </div>
      ) : (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input id="lan-consent-date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ maxWidth: 180 }} />
          <button className="btn primary" disabled={busy || !date} onClick={() => run(() => put(`/api/staff/${staffId}/lan-consent`, { consentedOn: date }), '동의했습니다.')}>동의</button>
        </div>
      )}
      {q.data?.mac ? (
        <div className="row between">
          <span className="num">{q.data.mac}</span>
          <button className="btn" disabled={busy} onClick={() => run(() => del(`/api/staff/${staffId}/lan-device`), '휴대폰을 지웠습니다.')}>삭제</button>
        </div>
      ) : (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input id="lan-mac" className="input" aria-label="MAC" value={mac} placeholder="00:1a:2b:3c:4d:5e" onChange={(e) => setMac(e.target.value)} style={{ maxWidth: 220 }} />
          <button className="btn primary" disabled={busy || !mac.trim()} onClick={() => run(() => put(`/api/staff/${staffId}/lan-device`, { mac }), '휴대폰을 등록했습니다.')}>휴대폰 등록</button>
        </div>
      )}
      {error && <div className="memo">{error}</div>}
      </>}
    </section>
  );
}
