import { describe, expect, it } from 'vitest';
import { matchesCall } from '../src/alert/matchCall';
import { KIND_DEFAULTS, loadPrefs, savePrefs } from '../src/alert/settings';

describe('알림·호출 맞춤', () => {
  it('진료실은 소리 기본 끔, 데스크는 켬', () => {
    expect(KIND_DEFAULTS['진료실'].sound).toBe(false);
    expect(KIND_DEFAULTS['데스크'].sound).toBe(true);
  });

  it('체어 호출은 그 체어 PC 와 진료실에만', () => {
    const ring = { chair: '3번', toDeviceId: null, fromDeviceId: 'desk' };
    expect(matchesCall(ring, { deviceId: 'c3', myChair: '3번', kind: '체어' })).toBe(true);
    expect(matchesCall(ring, { deviceId: 'c1', myChair: '1번', kind: '체어' })).toBe(false);
    expect(matchesCall(ring, { deviceId: 'room', myChair: null, kind: '진료실' })).toBe(true);
    expect(matchesCall(ring, { deviceId: 'desk', myChair: null, kind: '데스크' })).toBe(false);
    expect(matchesCall(ring, { deviceId: 'desk', myChair: null, kind: '데스크' })).toBe(false);
    expect(matchesCall({ ...ring, fromDeviceId: 'c3' }, { deviceId: 'c3', myChair: '3번', kind: '체어' })).toBe(false);
  });

  it('설정은 이 PC localStorage 에 저장', () => {
    savePrefs({ ...KIND_DEFAULTS['진료실'], sound: true });
    expect(loadPrefs('진료실').sound).toBe(true);
  });
});
