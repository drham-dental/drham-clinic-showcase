// 출퇴근 키오스크 (ToDo 4.7, ToDo 결정 'QR 카드 출퇴근'·'출퇴근 사진 조건 확정').
//
// 로그인 없는 공용 화면이라 등록된 '출퇴근 태블릿'에서만 쓴다. 시각은 모두 서버(DB) 시각(C6).
// - 카드 스캔(QR·RFID): 그날 첫 스캔 = 출근, 다음 = 퇴근, 60초 안 재스캔 무시, 세 번째는 '이미 완료'(Q17)
// - PIN 출퇴근: 카드 분실 시 예비 수단. 사진 없이 기록되고 '원장 확인 대기'로 표시
// - 찍은 직후 5초 안 취소, 사진(동의한 직원만, 찍은 기기에서 2분 안), 휴게 미사용 요청(본인 PIN)
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { isRestWaiverEligible } from '@dental/engine';
import { DEVICE_PIN_FAILS, DEVICE_PIN_WINDOW_MS, requireDevice, verifyStaffPinOnDevice, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { ApiError, badRequest } from '../errors.ts';
import { inspectPhoto, PhotoError } from '../services/image.ts';
import { deletePhotoFile, savePhotoFile } from '../services/photos.ts';
import { parse, pin, uuid, z } from '../validate.ts';
import { FailureLimiter, RateLimiter, seoulDateTime } from './common.ts';

interface PunchRow {
  result: 'recorded' | 'duplicate_ignored' | 'already_complete' | 'unknown_card' | 'inactive_staff';
  punch_id: string | null;
  staff_id: string | null;
  staff_name: string | null;
  direction: 'in' | 'out' | null;
  punched_at: Date | null;
  photo_required: boolean;
  needs_review: boolean;
}

const MESSAGES: Record<PunchRow['result'], string> = {
  recorded: '기록되었습니다.',
  duplicate_ignored: '방금 찍은 기록이 있어 한 번만 기록했습니다.',
  // Q17 결정: 퇴근 뒤 다시 찍으면 아무 기록도 만들지 않는다. 재출근 등 예외는 원장이 수동으로 추가(/api/attendance/manual-entry)
  already_complete: '이미 퇴근 완료되었습니다. 다시 출근해야 하면 원장님께 말씀해 주세요.',
  unknown_card: '등록되지 않았거나 재발급으로 무효가 된 카드입니다. 원장님께 문의하세요.',
  inactive_staff: '사용할 수 없는 직원 카드입니다. 원장님께 문의하세요.',
};

export function registerKioskRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, config, clock } = deps;
  const scanLimit = new RateLimiter(120, 60_000, clock);
  /** 출퇴근 태블릿 PIN(출퇴근·휴게 미사용): 기기별로 틀린 횟수만 센다 */
  const pinFails = new FailureLimiter(DEVICE_PIN_FAILS, DEVICE_PIN_WINDOW_MS, clock);

  async function punch(deviceId: string, method: 'qr' | 'rfid' | 'pin', credential: string | null, staffId: string | null) {
    return inTx(db, { role: null, deviceId }, async (trx) => {
      const { rows } = await sql<PunchRow>`SELECT * FROM attendance.record_punch(${method}, ${credential}, ${staffId}::uuid, ${deviceId}::uuid)`.execute(trx);
      const r = rows[0]!;
      let waiverEligible = false;
      if (r.result === 'recorded' && r.direction === 'in' && r.staff_id && r.punched_at) {
        // 휴게 미사용 요청 선택지: 2026-12-10 이후 + 그날 소정근로 정확히 4시간(S11·S12)
        const day = seoulDateTime(r.punched_at)!.toPlainDate();
        const { rows: m } = await sql<{ minutes: number }>`SELECT core.scheduled_minutes_on(${r.staff_id}::uuid, ${day.toString()}::date) AS minutes`.execute(trx);
        waiverEligible = isRestWaiverEligible(day, m[0]?.minutes ?? 0);
      }
      return {
        result: r.result,
        message: MESSAGES[r.result],
        punchId: r.punch_id === null ? null : Number(r.punch_id),
        staffId: r.staff_id,
        name: r.staff_name,
        direction: r.direction,
        punchedAt: r.punched_at,
        photoRequired: r.photo_required,
        needsReview: r.needs_review,
        restWaiverAvailable: waiverEligible,
      };
    });
  }

  /** 첫 화면: 직원 타일(이름 + 오늘 출퇴근 상태)과 화면 설정. 데스크·공용 PC의 직원 로그인 화면도 같은 목록을 쓴다 */
  app.get('/api/kiosk/board', async (req) => {
    requireDevice(req, ['kiosk', 'desk', 'station', 'owner']);
    // for=leave: 연차 로그인 이름 목록(진료실 PC·데스크의 직원 로그인). 연차 없음 직원을 뺀다(2026-10-28 원장님).
    // 기본값(출퇴근 태블릿·메신저)은 예전 그대로 재직 중인 모든 직원.
    const { for: purpose } = parse(z.object({ for: z.enum(['leave']).optional() }), req.query);
    return inTx(db, { role: null }, async (trx) => {
      const { rows } = await sql<{ staff_id: string; name: string; clock_in: Date | null; clock_out: Date | null; leave_unit: string | null; pin_locked: boolean; compensatory: boolean }>`
        SELECT * FROM ${sql.raw(purpose === 'leave' ? 'attendance.leave_login_board()' : 'attendance.kiosk_board()')}`.execute(trx);
      const settings = await trx
        .selectFrom('core.setting')
        .select(['key', 'value'])
        .where('key', 'in', ['clinic_name', 'auto_return_seconds', 'punch_cancel_seconds', 'attendance_photo_enabled', 'data_kind'])
        .execute();
      const v = Object.fromEntries(settings.map((s) => [s.key, s.value]));
      // 이름을 고른 뒤 보여 줄 자판(숫자 4칸·6칸·영문). PIN 자체·해시는 내보내지 않는다
      const kinds = rows.length
        ? await trx.selectFrom('core.account').select(['staff_id', 'pin_kind']).where('role', '=', 'staff').where('disabled_at', 'is', null).where('staff_id', 'in', rows.map((r) => r.staff_id)).execute()
        : [];
      const kindOf = new Map(kinds.map((k) => [k.staff_id, k.pin_kind]));
      return {
        serverTime: clock().toISOString(),
        clinicName: v.clinic_name ?? '',
        dataKind: v.data_kind,
        autoReturnSeconds: v.auto_return_seconds,
        cancelSeconds: v.punch_cancel_seconds,
        photoEnabled: v.attendance_photo_enabled === true,
        staff: rows.map((r) => ({
          staffId: r.staff_id,
          name: r.name,
          clockIn: r.clock_in,
          clockOut: r.clock_out,
          leaveUnit: r.leave_unit,
          pinLocked: r.pin_locked,
          pinKind: kindOf.get(r.staff_id) ?? 'digit4',
          // 메신저 오늘 연차 줄은 leaveUnit(실제 연차)과 이 칸을 구분한다.
          // 활성 보상반차만 true. 취소(status=cancelled)는 attendance.kiosk_board가 빼 둔다.
          // 표기는 '★ 이름 보상반차(오전)' — 메신저 parseTodayLeave가 이 칸을 읽어야 한다.
          compensatoryHalfDay: r.compensatory === true,
        })),
      };
    });
  });

  app.post('/api/kiosk/scan', async (req) => {
    const device = requireDevice(req, ['kiosk']);
    const body = parse(z.object({ token: z.string().trim().min(16).max(128), method: z.enum(['qr', 'rfid']).default('qr') }), req.body);
    scanLimit.hit(device.id);
    return punch(device.id, body.method, body.token, null);
  });

  app.post('/api/kiosk/pin-punch', async (req) => {
    const device = requireDevice(req, ['kiosk']);
    const body = parse(z.object({ staffId: uuid, pin }), req.body);
    await verifyStaffPinOnDevice(deps, pinFails, device.id, body.staffId, body.pin);
    return punch(device.id, 'pin', null, body.staffId);
  });

  app.post('/api/kiosk/cancel', async (req) => {
    const device = requireDevice(req, ['kiosk']);
    const body = parse(z.object({ punchId: z.number().int().positive() }), req.body);
    const result = await inTx(db, { role: null, deviceId: device.id }, async (trx) => {
      const { rows } = await sql<{ r: string }>`SELECT attendance.cancel_punch(${body.punchId}::bigint, ${device.id}::uuid) AS r`.execute(trx);
      return rows[0]!.r;
    });
    if (result === 'cancelled') return { result, message: '방금 기록을 취소했습니다.' };
    if (result === 'too_late') throw new ApiError(409, 'too_late', '취소할 수 있는 시간이 지났습니다. 데스크에 보정을 요청하세요.');
    if (result === 'already_cancelled') throw new ApiError(409, 'already_cancelled', '이미 취소된 기록입니다.');
    throw new ApiError(404, 'not_found', '이 기기에서 찍은 기록이 아닙니다.');
  });

  /** 출퇴근 사진 1장(동의한 직원, 찍은 기기에서, 찍은 뒤 2분 안). 본문: { punchId, image: base64 } */
  app.post('/api/kiosk/photo', { bodyLimit: 300 * 1024 }, async (req) => {
    const device = requireDevice(req, ['kiosk']);
    const body = parse(z.object({ punchId: z.number().int().positive(), image: z.string().min(16).max(290_000) }), req.body);
    const buf = Buffer.from(body.image, 'base64');
    let info;
    try {
      info = inspectPhoto(buf);
    } catch (e) {
      if (e instanceof PhotoError) throw badRequest(e.message);
      throw e;
    }
    const now = clock();
    const file = await savePhotoFile(config.dataDir, buf, info, now);
    try {
      await inTx(db, { role: null, deviceId: device.id }, async (trx) => {
        await trx
          .insertInto('photo.punch_photo')
          .values({
            punch_id: String(body.punchId),
            storage_ref: file.storageRef,
            sha256: file.sha256,
            byte_size: buf.length,
            content_type: info.contentType,
            width: info.width,
            height: info.height,
            expires_at: now, // DB가 동의한 보관 기간으로 다시 정한다
          })
          .execute();
      });
    } catch (e) {
      await deletePhotoFile(config.dataDir, file.storageRef); // DB가 거부하면 파일도 남기지 않는다
      throw e;
    }
    return { ok: true };
  });

  /** 휴게 미사용 요청(제54조 제1항 단서): 그날 소정근로 4시간인 직원이 출근 때 본인 PIN으로 직접 선택(S11) */
  app.post('/api/kiosk/rest-waiver', async (req) => {
    const device = requireDevice(req, ['kiosk']);
    const body = parse(z.object({ staffId: uuid, pin }), req.body);
    const acc = await verifyStaffPinOnDevice(deps, pinFails, device.id, body.staffId, body.pin);
    await inTx(db, { role: null, accountId: acc.accountId, staffId: acc.staffId, deviceId: device.id }, async (trx) => {
      await trx
        .insertInto('attendance.rest_waiver')
        .values({
          staff_id: acc.staffId,
          work_date: sql<string>`(now() AT TIME ZONE 'Asia/Seoul')::date`,
          confirmed_by: 'self_pin',
          device_id: device.id,
        })
        .execute();
    });
    return { ok: true, message: '오늘 휴게 미사용 요청을 기록했습니다(4시간 근무, 휴게 없음).' };
  });

}
