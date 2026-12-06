// ①b 직원 로그인 — 이름 타일 → 그 직원 PIN 종류의 자판(숫자 4자리 기본·숫자 6자리·영문+숫자, PR-4). 5번 틀리면 잠김 화면(원장만 해제, P5).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiError} from '../lib/api';
import { get, post } from '../lib/api';
import { hm } from '../lib/format';
import { followSafePath, leaveReturnHref, rememberLeaveNext, safeNext } from '../lib/next';
import type { PinKind } from '@dental/security/pin-rules';
import { Header, Loading, PinPad, pinPrompt, Status } from '../components/ui';

export interface BoardStaff {
  staffId: string;
  name: string;
  clockIn: string | null;
  clockOut: string | null;
  leaveUnit: string | null;
  pinLocked: boolean;
  /** PIN 종류 — 이름을 고른 뒤 보여 줄 자판(서버 core.account.pin_kind). 없으면 숫자 4자리 */
  pinKind?: PinKind;
  /** 오늘 보상반차(오전). 연차 잔여와 무관 */
  compensatoryHalfDay?: boolean;
}
export interface Board {
  serverTime: string;
  clinicName: string;
  autoReturnSeconds: number;
  cancelSeconds: number;
  photoEnabled: boolean;
  staff: BoardStaff[];
}

/** forLeave: 진료실 PC·데스크 직원 로그인용 — 연차 없음 직원 제외(/api/kiosk/board?for=leave). 출퇴근 태블릿은 전체 */
export function useBoard(refetchMs?: number, forLeave = false) {
  return useQuery<Board>({
    queryKey: ['board', forLeave ? 'leave' : 'all'],
    queryFn: () => get(forLeave ? '/api/kiosk/board?for=leave' : '/api/kiosk/board'),
    refetchInterval: refetchMs,
  });
}

export function staffState(s: BoardStaff): { tone: 'navy' | 'amber' | 'green' | 'gray'; text: string } {
  if (s.pinLocked) return { tone: 'amber', text: 'PIN 잠김' };
  if (s.leaveUnit === 'full' && s.compensatoryHalfDay) return { tone: 'navy', text: '오늘 연차 · 보상반차' };
  if (s.leaveUnit === 'full') return { tone: 'navy', text: '오늘 연차' };
  if (s.compensatoryHalfDay) return { tone: 'navy', text: '보상반차' };
  if (s.clockOut) return { tone: 'gray', text: `퇴근 ${hm(s.clockOut)}` };
  if (s.clockIn) return { tone: 'green', text: `근무 중 · ${hm(s.clockIn)} 출근` };
  return { tone: 'gray', text: '출근 전' };
}

export function StaffTiles({ staff, onPick }: { staff: BoardStaff[]; onPick: (s: BoardStaff) => void }) {
  return (
    <div className="grid" style={{ '--min': '210px', gap: 16 } as React.CSSProperties}>
      {staff.map((s) => {
        const st = staffState(s);
        return (
          <button key={s.staffId} className="card clickable stack" style={{ gap: 6, padding: 24 }} onClick={() => onPick(s)}>
            <span className="title-m">{s.name}</span>
            <Status tone={st.tone}>{st.text}</Status>
          </button>
        );
      })}
    </div>
  );
}

export function LockedScreen({ name, onHome, onOther }: { name: string; onHome: () => void; onOther: () => void }) {
  return (
    <div className="card stack lg" style={{ textAlign: 'center', alignItems: 'center' }}>
      <div className="circle" style={{ fontSize: 28 }}>잠김</div>
      <h1 className="title-l">PIN을 5번 잘못 입력해 잠겼습니다</h1>
      <p className="sub" style={{ margin: 0 }}>
        {name} 님 계정은 원장님이 잠금을 풀어야 다시 쓸 수 있어요. 출퇴근은 QR 카드로 계속 찍을 수 있습니다.
      </p>
      <p className="caption" style={{ margin: 0 }}>설정에서 잠금 해제</p>
      <div className="row" style={{ justifyContent: 'center' }}>
        <button className="btn primary" onClick={onHome}>첫 화면으로</button>
        <button className="btn" onClick={onOther}>다른 사람 선택</button>
      </div>
    </div>
  );
}

export function StaffLogin() {
  const board = useBoard(undefined, true);
  const nav = useNavigate();
  const qc = useQueryClient();
  const [who, setWho] = useState<BoardStaff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reset, setReset] = useState(0);
  const [params] = useSearchParams();
  // 메신저 등에서 온 ?next=: 같은 사이트 상대 경로만(아니면 없는 것으로)
  const next = safeNext(params.get('next'), '') || null;
  const wantStaff = params.get('staff');

  // ?staff=<staffId>: 그 직원을 미리 선택(모르는·연차 대상 아닌 id는 조용히 무시). 처음 한 번만
  const preselected = useRef(false);
  useEffect(() => {
    if (preselected.current || !wantStaff || !board.data) return;
    preselected.current = true;
    const s = board.data.staff.find((x) => x.staffId === wantStaff);
    if (s) {
      setWho(s);
      setLocked(s.pinLocked);
    }
  }, [wantStaff, board.data]);

  const submit = useCallback(
    async (pin: string) => {
      if (!who) return;
      setBusy(true);
      try {
        const r = await post<{ pinIsInitial?: boolean }>('/api/auth/staff', { staffId: who.staffId, pin });
        // 메신저로 돌아가는 next만 신청이 끝난 뒤에 쓴다. 근태 주소는 로그인 직후 연다.
        rememberLeaveNext(leaveReturnHref(next));
        await qc.invalidateQueries({ queryKey: ['me'] });
        const dest = next || '/';
        // 첫 PIN이면 PIN 바꾸기 화면부터(방금 누른 PIN을 지금 PIN으로 넘김 — 메모리에만)
        if (r?.pinIsInitial) nav(`/account/pin?next=${encodeURIComponent(dest)}`, { state: { currentPin: pin } });
        else followSafePath(dest);
      } catch (e) {
        const err = e as ApiError;
        if (err.status === 423) setLocked(true);
        else setError(err.message);
        setReset((r) => r + 1);
      } finally {
        setBusy(false);
      }
    },
    [who, nav, qc, next],
  );

  if (board.isLoading) return <Loading />;
  return (
    <>
      <Header title="직원 로그인" back={who ? () => (setWho(null), setError(null), setLocked(false)) : '/'} />
      <main className="page">
        {!who && (
          <>
            <h1 className="title-l">이름을 선택하세요</h1>
            {board.error ? <div className="memo white">{(board.error as Error).message}</div> : <StaffTiles staff={board.data?.staff ?? []} onPick={(s) => (setWho(s), setLocked(s.pinLocked))} />}
          </>
        )}
        {who && locked && <LockedScreen name={who.name} onHome={() => nav('/')} onOther={() => (setWho(null), setLocked(false))} />}
        {who && !locked && (
          <div className="card stack lg" style={{ maxWidth: 520, width: '100%', margin: '0 auto', textAlign: 'center' }}>
            <h1 className="title-l">{who.name} 님</h1>
            <p className="sub" style={{ margin: 0 }}>{pinPrompt(who.pinKind)}</p>
            {error && <div className="memo" style={{ textAlign: 'left' }}>{error}</div>}
            <PinPad onSubmit={submit} busy={busy} reset={reset} kind={who.pinKind} />
            <button className="btn text" onClick={() => (setWho(null), setError(null))}>다른 사람 선택</button>
          </div>
        )}
      </main>
    </>
  );
}
