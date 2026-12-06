// 덴트웹 예약표에 쓸 연차·보상반차 표시. 앱은 호스트의 leave-marks(127.0.0.1:5089)에 닿지 못한다.
// 그래서 마운트 폴더의 파일만 갱신하고, 쓰기는 호스트 중계가 한다.
// 방향은 포털 → 덴트웹 하나. 덴트웹에서 고친 내용은 포털로 가져오지 않는다.
// 목록은 이벤트마다 끼워 넣지 않고, 부를 때마다 DB에서 다시 계산한다.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { addDays, d, Temporal, TIME_ZONE } from '@dental/engine';
import { sql } from 'kysely';
import type { AppDeps } from '../auth.ts';
import { inTx, type Trx } from '../db/index.ts';
import { todayOf } from '../time.ts';
import { canonicalWithoutStamp, unchangedApartFromStamp, writeJsonAtomic } from './atomicJson.ts';

export const LEAVE_SYNC_VERSION = 1;
export const MARK_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
export const STAFF_NAME_MAX = 40;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hasControlChar(name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

export const LEAVE_MARK_KIND = {
  full: '연차',
  half_am: '오전반차',
  half_pm: '오후반차',
  compensatory: '보상반차',
} as const;

export type LeaveMarkKind = (typeof LEAVE_MARK_KIND)[keyof typeof LEAVE_MARK_KIND];

export interface LeaveMark {
  id: string;
  date: string;
  kind: LeaveMarkKind;
  staff_name: string;
}

export interface LeaveMarkRow {
  id: string;
  date: string;
  unit: string;
  status: string;
  staffName: string;
}

export interface CompMarkRow {
  id: string;
  date: string;
  status: string;
  cancelReason: string | null;
  staffName: string;
}

export interface MarkSources {
  leaves: readonly LeaveMarkRow[];
  compensatory: readonly CompMarkRow[];
  /** YYYY-MM-DD. 공식 공휴일(kr_public_holiday)과 달력의 public_holiday */
  holidays: ReadonlySet<string>;
  /** YYYY-MM-DD. 휴진(clinic_closed) */
  closures: ReadonlySet<string>;
  /**
   * 포털이 토요일 진료로 적어 둔 날짜. 지금 달력에는 그 칸이 없어 보통 비어 있다.
   * 비어 있어도 토요일의 승인 연차·활성 보상반차는 넣는다.
   */
  saturdayClinic?: ReadonlySet<string>;
}

export interface MarkWindow {
  /** 포함. null이면 하한 없음 */
  start: string | null;
  /** 포함. null이면 상한 없음 */
  end: string | null;
}

const KIND_ORDER: LeaveMarkKind[] = ['연차', '오전반차', '오후반차', '보상반차'];

/** 달력에 보이는 직원 이름. 앞뒤 공백 없음, 1~40자, 제어 문자 없음 */
export function validStaffName(name: string): boolean {
  if (name.length < 1 || name.length > STAFF_NAME_MAX) return false;
  if (name !== name.trim()) return false;
  if (hasControlChar(name)) return false;
  return true;
}

export function leaveMarkId(uuid: string): string | null {
  return prefixedId('lr', uuid);
}

export function compMarkId(uuid: string): string | null {
  return prefixedId('ch', uuid);
}

function prefixedId(prefix: 'lr' | 'ch', uuid: string): string | null {
  if (!UUID_RE.test(uuid)) return null;
  const id = `${prefix}-${uuid.toLowerCase()}`;
  return MARK_ID_RE.test(id) ? id : null;
}

/**
 * 표시를 넣을 날. 월~금은 공휴일·휴진만 뺀다.
 * 토요일은 진료일 목록에 있거나, 그 날 승인 연차·활성 보상반차(confirmedMark)가 있으면 넣는다.
 * 공휴일·휴진인 토요일과 일요일은 넣지 않는다.
 */
export function isSyncClinicDay(
  iso: string,
  sources: Pick<MarkSources, 'holidays' | 'closures' | 'saturdayClinic'>,
  opts?: { confirmedMark?: boolean },
): boolean {
  let date;
  try {
    date = d(iso);
  } catch {
    return false;
  }
  if (sources.holidays.has(iso) || sources.closures.has(iso)) return false;
  if (date.dayOfWeek === 7) return false;
  if (date.dayOfWeek >= 1 && date.dayOfWeek <= 5) return true;
  if (date.dayOfWeek !== 6) return false;
  if (sources.saturdayClinic?.has(iso)) return true;
  return opts?.confirmedMark === true;
}

function inWindow(iso: string, window: MarkWindow): boolean {
  if (window.start !== null && iso < window.start) return false;
  if (window.end !== null && iso > window.end) return false;
  return true;
}

function kindOfUnit(unit: string): LeaveMarkKind | null {
  if (unit === 'full' || unit === 'half_am' || unit === 'half_pm') return LEAVE_MARK_KIND[unit];
  return null;
}

/**
 * 써야 할 표시를 통째로 만든다. 승인된 연차와 활성 보상반차만.
 * 취소·시기변경(승인 아님)·converted 보상반차·지난/범위 밖·휴진·공휴일·일요일은 빠진다.
 * 토요일은 진료일 정보가 없어도 승인·활성 건이면 넣는다.
 * 호출하는 쪽이 최신 행을 넘기면 되고, 이 함수는 그 행만 본다.
 */
export function buildLeaveMarks(sources: MarkSources, window: MarkWindow): LeaveMark[] {
  const byId = new Map<string, LeaveMark>();
  const clinic = { holidays: sources.holidays, closures: sources.closures, saturdayClinic: sources.saturdayClinic };
  const onClinicDay = (iso: string) => isSyncClinicDay(iso, clinic, { confirmedMark: true });
  for (const row of sources.leaves) {
    if (row.status !== 'approved') continue;
    const kind = kindOfUnit(row.unit);
    const id = leaveMarkId(row.id);
    if (!kind || !id || !validStaffName(row.staffName)) continue;
    if (!inWindow(row.date, window) || !onClinicDay(row.date)) continue;
    if (!byId.has(id)) byId.set(id, { id, date: row.date, kind, staff_name: row.staffName });
  }
  for (const row of sources.compensatory) {
    if (row.status !== 'active' || row.cancelReason === 'converted') continue;
    const id = compMarkId(row.id);
    if (!id || !validStaffName(row.staffName)) continue;
    if (!inWindow(row.date, window) || !onClinicDay(row.date)) continue;
    if (!byId.has(id)) byId.set(id, { id, date: row.date, kind: LEAVE_MARK_KIND.compensatory, staff_name: row.staffName });
  }
  return [...byId.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.staff_name.localeCompare(b.staff_name, 'ko') ||
      a.id.localeCompare(b.id),
  );
}

/** 오늘(서울)부터 historyDays일 전 ~ 어제. 양 끝 포함 */
export function historyRange(today: string, days: number): { range_start: string; range_end: string } {
  const date = d(today);
  return { range_start: addDays(date, -days).toString(), range_end: addDays(date, -1).toString() };
}

/** 서울 시각. 예: 2026-11-19T03:10:00.000+09:00 */
export function seoulStamp(now: Date): string {
  const z = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(TIME_ZONE);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${z.year}-${p(z.month)}-${p(z.day)}T${p(z.hour)}:${p(z.minute)}:${p(z.second)}.${p(z.millisecond, 3)}${z.offset}`;
}

export interface DesiredFile {
  version: typeof LEAVE_SYNC_VERSION;
  generated_at: string;
  marks: LeaveMark[];
}

export interface HistoryFile {
  version: typeof LEAVE_SYNC_VERSION;
  generated_at: string;
  range_start: string;
  range_end: string;
  marks: LeaveMark[];
}

export function desiredDocument(marks: LeaveMark[], now: Date): DesiredFile {
  return { version: LEAVE_SYNC_VERSION, generated_at: seoulStamp(now), marks };
}

export function historyDocument(marks: LeaveMark[], now: Date, range: { range_start: string; range_end: string }): HistoryFile {
  return { version: LEAVE_SYNC_VERSION, generated_at: seoulStamp(now), range_start: range.range_start, range_end: range.range_end, marks };
}

export interface ClosedDaysFile {
  version: typeof LEAVE_SYNC_VERSION;
  generated_at: string;
  dates: string[];
}

export interface ClosedDaySources {
  /** 오늘(서울) 포함. 이보다 앞은 뺀다 */
  today: string;
  /** core.kr_public_holiday */
  publicHolidays: readonly string[];
  /** core.calendar_day kind=public_holiday */
  calendarHolidays: readonly string[];
  /** core.calendar_day kind=clinic_closed */
  closures: readonly string[];
}

/** 토·일은 넣지 않는다. 중계가 토·일을 스스로 건너뛴다. */
export function isRelayWeekend(iso: string): boolean {
  try {
    const day = d(iso).dayOfWeek;
    return day === 6 || day === 7;
  } catch {
    return false;
  }
}

/** 오늘 이후 공휴일·휴진. 지난 날·토·일은 빼고, 같은 날은 한 번, 날짜순 */
export function buildClosedDays(sources: ClosedDaySources): string[] {
  const dates = new Set<string>();
  for (const raw of [...sources.publicHolidays, ...sources.calendarHolidays, ...sources.closures]) {
    const iso = raw.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso < sources.today || isRelayWeekend(iso)) continue;
    dates.add(iso);
  }
  return [...dates].sort();
}

export function closedDaysDocument(dates: readonly string[], now: Date): ClosedDaysFile {
  return { version: LEAVE_SYNC_VERSION, generated_at: seoulStamp(now), dates: [...new Set(dates)].sort() };
}

export type SyncFileName = 'desired.json' | 'history.json' | 'closed_days.json';

/**
 * off면 쓰지 않는다(false).
 * on이어도 generated_at만 다르면 파일을 건드리지 않는다(false). mtime·권한·그룹이 그대로라 중계가 깨어나지 않는다.
 * 내용이 다르면 tmp에 쓰고 같은 폴더에서 rename(true). 모드는 0640. 그룹은 폴더(setgid)가 정한다.
 */
export async function writeLeaveSyncFile(enabled: boolean, dir: string, name: SyncFileName, body: unknown): Promise<boolean> {
  if (!enabled) return false;
  const dest = join(dir, name);
  if (await unchangedApartFromStamp(dest, body)) return false;
  await writeJsonAtomic(dir, name, body);
  return true;
}

/** generated_at을 뺀 나머지. 키 순서는 무시하고, 배열 순서는 그대로 둔다. */
export function leaveSyncCanonical(body: unknown): string | null {
  return canonicalWithoutStamp(body);
}

export type StatusState = 'written' | 'needs_input' | 'error' | 'pending';

export interface StatusItem {
  id: string;
  state: StatusState;
  updated_at: string;
}

const STATUS_STATES = new Set<StatusState>(['written', 'needs_input', 'error', 'pending']);

export function dentwebStatusLabel(state: string): string | null {
  if (state === 'written') return '덴트웹 반영됨';
  if (state === 'needs_input') return '칸 필요';
  if (state === 'pending') return '대기';
  if (state === 'error') return '오류';
  return null;
}

export interface LeaveSyncFailure {
  id: string;
  date: string;
  action: string;
}

/** 중계 sync 블록 중 원장 화면이 쓰는 것만. 없거나 옛 형식이면 실패 아님 */
export interface LeaveSyncReport {
  failed: boolean;
  failed_count: number;
  failed_items: LeaveSyncFailure[];
  next_retry_at: string | null;
}

export function leaveSyncNotFailed(): LeaveSyncReport {
  return { failed: false, failed_count: 0, failed_items: [], next_retry_at: null };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T/;

/** failed가 논리값이 아니면 옛 형식으로 보고 실패 아님. state·reason은 받지 않는다 */
export function parseSyncReport(raw: unknown): LeaveSyncReport {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return leaveSyncNotFailed();
  const sync = raw as Record<string, unknown>;
  if (typeof sync.failed !== 'boolean') return leaveSyncNotFailed();
  const failed_items: LeaveSyncFailure[] = [];
  if (Array.isArray(sync.failed_items)) {
    for (const item of sync.failed_items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      if (typeof row.id !== 'string' || !MARK_ID_RE.test(row.id)) continue;
      if (typeof row.date !== 'string' || !ISO_DAY.test(row.date)) continue;
      if (typeof row.action !== 'string' || row.action.length < 1 || row.action.length > 40 || hasControlChar(row.action)) continue;
      failed_items.push({ id: row.id, date: row.date, action: row.action });
    }
  }
  const failed_count =
    typeof sync.failed_count === 'number' && Number.isFinite(sync.failed_count) && sync.failed_count >= 0
      ? Math.floor(sync.failed_count)
      : failed_items.length;
  const next_retry_at = typeof sync.next_retry_at === 'string' && ISO_STAMP.test(sync.next_retry_at) ? sync.next_retry_at : null;
  return { failed: sync.failed, failed_count, failed_items, next_retry_at };
}

/** 형식이 아니면 null(화면은 아무 표시도 하지 않음). 항목의 이름은 쓰지 않는다 */
export function parseLeaveStatus(text: string): { version: number; items: StatusItem[]; sync: LeaveSyncReport } | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const obj = data as Record<string, unknown>;
  if (obj.version !== LEAVE_SYNC_VERSION || !Array.isArray(obj.items)) return null;
  const items: StatusItem[] = [];
  for (const raw of obj.items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.id !== 'string' || !MARK_ID_RE.test(row.id)) continue;
    if (typeof row.state !== 'string' || !STATUS_STATES.has(row.state as StatusState)) continue;
    if (typeof row.updated_at !== 'string' || !ISO_STAMP.test(row.updated_at)) continue;
    items.push({ id: row.id, state: row.state as StatusState, updated_at: row.updated_at });
  }
  return { version: LEAVE_SYNC_VERSION, items, sync: parseSyncReport(obj.sync) };
}

/** 파일 없음·읽기 실패·형식 오류는 null */
export async function readLeaveStatus(dir: string): Promise<{ version: number; items: StatusItem[]; sync: LeaveSyncReport } | null> {
  try {
    return parseLeaveStatus(await readFile(join(dir, 'status.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function loadMarkSources(trx: Trx, start: string, end: string | null): Promise<MarkSources> {
  let leaves = trx
    .selectFrom('leave.request as r')
    .innerJoin('core.staff as s', 's.id', 'r.staff_id')
    .select(['r.id', sql<string>`r.leave_date::text`.as('date'), 'r.unit', 'r.status', 's.name'])
    .where('r.status', '=', 'approved')
    .where('r.leave_date', '>=', start);
  if (end) leaves = leaves.where('r.leave_date', '<=', end);
  let comps = trx
    .selectFrom('leave.compensatory_half_day as c')
    .innerJoin('core.staff as s', 's.id', 'c.staff_id')
    .select(['c.id', sql<string>`c.day::text`.as('date'), 'c.status', 'c.cancel_reason', 's.name'])
    .where('c.status', '=', 'active')
    .where('c.day', '>=', start);
  if (end) comps = comps.where('c.day', '<=', end);
  let holidays = trx.selectFrom('core.kr_public_holiday').select(sql<string>`day::text`.as('day')).where('day', '>=', start);
  let calendarHolidays = trx
    .selectFrom('core.calendar_day')
    .select(sql<string>`day::text`.as('day'))
    .where('kind', '=', 'public_holiday')
    .where('day', '>=', start);
  let closures = trx
    .selectFrom('core.calendar_day')
    .select(sql<string>`day::text`.as('day'))
    .where('kind', '=', 'clinic_closed')
    .where('day', '>=', start);
  if (end) {
    holidays = holidays.where('day', '<=', end);
    calendarHolidays = calendarHolidays.where('day', '<=', end);
    closures = closures.where('day', '<=', end);
  }
  // 트랜잭션은 연결 하나라 차례로 보낸다
  const leaveRows = await leaves.execute();
  const compRows = await comps.execute();
  const holidayRows = await holidays.execute();
  const calendarHolidayRows = await calendarHolidays.execute();
  const closureRows = await closures.execute();
  return {
    leaves: leaveRows.map((r) => ({ id: r.id, date: r.date, unit: r.unit, status: r.status, staffName: r.name })),
    compensatory: compRows.map((r) => ({
      id: r.id,
      date: r.date,
      status: r.status,
      cancelReason: r.cancel_reason,
      staffName: r.name,
    })),
    holidays: new Set([...holidayRows, ...calendarHolidayRows].map((r) => r.day.slice(0, 10))),
    closures: new Set(closureRows.map((r) => r.day.slice(0, 10))),
    saturdayClinic: await loadSaturdayClinic(trx, start, end),
  };
}

/** 설정에 토요일 진료 날짜 배열이 있을 때만. 없으면 빈 집합(토요일 승인 건은 그래도 넣는다). */
async function loadSaturdayClinic(trx: Trx, start: string, end: string | null): Promise<Set<string>> {
  const row = await trx.selectFrom('core.setting').select('value').where('key', '=', 'saturday_clinic_days').executeTakeFirst();
  const days = new Set<string>();
  if (!Array.isArray(row?.value)) return days;
  for (const item of row.value) {
    if (typeof item !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item)) continue;
    if (item < start || (end !== null && item > end)) continue;
    days.add(item);
  }
  return days;
}

export async function loadWindowMarks(trx: Trx, window: MarkWindow & { start: string }): Promise<LeaveMark[]> {
  const sources = await loadMarkSources(trx, window.start, window.end);
  return buildLeaveMarks(sources, window);
}

async function loadClosedDays(trx: Trx, today: string): Promise<string[]> {
  const holidays = await trx.selectFrom('core.kr_public_holiday').select(sql<string>`day::text`.as('day')).where('day', '>=', today).execute();
  const calendarHolidays = await trx
    .selectFrom('core.calendar_day')
    .select(sql<string>`day::text`.as('day'))
    .where('kind', '=', 'public_holiday')
    .where('day', '>=', today)
    .execute();
  const closures = await trx
    .selectFrom('core.calendar_day')
    .select(sql<string>`day::text`.as('day'))
    .where('kind', '=', 'clinic_closed')
    .where('day', '>=', today)
    .execute();
  return buildClosedDays({
    today,
    publicHolidays: holidays.map((r) => r.day),
    calendarHolidays: calendarHolidays.map((r) => r.day),
    closures: closures.map((r) => r.day),
  });
}

export async function publishDesiredLeaveSync(deps: AppDeps): Promise<void> {
  if (!deps.config.dentwebLeaveSync) return;
  const today = todayOf(deps).toString();
  const marks = await inTx(deps.db, { role: 'r_owner' }, (trx) => loadWindowMarks(trx, { start: today, end: null }));
  await writeLeaveSyncFile(true, deps.config.dentwebLeaveSyncDir, 'desired.json', desiredDocument(marks, deps.clock()));
}

export async function publishClosedDays(deps: AppDeps): Promise<void> {
  if (!deps.config.dentwebLeaveSync) return;
  const today = todayOf(deps).toString();
  const dates = await inTx(deps.db, { role: 'r_owner' }, (trx) => loadClosedDays(trx, today));
  await writeLeaveSyncFile(true, deps.config.dentwebLeaveSyncDir, 'closed_days.json', closedDaysDocument(dates, deps.clock()));
}

export async function publishLeaveHistory(deps: AppDeps): Promise<void> {
  if (!deps.config.dentwebLeaveSync) return;
  const today = todayOf(deps).toString();
  const range = historyRange(today, deps.config.dentwebLeaveHistoryDays);
  const marks = await inTx(deps.db, { role: 'r_owner' }, (trx) => loadWindowMarks(trx, { start: range.range_start, end: range.range_end }));
  await writeLeaveSyncFile(true, deps.config.dentwebLeaveSyncDir, 'history.json', historyDocument(marks, deps.clock(), range));
}

/** 연차·보상반차가 바뀐 뒤. 꺼져 있으면 파일을 건드리지 않는다. 실패해도 요청은 막지 않는다 */
export function queueDesiredPublish(deps: AppDeps, log: { error: (obj: object, msg: string) => void }): void {
  if (!deps.config.dentwebLeaveSync) return;
  publishDesiredLeaveSync(deps).catch((error: Error) => {
    log.error({ err: error.message }, '덴트웹 연차 표시 파일을 쓰지 못했습니다');
  });
}

/** 공휴일·휴진이 바뀐 뒤. 꺼져 있으면 파일을 건드리지 않는다. 실패해도 요청은 막지 않는다 */
export function queueClosedDaysPublish(deps: AppDeps, log: { error: (obj: object, msg: string) => void }): void {
  if (!deps.config.dentwebLeaveSync) return;
  publishClosedDays(deps).catch((error: Error) => {
    log.error({ err: error.message }, '덴트웹 휴진일 파일을 쓰지 못했습니다');
  });
}
