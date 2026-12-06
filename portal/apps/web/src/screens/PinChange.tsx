// 직원 PIN 바꾸기 — 첫 PIN(원장님이 정해 주거나 초기화한 PIN)으로 로그인하면 이 화면부터(2026-10-28 원장님).
// 지금 PIN → 새 PIN(종류 고르기: 숫자 4자리 기본·숫자 6자리·영문+숫자 6~12자, 2026-11-26 원장 결정) → 한 번 더.
// 로그인 화면에서 바로 넘어오면 방금 누른 PIN을 지금 PIN으로 씀(메모리에만, 저장 안 함). 규칙은 서버와 같은 pin-rules.ts.
import { useCallback, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { post } from '../lib/api';
import { followSafePath, safeNext } from '../lib/next';
import { useMe, useToast } from '../lib/session';
import { DEFAULT_PIN_KIND, PIN_KIND_LABEL, PIN_KINDS, pinKindOf, pinProblem as rulesProblem, pinProblemMessage, type PinKind } from '@dental/security/pin-rules';
import { Header, PinPad } from '../components/ui';

type Step = 'current' | 'new' | 'again';

/** 화면에서도 먼저 걸러 줌(최종 판단은 서버, 같은 규칙 파일). 고른 종류와 다른 형식이면 형식 안내 */
export function pinProblem(pin: string, current: string | null, kind: PinKind = DEFAULT_PIN_KIND): string | null {
  const got = pinKindOf(pin);
  if (got !== kind) return pinProblemMessage('format', kind);
  const p = rulesProblem(pin, current);
  return p ? pinProblemMessage(p, kind) : null;
}

export function PinChange() {
  const me = useMe().data;
  const loc = useLocation();
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const fromLogin = (loc.state as { currentPin?: string } | null)?.currentPin ?? null;
  const [current, setCurrent] = useState<string | null>(fromLogin);
  const [first, setFirst] = useState<string | null>(null);
  const [step, setStep] = useState<Step>(fromLogin ? 'new' : 'current');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reset, setReset] = useState(0);
  /** 새 PIN 종류(기본 숫자 4자리) */
  const [kind, setKind] = useState<PinKind>(DEFAULT_PIN_KIND);
  const currentKind: PinKind = me?.account?.pinKind ?? DEFAULT_PIN_KIND;
  const forced = !!me?.account?.pinIsInitial;
  const next = safeNext(params.get('next'));

  const restart = useCallback((msg: string, toStep: Step) => {
    setError(msg);
    setFirst(null);
    setStep(toStep);
    setReset((r) => r + 1);
  }, []);

  const onSubmit = useCallback(
    async (pin: string) => {
      setError(null);
      if (step === 'current') {
        setCurrent(pin);
        setStep('new');
        setReset((r) => r + 1);
        return;
      }
      if (step === 'new') {
        const p = pinProblem(pin, current, kind);
        if (p) return restart(p, 'new');
        setFirst(pin);
        setStep('again');
        setReset((r) => r + 1);
        return;
      }
      if (pin !== first) return restart('두 번 입력한 새 PIN이 달라요. 새 PIN부터 다시 눌러 주세요.', 'new');
      setBusy(true);
      try {
        await post('/api/account/pin', { currentPin: current, newPin: first, newPinConfirm: pin });
        await qc.invalidateQueries({ queryKey: ['me'] });
        toast('PIN을 바꿨습니다. 다음부터 새 PIN으로 로그인하세요.');
        followSafePath(next);
      } catch (e) {
        const err = e as Error & { status?: number; details?: { problem?: string } };
        if (err.status === 401 || err.status === 423) {
          setCurrent(null);
          restart(err.message, 'current');
        } else restart(err.message, 'new');
      } finally {
        setBusy(false);
      }
    },
    [step, current, first, restart, qc, toast, next, kind],
  );

  const padKind: PinKind = step === 'current' ? currentKind : kind;
  const title = step === 'current' ? '지금 쓰는 PIN' : step === 'new' ? `새 PIN (${PIN_KIND_LABEL[kind]})` : '새 PIN을 한 번 더';
  return (
    <>
      <Header title="PIN 바꾸기" back={forced ? false : undefined} />
      <main className="page">
        <div className="card stack lg" style={{ maxWidth: 640, width: '100%', margin: '0 auto', textAlign: 'center' }}>
          {forced && (
            <div className="card tint" style={{ textAlign: 'left' }}>
              처음 받은 PIN이에요. 본인만 아는 PIN으로 바꿔야 다른 화면을 쓸 수 있어요.
            </div>
          )}
          <h1 className="title-l">{title}</h1>
          {step === 'new' && (
            <div className="row" role="radiogroup" aria-label="새 PIN 종류" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
              {PIN_KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  className={`btn${kind === k ? ' primary' : ''}`}
                  onClick={() => {
                    setKind(k);
                    setError(null);
                    setReset((r) => r + 1);
                  }}
                >
                  {PIN_KIND_LABEL[k]}
                  {k === DEFAULT_PIN_KIND ? ' (기본)' : ''}
                </button>
              ))}
            </div>
          )}
          <p className="sub" style={{ margin: 0 }}>
            {step === 'current'
              ? '지금 쓰는 PIN을 입력하세요.'
              : kind === 'alnum'
                ? '영문과 숫자를 함께 써야 해요. abc123·qwer1234·password1처럼 짐작하기 쉬운 PIN은 안 돼요.'
                : '같은 숫자 반복(0000·111111), 이어지는 숫자(1234·654321), 흔한 번호(1004·2580 등)는 안 돼요.'}
          </p>
          {error && (
            <div className="memo" role="alert" style={{ textAlign: 'left' }}>
              {error}
            </div>
          )}
          <PinPad onSubmit={onSubmit} busy={busy} reset={reset} kind={padKind} />
        </div>
      </main>
    </>
  );
}
