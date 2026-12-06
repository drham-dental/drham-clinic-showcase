// ⑥ 출퇴근 QR 키오스크(공용 태블릿 가로). 카드를 대면 첫 스캔 = 출근, 다음 = 퇴근. 시각은 서버 시각.
// - 카메라로 QR 읽기(jsQR) + USB QR 리더(키보드 입력) 둘 다 받음
// - 5초 확인 화면 + [취소 · 잘못 찍었어요], 퇴근 뒤 다시 찍으면 '이미 퇴근 완료'(Q17, 기록 없음)
// - 카드를 잊으면 PIN으로(원장 확인 대기), 서버 연결이 끊기면 종이 기록지 안내(C7)
// - 사진: 동의한 직원만, 서버가 '사진 필요'라고 할 때만 저해상도(320×240) 1장
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import jsQR from 'jsqr';
import type { ApiError} from '../lib/api';
import { get, post } from '../lib/api';
import { useLiveRefetch } from '../lib/live';
import { useRefreshWhenVisible, useStableCall } from '../lib/refresh';
import { hm, longDate, seoulToday } from '../lib/format';
import { useMe, usePreview } from '../lib/session';
import { CheckIcon, Dot, Loading, PinPad, pinPrompt } from '../components/ui';
import { StaffTiles, useBoard, type BoardStaff } from './StaffLogin';

interface PunchResult {
  result: 'recorded' | 'duplicate_ignored' | 'already_complete' | 'unknown_card' | 'inactive_staff';
  message: string;
  punchId: number | null;
  name: string | null;
  staffId: string | null;
  direction: 'in' | 'out' | null;
  punchedAt: string | null;
  photoRequired: boolean;
  needsReview: boolean;
  restWaiverAvailable: boolean;
}

type View =
  | { kind: 'scan' }
  | { kind: 'result'; r: PunchResult; via: 'qr' | 'pin'; photo: 'saved' | 'skipped' | 'none' }
  | { kind: 'pin-pick' }
  | { kind: 'pin'; who: BoardStaff; purpose: 'punch' | 'waiver' }
  | { kind: 'cancelled'; name: string };

const RESULT_SECONDS = 5;

export function Kiosk() {
  const me = useMe();
  const nav = useNavigate();
  const board = useBoard();
  const refreshBoard = useStableCall(() => board.refetch());
  useRefreshWhenVisible(refreshBoard);
  useLiveRefetch('/api/kiosk/events', refreshBoard);
  const preview = usePreview().data;
  const cards = useQuery<{ cards: { token: string; name: string }[] }>({ queryKey: ['preview-cards'], queryFn: () => get('/api/preview/cards'), enabled: !!preview && me.data?.device?.purpose === 'kiosk' });
  const [view, setView] = useState<View>({ kind: 'scan' });
  const [offline, setOffline] = useState<Date | null>(null);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(new Date());
  const [busy, setBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinReset, setPinReset] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<'starting' | 'on' | 'off'>('starting');
  const scanning = useRef(false);
  const wedge = useRef('');

  // 서버 시각 맞추기·연결 상태
  useEffect(() => {
    if (board.data) {
      setOffset(Date.parse(board.data.serverTime) - Date.now());
      setOffline(null);
    }
  }, [board.data, board.dataUpdatedAt]);
  useEffect(() => {
    if (board.error) setOffline((o) => o ?? new Date());
  }, [board.error, board.errorUpdatedAt]);
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // 결과 화면은 5초 뒤 대기 화면으로
  useEffect(() => {
    if (view.kind !== 'result' && view.kind !== 'cancelled') return;
    const t = window.setTimeout(() => setView({ kind: 'scan' }), RESULT_SECONDS * 1000);
    return () => window.clearTimeout(t);
  }, [view]);

  const capturePhoto = useCallback(async (punchId: number): Promise<'saved' | 'skipped'> => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return 'skipped';
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 240;
    c.getContext('2d')!.drawImage(v, 0, 0, 320, 240);
    const dataUrl = c.toDataURL('image/jpeg', 0.7);
    try {
      await post('/api/kiosk/photo', { punchId, image: dataUrl.split(',')[1] });
      return 'saved';
    } catch {
      return 'skipped';
    }
  }, []);

  const scan = useCallback(
    async (token: string) => {
      if (scanning.current || offline) return;
      scanning.current = true;
      try {
        const r = await post<PunchResult>('/api/kiosk/scan', { token });
        let photo: 'saved' | 'skipped' | 'none' = 'none';
        if (r.result === 'recorded' && r.photoRequired && r.punchId) photo = await capturePhoto(r.punchId);
        setView({ kind: 'result', r, via: 'qr', photo });
        board.refetch();
      } catch (e) {
        if ((e as ApiError).status === 0) setOffline(new Date());
      } finally {
        window.setTimeout(() => (scanning.current = false), 1500);
      }
    },
    [offline, capturePhoto, board],
  );

  // 카메라 + QR 읽기
  useEffect(() => {
    if (view.kind !== 'scan') return;
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('no camera');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 }, audio: false });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        const v = videoRef.current!;
        v.srcObject = stream;
        await v.play();
        setCamera('on');
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        timer = window.setInterval(() => {
          if (!v.videoWidth) return;
          canvas.width = 480;
          canvas.height = Math.round((480 * v.videoHeight) / v.videoWidth);
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (code?.data) void scan(code.data.trim());
        }, 300);
      } catch {
        setCamera('off');
      }
    })();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [view.kind, scan]);

  // USB QR 리더(키보드처럼 글자 + Enter)
  useEffect(() => {
    if (view.kind !== 'scan') return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        const t = wedge.current.trim();
        wedge.current = '';
        if (t.length >= 16) void scan(t);
      } else if (e.key.length === 1) wedge.current += e.key;
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [view.kind, scan]);

  const pinSubmit = useCallback(
    async (pin: string) => {
      if (view.kind !== 'pin') return;
      setBusy(true);
      setPinError(null);
      try {
        if (view.purpose === 'waiver') {
          await post('/api/kiosk/rest-waiver', { staffId: view.who.staffId, pin });
          setView({ kind: 'cancelled', name: `${view.who.name}님 오늘 휴게 미사용 요청을 기록했습니다` });
        } else {
          const r = await post<PunchResult>('/api/kiosk/pin-punch', { staffId: view.who.staffId, pin });
          setView({ kind: 'result', r, via: 'pin', photo: 'none' });
        }
        board.refetch();
      } catch (e) {
        setPinError((e as Error).message);
        setPinReset((x) => x + 1);
      } finally {
        setBusy(false);
      }
    },
    [view, board],
  );

  const cancel = async (punchId: number, name: string, dir: string | null) => {
    try {
      await post('/api/kiosk/cancel', { punchId });
      setView({ kind: 'cancelled', name: `${name}님 ${dir === 'in' ? '출근' : '퇴근'} 기록을 취소했습니다` });
      board.refetch();
    } catch (e) {
      setView({ kind: 'cancelled', name: (e as Error).message });
    }
  };

  if (me.isLoading) return <Loading />;
  if (me.data?.device?.purpose !== 'kiosk') {
    return (
      <main className="page narrow center">
        <div className="card stack">
          <h1 className="title-m">출퇴근은 출퇴근 태블릿에서만 찍을 수 있습니다</h1>
          <p className="sub" style={{ margin: 0 }}>이 기기는 출퇴근 태블릿으로 등록되어 있지 않습니다.{preview ? ' 위쪽 미리보기 표시줄의 [기기 바꾸기 → 출퇴근 태블릿]으로 둘러볼 수 있습니다.' : ''}</p>
          <button className="btn" onClick={() => nav('/')}>첫 화면으로</button>
        </div>
      </main>
    );
  }

  const server = new Date(now.getTime() + offset);
  const seoul = new Date(server.getTime() + 9 * 3600_000).toISOString();
  const working = (board.data?.staff ?? []).filter((s) => s.clockIn && !s.clockOut).length;
  const before = (board.data?.staff ?? []).filter((s) => !s.clockIn && s.leaveUnit !== 'full').length;

  // 확인·오류 화면
  if (view.kind === 'result') {
    const r = view.r;
    const bad = r.result === 'unknown_card' || r.result === 'inactive_staff';
    return (
      <main className="page narrow center" style={{ textAlign: 'center' }}>
        <div className="card stack lg" style={{ alignItems: 'center', ...(bad ? { borderLeft: '3px solid var(--amber)' } : {}) }}>
          {bad ? (
            <>
              <h1 className="title-l">사용할 수 없는 카드입니다</h1>
              <p className="sub" style={{ margin: 0 }}>{r.message}</p>
              <div className="row">
                <button className="btn primary" onClick={() => setView({ kind: 'pin-pick' })}>PIN으로 찍기</button>
                <button className="btn" onClick={() => setView({ kind: 'scan' })}>처음으로</button>
              </div>
            </>
          ) : r.result === 'already_complete' ? (
            <>
              <div className="circle"><CheckIcon /></div>
              <h1 className="title-l">{r.name}님은 이미 퇴근 완료되었습니다</h1>
              <p className="sub" style={{ margin: 0 }}>오늘 출근·퇴근이 모두 기록되어 있어 새 기록을 만들지 않았습니다. 다시 출근해야 하면 원장님께 말씀해 주세요.</p>
            </>
          ) : (
            <>
              <div className="circle"><CheckIcon /></div>
              <h1 className="title-l">{r.name}님</h1>
              <div className="display num" style={{ color: 'var(--navy-600)' }}>
                {hm(r.punchedAt)} {r.direction === 'in' ? '출근' : '퇴근'}
              </div>
              <p className="sub" style={{ margin: 0 }}>
                {r.result === 'duplicate_ignored' ? '방금 찍은 기록이 있어 한 번만 기록했습니다.' : r.direction === 'in' ? '퇴근할 때 카드를 한 번 더 대 주세요.' : '수고하셨습니다.'}
              </p>
              <span className="caption">
                {view.via === 'pin' ? 'PIN으로 기록 · 원장 확인 대기' : 'QR 카드 인식'} · {view.photo === 'saved' ? '사진 저장됨' : view.photo === 'skipped' ? '사진 없음(카메라 확인)' : '사진 없음'} · 서버 시각 기준
              </span>
              {r.result === 'recorded' && r.restWaiverAvailable && (
                <button
                  className="btn secondary"
                  onClick={() => {
                    const who = board.data?.staff.find((s) => s.staffId === r.staffId);
                    if (who) setView({ kind: 'pin', who, purpose: 'waiver' });
                  }}
                >
                  오늘 4시간 근무 · 휴게 없이 일하기 요청(본인 PIN)
                </button>
              )}
              <div className="countdown"><div style={{ width: '0%', animation: `shrink ${RESULT_SECONDS}s linear forwards` }} /></div>
              <p className="body-strong" style={{ margin: 0 }}>{RESULT_SECONDS}초 뒤 다음 사람 화면으로 넘어갑니다</p>
              {r.result === 'recorded' && r.punchId && (
                <button className="btn secondary" onClick={() => cancel(r.punchId!, r.name ?? '', r.direction)}>
                  취소 · 잘못 찍었어요
                </button>
              )}
            </>
          )}
        </div>
        <style>{`@keyframes shrink { from { width: 100%; } to { width: 0%; } }`}</style>
      </main>
    );
  }
  if (view.kind === 'cancelled') {
    return (
      <main className="page narrow center" style={{ textAlign: 'center' }}>
        <div className="card stack lg" style={{ alignItems: 'center' }}>
          <h1 className="title-m">{view.name}</h1>
          <button className="btn" onClick={() => setView({ kind: 'scan' })}>QR 화면으로</button>
        </div>
      </main>
    );
  }
  if (view.kind === 'pin-pick') {
    return (
      <main className="page">
        <div className="row between">
          <h1 className="title-l">이름을 선택하세요</h1>
          <button className="btn" onClick={() => setView({ kind: 'scan' })}>QR 화면으로</button>
        </div>
        <p className="sub" style={{ margin: 0 }}>PIN으로 찍은 출퇴근은 사진 없이 기록되고 원장님이 확인합니다.</p>
        <StaffTiles staff={board.data?.staff ?? []} onPick={(who) => (setPinError(null), setView({ kind: 'pin', who, purpose: 'punch' }))} />
      </main>
    );
  }
  if (view.kind === 'pin') {
    return (
      <main className="page narrow">
        <div className="card stack lg" style={{ textAlign: 'center' }}>
          <h1 className="title-l">{view.who.name} 님</h1>
          <p className="sub" style={{ margin: 0 }}>
            {view.purpose === 'waiver' ? '본인 확인을 위해 ' : '출퇴근 기록: '}
            {pinPrompt(view.who.pinKind)}
          </p>
          {pinError && <div className="memo" style={{ textAlign: 'left' }}>{pinError}</div>}
          <PinPad onSubmit={pinSubmit} busy={busy} reset={pinReset} kind={view.who.pinKind} />
          <button className="btn text" onClick={() => setView({ kind: 'scan' })}>QR 화면으로</button>
        </div>
      </main>
    );
  }

  // 대기 화면
  return (
    <main className="kiosk">
      <section className="card stack lg">
        <span className="sub">{longDate(seoulToday(server))}</span>
        <div className="row" style={{ alignItems: 'baseline', gap: 6 }}>
          <span className="display num">{seoul.slice(11, 16)}</span>
          <span className="num" style={{ fontSize: 30, color: 'var(--text-3)', fontWeight: 700 }}>:{seoul.slice(17, 19)}</span>
        </div>
        <span className="row small sub" style={{ gap: 8 }}>
          <Dot tone={offline ? 'amber' : 'green'} />
          {offline ? `기기 시각 · 서버 연결 끊김 (${hm(offline)}부터)` : '서버 시각 기준 · 표준시와 자동 동기화'}
        </span>
        <h1 className="title-l">{offline ? '지금은 출퇴근이 저장되지 않습니다' : '직원 QR 카드를 카메라에 대 주세요'}</h1>
        <p className="sub" style={{ margin: 0 }}>처음 대면 출근, 다음에 대면 퇴근으로 자동 기록됩니다.</p>
        <hr style={{ border: 0, borderTop: '1px solid var(--border)', width: '100%' }} />
        <div className="row between">
          <span>지금 근무 중 <b className="num">{working}</b>명 · 아직 출근 전 <b className="num">{before}</b>명</span>
          <button className="btn link" onClick={() => setView({ kind: 'pin-pick' })}>카드를 잊었어요 (PIN으로)</button>
        </div>
        {preview && (cards.data?.cards.length ?? 0) > 0 && (
          <div className="stack" style={{ gap: 8 }}>
            <span className="caption">미리보기 전용 · 카메라 없이 가짜 카드 찍기</span>
            <div className="chips">
              {cards.data!.cards.map((c) => (
                <button key={c.token} className="chip" style={{ minHeight: 44, fontSize: 14 }} onClick={() => scan(c.token)}>
                  {c.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
      {offline ? (
        <section className="card stack lg" style={{ borderLeft: '3px solid var(--amber)' }}>
          <b>서버 연결이 끊겼습니다</b>
          <div className="title-l">종이 기록지에 적어 주세요</div>
          <ol className="stack" style={{ margin: 0, paddingLeft: 20 }}>
            <li>데스크 서랍의 종이 기록지를 꺼냅니다.</li>
            <li>이름 · 시각 · 출근/퇴근 · 서명을 적습니다.</li>
            <li>연결되면 원장님이 기록을 입력합니다.</li>
          </ol>
          <span className="caption">끊긴 시각 {hm(offline)} · 연결이 돌아오면 다시 불러옵니다</span>
          <button className="btn" onClick={() => board.refetch()}>다시 연결</button>
        </section>
      ) : (
        <section className="camera">
          <video ref={videoRef} muted playsInline />
          <span className="badge-live"><Dot tone={camera === 'on' ? 'green' : 'amber'} />{camera === 'on' ? 'QR 인식 대기 중' : camera === 'starting' ? '카메라 켜는 중' : '카메라 없음 · USB QR 리더로 찍어 주세요'}</span>
          <div className="frame" />
          <span className="cap">{board.data?.photoEnabled ? '동의한 직원은 출퇴근 때 사진이 함께 저장됩니다(30일 뒤 자동 삭제)' : '사진 기능 꺼짐 · QR만 인식합니다'}</span>
        </section>
      )}
    </main>
  );
}
