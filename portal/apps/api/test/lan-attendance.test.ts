import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAN_SCHEDULE,
  activeInterval,
  consentActive,
  firstPresence,
  parseStaffMac,
  presenceDue,
  shouldProbe,
  validateSchedule,
} from '../src/lan-attendance.ts';

const sched = DEFAULT_LAN_SCHEDULE;

describe('확인 간격: 겹치면 짧은 쪽, 범위 밖은 확인 안 함', () => {
  it('기본 범위에서 1분과 10분이 겹치면 1분', () => {
    expect(activeInterval(sched, 8 * 60 + 30)).toBe(1);
    expect(activeInterval(sched, 9 * 60 + 45)).toBe(1);
    expect(activeInterval(sched, 12 * 60 + 30)).toBe(1);
    expect(activeInterval(sched, 18 * 60)).toBe(1);
    expect(activeInterval(sched, 19 * 60 + 45)).toBe(1);
  });

  it('10분 범위만 덮는 시각은 10분', () => {
    expect(activeInterval(sched, 11 * 60)).toBe(10);
    expect(activeInterval(sched, 15 * 60)).toBe(10);
    expect(activeInterval(sched, 14 * 60 + 30)).toBe(10);
  });

  it('모든 범위 밖이면 확인하지 않는다', () => {
    for (const minute of [0, 7 * 60, 8 * 60 + 29, 20 * 60, 21 * 60 + 15, 23 * 60 + 59]) {
      expect(presenceDue(true, sched, minute)).toEqual({ due: false, reason: 'outside', interval: null });
    }
  });

  it('1분 구간은 매 분, 10분 구간은 10분마다만', () => {
    expect(presenceDue(true, sched, 9 * 60 + 45).due).toBe(true);
    expect(presenceDue(true, sched, 11 * 60)).toMatchObject({ due: true, interval: 10 });
    expect(presenceDue(true, sched, 11 * 60 + 5)).toEqual({ due: false, reason: 'not_due', interval: 10 });
    // 19:30은 10분 범위(19:30 끝, 미포함) 밖이고 1분 범위(18:00–20:00) 안이라 1분
    expect(presenceDue(true, sched, 15 * 60)).toMatchObject({ due: true, interval: 10 });
    expect(presenceDue(true, sched, 19 * 60 + 30)).toMatchObject({ due: true, interval: 1 });
  });

  it('기능이 꺼져 있으면 범위 안이어도 확인하지 않는다', () => {
    expect(presenceDue(false, sched, 9 * 60)).toEqual({ due: false, reason: 'disabled', interval: null });
  });

  it('이미 출석한 휴대폰은 다음 날까지 확인하지 않는다', () => {
    expect(shouldProbe(true, true)).toBe(false);
    expect(shouldProbe(false, true)).toBe(true);
    expect(shouldProbe(false, false)).toBe(false);
  });

  it('60분 간격은 받을 수 없다', () => {
    const bad = validateSchedule({ ranges: { 60: [{ start: '09:00', end: '18:00' }] } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toContain('1분과 10분');
  });

  it('같은 간격 안에서 겹치면 거절하고, 다른 간격끼리 겹치는 것은 받는다', () => {
    const overlap = validateSchedule({
      ranges: {
        1: [
          { start: '08:30', end: '10:00' },
          { start: '09:00', end: '11:00' },
        ],
        10: [],
      },
    });
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) expect(overlap.message).toContain('겹칩');
    const ok = validateSchedule(sched);
    expect(ok.ok).toBe(true);
  });
});

describe('출석은 그날 처음 한 번', () => {
  it('처음 보면 그 시각이 출석이고, 다시 보면 시각을 유지한다', () => {
    expect(firstPresence(null, '2026-11-16T00:12:00.000Z')).toEqual({ seenAt: '2026-11-16T00:12:00.000Z', recorded: true });
    expect(firstPresence('2026-11-16T00:12:00.000Z', '2026-11-16T08:00:00.000Z').seenAt).toBe('2026-11-16T00:12:00.000Z');
  });
});

describe('동의와 MAC', () => {
  it('동의일과 철회 전이어야 한다', () => {
    expect(consentActive(null, '2026-11-16')).toBe(false);
    expect(consentActive({ consentedOn: '2026-11-16', withdrawnOn: null }, '2026-11-15')).toBe(false);
    expect(consentActive({ consentedOn: '2026-11-16', withdrawnOn: null }, '2026-11-16')).toBe(true);
    expect(consentActive({ consentedOn: '2026-11-01', withdrawnOn: '2026-11-16' }, '2026-11-16')).toBe(false);
  });

  it('형식을 고치고, 개인 Wi-Fi 주소(로컬 MAC)는 거절한다', () => {
    expect(parseStaffMac('00-1A-2B-3C-4D-5E')).toEqual({ ok: true, mac: '00:1a:2b:3c:4d:5e' });
    expect(parseStaffMac('001a.2b3c.4d5e')).toEqual({ ok: true, mac: '00:1a:2b:3c:4d:5e' });
    for (const mac of ['02:1a:2b:3c:4d:5e', '06:1a:2b:3c:4d:5e', '0A:1a:2b:3c:4d:5e', '0e:1a:2b:3c:4d:5e', '12:00:00:00:00:00']) {
      const local = parseStaffMac(mac);
      expect(local.ok).toBe(false);
      if (!local.ok) {
        expect(local.code).toBe('local');
        expect(local.message).toContain('개인 Wi-Fi 주소');
      }
    }
    expect(parseStaffMac('01:1a:2b:3c:4d:5e').ok).toBe(false);
    expect(parseStaffMac('zz').ok).toBe(false);
  });
});
