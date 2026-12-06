// 달력에서 날짜를 고르면 바로 뜨는 신청 창(2026-12-01 원장님: "날짜 누르거나 드래그 해서 날짜 고르면 자동으로 연차신청메뉴 떠서
// 연차/오전반차/오후반차 … 휠로 내려서 종류 고르고 확인 누르는 것보다 더 쉽고 직관적으로").
// - 원장 취소/바꾸기 창(OwnerLeaveDialog)과 같은 Modal: 바깥을 누르거나 Escape면 닫힌다.
// - 종류 버튼이 곧 신청. 따로 [신청]/[확인] 버튼은 없다. 여러 날이면 반차 버튼은 숨긴다(종일만).
// - 사유(선택, 2026-10-24 원장님 결정)는 작은 입력 하나. 비워도 종류만 누르면 신청된다.
// - 서버 오류(잔여 부족·겹침 등)는 창 안에 그대로 보여 주고 창을 닫지 않는다.
// 보상반차(중간관리자·원장 입력 권한자): 날짜 하나 + 대상 여러 명 체크 → [넣기]. 오전 반차 고정이라 오전/오후 선택은 없다.
// 저장은 기존 POST /api/compensatory 를 사람마다 부른다. 일부만 실패하면 누가 됐고 누가 왜 안 됐는지 창에 남긴다.
import { Modal } from './ui';
import { seoulToday, shortDate } from '../lib/format';

export type ApplyUnit = 'full' | 'half_am' | 'half_pm';
export const APPLY_UNITS: readonly (readonly [ApplyUnit, string])[] = [
  ['full', '연차'],
  ['half_am', '오전 반차'],
  ['half_pm', '오후 반차'],
];

/** 고른 날 이름: 하루 '4.7(화)', 다섯 날까지는 모두, 그 넘으면 '4.7(화) ~ 4.24(금)'. 뒤에 'N일' */
export function pickedDaysText(dates: readonly string[], today: string = seoulToday()): string {
  const sorted = [...dates].sort();
  if (sorted.length === 0) return '';
  if (sorted.length === 1) return shortDate(sorted[0]!, today);
  const body = sorted.length <= 5
    ? sorted.map((d) => shortDate(d, today)).join(', ')
    : `${shortDate(sorted[0]!, today)} ~ ${shortDate(sorted.at(-1)!, today)}`;
  return `${body} · ${sorted.length}일`;
}

export interface Availability {
  loading: boolean;
  text: string;
  /** 신청할 수 없는 종류(그 버튼을 누를 수 없다) */
  blockedUnits: readonly ApplyUnit[];
}

export function LeaveApplyDialog({ who, dates, memo, onMemo, onApply, onClose, busy, busyUnit, error, availability }: {
  /** 중간관리자 대리 신청이면 대상 직원 이름(제목 앞). 본인 신청이면 없음 */
  who?: string;
  dates: readonly string[];
  memo: string;
  onMemo: (v: string) => void;
  onApply: (unit: ApplyUnit) => void;
  onClose: () => void;
  busy: boolean;
  busyUnit?: ApplyUnit | null;
  error: string | null;
  /** 대리 신청: 신청 가능 여부(잔여 숫자 없이 가능/부족분만). 신청할 수 없으면 종류 버튼을 누를 수 없다 */
  availability?: Availability;
}) {
  const many = dates.length > 1;
  const units = many ? APPLY_UNITS.filter(([id]) => id === 'full') : APPLY_UNITS;
  const blocked = (id: ApplyUnit) => !!availability && (availability.loading || availability.blockedUnits.includes(id));
  return (
    <Modal onClose={() => !busy && onClose()}>
      <div className="stack apply-dialog" data-leave-apply-dialog style={{ gap: 14 }}>
        <h2 className="title-m" style={{ margin: 0 }}>
          {who ? <>{who} · </> : null}
          {pickedDaysText(dates)}
        </h2>
        {availability && (
          <span className={`small ${availability.blockedUnits.length ? '' : 'sub'}`} role="status" aria-label="신청 가능 여부">
            {availability.loading ? '확인 중…' : availability.text}
          </span>
        )}
        <input className="input" aria-label="사유" value={memo} onChange={(e) => onMemo(e.target.value)} placeholder="사유(선택)" maxLength={200} disabled={busy} />
        <div className={`apply-units${many ? ' one' : ''}`} role="group" aria-label="종류를 누르면 바로 신청">
          {units.map(([id, label]) => (
            <button key={id} type="button" className="btn primary" disabled={busy || blocked(id)} onClick={() => onApply(id)}>
              {busy && busyUnit === id ? '신청 중…' : label}
            </button>
          ))}
        </div>
        {error && <div className="memo white" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}

export interface CompPerson { id: string; name: string }
export interface CompResult { staffId: string; name: string; ok: boolean; message: string }

export function CompPeopleDialog({ day, people, checked, onToggle, onSave, onClose, busy, results }: {
  day: string;
  people: readonly CompPerson[];
  checked: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSave: () => void;
  onClose: () => void;
  busy: boolean;
  results: readonly CompResult[];
}) {
  return (
    <Modal onClose={() => !busy && onClose()}>
      <div className="stack" data-comp-people-dialog style={{ gap: 14 }}>
        <h2 className="title-m" style={{ margin: 0 }}>보상반차 · {shortDate(day)} 오전</h2>
        <div className="stack comp-people" role="group" aria-label="보상반차 넣을 직원" style={{ gap: 4 }}>
          {people.length === 0 && <span className="small sub">대상 직원이 없습니다. 설정에서 보상반차 대상을 켜 주세요.</span>}
          {people.map((p) => {
            const r = results.find((x) => x.staffId === p.id);
            return (
              <label key={p.id} className="comp-person">
                <input type="checkbox" aria-label={p.name} checked={checked.has(p.id)} disabled={busy || r?.ok === true} onChange={() => onToggle(p.id)} />
                <span>{p.name}</span>
                {r && <span className={`small ${r.ok ? 'sub' : 'comp-fail'}`} data-comp-result={r.ok ? 'ok' : 'fail'}>{r.ok ? '넣음' : r.message}</span>}
              </label>
            );
          })}
        </div>
        {results.some((r) => !r.ok) && (
          <div className="memo white" role="alert">
            {results.filter((r) => r.ok).length > 0 && <>넣음: {results.filter((r) => r.ok).map((r) => r.name).join(', ')}. </>}
            넣지 못함: {results.filter((r) => !r.ok).map((r) => `${r.name}(${r.message})`).join(', ')}
          </div>
        )}
        <button type="button" className="btn primary" disabled={busy || checked.size === 0} onClick={onSave}>
          {busy ? '넣는 중…' : `넣기${checked.size > 1 ? ` (${checked.size}명)` : ''}`}
        </button>
      </div>
    </Modal>
  );
}
