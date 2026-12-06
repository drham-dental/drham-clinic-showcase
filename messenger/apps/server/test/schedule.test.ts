import { describe, expect, it } from 'vitest';
import { sessionRecheckDelay } from '../src/routes/ws.js';
import { msUntilSeoul } from '../src/schedule.js';

describe('서울 시각 예약', () => {
  it('00:05와 19:00까지 남은 시간이 하루를 넘지 않는다', () => {
    const now = Date.parse('2026-11-19T02:00:00Z'); // 11:00 서울
    const toMidnight = msUntilSeoul(0, 5, now);
    const toEvening = msUntilSeoul(19, 0, now);
    expect(toMidnight).toBeGreaterThan(0);
    expect(toMidnight).toBeLessThan(24 * 60 * 60 * 1000);
    expect(toEvening).toBeGreaterThan(0);
    expect(toEvening).toBeLessThan(toMidnight);
  });

  it('이미 지난 시각이면 다음 날로 넘긴다', () => {
    const now = Date.parse('2026-11-19T12:00:00Z'); // 21:00 서울
    expect(msUntilSeoul(19, 0, now)).toBeGreaterThan(20 * 60 * 60 * 1000);
  });
});

describe('세션 다시 확인 시각', () => {
  it('사람 세션은 만료 시각, 공용 기기는 기존 간격', () => {
    const now = Date.parse('2026-11-19T00:00:00Z');
    const session = { expiresAt: new Date(now + 60_000), idleExpiresAt: new Date(now + 10_000) };
    expect(sessionRecheckDelay(session, now, 30_000)).toBe(11_000);
    expect(sessionRecheckDelay(null, now, 30_000)).toBe(30_000);
    expect(sessionRecheckDelay({ expiresAt: new Date(now - 5_000), idleExpiresAt: null }, now, 30_000)).toBe(0);
  });
});
