// ⑨ 연차 달력 — 이름 + 종일/반차만(사유·잔여 없음). 일요일·공휴일·휴무일은 회색.
// 2026-10-24 원장님: 신청하자마자(승인 전) 모든 직원 달력에 '신청 중'(점선)으로 보인다. 시기변경 요청·취소 건은 안 보인다.
// 날짜 칸: 숫자 아래 첫 줄은 보상반차 전용(2명까지 나란히, 없는 날도 높이 유지). 휴진·공휴일은 그 줄을 비운다.
// 그 아래는 차감되는 연차·오전 반차·오후 반차·신청 중. 3명이 넘으면 +N. 칸을 누르면 그날 전체 목록.
// 2026-11-18 원장님: 주중에 시작·끝나면 그 주 일요일~토요일까지 이웃 달 날짜를 흐리게 보여주고, 그 날 연차·공휴일도 보여 준다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { useMe, useToast } from '../lib/session';
import { Inbox, PRESETS, type Pending } from './Inbox';
import { closedDayNames, leaveDayBlocked, pickRange, proxyDayBlocked, scheduledMinutes, type WorkTerm } from './leave-pick';
import type { MeLeave } from './StaffHome';
import { dateTime, daysInMonth, dow, DOW, iso, parseIso, seoulToday, shortDate, UNIT_LABEL } from '../lib/format';
import { Header, Loading, Modal } from '../components/ui';
import { OwnerLeaveDialog, type OwnerLeaveTarget } from '../components/OwnerLeaveActions';
import { CompPeopleDialog, LeaveApplyDialog, type ApplyUnit, type CompResult } from '../components/LeaveApplyDialog';
import { ClinicDayWarning } from './ClinicDays';
import { useCompLeaveConfirm } from './compensatory-leave-confirm';
import { CompEditDialog, type CompEditTarget } from './CompEditDialog';
import { CALENDAR_FIRST_YEAR, calendarMonths, calendarOffsetBounds, inMonth, monthCells, monthGridSpan, monthGroups, monthIndex } from './calendar-range';
import { dentwebLabelMap, dentwebStatusQuery, lookupDentweb, syncFailText, syncFailedDates, useDentwebStatusFocus, type DentwebItem, type DentwebSync } from './dentweb-status';
export { inMonth, monthCells, monthGridSpan };
export interface CalendarDay {
  day: string;
  kind: 'public_holiday' | 'clinic_closed' | 'art62_substitution';
  name: string;
}

export function useHolidays(year: number) {
  return useQuery<{ days: CalendarDay[] }>({ queryKey: ['holidays', year], queryFn: () => get(`/api/calendar?year=${year}`), staleTime: 300_000 });
}

/** 앞뒤 칸이 해를 넘기면 그 해 공휴일까지. 같은 해는 요청을 한 번만 한다. */
export function useHolidayMap(years: readonly number[]) {
  const uniq = [...new Set(years.filter((y) => y > 0))].sort((a, b) => a - b);
  const y0 = uniq[0] ?? CALENDAR_FIRST_YEAR;
  const y1 = uniq[1] ?? y0;
  const y2 = uniq[2] ?? y0;
  const q0 = useHolidays(y0);
  const q1 = useHolidays(y1);
  const q2 = useHolidays(y2);
  return useMemo(() => {
    const holidays = new Map<string, CalendarDay>();
    for (const days of [q0.data?.days, q1.data?.days, q2.data?.days]) {
      for (const d of days ?? []) holidays.set(d.day, d);
    }
    return holidays;
  }, [q0.data, q1.data, q2.data]);
}

export function shiftMonth(y: number, m: number, n: number): { y: number; m: number } {
  const t = (y * 12 + (m - 1) + n);
  return { y: Math.floor(t / 12), m: (t % 12) + 1 };
}

export interface CalEntry {
  leave_date: string;
  name: string;
  unit: string;
  status: string;
  /** 직원 id(본인 칩 판별·중간관리자 대상 사용일) — 이름이 같은 직원이 있어도 틀리지 않게(PR-2) */
  staffId?: string;
  /** 서버가 정한 본인 건 */
  mine?: boolean;
  /** 본인 건 가운데 다른 사람이 넣은 것: '대리 신청(신청자 이름)' */
  proxyLabel?: string;
  /** 연차 겹침 알림 제외 직원(예: 기공사, 2026-10-29 원장님): 쉬는 인원 계산에서 뺀다 */
  overlap_exempt?: boolean | null;
  /** 원장 달력만: 신청 id(칩·그날 목록에서 바로 취소·변경, 2026-11-27) */
  requestId?: string;
  /** 원장 달력만: 활성 보상반차 id(칩·그날 목록에서 바로 취소, 2026-12-01) */
  compId?: string;
}

export type Zone = 'full' | 'half_am' | 'half_pm' | 'comp';
export type CalFilter = 'all' | Zone | 'holiday' | 'closed';
export const ZONES: { key: Zone; label: string; max: number }[] = [
  { key: 'full', label: '연차', max: 3 },
  { key: 'half_am', label: '오전 반차', max: 3 },
  { key: 'half_pm', label: '오후 반차', max: 3 },
  { key: 'comp', label: '보상반차', max: 3 },
];
/** 칸 종류. 보상반차는 연차 반차와 다른 칸 */
export function zoneOf(unit: string): Zone {
  if (unit === 'comp_am') return 'comp';
  if (unit === 'half_am' || unit === 'half_pm') return unit;
  return 'full';
}
const KIND_LABEL: Record<Zone, string> = { full: '연차', half_am: '오전', half_pm: '오후', comp: '보상' };

/** 범례 필터. 공휴일·휴진은 사람 칩을 숨긴다 */
export function visibleEntries<T extends { unit: string }>(list: T[], filter: CalFilter): T[] {
  if (filter === 'all') return list;
  if (filter === 'holiday' || filter === 'closed') return [];
  if (filter === 'comp') return list.filter((r) => r.unit === 'comp_am');
  return list.filter((r) => r.unit === filter);
}

/** 한 줄에 max명까지. 넘치면 마지막 자리 대신 +N */
export function fitDay<T>(list: T[], max = 3): { shown: T[]; more: number } {
  if (list.length <= max) return { shown: list, more: 0 };
  const keep = Math.max(max - 1, 1);
  return { shown: list.slice(0, keep), more: list.length - keep };
}
/** 위 줄 = 보상반차, 아래 = 실제로 차감되는 연차(종일·오전·오후·신청 중) */
export function splitCalendarDay<T extends { unit: string }>(list: T[]): { comp: T[]; leave: T[] } {
  const comp: T[] = [];
  const leave: T[] = [];
  for (const r of list) (zoneOf(r.unit) === 'comp' ? comp : leave).push(r);
  return { comp, leave };
}
/** 휴진·공휴일은 보상반차 줄을 두지 않는다. 그 외에는 사람이 없어도 높이를 남긴다 */
export function reserveCompRow(day: { holiday: boolean; closure: boolean }): boolean {
  return !day.holiday && !day.closure;
}
/** 좁은 화면용 짧은 이름: 세 글자 이름은 성을 뺀 두 글자 */
export function shortName(name: string): string {
  return name.length === 3 ? name.slice(1) : name.slice(0, 2);
}
/** 한 칸에 보여 줄 것과 +N. 신청 중을 먼저(확인이 필요한 쪽) */
export function fitZone<T extends { status: string }>(list: T[], max: number): { shown: T[]; more: number } {
  const attention = (s: string) => s === 'pending' || s === 'needs_review';
  const sorted = [...list].sort((a, b) => Number(attention(b.status)) - Number(attention(a.status)));
  if (sorted.length <= max) return { shown: sorted, more: 0 };
  const keep = Math.max(max - 1, 1); // +N 자리를 하나 비운다(한 줄짜리 칸은 이름 옆에 +N)
  return { shown: sorted.slice(0, keep), more: sorted.length - keep };
}
/** 같은 날 이 인원 이상 쉬면(신청 중 포함, 종일·반차 모두) 안내. 서버 설정 leave_overlap_notice_threshold(기본 2)를 달력 응답으로 받는다 */
export const DEFAULT_NOTICE = 2;
export interface CalResponse { days: CalEntry[]; noticeThreshold?: number }

/** 그날 쉬는(신청 중 포함) 사람 수. 겹침 알림 제외 직원은 세지 않는다(겹쳐도 무관) */
export function peopleCount(list: { name: string; unit?: string; overlap_exempt?: boolean | null }[]): number {
  return new Set(list.filter((r) => r.unit !== 'comp_am' && !r.overlap_exempt).map((r) => r.name)).size;
}

const STATUS_TEXT: Record<string, string> = { pending: '신청 중', approved: '확정', needs_review: '재확인 필요' };

function LeaveBadge({ status, unit }: { status: string; unit: string }) {
  if (unit === 'comp_am') {
    const extra = status === 'needs_review' ? ' · 재확인 필요' : '';
    return (
      <span className={`badge ${status === 'needs_review' ? 'gray' : ''}`}>
        <span className="screen-only">보상반차{extra}</span>
        <span className="print-only">보상휴가(반차){extra}</span>
      </span>
    );
  }
  return <span className={`badge ${status === 'pending' ? 'gray' : ''}`}>{STATUS_TEXT[status] ?? status} · {UNIT_LABEL[unit] ?? unit}</span>;
}

function KindMark({ kind }: { kind: Zone }) {
  const common = { width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': true as const, className: 'mark' };
  if (kind === 'comp') {
    return (
      <svg {...common}>
        <path d="M6 1.2 7.3 4l3 .3-2.3 2 .7 2.9L6 7.8 3.3 9.2l.7-2.9L1.7 4.3 4.7 4z" fill="currentColor" />
      </svg>
    );
  }
  if (kind === 'half_am') {
    return (
      <svg {...common}>
        <circle cx="6" cy="6" r="2.2" fill="currentColor" />
        <path d="M6 1.2v1.4M6 9.4v1.4M1.2 6h1.4M9.4 6h1.4M2.6 2.6l1 1M8.4 8.4l1 1M9.4 2.6l-1 1M3.6 8.4l-1 1" stroke="currentColor" strokeWidth="1" />
      </svg>
    );
  }
  if (kind === 'half_pm') {
    return (
      <svg {...common}>
        <path d="M7.2 1.6a4.2 4.2 0 1 0 3.2 6.9 3.4 3.4 0 0 1-3.2-6.9z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <rect x="1.5" y="2.2" width="9" height="8" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M1.5 4.6h9M4 1.4v1.8M8 1.4v1.8" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

function Chip({ r, onClick, note }: { r: CalEntry; onClick?: () => void; note?: string | null }) {
  const pending = r.status === 'pending';
  const kind = zoneOf(r.unit);
  const comp = kind === 'comp';
  const kindText = comp ? '보상반차 오전' : (UNIT_LABEL[r.unit] ?? r.unit);
  const label = `${r.name} ${kindText}${pending ? ' 신청 중' : ''}${note ? ` · ${note}` : ''}`;
  const inner = (
    <>
      <span className="meta">
        <KindMark kind={kind} />
        <span className="kind-label screen-only">{comp ? '보상' : KIND_LABEL[kind]}{comp ? ' 오전' : ''}</span>
        <span className="kind-label print-only">{comp ? '보상휴가(반차)' : KIND_LABEL[kind]}</span>
        {pending && <span className="st">신청</span>}
      </span>
      <b className="nm"><span className="long">{r.name}</span><span className="short">{shortName(r.name)}</span></b>
      {note ? <span className="dentweb-mark">{note}</span> : null}
    </>
  );
  const cls = `name-chip kind-${kind} ${pending ? 'pending' : ''}`;
  return onClick ? (
    <button type="button" className={cls} data-zone={kind} title={label} aria-label={label} onClick={(e) => (e.stopPropagation(), onClick())}>{inner}</button>
  ) : (
    <span className={cls} data-zone={kind} title={label} aria-label={label}>{inner}</span>
  );
}

export function DayZones<T extends CalEntry>({ list, onPick, reserveComp = false, markOf, ownChip }: { list: T[]; onPick?: (r: T) => void; reserveComp?: boolean; markOf?: (r: T) => string | null; ownChip?: (r: T) => boolean }) {
  const { comp, leave } = splitCalendarDay(list);
  const byAttention = (a: T, b: T) => Number(b.status === 'pending') - Number(a.status === 'pending') || a.name.localeCompare(b.name, 'ko');
  const compFit = fitDay([...comp].sort(byAttention), 2);
  const leaveFit = fitDay([...leave].sort(byAttention), 3);
  if (!reserveComp && leaveFit.shown.length === 0) return null;
  const chip = (r: T, i: number) => (
    <Chip
      key={`${r.name}-${r.unit}-${i}`}
      r={r}
      note={markOf?.(r)}
      // ownChip 이 누를 칩을 정한다. 직원 달력: 본인 칩(확정 전 취소·확정 건 취소 요청). 원장 달력: 대기 칩(승인) + 확정 칩(취소·변경, 2026-11-27).
      // ownChip 이 없으면 대기 칩만. 보상반차 칩은 원장 달력에서만(보상반차 id 가 있을 때 — 취소, 2026-12-01).
      onClick={onPick && (ownChip ? ownChip(r) && (r.unit !== 'comp_am' || !!r.compId) : r.status === 'pending') ? () => onPick(r) : undefined}
    />
  );
  return (
    <div className="zones day-people">
      {reserveComp && (
        <div
          className={`comp-row${compFit.shown.length + Number(compFit.more > 0) >= 2 ? ' has-two' : ''}${compFit.shown.length ? '' : ' is-empty'}`}
          data-comp-row={compFit.shown.length ? 'filled' : 'empty'}
          {...(compFit.shown.length ? {} : { 'aria-hidden': true as const })}
        >
          {compFit.shown.map(chip)}
          {compFit.more > 0 && <span className="more">+{compFit.more}</span>}
        </div>
      )}
      {leaveFit.shown.map(chip)}
      {leaveFit.more > 0 && <span className="more">+{leaveFit.more}</span>}
    </div>
  );
}

/** 그날 전체 목록(칸별). renderRow로 원장 화면이 승인 버튼을 붙인다 */
export function DayDetail<T extends CalEntry>({ day, list, onClose, renderRow, threshold = DEFAULT_NOTICE }: { day: string; list: T[]; onClose: () => void; renderRow?: (r: T) => React.ReactNode; threshold?: number }) {
  const n = peopleCount(list);
  return (
    <Modal onClose={onClose}>
      <h2 className="title-m">{shortDate(day)} 연차 {n}명</h2>
      {n >= threshold && (
        <div className="memo white notice" role="note">
          <span className="dot amber" /> <b>안내</b> · 이 날 {n}명이 쉽니다(신청 중 포함). 신청·승인을 막지는 않아요.
        </div>
      )}
      {ZONES.map((z) => {
        const items = list.filter((r) => zoneOf(r.unit) === z.key);
        if (!items.length) return null;
        return (
          <section key={z.key} className="stack" style={{ gap: 8 }} data-day-zone={z.key}>
            <b className="small sub">{items.every((r) => r.unit === 'comp_am') ? '보상반차' : z.label}</b>
            {items.map((r, i) => (
              <div key={`${r.name}-${i}`} className="row between day-row">
                <b>{r.name}</b>
                {renderRow ? renderRow(r) : <LeaveBadge status={r.status} unit={r.unit} />}
              </div>
            ))}
          </section>
        );
      })}
      <div className="actions">
        <button className="btn" onClick={onClose}>닫기</button>
      </div>
    </Modal>
  );
}

const LEGEND: { id: CalFilter; label: string; swatch: string }[] = [
  { id: 'full', label: '연차', swatch: 'kind-full' },
  { id: 'half_am', label: '오전 반차', swatch: 'kind-half_am' },
  { id: 'half_pm', label: '오후 반차', swatch: 'kind-half_pm' },
  { id: 'comp', label: '보상반차', swatch: 'kind-comp' },
  { id: 'holiday', label: '공휴일', swatch: 'swatch-holiday' },
  { id: 'closed', label: '휴진', swatch: 'swatch-closed' },
];

export function CalendarLegend({ filter, onFilter, threshold = DEFAULT_NOTICE }: { filter: CalFilter; onFilter: (f: CalFilter) => void; threshold?: number }) {
  return (
    <div className="cal-legend" aria-label="달력 범례">
      <div className="legend-row" role="toolbar">
        {LEGEND.map((item) => {
          const on = filter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`legend-btn ${on ? 'on' : ''}`}
              aria-pressed={on}
              onClick={() => onFilter(on ? 'all' : item.id)}
            >
              <span className={`legend-swatch ${item.swatch}`} aria-hidden />
              {item.label}
            </button>
          );
        })}
      </div>
      <div className="row small sub" style={{ gap: 16, flexWrap: 'wrap' }}>
        <span>신청 중(원장 승인 전)은 점선</span>
        <span className="row" style={{ gap: 6 }}><span className="dot amber" />같은 날 {threshold}명 이상(안내)</span>
        <span>한 날에 3명이 넘으면 +N</span>
      </div>
    </div>
  );
}

/** 달력 격자(모든 역할 공용). 칸을 누르면 onDay */
export function MonthGrid<T extends CalEntry>({ y, m, entries, holidays, onDay, onPick, threshold = DEFAULT_NOTICE, filter = 'all', nav, markOf, failedDates, pick, ownChip }: {
  threshold?: number;
  y: number;
  m: number;
  entries: T[];
  holidays: Map<string, CalendarDay>;
  onDay: (day: string) => void;
  onPick?: (r: T) => void;
  filter?: CalFilter;
  markOf?: (r: T) => string | null;
  /** 예약표 기록이 실패한 날. 그 칸만 표시하고 설명은 붙이지 않는다 */
  failedDates?: ReadonlySet<string>;
  /** 본인 대기 칩만 버튼으로. 없으면 대기 칩은 모두 버튼 */
  ownChip?: (r: T) => boolean;
  /** 요일 헤더 바로 위. 가로 스크롤 밖이라 달을 넘길 때 칸과 함께 밀리지 않는다 */
  nav?: React.ReactNode;
  /** 직원·데스크 신청. 클릭은 하루, 드래그는 범위. 원장 달력에는 없다 */
  pick?: {
    selected: readonly string[];
    blocked: (day: string) => boolean;
    onSelect: (days: string[]) => void;
    /** 손을 뗐을 때(누름·끌기 끝) 고른 날. 직원·중간관리자 화면은 여기서 신청 창을 연다(2026-12-01) */
    onDone?: (days: string[]) => void;
    /** 하루만(보상반차 입력): 끌어도 처음 누른 날 하나 */
    single?: boolean;
  };
}) {
  const today = seoulToday();
  const cells = monthCells(y, m);
  const grid = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; anchor: string; moved: boolean } | null>(null);
  /** 손가락으로 고른 뒤 따라오는 탭 click 을 삼킨다(신청 창이 그 자리에 바로 떠서 바깥 누름으로 닫히지 않게) */
  const swallowTap = useRef(false);
  const picking = !!pick;
  useEffect(() => {
    const el = grid.current;
    if (!picking || !el) return;
    const block = (e: Event) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('input, textarea')) return;
      e.preventDefault();
    };
    const endTouch = (e: TouchEvent) => {
      if (!swallowTap.current) return;
      swallowTap.current = false;
      if (e.cancelable) e.preventDefault();
    };
    el.addEventListener('selectstart', block);
    el.addEventListener('touchend', endTouch, { passive: false });
    return () => {
      el.removeEventListener('selectstart', block);
      el.removeEventListener('touchend', endTouch);
    };
  }, [picking]);
  const byDay = new Map<string, T[]>();
  for (const r of visibleEntries(entries, filter)) byDay.set(r.leave_date, [...(byDay.get(r.leave_date) ?? []), r]);
  const dayAt = (x: number, y: number) => {
    const root = grid.current;
    if (!root) return null;
    for (const cell of root.querySelectorAll<HTMLElement>('[data-day]')) {
      const r = cell.getBoundingClientRect();
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return cell.dataset.day ?? null;
    }
    return null;
  };
  const dayOf = (e: React.PointerEvent) => {
    const hit = dayAt(e.clientX, e.clientY);
    if (hit) return hit;
    return e.target instanceof Element ? e.target.closest('[data-day]')?.getAttribute('data-day') ?? null : null;
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pick || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, a, select, input, textarea')) return;
    const day = dayOf(e);
    if (!day) return;
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { id: e.pointerId, anchor: day, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!pick || !d || d.id !== e.pointerId || pick.single) return;
    const day = dayOf(e);
    if (!day || day === d.anchor) return;
    d.moved = true;
    pick.onSelect(pickRange(cells, d.anchor, day, pick.blocked));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!pick || !d || d.id !== e.pointerId) return;
    drag.current = null;
    swallowTap.current = e.pointerType === 'touch';
    const day = pick.single ? d.anchor : (dayOf(e) ?? d.anchor);
    const days = d.moved ? pickRange(cells, d.anchor, day, pick.blocked) : pick.blocked(day) ? [] : [day];
    if (!d.moved && !days.length) return;
    pick.onSelect(days);
    if (days.length) pick.onDone?.(days);
  };
  return (
    <div className="card cal-card">
      {nav}
      <div className="cal-scroll">
        <div
          ref={grid}
          className={`cal${pick ? ' cal-pick' : ''}`}
          onPointerDown={pick ? onPointerDown : undefined}
          onPointerMove={pick ? onPointerMove : undefined}
          onPointerUp={pick ? onPointerUp : undefined}
          onPointerCancel={pick ? () => { drag.current = null; } : undefined}
        >
        {DOW.map((d) => (
          <div key={d} className="dow">{d}</div>
        ))}
        {cells.map((day) => {
          const outside = !inMonth(day, y, m);
          const h = holidays.get(day);
          const holiday = h?.kind === 'public_holiday';
          const closure = h?.kind === 'clinic_closed';
          const sunday = dow(day) === 0;
          const list = byDay.get(day) ?? [];
          const n = peopleCount(list);
          const toneMatch = filter === 'all'
            || (filter === 'holiday' && holiday)
            || (filter === 'closed' && closure)
            || (filter !== 'holiday' && filter !== 'closed' && list.length > 0);
          const syncFailed = failedDates?.has(day) ?? false;
          const picked = !!pick?.selected.includes(day);
          const canPick = !!pick && !pick.blocked(day);
          return (
            <div
              key={day}
              data-day={day}
              {...(syncFailed ? { 'data-sync-failed': '1' } : {})}
              className={`cell ${outside ? 'outside' : ''} ${holiday ? 'holiday' : ''} ${closure ? 'closure' : ''} ${sunday && !holiday && !closure ? 'sunday' : ''} ${day === today ? 'today' : ''} ${n >= threshold ? 'busy' : ''} ${list.length ? 'has' : ''} ${syncFailed ? 'sync-failed' : ''} ${toneMatch ? '' : 'dim'} ${picked ? 'picked' : ''} ${canPick ? 'can-pick' : ''}`}
              {...(picked ? { 'aria-pressed': true as const } : {})}
              {...(!pick && list.length ? { role: 'button', tabIndex: 0, 'aria-label': `${shortDate(day)} 쉬는 사람 ${n}명`, onClick: () => onDay(day), onKeyDown: (e: React.KeyboardEvent) => e.key === 'Enter' && onDay(day) } : {})}
            >
              <div className="d">
                <span className="num">{parseIso(day).d}</span>
                {n >= threshold && <span className="cnt" title={`안내: 같은 날 ${n}명`}><span className="dot amber" />{n}명</span>}
                {closure && <span className="closed-label">휴진</span>}
                {holiday && <span className="hol-name">{h?.name}</span>}
                {!holiday && !closure && day === today && <span className="tag">오늘</span>}
              </div>
              {closure && h?.name && <span className="hol-name closure-name">{h.name}</span>}
              <DayZones list={list} onPick={onPick} ownChip={ownChip} markOf={markOf} reserveComp={reserveCompRow({ holiday: !!holiday, closure: !!closure })} />
            </div>
          );
        })}
        </div>
      </div>
    </div>
  );
}

export function useLeaveMonth(offset: number) {
  const base = parseIso(seoulToday());
  const { y, m } = shiftMonth(base.y, base.m, offset);
  const from = iso(y, m, 1);
  const to = iso(y, m, daysInMonth(y, m));
  const span = monthGridSpan(y, m);
  const leave = useQuery<CalResponse>({
    queryKey: ['leave-cal', span.from, span.to],
    queryFn: () => get(`/api/leave/calendar?from=${span.from}&to=${span.to}`),
    placeholderData: keepPreviousData, // 달을 넘길 때 화면이 '불러오는 중'으로 깜빡이지 않게
  });
  const holidays = useHolidayMap(span.years);
  const threshold = leave.data?.noticeThreshold ?? DEFAULT_NOTICE;
  return { y, m, from, to, span, leave, holidays, threshold };
}

function useCalendarEndYear(): number {
  const q = useQuery<{ endYear: number }>({
    queryKey: ['calendar-span'],
    queryFn: () => get('/api/calendar/span'),
    staleTime: 300_000,
  });
  return q.data?.endYear ?? parseIso(seoulToday()).y + 1;
}

export function MonthNav({ y, m, offset, setOffset, endYear }: { y: number; m: number; offset: number; setOffset: (f: (o: number) => number) => void; endYear: number }) {
  const today = parseIso(seoulToday());
  const bounds = calendarOffsetBounds(today, endYear);
  const groups = monthGroups(calendarMonths(today, endYear));
  const pick = (value: string) => {
    const [yy, mm] = value.split('-').map(Number);
    setOffset(() => monthIndex(yy!, mm!) - monthIndex(today.y, today.m));
  };
  return (
    <div className="row" style={{ gap: 8 }}>
      <button className="btn" disabled={offset <= bounds.min} onClick={() => setOffset((o) => o - 1)} aria-label="이전 달">‹</button>
      <label className="row" style={{ gap: 8 }}>
        <span className="num" style={{ fontSize: 24 }}>{y}년</span>
        <select className="input" aria-label="달 고르기" value={`${y}-${m}`} onChange={(e) => pick(e.target.value)} style={{ width: 'auto' }}>
          {groups.map((g) => (
            <optgroup key={g.year} label={`${g.year}년`}>
              {g.months.map((mo) => (
                <option key={`${g.year}-${mo.m}`} value={`${g.year}-${mo.m}`}>{mo.label}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <button className="btn" disabled={offset >= bounds.max} onClick={() => setOffset((o) => o + 1)} aria-label="다음 달">›</button>
    </div>
  );
}

export function LeaveCalendar() {
  const me = useMe();
  if (me.isLoading) return <Loading />;
  return me.data?.account?.role === 'owner' ? <OwnerLeaveCalendar /> : <SharedLeaveCalendar />;
}

type Show = 'all' | 'pending' | 'list';
type LeaveUnitPick = 'full' | 'half_am' | 'half_pm' | 'comp';
type MyRequest = MeLeave['requests'][number];

/** 오류 문구(서버 메시지 그대로, 없으면 기본 문구) */
function errorText(e: unknown, fallback: string): string {
  const m = (e as Error | undefined)?.message;
  return m && m.trim() ? m : fallback;
}

/**
 * 직원·데스크 연차달력(리뷰 수정 1차 PR-2): 본인 연차만 신청·확정 전 취소. 대상 고르기·목록·승인 대기 보기 없음.
 * 본인 칩(서버 mine)을 누르면 확정 전 건은 '신청 취소', 확정·미래 건은 '취소 요청'(원장 대기함으로, 상태 그대로).
 * 다른 사람이 넣은 본인 건은 '대리 신청(신청자 이름)'으로 보인다. 다른 직원 대리 신청은 중간관리자 화면(/calendar/manage).
 * 직원 개인 계정(2026-12-01 원장님): 날짜를 누르거나 끌어 손을 떼면 그 자리에 신청 창(LeaveApplyDialog). 종류 버튼이 곧 신청.
 * 데스크 공용 계정은 예전처럼 달력 아래 신청 칸.
 */
function SharedLeaveCalendar() {
  const nav = useNavigate();
  const me = useMe().data?.account;
  const role = me?.role;
  const selfId = me?.staffId ?? null;
  const [offset, setOffset] = useState(0);
  const [filter, setFilter] = useState<CalFilter>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [unit, setUnit] = useState<LeaveUnitPick>('full');
  const [memo, setMemo] = useState('');
  const [chipReq, setChipReq] = useState<{ req: MyRequest; proxyLabel?: string } | null>(null);
  const [chipError, setChipError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 직원 개인 계정만 선택창. 데스크는 아래 칸 그대로
  const quick = role === 'staff';
  const [applyOpen, setApplyOpen] = useState(false);
  const [busyUnit, setBusyUnit] = useState<ApplyUnit | null>(null);
  const endYear = useCalendarEndYear();
  const { y, m, leave, holidays, threshold } = useLeaveMonth(offset);
  const today = seoulToday();
  const mine = useQuery<MeLeave>({ queryKey: ['my-leave'], queryFn: () => get('/api/leave/me'), enabled: !!selfId });
  const selfQ = useQuery<{ terms: WorkTerm[] }>({
    queryKey: ['staff-detail', selfId],
    queryFn: () => get(`/api/staff/${selfId}`),
    enabled: !!selfId,
  });
  const canApplySelf = mine.data?.leave.leaveStatus === 'active';
  const { confirmIfNeeded, dialog } = useCompLeaveConfirm();
  const qc = useQueryClient();
  const toast = useToast();
  useEffect(() => {
    if (selected.length !== 1 && unit !== 'full') setUnit('full');
  }, [selected.length, unit]);

  if (leave.isLoading) return <Loading />;
  const allEntries = leave.data?.days ?? [];
  const closed = closedDayNames([...holidays.values()]);
  const terms = selfQ.data?.terms ?? [];
  const usedOn = (day: string) => (mine.data?.requests ?? []).some((r) => r.leave_date === day && (r.status === 'pending' || r.status === 'approved'));
  const blockDay = (day: string) =>
    leaveDayBlocked({ day, today, inMonth: inMonth(day, y, m), closed: closed.has(day), scheduled: scheduledMinutes(terms, day), used: usedOn(day) });
  const shift = (f: (o: number) => number) => {
    setOffset(f);
    setSelected([]);
  };
  const closeApply = () => {
    setApplyOpen(false);
    setSelected([]);
    setError(null);
    setMemo('');
  };
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['my-leave'] });
    await qc.invalidateQueries({ queryKey: ['leave-cal'] });
  };
  const chipAction = async (kind: 'cancel' | 'request') => {
    if (!chipReq) return;
    setChipError(null);
    setBusy(true);
    try {
      if (kind === 'cancel') {
        await post(`/api/leave/requests/${chipReq.req.id}/cancel`);
        toast('신청을 취소했습니다.');
      } else {
        await post(`/api/leave/requests/${chipReq.req.id}/cancel-request`);
        toast('원장님께 취소를 요청했습니다. 원장님이 처리할 때까지 확정 그대로입니다.');
      }
      setChipReq(null);
      await refresh();
    } catch (e) {
      // 취소·요청 실패 이유를 그대로 보여 준다(리뷰: 실패해도 말이 없던 곳)
      setChipError(errorText(e, '처리하지 못했습니다. 잠시 뒤 다시 해 주세요.'));
    } finally {
      setBusy(false);
    }
  };
  const submit = async (pickUnit: LeaveUnitPick = unit) => {
    if (!selected.length || busy) return;
    if (pickUnit !== 'full' && selected.length !== 1) return;
    setError(null);
    if (!(await confirmIfNeeded(selfId ?? undefined, selected))) return;
    setBusy(true);
    setBusyUnit(pickUnit === 'comp' ? null : pickUnit);
    const done: string[] = [];
    const ids: string[] = [];
    try {
      for (const date of selected) {
        const r = await post<{ request: { id: string } }>('/api/leave/requests', { date, unit: pickUnit, ...(memo.trim() ? { memo: memo.trim() } : {}) });
        done.push(date);
        ids.push(r.request.id);
      }
      await refresh();
      if (role === 'staff') nav('/me/done', { state: { dates: done, unit: pickUnit, ids } });
      else {
        toast('접수했습니다.');
        setSelected([]);
        setMemo('');
      }
    } catch (e) {
      setError(`${done.length ? `${done.map((d) => shortDate(d)).join(', ')}은(는) 접수됐지만 ` : ''}${errorText(e, '신청하지 못했습니다.')}`);
      setSelected((p) => p.filter((d) => !done.includes(d)));
      await refresh();
    } finally {
      setBusy(false);
      setBusyUnit(null);
    }
  };

  return (
    <main className="page calendar-page">
      <CalendarLegend filter={filter} onFilter={setFilter} threshold={threshold} />
      <MonthGrid
        y={y}
        m={m}
        entries={allEntries}
        holidays={holidays}
        onDay={() => {}}
        onPick={(r) => {
          const req = mine.data?.requests.find((x) => x.leave_date === r.leave_date && x.unit === r.unit && (x.status === 'pending' || x.status === 'approved'));
          setChipError(null);
          setChipReq(req ? { req, ...(r.proxyLabel ? { proxyLabel: r.proxyLabel } : {}) } : null);
        }}
        ownChip={(r) => r.mine === true}
        threshold={threshold}
        filter={filter}
        pick={canApplySelf ? {
          selected,
          blocked: blockDay,
          onSelect: (days) => setSelected(days.filter((d) => !blockDay(d))),
          ...(quick ? { onDone: (days: string[]) => { if (days.some((d) => !blockDay(d))) { setError(null); setApplyOpen(true); } } } : {}),
        } : undefined}
        nav={(
          <div className="cal-toolbar">
            <MonthNav y={y} m={m} offset={offset} setOffset={shift} endYear={endYear} />
          </div>
        )}
      />
      {chipReq && (
        <div className="leave-apply card" role="region" aria-label="내 연차">
          <span>
            {shortDate(chipReq.req.leave_date)} {UNIT_LABEL[chipReq.req.unit] ?? chipReq.req.unit} · {chipReq.req.statusLabel}
            {chipReq.proxyLabel ? ` · ${chipReq.proxyLabel}` : ''}
          </span>
          {chipReq.req.cancellableBySelf && (
            <button type="button" className="btn" disabled={busy} onClick={() => void chipAction('cancel')}>신청 취소</button>
          )}
          {chipReq.req.cancelRequestable && (
            <button type="button" className="btn" disabled={busy} onClick={() => void chipAction('request')}>취소 요청</button>
          )}
          {!chipReq.req.cancellableBySelf && !chipReq.req.cancelRequestable && (
            <span className="small sub">{chipReq.req.cancel_requested_at ? '취소 요청을 보냈어요. 원장님이 처리합니다.' : '지난 연차는 원장님만 바꿀 수 있어요.'}</span>
          )}
          {chipError && <div className="memo" role="alert">{chipError}</div>}
        </div>
      )}
      {quick && canApplySelf && applyOpen && selected.length > 0 && (dialog ?? (
        <LeaveApplyDialog
          dates={selected}
          memo={memo}
          onMemo={setMemo}
          onApply={(u) => void submit(u)}
          onClose={closeApply}
          busy={busy}
          busyUnit={busyUnit}
          error={error}
        />
      ))}
      {!quick && canApplySelf && selected.length > 0 && (
        <div className="leave-apply card" role="region" aria-label="연차 신청">
          <div className="seg" role="group" aria-label="종류">
            {([
              ['full', '연차'],
              ['half_am', '오전 반차'],
              ['half_pm', '오후 반차'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={unit === id ? 'on' : ''}
                aria-pressed={unit === id}
                disabled={id !== 'full' && selected.length !== 1}
                onClick={() => setUnit(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <input className="input" aria-label="사유" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="사유(선택)" maxLength={200} style={{ maxWidth: 220 }} />
          {error && <div className="memo" role="alert">{error}</div>}
          {dialog}
          <button type="button" className="btn primary" disabled={busy || (unit !== 'full' && selected.length !== 1)} onClick={() => void submit()}>
            {busy ? '신청 중…' : '신청'}
          </button>
        </div>
      )}
    </main>
  );
}

/** 중간관리자(/calendar/manage) 대상 목록 한 줄 */
/** /api/leave/proxy/staff 한 줄: 대상 고르기에 필요한 것만(leave_target = 연차 없음·단시간이 아닌 재직자, 서버가 판단) */
interface ProxyTarget { id: string; name: string; job_title: string; leave_target: boolean; compensatory_half_day_eligible: boolean }
interface ProxyRequestRow { id: string; staff_id: string; name: string; leave_date: string; unit: string; unitLabel: string; statusLabel: string }
interface ProxyAvailability { ok: boolean; reasons: string[]; shortfall: { minutes: number; text: string } | null }

/**
 * 중간관리자 화면(리뷰 수정 1차 PR-2, 2026-11-26 Q1·Q2): 연차달력과 같은 달력 + 직원 고르기 + 대리 신청(대기)·보상반차.
 * 다른 직원은 '신청 가능 여부·부족분'만 받는다(잔여·내역·사유 없음). 본인이 넣은 확정 전 대리 건은 여기서 취소.
 * 메뉴·권한은 서버(me.account.leaveManager — 원장님이 지정한 직원의 개인 로그인, 어느 기기든 2026-12-01)가 정한다.
 * 2026-12-01 원장님: "중간관리자 들어가서 → 다른사람이름 고르면 그사람 이름으로 달력에서 클릭하는식으로"
 *   / "보상반차는 한번에 여러입력하니 보상반차 버튼을 켜면 날짜 클릭시 이름 고를수있게".
 * - 보상반차 꺼짐: 대상 직원을 고른 뒤 달력에서 누르거나 끌면 직원 화면과 같은 신청 창(대상 이름·신청 가능 여부, 종류 버튼이 곧 신청).
 * - 보상반차 켜짐(입력 권한자만): 대상을 미리 고르지 않고 날짜 하나를 누르면 대상 여러 명을 체크해 넣는 창. 사람마다 POST /api/compensatory.
 */
export function ManageLeave() {
  const meQ = useMe();
  const me = meQ.data?.account;
  const allowed = me?.role === 'staff' && me.leaveManager === true;
  const [offset, setOffset] = useState(0);
  const [filter, setFilter] = useState<CalFilter>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [memo, setMemo] = useState('');
  const [target, setTarget] = useState('');
  const [compMode, setCompMode] = useState(false);
  const [applyOpen, setApplyOpen] = useState(false);
  const [busyUnit, setBusyUnit] = useState<ApplyUnit | null>(null);
  const [compChecked, setCompChecked] = useState<Set<string>>(new Set());
  const [compResults, setCompResults] = useState<CompResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [compEdit, setCompEdit] = useState<CompEditTarget | null>(null);
  const endYear = useCalendarEndYear();
  const { y, m, span, leave, holidays, threshold } = useLeaveMonth(offset);
  const today = seoulToday();
  const peopleQ = useQuery<{ staff: ProxyTarget[] }>({ queryKey: ['proxy-staff'], queryFn: () => get('/api/leave/proxy/staff'), enabled: allowed });
  const compQ = useQuery<{ canEdit: boolean }>({ queryKey: ['compensatory-can', today], queryFn: () => get(`/api/compensatory?from=${today}&to=${today}`), enabled: allowed });
  const mineQ = useQuery<{ requests: ProxyRequestRow[] }>({ queryKey: ['proxy-requests'], queryFn: () => get('/api/leave/proxy/requests'), enabled: allowed });
  // 보이는 달의 보상반차 id(2026-12-01 원장님: 중간관리자 달력에서 보상반차 수정·취소). 기존 목록 API 를 그대로 쓴다(입력 권한자만 전체를 받음)
  const compListQ = useQuery<{ entries: { id: string; staffId: string; name: string; day: string }[]; canEdit: boolean }>({
    queryKey: ['compensatory', span.from, span.to],
    queryFn: () => get(`/api/compensatory?from=${span.from}&to=${span.to}`),
    enabled: allowed,
  });
  const sortedSel = [...selected].sort();
  const leaveOpen = applyOpen && !compMode && !!target && sortedSel.length > 0;
  // 신청 가능 여부: 종일(여러 날이면 이것만)과 반차(하루일 때)를 따로 본다 — 종일은 모자라도 반차는 될 수 있다
  const availOf = (unit: ApplyUnit, on: boolean) => ({
    queryKey: ['proxy-availability', target, sortedSel.join(','), unit],
    queryFn: () => get<ProxyAvailability>(`/api/leave/proxy/availability?staffId=${target}&dates=${sortedSel.join(',')}&unit=${unit}`),
    enabled: allowed && leaveOpen && sortedSel.length <= 31 && on,
  });
  const fullQ = useQuery(availOf('full', true));
  const halfQ = useQuery(availOf('half_am', sortedSel.length === 1));
  const { confirmIfNeeded, dialog } = useCompLeaveConfirm();
  const qc = useQueryClient();
  const toast = useToast();

  if (meQ.isLoading || leave.isLoading) return <Loading />;
  if (!allowed) {
    return (
      <main className="page">
        <div className="card">중간관리자 화면은 원장님이 지정한 중간관리자가 개인 로그인했을 때만 열립니다.</div>
      </main>
    );
  }
  const closed = closedDayNames([...holidays.values()]);
  // 보상반차 칩에 id 를 붙여 누를 수 있게(입력 권한자만). 활성 보상반차는 한 직원·한 주에 하나라 직원+날짜로 맞춘다
  const compIds = new Map(compListQ.data?.canEdit ? compListQ.data.entries.map((c) => [`${c.staffId}|${c.day}`, c.id] as const) : []);
  const allEntries: CalEntry[] = (leave.data?.days ?? []).map((e) => {
    const compId = e.unit === 'comp_am' && e.staffId ? compIds.get(`${e.staffId}|${String(e.leave_date).slice(0, 10)}`) : undefined;
    return compId ? { ...e, compId } : e;
  });
  const people = (peopleQ.data?.staff ?? []).filter((s) => s.leave_target && s.id !== me?.staffId);
  // 보상반차 대상: /compensatory 의 '날짜 넣기'와 같은 목록(본인 포함)
  const compPeople = (peopleQ.data?.staff ?? []).filter((s) => s.compensatory_half_day_eligible).map((s) => ({ id: s.id, name: s.name }));
  const canComp = compQ.data?.canEdit === true;
  const comp = canComp && compMode;
  const targetName = people.find((s) => s.id === target)?.name ?? '';
  const usedOn = (day: string) => allEntries.some((e) => e.leave_date === day && e.staffId === target && e.unit !== 'comp_am');
  const blockDay = (day: string) =>
    proxyDayBlocked({ day, today, inMonth: inMonth(day, y, m), closed: closed.has(day), sunday: dow(day) === 0, used: usedOn(day) });
  // 보상반차: 월~금만(서버도 같은 규칙). 지난 날·달 밖·휴진·공휴일은 고를 수 없다. 나머지(자격·이미 있음)는 서버가 사람마다 알려 준다
  const compBlockDay = (day: string) =>
    proxyDayBlocked({ day, today, inMonth: inMonth(day, y, m), closed: closed.has(day), sunday: dow(day) === 0 || dow(day) === 6, used: false });
  const clearPick = () => {
    setApplyOpen(false);
    setSelected([]);
    setError(null);
    setMemo('');
    setCompChecked(new Set());
    setCompResults([]);
  };
  const shift = (f: (o: number) => number) => {
    setOffset(f);
    clearPick();
  };
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['leave-cal'] });
    await qc.invalidateQueries({ queryKey: ['proxy-requests'] });
    await qc.invalidateQueries({ queryKey: ['proxy-availability'] });
  };
  const cancelProxy = async (row: ProxyRequestRow) => {
    setListError(null);
    try {
      await post(`/api/leave/requests/${row.id}/cancel`);
      toast(`${row.name} ${shortDate(row.leave_date)} 대리 신청을 취소했습니다.`);
      await refresh();
    } catch (e) {
      setListError(errorText(e, '취소하지 못했습니다.'));
    }
  };
  const submit = async (unit: ApplyUnit) => {
    if (!selected.length || busy || !target) return;
    if (unit !== 'full' && selected.length !== 1) return;
    setError(null);
    if (!(await confirmIfNeeded(target, selected))) return;
    setBusy(true);
    setBusyUnit(unit);
    const done: string[] = [];
    try {
      for (const date of selected) {
        await post('/api/leave/requests', { staffId: target, date, unit, ...(memo.trim() ? { memo: memo.trim() } : {}) });
        done.push(date);
      }
      toast(`${targetName} ${done.map((d) => shortDate(d)).join(', ')} ${UNIT_LABEL[unit]} 대리 신청을 접수했습니다. 원장님 승인 대기입니다.`);
      clearPick();
      await refresh();
    } catch (e) {
      setError(`${done.length ? `${done.map((d) => shortDate(d)).join(', ')}은(는) 접수됐지만 ` : ''}${errorText(e, '신청하지 못했습니다.')}`);
      setSelected((p) => p.filter((d) => !done.includes(d)));
      await refresh();
    } finally {
      setBusy(false);
      setBusyUnit(null);
    }
  };
  const saveComp = async () => {
    const day = selected[0];
    if (!day || busy || compChecked.size === 0) return;
    setBusy(true);
    const results: CompResult[] = compResults.filter((r) => r.ok);
    try {
      for (const p of compPeople.filter((x) => compChecked.has(x.id))) {
        try {
          await post('/api/compensatory', { staffId: p.id, day });
          results.push({ staffId: p.id, name: p.name, ok: true, message: '' });
        } catch (e) {
          results.push({ staffId: p.id, name: p.name, ok: false, message: errorText(e, '넣지 못했습니다.') });
        }
      }
    } finally {
      setBusy(false);
    }
    await qc.invalidateQueries({ queryKey: ['leave-cal'] });
    await qc.invalidateQueries({ queryKey: ['compensatory'] });
    const failed = results.filter((r) => !r.ok);
    const ok = results.filter((r) => r.ok);
    if (failed.length === 0) {
      toast(`${shortDate(day)} 보상반차를 넣었습니다: ${ok.map((r) => r.name).join(', ')}`);
      clearPick();
      return;
    }
    // 일부·전부 실패: 창을 닫지 않고 사람마다 결과를 남긴다. 들어간 사람은 체크를 풀어 다시 눌러도 두 번 넣지 않는다
    setCompResults(results);
    setCompChecked(new Set(failed.map((r) => r.staffId)));
  };
  const toggleComp = (id: string) =>
    setCompChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const full = fullQ.data;
  const half = halfQ.data;
  const availability = leaveOpen
    ? (() => {
        const many = sortedSel.length > 1;
        const loading = fullQ.isLoading || (!many && halfQ.isLoading);
        const fullOk = full?.ok ?? null;
        const halfOk = many ? null : (half?.ok ?? null);
        const why = (a: ProxyAvailability | undefined) => `${a?.shortfall ? ` · ${a.shortfall.text} 모자람` : ''}${a?.reasons.length ? ` (${a.reasons.join(' ')})` : ''}`;
        const blockedUnits: ApplyUnit[] = [...(fullOk === false ? ['full' as const] : []), ...(halfOk === false ? ['half_am' as const, 'half_pm' as const] : [])];
        const text = fullOk === false && halfOk === true
          ? `종일은 신청할 수 없음${why(full)} · 반차는 신청 가능`
          : fullOk === false
            ? `신청할 수 없음${why(full)}`
            : fullOk === true ? '신청 가능' : '';
        return { loading, text, blockedUnits };
      })()
    : undefined;
  return (
    <main className="page calendar-page">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <h1 className="title-l" style={{ margin: 0 }}>중간관리자</h1>
        <label className="row" style={{ gap: 8 }}>
          대상
          <select className="input" aria-label="대상 직원" value={target} disabled={comp} onChange={(e) => { setTarget(e.target.value); clearPick(); }} style={{ width: 'auto' }}>
            <option value="">선택</option>
            {people.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        {canComp && (
          <button type="button" className={`btn ${comp ? 'primary' : 'secondary'}`} aria-label="보상반차 입력" aria-pressed={comp} onClick={() => { setCompMode((v) => !v); clearPick(); }}>
            보상반차
          </button>
        )}
        {canComp && <Link className="btn text" to="/compensatory" data-comp-list-link>넣은 보상반차 목록</Link>}
        <span className="small sub">대리 신청은 원장님 승인 대기로 들어갑니다. 다른 직원의 잔여·사유는 보이지 않고 신청 가능 여부만 알려 드려요.</span>
      </div>
      <CalendarLegend filter={filter} onFilter={setFilter} threshold={threshold} />
      <div className="manage-bar" data-manage-bar aria-live="polite">
        {comp ? (
          <><b className="manage-who" data-manage-mode="comp">보상반차 입력 켜짐</b><span className="small sub">날짜를 누르고 직원을 고르세요(오전 반차).</span></>
        ) : target ? (
          <><b className="manage-who" data-manage-target={target}>{targetName}</b><span className="small sub">님 연차 · 날짜를 누르거나 끌어서 고르세요.</span></>
        ) : (
          <span className="small sub">대상 직원을 고르면 달력에서 날짜를 고를 수 있어요.</span>
        )}
      </div>
      <MonthGrid
        y={y}
        m={m}
        entries={allEntries}
        holidays={holidays}
        onDay={() => {}}
        // 보상반차 칩(id 가 있는 것)을 누르면 취소·날짜 바꾸기 창. 칩은 버튼이라 날짜 고르기(끌기)를 시작하지 않는다
        onPick={(r) => {
          if (r.compId) setCompEdit({ id: r.compId, name: r.name, day: String(r.leave_date).slice(0, 10) });
        }}
        ownChip={(r) => !!r.compId}
        threshold={threshold}
        filter={filter}
        pick={comp
          ? { selected, blocked: compBlockDay, single: true, onSelect: (days) => setSelected(days.filter((d) => !compBlockDay(d)).slice(0, 1)), onDone: (days) => { if (days.some((d) => !compBlockDay(d))) { setCompResults([]); setCompChecked(new Set()); setApplyOpen(true); } } }
          : target
            ? { selected, blocked: blockDay, onSelect: (days) => setSelected(days.filter((d) => !blockDay(d))), onDone: (days) => { if (days.some((d) => !blockDay(d))) { setError(null); setApplyOpen(true); } } }
            : undefined}
        nav={(
          <div className="cal-toolbar">
            <MonthNav y={y} m={m} offset={offset} setOffset={shift} endYear={endYear} />
          </div>
        )}
      />
      {leaveOpen && (dialog ?? (
        <LeaveApplyDialog
          who={targetName}
          dates={selected}
          memo={memo}
          onMemo={setMemo}
          onApply={(u) => void submit(u)}
          onClose={clearPick}
          busy={busy}
          busyUnit={busyUnit}
          error={error}
          availability={availability}
        />
      ))}
      {compEdit && <CompEditDialog target={compEdit} closed={(d) => closed.has(d)} onClose={() => setCompEdit(null)} />}
      {comp && applyOpen && selected[0] && (
        <CompPeopleDialog
          day={selected[0]}
          people={compPeople}
          checked={compChecked}
          onToggle={toggleComp}
          onSave={() => void saveComp()}
          onClose={clearPick}
          busy={busy}
          results={compResults}
        />
      )}
      <section className="card stack" aria-label="내가 넣은 확정 전 건">
        <h2 className="card-title" style={{ margin: 0 }}>내가 넣은 대리 신청(확정 전)</h2>
        {(mineQ.data?.requests ?? []).length === 0 && <span className="small sub">확정 전 대리 신청이 없습니다.</span>}
        {(mineQ.data?.requests ?? []).map((r) => (
          <div key={r.id} className="row between">
            <span>{r.name} · {shortDate(r.leave_date)} {r.unitLabel} · {r.statusLabel}</span>
            <button type="button" className="btn secondary" onClick={() => void cancelProxy(r)}>확정 전 취소</button>
          </div>
        ))}
        {listError && <div className="memo" role="alert">{listError}</div>}
      </section>
    </main>
  );
}

// ─── 원장: 연차 달력 + 승인(2026-10-24 원장님 — 승인 대기함과 연차 달력을 한 화면으로) ───
type OwnerEntry = CalEntry & { req?: Pending };

function OwnerLeaveCalendar() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const show = (['pending', 'list'].includes(params.get('show') ?? '') ? params.get('show') : 'all') as Show;
  const setShow = (v: Show) => setParams(v === 'all' ? {} : { show: v }, { replace: true });
  const [offset, setOffset] = useState(0);
  const [day, setDay] = useState<string | null>(null);
  const [open, setOpen] = useState<Pending | null>(null);
  // 원장 취소·변경 창(확정 칩·그날 목록·신청 창·직원 취소 요청에서 연다)
  const [cancelT, setCancelT] = useState<OwnerLeaveTarget | null>(null);
  const [filter, setFilter] = useState<CalFilter>('all');
  const endYear = useCalendarEndYear();
  const { y, m, span, leave, holidays, threshold } = useLeaveMonth(offset);
  const inbox = useQuery<{ pending: Pending[]; stalePendingCount?: number; cancelRequests?: CancelRequestRow[] }>({ queryKey: ['inbox'], queryFn: () => get('/api/leave/inbox') });
  const dentweb = useQuery(dentwebStatusQuery(() => get<{ items: DentwebItem[]; sync?: DentwebSync }>('/api/leave/dentweb-status')));
  useDentwebStatusFocus(dentweb.refetch);
  const dentwebMap = useMemo(() => dentwebLabelMap(dentweb.data?.items ?? []), [dentweb.data]);
  const failedDates = useMemo(() => syncFailedDates(dentweb.data?.sync), [dentweb.data]);
  const markOf = (r: CalEntry) => lookupDentweb(dentwebMap, r.leave_date, r.name, r.unit);
  // 제목은 자료를 기다리기 전에 둔다. 직원 화면만 이 머리글을 빼 둔다.
  if (leave.isLoading || inbox.isLoading) {
    return (
      <>
        <Header title="연차 달력" />
        <main className="page calendar-page">
          <h1 className="title-l">연차 달력 · 승인</h1>
          <Loading />
        </main>
      </>
    );
  }
  const pendingAll = inbox.data?.pending ?? [];
  const pendingMonth = pendingAll.filter((p) => p.leave_date >= span.from && p.leave_date <= span.to);
  const approved = (leave.data?.days ?? []).filter((r) => r.status === 'approved');
  const pendingEntries: OwnerEntry[] = pendingMonth.map((p) => ({ leave_date: p.leave_date, name: p.name, unit: p.unit, status: 'pending', req: p }));
  const entries: OwnerEntry[] = show === 'pending' ? pendingEntries : [...approved, ...pendingEntries];
  // 다른 달에 있는 대기 건 바로가기
  const base = parseIso(seoulToday());
  const byMonth = new Map<number, number>();
  for (const p of pendingAll) {
    const d = parseIso(p.leave_date);
    const off = (d.y * 12 + d.m) - (base.y * 12 + base.m);
    const bounds = calendarOffsetBounds(base, endYear);
    if (off >= bounds.min && off <= bounds.max) byMonth.set(off, (byMonth.get(off) ?? 0) + 1);
  }
  const sameDay = (r: Pending) => [...approved, ...pendingEntries].filter((e) => e.leave_date === r.leave_date && e.name !== r.name);

  const monthJumps = [...byMonth.entries()].filter(([off]) => off !== offset).sort((a, b) => a[0] - b[0]);

  return (
    <>
      <Header title="연차 달력" />
      <main className="page calendar-page">
        <div>
          <h1 className="title-l">연차 달력 · 승인</h1>
          <button className="btn text" onClick={() => nav('/compensatory')}>보상반차</button>
          <div className="sub">승인 대기 <b>{pendingAll.length}건</b> · 점선 이름을 누르면 승인, 확정 이름을 누르면 취소·변경할 수 있어요</div>
          <SyncFailLine sync={dentweb.data?.sync} />
          {(inbox.data?.stalePendingCount ?? 0) > 0 && (
            <p className="small" role="note" data-stale-pending>
              <span className="dot amber" /> 날짜 지난 미확정 {inbox.data!.stalePendingCount}건 — 달력의 점선 이름이나 목록으로 보기에서 승인하거나 취소하세요.
            </p>
          )}
          <OwnerCancelRequests rows={inbox.data?.cancelRequests ?? []} onCancel={setCancelT} />
        </div>
        <ClinicDayWarning />
        <div className="seg" role="tablist" aria-label="보기">
          <button className={show === 'all' ? 'on' : ''} onClick={() => setShow('all')}>달력</button>
          <button className={show === 'pending' ? 'on' : ''} onClick={() => setShow('pending')}>승인 대기만 보기</button>
          <button className={show === 'list' ? 'on' : ''} onClick={() => setShow('list')}>목록으로 보기</button>
        </div>
        {show === 'list' ? (
          /* 목록은 달과 무관한 전체 내역이라 연·월 이동을 두지 않는다. 일자별·사람별은 주소(show=list&by=person&staff=)에 둔다 */
          <Inbox />
        ) : (
          <>
            <CalendarLegend filter={filter} onFilter={setFilter} threshold={threshold} />
            <MonthGrid
              y={y}
              m={m}
              entries={entries}
              holidays={holidays}
              onDay={setDay}
              onPick={(r) => {
                if (r.req) setOpen(r.req);
                else if (r.requestId && r.staffId) setCancelT({ id: r.requestId, staffId: r.staffId, name: r.name, leave_date: r.leave_date, unit: r.unit, status: r.status });
                else if (r.compId && r.staffId) setCancelT({ id: r.compId, staffId: r.staffId, name: r.name, leave_date: r.leave_date, unit: 'comp_am', status: 'approved' });
              }}
              ownChip={(r) => !!r.req || !!r.requestId || !!r.compId}
              threshold={threshold}
              filter={filter}
              markOf={markOf}
              failedDates={failedDates}
              nav={(
                <div className="cal-toolbar">
                  {monthJumps.length > 0 && (
                    <div className="chips">
                      {monthJumps.map(([off, n]) => {
                        const t = shiftMonth(base.y, base.m, off);
                        const sameYear = t.y === y;
                        return <button key={off} type="button" className="chip" onClick={() => setOffset(off)}>{sameYear ? `${t.m}월` : `${t.y}년 ${t.m}월`} 대기 {n}건 →</button>;
                      })}
                    </div>
                  )}
                  <MonthNav y={y} m={m} offset={offset} setOffset={setOffset} endYear={endYear} />
                </div>
              )}
            />
          </>
        )}
      </main>
      {day && !open && !cancelT && (
        <DayDetail
          day={day}
          list={entries.filter((r) => r.leave_date === day)}
          onClose={() => setDay(null)}
          threshold={threshold}
          renderRow={(r) =>
            r.req ? (
              <button className="btn secondary" onClick={() => setOpen(r.req!)}>신청 중 · {UNIT_LABEL[r.unit]} 열기</button>
            ) : (
              <span className="row" style={{ gap: 8, alignItems: 'center' }}>
                <span className="stack" style={{ gap: 2, alignItems: 'flex-end' }}>
                  <span className="badge">확정 · {UNIT_LABEL[r.unit]}</span>
                  {markOf(r) ? <span className="dentweb-mark">{markOf(r)}</span> : null}
                </span>
                {r.requestId && r.staffId && r.unit !== 'comp_am' && (
                  <button
                    type="button"
                    className="btn secondary"
                    data-owner-cancel={r.requestId}
                    onClick={() => setCancelT({ id: r.requestId!, staffId: r.staffId!, name: r.name, leave_date: r.leave_date, unit: r.unit, status: r.status })}
                  >
                    취소·변경
                  </button>
                )}
                {r.compId && r.staffId && r.unit === 'comp_am' && (
                  <button
                    type="button"
                    className="btn secondary"
                    data-owner-cancel={r.compId}
                    onClick={() => setCancelT({ id: r.compId!, staffId: r.staffId!, name: r.name, leave_date: r.leave_date, unit: 'comp_am', status: 'approved' })}
                  >
                    취소
                  </button>
                )}
              </span>
            )
          }
        />
      )}
      {open && (
        <RequestDetail
          p={open}
          others={sameDay(open)}
          threshold={threshold}
          onClose={() => setOpen(null)}
          onCancel={() => {
            setCancelT({ id: open.id, staffId: open.staff_id, name: open.name, leave_date: open.leave_date, unit: open.unit, status: 'pending' });
            setOpen(null);
          }}
        />
      )}
      {cancelT && <OwnerLeaveDialog target={cancelT} onClose={() => setCancelT(null)} />}
    </>
  );
}

interface CancelRequestRow { id: string; staff_id: string; name: string; leave_date: string; unit: string; unitLabel: string; cancel_requested_at: string }

/** 직원이 남긴 확정 연차 '취소 요청'(리뷰 수정 1차 PR-2). 원장: 사유를 적어 취소(원장 취소 경로) 또는 그대로 두기 */
function OwnerCancelRequests({ rows, onCancel }: { rows: CancelRequestRow[]; onCancel: (t: OwnerLeaveTarget) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  if (rows.length === 0) return null;
  const run = async (f: () => Promise<unknown>, msg: string) => {
    setError(null);
    try {
      await f();
      toast(msg);
      await qc.invalidateQueries();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section className="card stack" aria-label="취소 요청">
      <b>직원 취소 요청 {rows.length}건</b>
      {rows.map((r) => (
        <div key={r.id} className="row between">
          <span>{r.name} · {shortDate(r.leave_date)} {r.unitLabel}</span>
          <span className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn secondary"
              data-owner-cancel={r.id}
              onClick={() => onCancel({ id: r.id, staffId: r.staff_id, name: r.name, leave_date: r.leave_date, unit: r.unit, status: 'approved' })}
            >
              취소하기
            </button>
            <button type="button" className="btn text" onClick={() => void run(() => post(`/api/leave/requests/${r.id}/cancel-request/dismiss`), '취소 요청을 그대로 두었습니다(확정 유지).')}>
              그대로 두기
            </button>
          </span>
        </div>
      ))}
      {error && <div className="memo white" role="alert">{error}</div>}
    </section>
  );
}

/** 예약표 기록 실패가 있을 때만 한 줄. 없으면 아무것도 그리지 않는다 */
export function SyncFailLine({ sync }: { sync?: DentwebSync | null }) {
  const text = syncFailText(sync);
  if (!text) return null;
  return <p className="sync-fail-line">{text}</p>;
}

/** 신청 한 건: 사유(원장·데스크만)·신청 가능 연차·같은 날 쉬는 사람 + 승인 / 시기 변경 요청('거절'은 법상 없음 — 제60조 ⑤) */
function RequestDetail({ p, others, threshold, onClose, onCancel }: { p: Pending; others: CalEntry[]; threshold: number; onClose: () => void; onCancel: () => void }) {
  const [mode, setMode] = useState<'view' | 'resch'>('view');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const sl = p.staffLeave;
  const run = async (f: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      toast(msg);
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      const details = (e as { details?: { problems?: { message: string }[] } }).details;
      setError(`${(e as Error).message}${details?.problems ? ` (${details.problems.map((x) => x.message).join(' / ')})` : ''}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose}>
      <h2 className="title-m">{p.name} · {shortDate(p.leave_date)} {p.unitLabel}</h2>
      {mode === 'view' ? (
        <>
          <div className="stack" style={{ gap: 6 }}>
            <span className="caption">신청 {dateTime(p.requested_at)}{p.proxyLabel ? ` · ${p.proxyLabel}` : p.channelLabel !== '본인' ? ` · ${p.channelLabel} 신청` : ''}{p.overdue ? ` · ${p.waitingDays}일째 대기` : ''}</span>
            {'available' in sl && sl.available && <span className="small">신청 뒤 남는 신청 가능 연차 {sl.available.text}</span>}
            {'error' in sl && <div className="memo white">{sl.error}</div>}
            <div className="memo white">사유: {p.memo ? p.memo : '적지 않음'}</div>
            <OthersOnDay day={p.leave_date} list={others} threshold={threshold} tail="승인은 그대로 할 수 있어요." />
          </div>
          {error && <div className="memo white">{error}</div>}
          <div className="actions">
            {/* 지난 미확정 건은 '승인'과 '취소'(권한표 B '미확정·지난: 확정 또는 취소'). 미래 미확정 건도 원장은 취소할 수 있다 */}
            <button className="btn" style={{ whiteSpace: 'nowrap' }} disabled={busy} data-owner-cancel={p.id} onClick={onCancel}>취소</button>
            {p.leave_date >= seoulToday() && <button className="btn" style={{ whiteSpace: 'nowrap' }} disabled={busy} onClick={() => setMode('resch')}>시기 변경 요청</button>}
            <button className="btn primary" disabled={busy} onClick={() => run(() => post('/api/leave/approve', { ids: [p.id] }), `${p.name} ${shortDate(p.leave_date)} 연차를 승인했습니다.`)}>승인</button>
          </div>
          <span className="small sub">연차는 거절할 수 없어요. 진료에 큰 지장이 있을 때만 시기 변경을 요청합니다(근로기준법 제60조 ⑤).</span>
        </>
      ) : (
        <>
          <p className="sub" style={{ margin: 0 }}>사유는 직원 홈에 그대로 보입니다.</p>
          <div className="chips">
            {PRESETS.map((t) => (
              <button key={t} className={`chip ${reason === t ? 'on' : ''}`} style={{ fontSize: 14 }} onClick={() => setReason(t)}>{t}</button>
            ))}
          </div>
          <textarea className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="사유를 적어 주세요(필수)" maxLength={300} />
          {error && <div className="memo white">{error}</div>}
          <div className="actions">
            <button className="btn" onClick={() => setMode('view')}>돌아가기</button>
            <button className="btn primary" disabled={!reason.trim() || busy} onClick={() => run(() => post(`/api/leave/requests/${p.id}/reschedule`, { reason }), '시기 변경 요청을 보냈습니다. 직원 홈에 사유가 표시됩니다.')}>요청 보내기</button>
          </div>
        </>
      )}
    </Modal>
  );
}

// ─── 신청 전에 '이날 누가 쉬나' 보기(2026-10-24 UX 점검: 원장 결정 전에 직원끼리 조율) ───
/** 기간 안 연차(확정 + 신청 중)를 날짜별로. 달력과 같은 공개 범위(이름·종일/반차만) */
export function useLeaveByDay(from: string, to: string, exceptName?: string | null) {
  const q = useQuery<CalResponse>({
    queryKey: ['leave-cal-range', from, to],
    queryFn: () => get(`/api/leave/calendar?from=${from}&to=${to}`),
    placeholderData: keepPreviousData,
  });
  const byDay = new Map<string, CalEntry[]>();
  for (const r of q.data?.days ?? []) {
    if (exceptName && r.name === exceptName) continue;
    byDay.set(r.leave_date, [...(byDay.get(r.leave_date) ?? []), r]);
  }
  return { byDay, threshold: q.data?.noticeThreshold ?? DEFAULT_NOTICE };
}

/**
 * 그날 이미 쉬는 사람(본인 제외). 이번 신청까지 합쳐 기준 인원 이상이면 '안내'(막지 않음, 2026-10-24 원장님).
 * "안내 · 11.3(화) 이 날 이미 1명이 쉽니다: 최별(종일). 신청은 그대로 할 수 있어요."
 */
export function OthersOnDay({ day, list, threshold = DEFAULT_NOTICE, tail = '신청은 그대로 할 수 있어요.', selfExempt = false }: { day: string; list: CalEntry[]; threshold?: number; tail?: string; selfExempt?: boolean }) {
  const n = peopleCount(list);
  const shown = new Set(list.map((r) => r.name)).size;
  if (!shown) return <span className="caption">{shortDate(day)} 쉬는 사람 없음</span>;
  const names = list.map((r) => `${r.name}(${UNIT_LABEL[r.unit] ?? r.unit}${r.status === 'pending' ? '·신청 중' : ''})`).join(', ');
  // 신청하는 사람이 겹침 알림 제외면 안내 없음. 이미 쉬는 사람 중 제외 직원은 n에 안 들어간다
  if (!selfExempt && n > 0 && n + 1 >= threshold) {
    return (
      <div className="memo white others-day notice" role="note">
        <span className="dot amber" /> <b>안내</b> · {shortDate(day)} 이 날 이미 {n}명이 쉽니다: {names}. {tail}
      </div>
    );
  }
  return <div className="memo white others-day">{shortDate(day)} 쉬는 사람 {shown}명: {names}</div>;
}
