// 대기실 TV·출퇴근 태블릿이 켜져 있는 동안 받는 알림. 자료를 담지 않는다.
// 대기 순번: 메신저가 messenger.queue_entry 를 바꿀 때(0047). 출퇴근: punch·punch_cancel 이 늘 때.
import type { FastifyInstance } from 'fastify';
import { requireDevice, type AppDeps } from '../auth.ts';
import { LiveBus, openEventStream } from '../live.ts';

export function registerLiveRoutes(app: FastifyInstance, deps: AppDeps): void {
  const bus = deps.live ?? new LiveBus();

  app.get('/api/display/events', async (req, reply) => {
    requireDevice(req, ['display']);
    openEventStream(req, reply, bus, 'queue');
  });

  app.get('/api/kiosk/events', async (req, reply) => {
    requireDevice(req, ['kiosk']);
    openEventStream(req, reply, bus, 'attendance');
  });
}
