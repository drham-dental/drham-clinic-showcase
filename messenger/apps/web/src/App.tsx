import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchHealth, fetchMe, type Health, type Me, type MeResult } from './api';
import { Home } from './home/Home';
import { isMessengerSettingsPath } from './settings/path';
import { SettingsPage } from './settings/SettingsPage';
import { goPinChange } from './home/portal';
import { loadPortalNav } from './home/portal-nav';
import { installPortalNavGuard, PortalOpenButton } from './home/portal-open';

/** 포털 메뉴의 메신저 링크(target=clinic-messenger)가 이 창을 다시 쓴다. */
if (typeof window !== 'undefined') window.name = 'clinic-messenger';

/** 대기실 TV·키오스크·iframe 에는 공통 메뉴를 넣지 않는다. */
export function portalNavAllowed(me: { mode: string; place: { purpose: string } } | null, serverOk: boolean): boolean {
  if (!me || !serverOk) return false;
  if (me.mode === 'display' || me.place.purpose === 'display' || me.place.purpose === 'kiosk') return false;
  try {
    if (window.top !== window.self) return false;
  } catch {
    return false;
  }
  return true;
}

type State =
  | { kind: 'loading' }
  | { kind: 'unreachable' }
  | { kind: 'ready'; health: Health; me: MeResult | null };

/** 포털 세션 만료 시각 바로 뒤에 다시 확인할 때 두는 여유 */
const EXPIRY_MARGIN_MS = 1_000;

const timeFormat = new Intl.DateTimeFormat('ko-KR', { timeStyle: 'medium', timeZone: 'Asia/Seoul' });

const MODE_LABEL: Record<Me['mode'], string> = {
  place: '공용 상태(장소 모드)',
  person: '근무자',
  display: '표시 전용(대기실 TV)',
};

/**
 * M1 첫 화면: 서버·DB 상태 + 포털 로그인 상태(공용 상태=장소 모드 / 근무자=개인 로그인 / 대기실 TV).
 * 로그인·PIN 화면은 포털 것을 쓴다 — 메신저는 만들지 않고 포털로 안내만 한다.
 * 실제 메인(S1 채널)은 M2부터.
 */
export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [path, setPath] = useState(() => (typeof window === 'undefined' ? '/' : window.location.pathname));
  /** 지금 진행 중인 확인의 번호(0 = 없음). 겹쳐 묻지 않게 하되, 취소된 확인이 다음 확인을 막지 않게 번호로 가린다 */
  const inflight = useRef(0);
  const seq = useRef(0);
  /** 포털이 429 로 기다리라고 한 때까지는 백그라운드 확인을 쉰다 */
  const quietUntil = useRef(0);

  /** interaction: 사람이 직접 한 조작인가(세션 연장). 백그라운드 확인은 반드시 false */
  const check = useCallback(async (opts: { interaction: boolean; signal?: AbortSignal; quiet?: boolean }) => {
    if (inflight.current) return;
    if (!opts.interaction && Date.now() < quietUntil.current) return;
    const id = ++seq.current;
    inflight.current = id;
    if (!opts.quiet) setState({ kind: 'loading' });
    try {
      const health = await fetchHealth(opts.signal);
      let me: MeResult | null = null;
      if (health.status === 'ok') me = await fetchMe({ interaction: opts.interaction }, opts.signal);
      if (me?.kind === 'portal_unavailable' && me.retryAfterSeconds) quietUntil.current = Date.now() + me.retryAfterSeconds * 1000;
      setState({ kind: 'ready', health, me });
    } catch {
      if (!opts.signal?.aborted) setState({ kind: 'unreachable' });
    } finally {
      if (inflight.current === id) inflight.current = 0;
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    void check({ interaction: true, signal: ctrl.signal }); // 화면을 연 것 = 사람의 조작
    const onVisible = () => document.visibilityState === 'visible' && void check({ interaction: false, quiet: true });
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      ctrl.abort();
      inflight.current = 0; // 취소한 확인은 끝난 것으로(개발 모드 StrictMode 의 두 번 실행에서도 다음 확인이 막히지 않게)
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [check]);

  // 포털이 알려 준 만료 시각에 한 번 확인(백그라운드). 주기 확인은 하지 않는다.
  const recheckAt = state.kind === 'ready' && state.me?.kind === 'ok' ? state.me.me.recheckAt : null;
  useEffect(() => {
    if (!recheckAt) return;
    const wait = Date.parse(recheckAt) - Date.now() + EXPIRY_MARGIN_MS;
    if (!Number.isFinite(wait)) return;
    const t = setTimeout(() => void check({ interaction: false, quiet: true }), Math.max(0, wait));
    return () => clearTimeout(t);
  }, [recheckAt, check]);

  const me = state.kind === 'ready' && state.me?.kind === 'ok' ? state.me.me : null;
  // 첫 PIN 그대로(pinIsInitial) 또는 409 pin_change_required → 포털 PIN 바꾸기 화면으로(돌아올 주소 next)
  const mustChangePin = state.kind === 'ready' && (state.me?.kind === 'pin_change' || (state.me?.kind === 'ok' && state.me.me.pinChangeRequired === true));
  useEffect(() => {
    if (mustChangePin) goPinChange();
  }, [mustChangePin]);
  useEffect(() => installPortalNavGuard(), []);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const onSettings = isMessengerSettingsPath(path);
  const serverOk = state.kind === 'ready' && state.health.status === 'ok';
  const navOn = portalNavAllowed(me, serverOk);
  useEffect(() => {
    if (!navOn) return;
    const slot = document.getElementById('dental-nav');
    if (!slot) return;
    let alive = true;
    void loadPortalNav(slot, () => alive);
    return () => {
      alive = false;
    };
  }, [navOn]);

  return (
    <>
      {navOn ? <div id="dental-nav" /> : null}
      <header className="topbar">
        <span className="topbar__title">{me ? me.place.label : '원내 메신저'}</span>
        <span className="status" role="status">
          <span className={`dot ${state.kind === 'loading' ? '' : serverOk ? 'dot--ok' : 'dot--warn'}`} aria-hidden />
          {state.kind === 'loading' ? '연결 확인 중' : serverOk ? '원내 연결 정상' : '연결 확인 필요'}
        </span>
        {me && (
          <span className="topbar__right">
            {me.mode === 'person' && me.person && <span className="chip">근무자: {me.person.name}</span>}
            {me.mode === 'place' && <span className="chip chip--quiet">공용 상태</span>}
            {me.isAdmin && <span className="chip chip--quiet">관리자</span>}
          </span>
        )}
      </header>
      {me && me.mode !== 'display' && serverOk ? (
        <main className={onSettings ? 'page page--set' : 'page page--chat'}>
          {onSettings ? (
            <SettingsPage owner={me.role === 'owner' || me.place.purpose === 'owner'} />
          ) : (
            <Home key={`${me.mode}:${me.place.label}:${me.person?.name ?? ''}`} me={me} onSessionChange={() => void check({ interaction: false, quiet: true })} />
          )}
        </main>
      ) : (
        <main className="page">
          <Card state={state} onRetry={() => void check({ interaction: true })} />
        </main>
      )}
    </>
  );
}

function Card({ state, onRetry }: { state: State; onRetry: () => void }) {
  const retry = (
    <div className="actions">
      <button type="button" className="button button--neutral" onClick={onRetry} disabled={state.kind === 'loading'}>
        다시 확인
      </button>
    </div>
  );

  if (state.kind === 'loading') {
    return (
      <section className="card" aria-live="polite">
        <p className="card__eyebrow">시스템 상태</p>
        <h1 className="card__title">확인 중…</h1>
        {retry}
      </section>
    );
  }

  if (state.kind === 'unreachable') {
    return (
      <section className="card card__warn" aria-live="polite">
        <p className="card__eyebrow">시스템 상태</p>
        <h1 className="card__title">서버에 연결할 수 없습니다</h1>
        <p className="card__lead">메신저 서버가 꺼져 있거나 원내망 연결이 끊겼습니다. 잠시 후 다시 확인해 주세요.</p>
        {retry}
      </section>
    );
  }

  const { health, me } = state;
  if (health.status !== 'ok') {
    return (
      <section className="card card__warn" aria-live="polite">
        <p className="card__eyebrow">시스템 상태</p>
        <h1 className="card__title">데이터베이스 연결 확인 필요</h1>
        <p className="card__lead">서버는 동작하지만 데이터베이스가 응답하지 않습니다. 관리자에게 알려 주세요.</p>
        <ul className="checks">
          <Row label="서버" ok value="정상" />
          <Row label="데이터베이스" ok={false} value="응답 없음" />
        </ul>
        {retry}
      </section>
    );
  }

  if (me?.kind === 'login') {
    return (
      <section className="card" aria-live="polite">
        <p className="card__eyebrow">로그인</p>
        <h1 className="card__title">{me.reason === 'session_ended' ? '로그인이 끝났습니다' : '포털에서 로그인해 주세요'}</h1>
        <p className="card__lead">
          {me.reason === 'session_ended'
            ? '오래 사용하지 않았거나 잠금·기기 해제 등으로 로그인이 끝났습니다. 통합 전산(포털)에서 다시 로그인한 뒤 돌아와 주세요.'
            : '메신저는 통합 전산(포털)과 같은 로그인을 씁니다. 포털에서 로그인(PIN)한 뒤 돌아와 주세요.'}
        </p>
        <div className="actions">
          <button type="button" className="button button--neutral" onClick={onRetry}>
            다시 확인
          </button>
          <PortalOpenButton href={me.loginUrl} className="button button--primary">
            포털 로그인으로 가기
          </PortalOpenButton>
        </div>
      </section>
    );
  }

  if (me?.kind === 'portal_unavailable') {
    return (
      <section className="card card__warn" aria-live="polite">
        <p className="card__eyebrow">로그인</p>
        <h1 className="card__title">로그인 상태를 확인할 수 없습니다</h1>
        <p className="card__lead">메신저 서버는 정상이지만 통합 전산(포털)이 응답하지 않습니다. 잠시 후 다시 확인해 주세요. 계속되면 원장님께 알려 주세요.</p>
        <ul className="checks">
          <Row label="메신저 서버" ok value="정상" />
          <Row label="포털 로그인 확인" ok={false} value="응답 없음" />
        </ul>
        {retry}
      </section>
    );
  }

  if (me?.kind === 'denied') {
    return (
      <section className="card card__warn" aria-live="polite">
        <p className="card__eyebrow">이 기기</p>
        <h1 className="card__title">이 기기에서는 쓸 수 없습니다</h1>
        <p className="card__lead">{me.message}</p>
        {retry}
      </section>
    );
  }

  const info = me?.kind === 'ok' ? me.me : null;
  return (
    <section className="card" aria-live="polite">
      <p className="card__eyebrow">시스템 상태</p>
      <h1 className="card__title">메신저 준비됨</h1>
      <p className="card__lead">
        {info?.mode === 'place'
          ? `${info.place.label} 공용 상태로 열려 있습니다. 메시지는 개인 이름이 아니라 자리 이름으로 보냅니다. 개인 1:1 대화는 포털에서 개인 로그인(PIN)한 뒤에 볼 수 있습니다.`
          : info?.mode === 'display'
            ? '대기실 TV(표시 전용)로 열려 있습니다. 대기 현황 화면은 다음 단계에서 열립니다.'
            : '서버·데이터베이스·로그인이 모두 정상입니다. 채널·호출 기능은 다음 단계에서 열립니다.'}
      </p>
      <ul className="checks">
        <Row label="서버" ok value="정상" />
        <Row label="데이터베이스" ok value="정상" />
        {info && (
          <>
            <Plain label="장소" value={info.place.label} />
            <Plain label="모드" value={MODE_LABEL[info.mode]} />
            {info.person && <Plain label="근무자" value={info.person.name} />}
            {info.isAdmin && <Plain label="관리자 권한" value="있음 (포털 원장 계정)" />}
          </>
        )}
        <Plain label="버전" value={health.version} />
        <Plain label="확인 시각" value={timeFormat.format(new Date(health.time))} />
      </ul>
      {retry}
    </section>
  );
}

function Row({ label, ok, value }: { label: string; ok: boolean; value: string }) {
  return (
    <li>
      <span className="checks__label">{label}</span>
      <span className="checks__value">
        <span className={`dot ${ok ? 'dot--ok' : 'dot--warn'}`} aria-hidden />
        {value}
      </span>
    </li>
  );
}

function Plain({ label, value }: { label: string; value: string }) {
  return (
    <li>
      <span className="checks__label">{label}</span>
      <span className="checks__value">{value}</span>
    </li>
  );
}
