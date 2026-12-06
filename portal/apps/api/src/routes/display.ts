// 대기실 TV(기기 용도 display, 2026-10-22): 로그인·입력 없이 대기 순번만 보여 준다.
// DB 역할 r_display는 messenger.v_queue_display 하나만 읽는다(오늘·대기 중/진료 중만). 칸은 가린 이름(masked_name,
// 메신저 서버가 가려서 써 넣음 — 예 '김○수')·상태·과·순서, 그리고 번호 모드일 때만 접수 번호(2026-10-24 메신저 합의).
// 대기 순번은 원내 메신저가 넣고 바꾼다(messenger.queue_entry). 이 서버는 읽어서 보여 주기만 한다.
import type { FastifyInstance } from 'fastify';
import { requireDevice, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';

export interface DisplayEntry {
  /** 화면에 보일 글자: 번호 모드면 접수 번호, 아니면 가린 이름('○○○' 대체 포함) */
  label: string;
  status: 'waiting' | 'in_treatment';
  department: string | null;
}

export function registerDisplayRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db } = deps;

  app.get('/api/display/queue', async (req) => {
    const device = requireDevice(req, ['display']);
    // 뷰가 순서(sort_order → 온 순서)를 정해서 돌려준다. 접수 시각 칸은 내보내지 않으므로 여기서 다시 정렬하지 않는다.
    const rows = await inTx(db, { role: 'r_display', deviceId: device.id }, (trx) =>
      trx.selectFrom('messenger.v_queue_display').select(['masked_name', 'status', 'department', 'sort_order', 'reception_no']).execute(),
    );
    // 병원 이름·번호 모드는 공개 설정이라 로그인 전 단계 권한으로 읽는다
    const settings = await inTx(db, { role: null }, async (trx) =>
      trx.selectFrom('core.setting').select(['key', 'value']).where('key', 'in', ['clinic_name', 'display_number_mode']).execute(),
    );
    const clinic = (settings.find((s) => s.key === 'clinic_name')?.value as string | undefined) ?? null;
    const numberMode = settings.find((s) => s.key === 'display_number_mode')?.value === true;
    const entries: DisplayEntry[] = rows.map((r) => ({
      label: (numberMode ? r.reception_no : r.masked_name)?.trim() || '○○○',
      status: r.status === 'in_treatment' ? 'in_treatment' : 'waiting',
      department: r.department,
    }));
    return {
      clinic,
      numberMode,
      inTreatment: entries.filter((e) => e.status === 'in_treatment'),
      waiting: entries.filter((e) => e.status === 'waiting'),
    };
  });
}
