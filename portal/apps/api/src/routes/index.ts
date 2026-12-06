// 모든 /api 경로 등록. 기기·세션 확인 훅(auth.ts)이 먼저 돌고, 각 경로는 역할을 다시 확인한다.
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../auth.ts';
import { registerArt62Routes } from './art62.ts';
import { registerAttendanceRoutes } from './attendance.ts';
import { registerAuthRoutes } from './auth.ts';
import { registerDailyAttendanceRoutes } from './daily-attendance.ts';
import { registerDeviceRoutes } from './devices.ts';
import { registerDisplayLabelRoutes } from './display-label.ts';
import { registerDisplayRoutes } from './display.ts';
import { registerLiveRoutes } from './events.ts';
import { registerExportRoutes } from './exports.ts';
import { registerKioskRoutes } from './kiosk.ts';
import { registerLeaveRoutes } from './leave.ts';
import { registerOpsRoutes } from './ops.ts';
import { registerNavRoutes } from './nav.ts';
import { registerPortalHomeRoutes } from './portal-home.ts';
import { registerReportsGateRoutes } from './reports-gate.ts';
import { registerRetentionRoutes } from './retention.ts';
import { registerPreviewRoutes } from './preview.ts';
import { registerCompensatoryRoutes } from './compensatory.ts';
import { registerSettingsRoutes } from './settings.ts';
import { registerLanAttendanceRoutes } from './lan-attendance.ts';
import { registerStaffRoutes } from './staff.ts';

export function registerRoutes(app: FastifyInstance, deps: AppDeps): void {
  const pendingOtp = registerAuthRoutes(app, deps);
  registerPreviewRoutes(app, deps, () => pendingOtp);
  registerDeviceRoutes(app, deps);
  registerKioskRoutes(app, deps);
  registerDisplayRoutes(app, deps);
  registerLiveRoutes(app, deps);
  registerLeaveRoutes(app, deps);
  registerArt62Routes(app, deps);
  registerAttendanceRoutes(app, deps);
  registerDailyAttendanceRoutes(app, deps);
  registerStaffRoutes(app, deps);
  registerLanAttendanceRoutes(app, deps);
  registerSettingsRoutes(app, deps);
  registerCompensatoryRoutes(app, deps);
  registerDisplayLabelRoutes(app, deps);
  registerExportRoutes(app, deps);
  registerOpsRoutes(app, deps);
  registerRetentionRoutes(app, deps);
  registerPortalHomeRoutes(app, deps);
  registerNavRoutes(app, deps);
  registerReportsGateRoutes(app, deps);
}
