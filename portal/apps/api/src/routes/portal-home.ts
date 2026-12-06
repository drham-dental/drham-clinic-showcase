// 공통 첫 화면 API. 보고서 바로가기는 requireAuth가 세션 역할을 확인한 원장만.
// 수술일정 바로가기는 지정 좌석(reports_role)에서 원장이 아닐 때만 /reports/surgery.
// 바로가기는 접근이 아니다. /reports 는 /api/reports/gate 가 같은 기기·세션으로 다시 확인한다.
// X-Dental-Role, X-Forwarded-User 같은 헤더는 읽지 않는다.
import type { FastifyInstance } from 'fastify';
import { requireAuth, type AppDeps } from '../auth.ts';
import { portalHome, type PortalRole } from '../portal-home.ts';

export function registerPortalHomeRoutes(app: FastifyInstance, _deps: AppDeps): void {
  app.get('/api/portal/home', async (req) => {
    const auth = requireAuth(req, ['owner', 'desk', 'staff']);
    return portalHome(auth.role as PortalRole, auth.role !== 'owner' && !!req.device?.reportsRole);
  });

  app.get('/api/portal/reports', async (req) => {
    requireAuth(req, ['owner']);
    return { href: '/reports/' as const };
  });
}
