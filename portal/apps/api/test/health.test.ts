// ToDo 6.2·6.4·6.7: 호스트 감시 기록 → 서버 상태 카드·경고 규칙, 로그 개인정보 가림·묶음
import { describe, expect, it } from 'vitest';
import { bytesText, durationText, groupLogs, healthItems, healthWarnings, maskPii, type Snapshot } from '../src/services/health.ts';

const now = new Date('2026-10-22T03:00:00Z');
const ok: Snapshot['metrics'] = {
  cpu: { percent: 7 },
  memory: { percent: 38 },
  disk: { percent: 12, free_bytes: 410 * 2 ** 30 },
  temp: { celsius: 46 },
  uptime_seconds: 3 * 86_400 + 4 * 3600,
  time_sync: { synchronized: true },
  smart: { passed: true },
  nas: { connected: true, free_bytes: 1.6 * 2 ** 40, total_bytes: 2 * 2 ** 40 },
  containers: { running: 3, expected: 3 },
  cert: { days_left: 340 },
  updates: { security: 0, reboot_required: false },
  db_bytes: 52 * 2 ** 20,
};
const snap = (metrics: Snapshot['metrics'], minutesAgo = 1): Snapshot => ({ at: new Date(now.getTime() - minutesAgo * 60_000), metrics });
const tone = (items: ReturnType<typeof healthItems>, key: string) => items.find((i) => i.key === key)?.tone;

describe('서버 상태 카드(6.2)', () => {
  it('정상이면 모두 초록, 문구는 쉬운 말', () => {
    const items = healthItems(snap(ok), now);
    expect(items.every((i) => i.tone === 'green')).toBe(true);
    expect(items.find((i) => i.key === 'disk')!.text).toBe('12% 사용 · 남은 410GB');
    expect(items.find((i) => i.key === 'nas')!.text).toBe('연결됨 · 남은 1.6TB');
    expect(items.find((i) => i.key === 'uptime')!.text).toBe('3일 4시간');
    expect(items.find((i) => i.key === 'db')!.text).toBe('52MB');
  });
  it('기록이 없으면 회색 한 줄, 값이 빠진 항목은 회색 "기록 없음"', () => {
    expect(healthItems(null, now)).toEqual([{ key: 'agent', label: '서버 감시', tone: 'gray', text: '감시 기록 없음(켜질 때 한 번, 이후 30분마다)' }]);
    const items = healthItems(snap({}), now);
    expect(tone(items, 'smart')).toBe('gray');
    expect(tone(items, 'nas')).toBe('gray');
  });
  it('기준을 넘으면 앰버·빨강', () => {
    const bad = healthItems(snap({ ...ok, disk: { percent: 85 }, smart: { passed: false }, nas: { connected: false }, cert: { days_left: 12 }, containers: { running: 2, expected: 3 }, time_sync: { synchronized: false } }, 91), now);
    expect(tone(bad, 'agent')).toBe('amber');
    expect(tone(bad, 'disk')).toBe('amber');
    expect(tone(bad, 'smart')).toBe('red');
    expect(tone(bad, 'nas')).toBe('red');
    expect(tone(bad, 'cert')).toBe('amber');
    expect(tone(bad, 'containers')).toBe('red');
    expect(tone(bad, 'time_sync')).toBe('amber');
  });
});

describe('경고 규칙(6.7)', () => {
  it('정상이면 경고 없음', () => {
    expect(healthWarnings(snap(ok), now)).toEqual([]);
    expect(healthWarnings(null, now)).toEqual([]);
  });
  it('디스크 80% 초과·SMART 이상·인증서 30일 이내·시간 동기화 실패·NAS 용량 부족·감시 멈춤·컨테이너', () => {
    const w = healthWarnings(
      snap({ ...ok, disk: { percent: 81 }, smart: { passed: false }, cert: { days_left: 30 }, time_sync: { synchronized: false }, nas: { connected: true, free_bytes: 100 * 2 ** 30, total_bytes: 2 * 2 ** 40 }, containers: { running: 2, expected: 3 } }, 91),
      now,
    );
    expect(w.map((x) => [x.code, x.level])).toEqual([
      ['agent_stale', 'yellow'],
      ['smart', 'red'],
      ['containers', 'red'],
      ['disk', 'yellow'],
      ['nas_space', 'yellow'],
      ['cert', 'yellow'],
      ['time_sync', 'yellow'],
    ]);
    expect(w.find((x) => x.code === 'disk')!.message).toBe('서버 디스크 사용이 81%입니다(80% 초과).');
  });
  it('경계값: 디스크 80%·인증서 31일·감시 90분은 경고 아님', () => {
    expect(healthWarnings(snap({ ...ok, disk: { percent: 80 }, cert: { days_left: 31 } }, 90), now)).toEqual([]);
  });
  it('NAS가 끊겼으면 용량 경고 대신 연결 경고(백업 경고 쪽)만', () => {
    expect(healthWarnings(snap({ ...ok, nas: { connected: false, free_bytes: 1, total_bytes: 100 } }), now).map((x) => x.code)).toEqual([]);
  });
});

describe('로그(6.4)', () => {
  it('개인정보 가림: 전화번호·6자리 이상 숫자', () => {
    expect(maskPii('직원 010-1234-5678 PIN 147258 실패')).toBe('직원 010-****-**** PIN ****** 실패');
    expect(maskPii('09:00 출근, 오류 코드 E42')).toBe('09:00 출근, 오류 코드 E42');
  });
  it('같은 종류·코드·문구는 한 줄로 묶고 횟수·처음·마지막 시각', () => {
    const g = groupLogs([
      { at: '2026-10-22T01:00:00Z', kind: 'error', code: 'db', message: 'DB 연결 실패' },
      { at: '2026-10-22T02:00:00Z', kind: 'login', code: 'login_failed', message: '로그인 실패' },
      { at: '2026-10-22T00:30:00Z', kind: 'error', code: 'db', message: 'DB 연결 실패' },
    ]);
    expect(g.map((x) => [x.code, x.count, x.firstAt, x.at])).toEqual([
      ['login_failed', 1, '2026-10-22T02:00:00Z', '2026-10-22T02:00:00Z'],
      ['db', 2, '2026-10-22T00:30:00Z', '2026-10-22T01:00:00Z'],
    ]);
  });
  it('크기·기간 문구', () => {
    expect(bytesText(41_500_000)).toBe('40MB');
    expect(bytesText(512)).toBe('512B');
    expect(durationText(90 * 60)).toBe('1시간 30분');
    expect(durationText(5 * 60)).toBe('5분');
  });
});
