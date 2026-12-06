import { describe, expect, it } from 'vitest';
import { ATTENDANCE_CHANNEL, LiveBus, QUEUE_CHANNEL } from '../src/live.ts';

describe('실시간 알림 버스', () => {
  it('주제만 알리고, 구독을 내리면 더 이상 부르지 않는다', () => {
    const bus = new LiveBus();
    const seen: string[] = [];
    const off = bus.on('queue', () => seen.push('queue'));
    bus.on('attendance', () => seen.push('attendance'));
    bus.emit('queue');
    bus.emit('attendance');
    off();
    bus.emit('queue');
    expect(seen).toEqual(['queue', 'attendance']);
    expect(QUEUE_CHANNEL).toBe('dental_queue');
    expect(ATTENDANCE_CHANNEL).toBe('dental_attendance');
  });
});
