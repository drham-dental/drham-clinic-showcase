// 비밀번호 변경(데스크 첫 로그인 강제, 원장 설정 화면 공용).
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { post } from '../lib/api';
import { useMe, useToast } from '../lib/session';
import { Header } from '../components/ui';
import { passwordRules, Rules } from './Setup';

export function AccountPassword() {
  const me = useMe().data;
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const rules = passwordRules(pw, again, current);
  const first = me?.account && !me.account.setupComplete;
  const submit = async () => {
    setError(null);
    try {
      await post('/api/account/password', { currentPassword: current, newPassword: pw });
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast('비밀번호를 바꿨습니다.');
      nav(me?.account?.role === 'owner' ? '/owner' : '/desk');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <Header title="비밀번호 변경" back={first ? false : undefined} />
      <main className="page" style={{ maxWidth: 560 }}>
        {first && <div className="card tint">처음 받은 비밀번호를 바꿔야 다른 기능을 쓸 수 있습니다.</div>}
        <div className="card stack lg">
          <div className="field">
            <label htmlFor="cur">지금 비밀번호</label>
            <input id="cur" className="input" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="new">새 비밀번호</label>
            <input id="new" className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="again">한 번 더 입력</label>
            <input id="again" className="input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} />
          </div>
          <Rules rules={rules} />
          {error && <div className="memo">{error}</div>}
          <button className="btn primary" disabled={!current || rules.some((r) => !r.ok)} onClick={submit}>
            비밀번호 바꾸기
          </button>
        </div>
      </main>
    </>
  );
}
