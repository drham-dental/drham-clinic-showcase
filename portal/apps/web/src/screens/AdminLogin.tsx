// ⑬ 관리자 로그인 — 원장: 아이디·비밀번호·OTP(첫 로그인은 OTP 비움), 데스크: 아이디·비밀번호.
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiError} from '../lib/api';
import { post } from '../lib/api';
import { followSafePath, leaveReturnHref, rememberLeaveNext, safeNext } from '../lib/next';
import { Header } from '../components/ui';

export function AdminLogin() {
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [recovery, setRecovery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [needOtp, setNeedOtp] = useState(false);
  const [lockedMsg, setLockedMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'), '') || null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ role: string; setupComplete: boolean }>('/api/auth/login', {
        loginId,
        password,
        ...(otp ? { otp } : {}),
        ...(useRecovery && recovery ? { recoveryCode: recovery } : {}),
      });
      await qc.invalidateQueries({ queryKey: ['me'] });
      if (!r.setupComplete) {
        nav(r.role === 'owner' ? '/admin/setup' : '/account/password');
        return;
      }
      rememberLeaveNext(leaveReturnHref(next));
      followSafePath(next);
    } catch (err) {
      const x = err as ApiError;
      if (x.code === 'otp_required') setNeedOtp(true);
      if (x.status === 423) setLockedMsg(x.message);
      setError(x.message);
      setPassword('');
      setOtp('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Header title="관리자 로그인" back="/" />
      <main className="page" style={{ maxWidth: 528 }}>
        <form className="card stack lg" onSubmit={submit}>
          <div>
            <h1 className="title-l">관리자 로그인</h1>
            <p className="sub" style={{ margin: '4px 0 0' }}>원장 · 아이디, 비밀번호, OTP 6자리 / 데스크 · 아이디, 비밀번호</p>
          </div>
          <div className="field">
            <label htmlFor="id">아이디</label>
            <input id="id" className="input" value={loginId} onChange={(e) => setLoginId(e.target.value)} autoComplete="username" autoCapitalize="none" />
          </div>
          <div className="field">
            <label htmlFor="pw">비밀번호</label>
            <input id="pw" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </div>
          {!useRecovery ? (
            <div className="field">
              <label htmlFor="otp">OTP 6자리 (원장)</label>
              <input id="otp" className="input code" inputMode="numeric" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} autoComplete="one-time-code" />
              <span className="hint">{needOtp ? '휴대폰 인증 앱의 6자리를 입력하세요.' : '첫 로그인은 비워 두세요 · 다음 단계에서 OTP를 등록합니다. 데스크는 비워 둡니다.'}</span>
            </div>
          ) : (
            <div className="field">
              <label htmlFor="rc">비상 복구 코드</label>
              <input id="rc" className="input" value={recovery} onChange={(e) => setRecovery(e.target.value.toUpperCase())} placeholder="ABCD-EFGH-JKLM" />
              <span className="hint">한 번 쓴 복구 코드는 다시 쓸 수 없습니다.</span>
            </div>
          )}
          {error && <div className="memo">{error}</div>}
          <button className="btn primary" disabled={!loginId || !password || busy || !!lockedMsg}>
            {busy ? '확인 중…' : '로그인'}
          </button>
          <div className="row between">
            <span className="caption">5번 틀리면 원장은 15분, 데스크는 원장님이 풀 때까지 잠깁니다.</span>
            <button type="button" className="btn link" onClick={() => setUseRecovery((v) => !v)}>
              {useRecovery ? 'OTP로 로그인' : '휴대폰을 잃어버렸어요(복구 코드)'}
            </button>
          </div>
        </form>
      </main>
    </>
  );
}
