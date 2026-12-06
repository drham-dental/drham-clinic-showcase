// 근로시간 합산 순수 계산(가짜 날짜)
import { describe, expect, it } from 'vitest';
import { classifyDay, clinicLunch, hoursText, summarizeHours, type HourlyDay } from '../src/services/hourlyWork.ts';

const day = (d: string, net: number, issue: HourlyDay['issue'] = null): HourlyDay => ({ day: d, clockIn: '09:00', clockOut: issue ? null : '14:00', originalIn: '09:00', originalOut: null, corrected: false, breakMinutes: 30, breakSource: 'legal', netMinutes: net, issue });

describe('근로시간 합산', () => {
  it('N시간 M분', () => {
    expect(hoursText(0)).toBe('0시간 0분');
    expect(hoursText(1595)).toBe('26시간 35분');
  });
  it('퇴근 누락은 보정 필요, 오늘은 근무 중', () => {
    expect(classifyDay({ day: '2026-10-02', clockIn: 1, clockOut: null, grossNegative: false }, '2026-10-05')).toBe('missing_out');
    expect(classifyDay({ day: '2026-10-05', clockIn: 1, clockOut: null, grossNegative: false }, '2026-10-05')).toBe('in_progress');
    expect(classifyDay({ day: '2026-10-02', clockIn: null, clockOut: 1, grossNegative: false }, '2026-10-05')).toBe('missing_in');
    expect(classifyDay({ day: '2026-10-02', clockIn: 1, clockOut: 1, grossNegative: true }, '2026-10-05')).toBe('out_before_in');
    expect(classifyDay({ day: '2026-10-02', clockIn: 1, clockOut: 1, grossNegative: false }, '2026-10-05')).toBeNull();
  });
  it('합계는 보정 필요한 날을 0분으로', () => {
    const m = summarizeHours('x', '가짜', '2026-10', [day('2026-10-02', 270), day('2026-10-03', 0, 'missing_out'), day('2026-10-05', 0, 'in_progress')], [{ day: '2026-10-03', field: 'clock_out', time: '18:00', reason: '가짜', by: '가짜데스크', at: '2026-10-04T00:00:00.000Z' }]);
    expect(m).toMatchObject({ totalMinutes: 270, workedDays: 1, needsFix: ['2026-10-03'] });
    expect(m.deskCorrections).toHaveLength(1);
  });
  it('병원 점심 1시간: 근무표 휴게 없고 4시간 이상이면 60분, 9시간 체류 → 8시간', () => {
    expect(clinicLunch({ breakMinutes: 60, breakSource: 'legal_minimum', netMinutes: 480, grossMinutes: 540 }, 60)).toEqual({ breakMinutes: 60, breakSource: 'clinic_lunch', netMinutes: 480 });
    expect(clinicLunch({ breakMinutes: 30, breakSource: 'legal_minimum', netMinutes: 270, grossMinutes: 300 }, 60)).toEqual({ breakMinutes: 60, breakSource: 'clinic_lunch', netMinutes: 240 });
    expect(clinicLunch({ breakMinutes: 0, breakSource: 'legal_minimum', netMinutes: 180, grossMinutes: 180 }, 60).netMinutes).toBe(180);
    expect(clinicLunch({ breakMinutes: 20, breakSource: 'recorded', netMinutes: 520, grossMinutes: 540 }, 60).netMinutes).toBe(520);
    expect(clinicLunch({ breakMinutes: 0, breakSource: 'waiver', netMinutes: 540, grossMinutes: 540 }, 60).netMinutes).toBe(540);
    expect(clinicLunch({ breakMinutes: 30, breakSource: 'schedule', netMinutes: 510, grossMinutes: 540 }, 60).netMinutes).toBe(510);
  });
});
