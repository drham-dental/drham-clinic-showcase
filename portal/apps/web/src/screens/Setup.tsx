// ⑬b 첫 로그인 보안 설정 3단계(O3): 비밀번호 변경 → OTP 등록 → 복구 코드 인쇄. 모두 마쳐야 원장 홈이 열린다.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { useMe, usePreview, useToast } from '../lib/session';
import { CheckIcon, Header, QR, Stepper } from '../components/ui';

export function passwordRules(pw: string, again: string, previous = '12345') {
  return [
    { ok: pw.length >= 12, text: '12자 이상' },
    { ok: /[A-Za-z]/.test(pw) && /\d/.test(pw), text: '영문과 숫자를 함께' },
    { ok: pw.length > 0 && pw !== previous && !/12345|admin/i.test(pw), text: '초기 비밀번호·쉬운 말(12345, admin 등)과 다르게' },
    { ok: pw.length > 0 && pw === again, text: '두 번 똑같이 입력' },
  ];
}

export function Rules({ rules }: { rules: { ok: boolean; text: string }[] }) {
  return (
    <div className="rules">
      {rules.map((r) => (
        <span key={r.text} className="row" style={{ gap: 8 }}>
          <span className={`dot ${r.ok ? 'navy' : ''}`} />
          {r.text}
        </span>
      ))}
    </div>
  );
}

export function Setup() {
  const me = useMe().data;
  const setup = me?.account?.setup;
  const initial = !setup?.passwordChanged ? 0 : !setup.otpRegistered ? 1 : 2;
  const [step, setStep] = useState(initial);
  useEffect(() => setStep(initial), [initial]);
  const nav = useNavigate();
  useEffect(() => {
    if (me?.account?.setupComplete) nav('/');
  }, [me, nav]);
  return (
    <>
      <Header title="첫 로그인 보안 설정" back={false} />
      <main className="page narrow">
        <div>
          <h1 className="title-l">처음 오셨네요. 보안 설정 3단계를 마쳐 주세요</h1>
          <p className="sub" style={{ margin: '6px 0 0' }}>모두 마쳐야 원장 홈과 다른 기능이 열립니다.</p>
        </div>
        <Stepper steps={['비밀번호 변경', 'OTP 등록', '복구 코드 인쇄']} current={step} />
        {step === 0 && <StepPassword onDone={() => setStep(1)} />}
        {step === 1 && <StepOtp onDone={() => setStep(2)} />}
        {step === 2 && <StepCodes />}
      </main>
    </>
  );
}

function StepPassword({ onDone }: { onDone: () => void }) {
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const rules = passwordRules(pw, again, current);
  const submit = async () => {
    setError(null);
    try {
      await post('/api/setup/password', { currentPassword: current, newPassword: pw });
      await qc.invalidateQueries({ queryKey: ['me'] });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="card stack lg">
      <h2 className="title-m">1. 비밀번호 변경</h2>
      <div className="field">
        <label htmlFor="cur">지금 비밀번호(초기 12345)</label>
        <input id="cur" className="input" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
      </div>
      <div className="field">
        <label htmlFor="new">새 비밀번호</label>
        <input id="new" className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
      </div>
      <div className="field">
        <label htmlFor="again">한 번 더 입력</label>
        <input id="again" className="input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
      </div>
      <Rules rules={rules} />
      {error && <div className="memo">{error}</div>}
      <button className="btn primary" disabled={!current || rules.some((r) => !r.ok)} onClick={submit}>
        다음
      </button>
    </div>
  );
}

function StepOtp({ onDone }: { onDone: () => void }) {
  const start = useQuery<{ secret: string; uri: string }>({ queryKey: ['otp-start'], queryFn: () => post('/api/setup/otp/start'), staleTime: Infinity, gcTime: 0 });
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const preview = usePreview().data;
  const previewCode = useQuery<{ code: string }>({
    queryKey: ['preview-otp'],
    queryFn: () => get('/api/preview/otp'),
    enabled: !!preview && !!start.data,
    refetchInterval: 5000,
  });
  const confirm = async () => {
    setError(null);
    if (code.length !== 6) return setError('6자리 숫자를 모두 입력해 주세요.');
    try {
      await post('/api/setup/otp/confirm', { code });
      await qc.invalidateQueries({ queryKey: ['me'] });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="card stack lg">
      <h2 className="title-m">2. OTP 등록</h2>
      <div className="row" style={{ alignItems: 'flex-start', gap: 24 }}>
        {start.data ? <QR text={start.data.uri} size={184} /> : <div style={{ width: 184, height: 184 }} className="card tint" />}
        <ol className="stack" style={{ margin: 0, paddingLeft: 20, flex: 1, minWidth: 240 }}>
          <li>휴대폰에 인증 앱(Google Authenticator 등)을 설치합니다.</li>
          <li>앱에서 'QR 코드 스캔'으로 왼쪽 그림을 찍습니다.</li>
          <li>앱에 나온 6자리를 아래에 입력합니다.</li>
        </ol>
      </div>
      {start.data && (
        <div className="caption">
          QR을 찍을 수 없으면 설정 키를 직접 입력: <b className="num" style={{ letterSpacing: '.08em' }}>{start.data.secret.replace(/(.{4})/g, '$1 ').trim()}</b>
        </div>
      )}
      {start.error && <div className="memo">{(start.error as Error).message}</div>}
      <input className="input code" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} aria-label="OTP 6자리" />
      {preview && previewCode.data && <div className="memo white">미리보기 전용: 지금 OTP는 <b className="num">{previewCode.data.code}</b> 입니다(실제 서버에는 이 안내가 없습니다).</div>}
      {error && <div className="memo">{error}</div>}
      <button className="btn primary" onClick={confirm}>
        확인하고 다음
      </button>
    </div>
  );
}

function StepCodes() {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [printed, setPrinted] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const asked = useRef(false);
  useEffect(() => {
    // 코드를 새로 만들 때마다 이전 코드는 무효가 되므로 한 번만 요청한다
    if (asked.current) return;
    asked.current = true;
    post<{ codes: string[] }>('/api/setup/recovery-codes')
      .then((r) => setCodes(r.codes))
      .catch((e) => setError((e as Error).message));
  }, []);
  const finish = async () => {
    try {
      await post('/api/setup/complete', { printedConfirmed: true });
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast('보안 설정을 마쳤습니다 · 다음 로그인부터 OTP가 필요합니다');
      nav('/');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="card stack lg">
      <h2 className="title-m">3. 복구 코드 인쇄</h2>
      <p className="sub" style={{ margin: 0 }}>휴대폰을 잃어버렸을 때 OTP 대신 쓰는 코드 10개입니다. <b>지금 한 번만</b> 보입니다. 인쇄해서 오프라인 보관 장소에 보관하세요.</p>
      {codes && (
        <div className="codes">
          {codes.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
      )}
      {error && <div className="memo">{error}</div>}
      <div className="row no-print">
        <button
          className="btn secondary"
          onClick={() => {
            window.print();
            setPrinted(true);
          }}
        >
          복구 코드 인쇄
        </button>
        <span className="status">
          <span className={`dot ${printed ? 'navy' : ''}`} />
          {printed ? '인쇄했습니다' : '아직 인쇄하지 않았습니다'}
        </span>
      </div>
      <label className="check no-print">
        <span className={`box ${checked ? 'on' : ''}`} onClick={() => setChecked((c) => !c)} role="checkbox" aria-checked={checked}>
          {checked ? <CheckIcon size={16} /> : null}
        </span>
        <span onClick={() => setChecked((c) => !c)}>인쇄한 코드를 안전한 곳에 보관했습니다</span>
      </label>
      <button className="btn primary no-print" disabled={!printed || !checked || !codes} onClick={finish}>
        설정 완료하고 시작하기
      </button>
    </div>
  );
}
