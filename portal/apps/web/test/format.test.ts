// 화면 표시 도우미 단위 시험: 날짜·시각 문자열이 시간대에 밀리지 않고 서울 기준으로 나오는지
import { describe, expect, it } from 'vitest';
import { balanceTexts, dayCount, usageLine } from '../src/components/BalanceBlock';
import { addDays, dateTime, daysNumber, dow, hm, hmText, hoursText, longDate, seoulToday, shortDate } from '../src/lib/format';

describe('날짜 표시', () => {
  it('요일과 짧은 날짜(올해면 연도 없음)', () => {
    expect(dow('2026-10-21')).toBe(3);
    expect(shortDate('2026-10-21', '2026-10-21')).toBe('10.21(수)');
  });
  it('다른 해의 날짜에는 연도를 붙인다(다음 연차 발생일 등)', () => {
    expect(shortDate('2027-10-21', '2026-10-21')).toBe('2027.10.21(목)');
    expect(shortDate('2025-12-31', '2026-01-02')).toBe('2025.12.31(수)');
  });
  it('긴 날짜', () => {
    expect(longDate('2026-10-21')).toBe('2026년 10월 21일 수요일');
  });
  it('날짜 더하기는 달·해 경계를 넘는다', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });
});

describe('서울 시각', () => {
  it('UTC 15:00은 서울 다음 날 00:00', () => {
    const t = new Date('2026-10-21T15:00:00Z');
    expect(seoulToday(t)).toBe('2026-10-22');
    expect(hm(t)).toBe('00:00');
    expect(dateTime('2026-10-21T05:02:00Z')).toBe('10.21 14:02');
  });
  it('값이 없으면 빈칸·대시', () => {
    expect(hm(null)).toBe('');
    expect(dateTime(undefined)).toBe('–');
  });
});

describe('연차 숫자', () => {
  it('분 → 시간 문장', () => {
    expect(hoursText(480)).toBe('8시간');
    expect(hoursText(450)).toBe('7시간 30분');
    expect(hoursText(-30)).toBe('−30분');
  });
  it('분 → 표 칸용 시:분', () => {
    expect(hmText(492)).toBe('8:12');
    expect(hmText(480)).toBe('8:00');
    expect(hmText(5)).toBe('0:05');
  });
  it('분 → 일(소정근로 1일 기준), 기준이 없으면 시간으로', () => {
    expect(daysNumber(960, 480)).toBe('2');
    expect(daysNumber(240, 480)).toBe('0.5');
    expect(daysNumber(300, 480)).toBe('0.6');
    expect(daysNumber(240, null)).toBe('4시간');
  });
});

describe('남은 연차 표시(빗금 N/T 쓰지 않음)', () => {
  const s = (g: number, u: number, accruingSoFar = false) => ({
    granted: { minutes: g * 480 },
    used: { minutes: u * 480 },
    accruingSoFar,
  });
  it('올해 T일 중 U일 사용, 반차는 .5', () => {
    const t = balanceTexts(4 * 480, s(18, 14), 480);
    expect(t.big).toBe('남은 연차 4일');
    expect(t.small).toBe('올해 18일 중 14일 사용');
    expect(t.advance).toBeNull();
    expect(usageLine(s(16, 9.5), 480)).toBe('올해 16일 중 9.5일 사용');
    expect(`${t.big} ${t.small}`).not.toMatch(/\d\/\d/);
  });
  it('1년 미만은 지금까지 생긴 기준', () => {
    expect(usageLine(s(5, 2, true), 480)).toBe('지금까지 생긴 5일 중 2일 사용');
  });
  it('앞당겨 쓴 연차는 −와 안내', () => {
    const t = balanceTexts(-480, s(0, 1, true), 480);
    expect(t.big).toBe('남은 연차 −1일');
    expect(t.advance).toBe('앞당겨 쓴 1일은 다음 연차에서 빠집니다');
    expect(dayCount(-240, 480)).toBe('−0.5');
  });
});
