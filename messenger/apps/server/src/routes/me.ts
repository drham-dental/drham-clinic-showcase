// GET /messenger/api/me — 지금 이 화면이 누구·어느 장소로 열려 있는지(상단 장소명·근무자 표시용).
import type { FastifyInstance } from 'fastify';
import { OWNER_DEFAULT_NAME } from '../auth/context.js';
import { earliestExpiry } from '../auth/session-verifier.js';

export type MeResponse = {
  mode: 'place' | 'person' | 'display';
  place: { label: string; purpose: string };
  /** 개인(근무자) 모드일 때만. 공용 상태(장소 모드)·TV 에서는 개인 이름을 내보내지 않는다 */
  person: { name: string } | null;
  role: 'owner' | 'desk' | 'staff' | null;
  isAdmin: boolean;
  /** 포털 세션의 두 만료 시각(최대·무조작) 중 이른 쪽(ISO, 무조작 만료가 없으면 최대 시각). 화면은 이 시각이 지나면 다시 확인. 공용 상태·TV 는 null */
  recheckAt: string | null;
  /** 첫 PIN 을 바꿔야 함 → 화면이 포털 PIN 바꾸기로 보냄 */
  pinChangeRequired: boolean;
  /** 이 기기 id(빠른 호출 대상 맞춤) */
  deviceId: string;
};

export async function meRoutes(app: FastifyInstance) {
  app.get('/me', async (req): Promise<MeResponse> => {
    const ctx = req.messenger!;
    const s = ctx.session;
    return {
      mode: ctx.mode,
      place: { label: ctx.placeLabel, purpose: ctx.devicePurpose },
      person: ctx.mode === 'person' && s ? { name: s.name?.trim() || (s.role === 'owner' ? OWNER_DEFAULT_NAME : '근무자') } : null,
      role: s?.role ?? null,
      isAdmin: s?.isPortalAdmin === true,
      recheckAt: s ? new Date(earliestExpiry(s)).toISOString() : null,
      pinChangeRequired: s?.pinIsInitial === true,
      deviceId: ctx.deviceId,
    };
  });
}
