// 자동 출석: 등록된 휴대폰이 업무망에 보이면 그날 처음 보인 시각만 '출석'으로 남긴다.
// 퇴근·유예·근무시간 계산은 하지 않는다. 확인 주기는 간격별 시간 범위이고, 겹치면 더 짧은 간격이 이긴다.

export const LAN_INTERVALS = [1, 10] as const;
export type LanInterval = (typeof LAN_INTERVALS)[number];

export interface TimeRange {
  start: string;
  end: string;
}

/** 키는 간격(분). 1과 10만. 시간(60분) 간격은 없다. */
export interface LanSchedule {
  ranges: Record<'1' | '10', TimeRange[]>;
}

export const DEFAULT_LAN_SCHEDULE: LanSchedule = {
  ranges: {
    1: [
      { start: '08:30', end: '10:00' },
      { start: '12:30', end: '14:30' },
      { start: '18:00', end: '20:00' },
    ],
    10: [{ start: '09:30', end: '19:30' }],
  },
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function minuteOf(hhmm: string): number | null {
  const m = HHMM.exec(hhmm);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function seoulMinute(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return (hour % 24) * 60 + minute;
}

export function seoulDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** 그 시각을 덮는 범위 중 가장 짧은 간격. 없으면 null(확인하지 않음). */
export function activeInterval(schedule: LanSchedule, minute: number): LanInterval | null {
  let best: LanInterval | null = null;
  for (const interval of LAN_INTERVALS) {
    const ranges = schedule.ranges[String(interval) as '1' | '10'] ?? [];
    for (const range of ranges) {
      const start = minuteOf(range.start);
      const end = minuteOf(range.end);
      if (start === null || end === null || start >= end) continue;
      if (minute >= start && minute < end && (best === null || interval < best)) best = interval;
    }
  }
  return best;
}

export type Due =
  | { due: false; reason: 'outside' | 'disabled' | 'not_due'; interval: LanInterval | null }
  | { due: true; reason: 'due'; interval: LanInterval };

/** 1분 타이머가 지금 이웃 조회·ping을 해야 하는지. 범위 밖이거나 더 긴 간격의 사이면 바로 끝낸다. */
export function presenceDue(enabled: boolean, schedule: LanSchedule, minute: number): Due {
  if (!enabled) return { due: false, reason: 'disabled', interval: null };
  const interval = activeInterval(schedule, minute);
  if (interval === null) return { due: false, reason: 'outside', interval: null };
  if (interval === 1 || minute % interval === 0) return { due: true, reason: 'due', interval };
  return { due: false, reason: 'not_due', interval };
}

/** 그날 이미 출석이면 다음 날까지 다시 확인하지 않는다. */
export function shouldProbe(alreadyPresent: boolean, due: boolean): boolean {
  return due && !alreadyPresent;
}

/** 첫 확인만 출석. 같은 날 다시 보이면 시각을 바꾸지 않는다. */
export function firstPresence(existingSeenAt: string | null, seenAt: string): { seenAt: string; recorded: boolean } {
  if (existingSeenAt) return { seenAt: existingSeenAt, recorded: false };
  return { seenAt, recorded: true };
}

export function validateSchedule(input: unknown): { ok: true; schedule: LanSchedule } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: '자동 출석 시간 설정 형식이 아닙니다.' };
  const obj = input as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 1 || keys[0] !== 'ranges' || !obj.ranges || typeof obj.ranges !== 'object' || Array.isArray(obj.ranges)) {
    return { ok: false, message: '자동 출석 시간 설정 형식이 아닙니다.' };
  }
  const rangesIn = obj.ranges as Record<string, unknown>;
  for (const key of Object.keys(rangesIn)) {
    if (key !== '1' && key !== '10') return { ok: false, message: '1분과 10분만 쓸 수 있습니다.' };
  }
  const ranges = { 1: [] as TimeRange[], 10: [] as TimeRange[] };
  for (const interval of ['1', '10'] as const) {
    const list = rangesIn[interval] ?? [];
    if (!Array.isArray(list)) return { ok: false, message: '시간 범위는 목록이어야 합니다.' };
    if (list.length > 12) return { ok: false, message: '범위는 간격마다 12개까지입니다.' };
    const parsed: { start: string; end: string; from: number; to: number }[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, message: '시각은 08:30처럼 적어 주세요.' };
      const row = item as Record<string, unknown>;
      const fields = Object.keys(row);
      if (fields.length !== 2 || !fields.includes('start') || !fields.includes('end')) return { ok: false, message: '시간 범위는 시작과 끝만 적습니다.' };
      if (typeof row.start !== 'string' || typeof row.end !== 'string' || minuteOf(row.start) === null || minuteOf(row.end) === null) {
        return { ok: false, message: '시각은 08:30처럼 적어 주세요.' };
      }
      const from = minuteOf(row.start)!;
      const to = minuteOf(row.end)!;
      if (from >= to) return { ok: false, message: '끝 시각이 시작보다 뒤여야 합니다.' };
      for (const prev of parsed) {
        if (from < prev.to && prev.from < to) return { ok: false, message: '같은 간격의 시간이 겹칩니다.' };
      }
      parsed.push({ start: row.start, end: row.end, from, to });
    }
    ranges[interval] = parsed.map(({ start, end }) => ({ start, end }));
  }
  return { ok: true, schedule: { ranges } };
}

/** 범위 안이면 출석으로 받을 수 있다. 간격 정렬(10분마다)은 확인 주기일 뿐, 기록 조건이 아니다. */
export function insideRanges(schedule: LanSchedule, minute: number): boolean {
  return activeInterval(schedule, minute) !== null;
}

const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;

export type MacResult = { ok: true; mac: string } | { ok: false; code: 'format' | 'local'; message: string };

/** 형식 검사. 로컬/무작위 MAC(개인 Wi-Fi 주소)은 거부한다. */
export function parseStaffMac(input: string): MacResult {
  const hex = input.trim().toLowerCase().replace(/[-.]/g, ':');
  const compact = hex.replace(/:/g, '');
  const normalized = compact.length === 12 && /^[0-9a-f]{12}$/.test(compact) ? compact.match(/.{2}/g)!.join(':') : hex;
  if (!MAC.test(normalized)) return { ok: false, code: 'format', message: 'MAC 주소 형식이 아닙니다.' };
  const first = Number.parseInt(normalized.slice(0, 2), 16);
  if ((first & 0x01) !== 0 || (first & 0x02) !== 0) {
    return { ok: false, code: 'local', message: "이 치과 Wi-Fi에서 '개인 Wi-Fi 주소'를 꺼 주세요." };
  }
  return { ok: true, mac: normalized };
}

export interface ConsentRow {
  consentedOn: string;
  withdrawnOn: string | null;
}

/** 동의일과 철회 전이어야 등록·확인이 된다. 동의가 없으면 이 기능은 그 사람에게 꺼져 있다. */
export function consentActive(consent: ConsentRow | null, on: string): boolean {
  if (!consent || consent.withdrawnOn) return false;
  return consent.consentedOn <= on;
}
