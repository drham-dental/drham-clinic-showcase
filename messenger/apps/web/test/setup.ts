import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

/** 가짜 WebSocket(jsdom 에서 진짜 연결을 열지 않게). 시험에서 FakeWebSocket.last.emit(...) 로 서버 알림을 흉내 낸다 */
export class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static get last() {
    return FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  }
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
    setTimeout(() => this.onopen?.(), 0);
  }
  send() {}
  close() {
    this.onclose?.({ code: 1000 });
  }
  emit(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
