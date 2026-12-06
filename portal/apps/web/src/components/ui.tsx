// 공통 부품 (Design.md v4 §4): 헤더, 경고 카드, 상태 점, 키패드, 모달, 스텝퍼, QR, 미리보기 표시줄.
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import QRCode from 'qrcode';
import { useLogout, useMe, usePreview, type Purpose } from '../lib/session';
import { post } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import { ALNUM_PIN_MAX, ALNUM_PIN_MIN, DEFAULT_PIN_KIND, PIN_DIGIT_LENGTHS, PIN_KIND_LABEL, type PinKind } from '@dental/security/pin-rules';

export const CLINIC = '닥터함치과';

export function Header({ title, back }: { title: string; back?: string | (() => void) | false }) {
  const nav = useNavigate();
  const me = useMe().data;
  const logout = useLogout();
  // 로그인한 포털 화면은 공통 메뉴줄이 상단이다. 옛 메뉴줄·뒤로·로그아웃은 그리지 않는다.
  if (me?.account?.setupComplete && !me.account.pinIsInitial) return null;
  // 주소로 바로 열었거나 새 탭이면 앱 안에 '이전 화면'이 없다 → 막히지 않게 역할별 홈으로(2026-10-24 UX 점검)
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) return nav(-1);
    const role = me?.account?.role;
    nav(role === 'owner' ? '/owner' : role === 'desk' ? '/desk' : role === 'staff' ? '/me' : '/', { replace: true });
  };
  return (
    <header className="header no-print">
      <div>
        {back !== false && (
          <button className="btn text back" onClick={() => (typeof back === 'function' ? back() : back ? nav(back) : goBack())}>
            ← 뒤로
          </button>
        )}
        {/* 홈(2026-11-04 원장님: 홈으로 돌아가기 버튼) — 원장·데스크 하위 화면 어디서나 */}
        {back !== false && (me?.account?.role === 'owner' || me?.account?.role === 'desk') && (
          <button className="btn text home" onClick={() => nav(me.account!.role === 'owner' ? '/owner' : '/desk')}>
            홈
          </button>
        )}
      </div>
      <div className="center">
        <div className="clinic">{CLINIC}</div>
        <div className="name">{title}</div>
      </div>
      <div className="right">
        {me?.account && (
          <>
            <span className="sub small">{me.account.name ?? (me.account.role === 'owner' ? '원장' : me.account.loginId)}</span>
            <button
              className="btn subtle"
              onClick={async () => {
                await logout();
                nav('/');
              }}
            >
              로그아웃
            </button>
          </>
        )}
      </div>
    </header>
  );
}

/** 체크 아이콘(글꼴의 ✓는 크게 키우면 깨져 보여 SVG로 그린다) */
export function CheckIcon({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

export function Dot({ tone }: { tone?: 'navy' | 'amber' | 'green' | 'red' | 'gray' }) {
  return <span className={`dot ${tone ?? ''}`} aria-hidden />;
}

export function Status({ tone, children }: { tone?: 'navy' | 'amber' | 'green' | 'red' | 'gray'; children: ReactNode }) {
  return (
    <span className="status">
      <Dot tone={tone} />
      {children}
    </span>
  );
}

export function Warn({ title, desc, action, red }: { title: string; desc?: ReactNode; action?: ReactNode; red?: boolean }) {
  return (
    <div className={`warn ${red ? 'red' : ''}`}>
      <span className="icon" aria-hidden>
        !
      </span>
      <div className="what">
        <b>{title}</b>
        {desc && <div className="small sub">{desc}</div>}
      </div>
      {action}
    </div>
  );
}

export function Modal({ children, onClose, wide }: { children: ReactNode; onClose?: () => void; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="dim" onClick={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        {children}
      </div>
    </div>
  );
}

/** 기본 PIN 자릿수(숫자 4자리). 규칙은 서버와 같은 @dental/security/pin-rules 한 곳 */
export const PIN_DIGITS = PIN_DIGIT_LENGTHS.digit4;

/** 이 PIN 종류를 고르는 안내 문구(로그인·키오스크 제목 아래) */
export function pinPrompt(kind: PinKind | undefined): string {
  const k = kind ?? DEFAULT_PIN_KIND;
  return k === 'alnum' ? `PIN(${PIN_KIND_LABEL.alnum})을 입력하고 확인을 누르세요` : `PIN ${PIN_DIGIT_LENGTHS[k]}자리를 입력하세요`;
}

/**
 * 직원 PIN 입력. 종류(kind)에 맞는 자판을 보여 준다(2026-11-26 원장 결정, PR-4).
 * - digit4·digit6: 점 4·6개 + 3×4 숫자 키패드. 다 누르면 200ms 뒤 자동 제출.
 * - alnum: 가린 입력줄 + 화면 영문 자판(숫자 줄·QWERTY·대문자 전환). 6~12자, 확인 버튼으로 제출. 실제 키보드도 받는다.
 */
export function PinPad({ onSubmit, busy, reset, kind = DEFAULT_PIN_KIND }: { onSubmit: (pin: string) => void; busy?: boolean; reset?: number; kind?: PinKind }) {
  if (kind === 'alnum') return <AlnumPad onSubmit={onSubmit} busy={busy} reset={reset} />;
  return <DigitPad onSubmit={onSubmit} busy={busy} reset={reset} digits={PIN_DIGIT_LENGTHS[kind]} />;
}

function DigitPad({ onSubmit, busy, reset, digits }: { onSubmit: (pin: string) => void; busy?: boolean; reset?: number; digits: number }) {
  const [pin, setPin] = useState('');
  useEffect(() => setPin(''), [reset, digits]);
  useEffect(() => {
    if (pin.length !== digits) return;
    const t = window.setTimeout(() => onSubmit(pin), 200);
    return () => window.clearTimeout(t);
  }, [pin, onSubmit, digits]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (busy) return;
      if (/^\d$/.test(e.key)) setPin((p) => (p.length < digits ? p + e.key : p));
      if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [busy, digits]);
  const press = (k: string) => {
    if (busy) return;
    if (k === 'clear') setPin('');
    else if (k === 'back') setPin((p) => p.slice(0, -1));
    else setPin((p) => (p.length < digits ? p + k : p));
  };
  return (
    <div className="stack lg" data-pin-kind={`digit${digits}`}>
      <div className="pin-dots" aria-label={`PIN ${pin.length}자리 입력됨`}>
        {Array.from({ length: digits }, (_, i) => (
          <span key={i} className={i < pin.length ? 'on' : ''} />
        ))}
      </div>
      <div className="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
          <button key={k} onClick={() => press(k)} aria-label={k}>
            {k}
          </button>
        ))}
        <button className="fn" onClick={() => press('clear')}>
          전체 지움
        </button>
        <button onClick={() => press('0')} aria-label="0">
          0
        </button>
        <button className="fn" onClick={() => press('back')}>
          ⌫ 지우기
        </button>
      </div>
    </div>
  );
}

const ALNUM_ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

function AlnumPad({ onSubmit, busy, reset }: { onSubmit: (pin: string) => void; busy?: boolean; reset?: number }) {
  const [pin, setPin] = useState('');
  const [upper, setUpper] = useState(false);
  useEffect(() => {
    setPin('');
    setUpper(false);
  }, [reset]);
  const ready = pin.length >= ALNUM_PIN_MIN && pin.length <= ALNUM_PIN_MAX;
  const submit = () => {
    if (!busy && ready) onSubmit(pin);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (busy) return;
      if (/^[A-Za-z0-9]$/.test(e.key)) setPin((p) => (p.length < ALNUM_PIN_MAX ? p + e.key : p));
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
      else if (e.key === 'Enter' && pin.length >= ALNUM_PIN_MIN) onSubmit(pin);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [busy, pin, onSubmit]);
  const add = (ch: string) => {
    if (busy) return;
    setPin((p) => (p.length < ALNUM_PIN_MAX ? p + (upper ? ch.toUpperCase() : ch) : p));
  };
  return (
    <div className="stack lg" data-pin-kind="alnum">
      <div className="alnum-line" aria-label={`PIN ${pin.length}자 입력됨`}>
        {pin.length === 0 ? <span className="sub">영문과 숫자 {ALNUM_PIN_MIN}~{ALNUM_PIN_MAX}자</span> : '●'.repeat(pin.length)}
      </div>
      <div className="alnum-keys" role="group" aria-label="영문 자판">
        {ALNUM_ROWS.map((row) => (
          <div className="alnum-row" key={row}>
            {[...row].map((ch) => {
              const shown = upper && /[a-z]/.test(ch) ? ch.toUpperCase() : ch;
              return (
                <button key={ch} type="button" onClick={() => add(ch)} aria-label={shown}>
                  {shown}
                </button>
              );
            })}
          </div>
        ))}
        <div className="alnum-row">
          <button type="button" className={`fn${upper ? ' on' : ''}`} aria-pressed={upper} onClick={() => setUpper((u) => !u)}>
            {upper ? '소문자' : '대문자'}
          </button>
          <button type="button" className="fn" onClick={() => !busy && setPin('')}>
            전체 지움
          </button>
          <button type="button" className="fn" onClick={() => !busy && setPin((p) => p.slice(0, -1))}>
            ⌫ 지우기
          </button>
          <button type="button" className="fn primary" disabled={!ready || busy} onClick={submit}>
            확인
          </button>
        </div>
      </div>
    </div>
  );
}

export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <div className="stepper">
      {steps.map((s, i) => (
        <div key={s} style={{ display: 'contents' }}>
          {i > 0 && <div className={`line ${i <= current ? 'done' : ''}`} />}
          <div className={`step ${i < current ? 'done' : i === current ? 'now' : ''}`}>
            <span className="num">{i < current ? <CheckIcon size={16} /> : i + 1}</span>
            {s}
          </div>
        </div>
      ))}
    </div>
  );
}

/** QR 그림(SVG). 네이비·흰색 */
export function QR({ text, size = 92 }: { text: string; size?: number }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    QRCode.toString(text, { type: 'svg', margin: 1, color: { dark: '#1E2A4A', light: '#FFFFFF' }, errorCorrectionLevel: 'M' }).then(setSvg);
  }, [text]);
  return <span style={{ width: size, height: size, display: 'inline-block' }} dangerouslySetInnerHTML={{ __html: svg.replace('<svg', `<svg width="${size}" height="${size}"`) }} />;
}

const PURPOSE_LABEL: Record<Purpose, string> = { owner: '원장 PC', desk: '데스크 PC', kiosk: '출퇴근 태블릿', station: '진료실·체어 PC', display: '대기실 TV' };

/** 미리보기 서버에서만: 가짜 데이터 안내 + 이 브라우저의 기기 종류 바꾸기 */
export function PreviewBar() {
  const preview = usePreview().data;
  const me = useMe().data;
  const qc = useQueryClient();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  if (!preview) return null;
  const switchTo = async (purpose: Purpose) => {
    try {
      await post('/api/auth/logout');
    } catch {
      /* 로그인 전이면 무시 */
    }
    await post('/api/preview/enroll', { purpose });
    qc.clear();
    setOpen(false);
    // 메뉴 스크립트는 첫 문서에서만 붙는다. 기기 쿠키가 바뀌면 다시 읽게 한다.
    window.dispatchEvent(new Event('clinic:nav'));
    nav(purpose === 'kiosk' ? '/kiosk' : purpose === 'display' ? '/display' : '/');
  };
  return (
    <div className="preview-bar no-print">
      <b>미리보기 · 가짜 데이터</b>
      <span>이 브라우저: {me?.device ? PURPOSE_LABEL[me.device.purpose] : '미등록'}</span>
      <button onClick={() => setOpen((o) => !o)}>기기 바꾸기</button>
      {open &&
        (['owner', 'desk', 'kiosk', 'station', 'display'] as Purpose[]).map((p) => (
          <button key={p} onClick={() => switchTo(p)}>
            {PURPOSE_LABEL[p]}
          </button>
        ))}
      <span className="spacer" />
      <span>
        원장 {preview.logins.owner.loginId}/{preview.logins.owner.password} · 데스크 {preview.logins.desk.loginId}/{preview.logins.desk.password} · 직원 PIN {preview.logins.staffPin}
      </span>
    </div>
  );
}

export function Loading() {
  return <div className="page caption">불러오는 중…</div>;
}

export function ErrorBox({ error }: { error: unknown }) {
  return <div className="memo white">{(error as Error)?.message ?? '문제가 생겼습니다.'}</div>;
}
