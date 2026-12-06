// 근로시간 합산 표시 문구·원장 홈 알림 순서(가짜 데이터)
import { describe, expect, it } from 'vitest';
import { hourlyDayText, hoursText, type HourlyDay } from '../src/screens/HourlyWork';
import { warnRank } from '../src/screens/OwnerHome';

const base: HourlyDay = { day: '2026-10-02', clockIn: '09:00', clockOut: '14:00', originalIn: '09:00', originalOut: '14:00', corrected: false, breakMinutes: 30, breakSource: 'legal', netMinutes: 270, issue: null };

describe('근로시간 합산 표시', () => {
  it('시간 문구와 날짜 줄', () => {
    expect(hoursText(1595)).toBe('26시간 35분');
    const line = hourlyDayText(base, '2026-10-29');
    expect(line).toContain('09:00–14:00');
    expect(line).toContain('휴게 30분');
    expect(line).toContain('4시간 30분');
    expect(hourlyDayText({ ...base, clockOut: null, netMinutes: 0, issue: 'missing_out' }, '2026-10-29')).toContain('퇴근 기록 없음');
  });
  it('급여일 알림은 빨강 다음 맨 위', () => {
    const ws = [{ level: 'yellow', code: 'x' }, { level: 'yellow', code: 'hourly_work_payday' }, { level: 'red', code: 'r' }];
    expect([...ws].sort((a, b) => warnRank(a) - warnRank(b)).map((w) => w.code)).toEqual(['r', 'hourly_work_payday', 'x']);
  });
});
