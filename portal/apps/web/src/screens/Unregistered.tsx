// 등록되지 않은 기기(P1): 이 화면만 보인다. 등록 코드(설치 코드)를 넣으면 이 브라우저가 등록된다.
// 미리보기 서버에서는 코드 없이 바로 기기 종류를 골라 둘러볼 수 있다(가짜 데이터 전용).
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { post } from '../lib/api';
import { usePreview, type Purpose } from '../lib/session';
import { CLINIC } from '../components/ui';

export function Unregistered() {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const preview = usePreview().data;
  const qc = useQueryClient();
  const nav = useNavigate();

  const enroll = async () => {
    setBusy(true);
    setError(null);
    try {
      await post('/api/device/enroll', { code, name: name || '새 기기' });
      await qc.invalidateQueries();
      window.dispatchEvent(new Event('clinic:nav'));
      nav('/');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const previewEnroll = async (purpose: Purpose) => {
    await post('/api/preview/enroll', { purpose });
    qc.clear();
    window.dispatchEvent(new Event('clinic:nav'));
    nav(purpose === 'kiosk' ? '/kiosk' : purpose === 'display' ? '/display' : '/');
  };

  return (
    <main className="page narrow center">
      <div className="card stack lg">
        <span className="badge gray">{CLINIC}</span>
        <h1 className="title-l">등록되지 않은 기기입니다</h1>
        <p className="sub" style={{ margin: 0 }}>
          병원에 등록된 기기에서만 쓸 수 있습니다. 원장님께 받은 <b>일회용 등록 코드</b>(설치 직후에는 설치 코드)를 입력하면 이 기기가 등록됩니다.
        </p>
        <div className="field">
          <label htmlFor="code">등록 코드</label>
          <input id="code" className="input code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="K7QM-2XRP" autoComplete="off" maxLength={12} />
        </div>
        <div className="field">
          <label htmlFor="dname">이 기기 이름</label>
          <input id="dname" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 원장실 PC" maxLength={40} />
        </div>
        {error && <div className="memo white">{error}</div>}
        <button className="btn primary" disabled={code.replace(/[^A-Z0-9]/g, '').length < 8 || busy} onClick={enroll}>
          {code.replace(/[^A-Z0-9]/g, '').length < 8 ? '등록 코드 8글자를 입력하세요' : '이 기기 등록하기'}
        </button>
      </div>
      {preview && (
        <div className="card tint stack">
          <b>미리보기에서는 코드 없이 바로 둘러볼 수 있습니다</b>
          <span className="small sub">가짜 데이터 전용 서버입니다. 이 브라우저를 어떤 기기로 쓸지 고르세요(위쪽 '기기 바꾸기'로 언제든 바꿀 수 있음).</span>
          <div className="row">
            <button className="btn primary" onClick={() => previewEnroll('owner')}>원장 PC로 보기</button>
            <button className="btn" onClick={() => previewEnroll('kiosk')}>출퇴근 태블릿으로 보기</button>
            <button className="btn" onClick={() => previewEnroll('desk')}>데스크 PC로 보기</button>
            <button className="btn" onClick={() => previewEnroll('display')}>대기실 TV로 보기</button>
          </div>
        </div>
      )}
    </main>
  );
}
