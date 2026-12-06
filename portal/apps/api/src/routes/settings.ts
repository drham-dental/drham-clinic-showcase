// 설정과 달력 (ToDo 4.9, S10).
// 값의 형식은 여기서, 법적 하한(반차 상한 ≥ 연 5일분, 사진 보관 ≤ 동의서 기간)은 DB가 한 번 더 막는다.
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { validateSchedule } from '../lan-attendance.ts';
import { noticeIfClinicDaysDropped, shortMonths } from '../services/clinicDays.ts';
import { mayEnterCompensatory } from '../services/compensatory.ts';
import { publishLanSchedule } from '../services/lanScheduleFile.ts';
import { queueClosedDaysPublish, queueDesiredPublish } from '../services/leaveSync.ts';
import { reconcileAll, summarizeReconcile } from '../services/reconcile.ts';
import { isoDate, parse, z } from '../validate.ts';
import { todayOf } from './common.ts';

/** 원장이 바꿀 수 있는 설정과 형식. data_kind·half_day_legal_minimum_days는 바꿀 수 없다 */
export const EDITABLE_SETTINGS: Record<string, z.ZodType> = {
  clinic_name: z.string().trim().max(60),
  normal_weekly_minutes: z.number().int().min(60).max(52 * 60),
  normal_daily_minutes: z.number().int().min(60).max(12 * 60),
  week_starts_on: z.number().int().min(1).max(7),
  half_day_annual_cap_days: z.number().min(0).max(366).nullable(),
  parttime_leave_enabled: z.boolean(),
  leave_overlap_notice_threshold: z.number().int().min(2).max(20),
  display_number_mode: z.boolean(),
  parttime_monthly_rounding: z.enum(['per_grant', 'cumulative']),
  punch_duplicate_window_seconds: z.number().int().min(0).max(600),
  punch_cancel_seconds: z.number().int().min(0).max(60),
  attendance_photo_enabled: z.boolean(),
  attendance_photo_retention_days: z.number().int().min(1).max(30),
  // 무조작 자동 로그아웃(초). 0 = 자동 로그아웃 안 함. 원장실·데스크·진료실·체어 PC 개인 로그인은 0~43200초(12시간 — 그 위는
  // 어차피 최대 수명 12시간이 먼저). 출퇴근 태블릿은 2026-10-24 지시 범위 밖이라 옛 범위 그대로(화면에는 없음). ADR 006 §9.1
  auto_logout_seconds: z.object({
    kiosk: z.number().int().min(15).max(600),
    owner: z.number().int().min(0).max(43200),
    desk: z.number().int().min(0).max(43200),
    station: z.number().int().min(0).max(43200),
  }).strict(),
  auto_return_seconds: z.number().int().min(1).max(30),
  access_log_retention_days: z.number().int().min(730).max(3650),
  // 메신저(0022, 2026-10-25 원장 결정 Q27·Q28). 보관: 90일(기본) 또는 null = 영구 보관 — 새 메시지부터 적용.
  messenger_message_retention_days: z.union([z.literal(90), z.null()]),
  // 메신저 사람 목록에 직종 보이기. 기본 false(숨김)
  messenger_directory_show_job_title: z.boolean(),
  lan_attendance_enabled: z.boolean(),
  lan_attendance_schedule: z.object({ ranges: z.record(z.string(), z.unknown()) }).strict(),
};

export function registerSettingsRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db } = deps;
  const publishDentweb = () => {
    queueDesiredPublish(deps, app.log);
    queueClosedDaysPublish(deps, app.log);
  };

  app.get('/api/settings', async (req) => {
    const a = requireAuth(req);
    return inTx(db, dbContext(req), async (trx) => {
      const rows = await trx.selectFrom('core.setting').select(['key', 'value', 'description', 'updated_at']).orderBy('key').execute();
      return {
        settings: rows
          .filter((r) => a.role === 'owner' || !['data_kind'].includes(r.key))
          .map((r) => ({ ...r, editable: a.role === 'owner' && r.key in EDITABLE_SETTINGS })),
      };
    });
  });

  app.put('/api/settings/:key', async (req) => {
    const a = requireAuth(req, ['owner']);
    const { key } = parse(z.object({ key: z.string() }), req.params);
    const schema = EDITABLE_SETTINGS[key];
    if (!schema) throw badRequest('바꿀 수 없는 설정입니다.');
    const { value } = parse(z.object({ value: schema }), req.body);
    if (key === 'lan_attendance_schedule') {
      const checked = validateSchedule(value);
      if (!checked.ok) throw badRequest(checked.message);
    }
    const saved = await inTx(db, dbContext(req), async (trx) => {
      const before = await trx.selectFrom('core.setting').select('value').where('key', '=', key).forUpdate().executeTakeFirst();
      if (!before) throw notFound('설정');
      await trx
        .updateTable('core.setting')
        .set({ value: sql`${JSON.stringify(value)}::jsonb`, updated_by: a.accountId })
        .where('key', '=', key)
        .execute();
      await logAccess(trx, 'setting_changed', `setting:${key}`, { before: before.value, after: value });
      return { key, value };
    });
    if (key === 'lan_attendance_enabled' || key === 'lan_attendance_schedule') {
      await publishLanSchedule(db, deps.config.lanPresenceDir).catch(() => undefined);
    }
    return saved;
  });

  /**
   * 연차 달력이 움직일 수 있는 범위. 시작은 2026-01.
   * 끝은 다음 해 12월, 공휴일·휴진 자료가 더 뒤까지 있으면 그 해 12월.
   * 그 사이 빈 달도 달력은 그린다(여기서 달을 자르지 않음).
   */
  app.get('/api/calendar/span', async (req) => {
    requireAuth(req);
    return inTx(db, dbContext(req), async (trx) => {
      const row = await sql<{ y: number }>`
        SELECT GREATEST(
          coalesce((SELECT EXTRACT(YEAR FROM max(day))::int FROM core.kr_public_holiday), 0),
          coalesce((SELECT EXTRACT(YEAR FROM max(day))::int FROM core.calendar_day), 0)
        ) AS y`.execute(trx);
      const today = todayOf(deps);
      return { start: '2026-01', endYear: Math.max(today.year + 1, row.rows[0]?.y ?? 0) };
    });
  });

  /** 이번 달~다음 해 말, 진료일이 20일 이하인 달. 원장만. 토요일 진료 칸은 없어서 토요일은 세지 않는다. */
  app.get('/api/calendar/clinic-days', async (req) => {
    requireAuth(req, ['owner']);
    return inTx(db, dbContext(req), async (trx) => ({ months: await shortMonths(trx, todayOf(deps).toString()) }));
  });

  /** 공휴일·휴무일·제62조 휴무일 */
  app.get('/api/calendar', async (req) => {
    requireAuth(req);
    const q = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100) }), req.query);
    return inTx(db, dbContext(req), async (trx) => ({
      days: await trx
        .selectFrom('core.calendar_day')
        .select(['day', 'kind', 'name', 'agreement_id'])
        .where('day', '>=', `${q.year}-01-01`)
        .where('day', '<=', `${q.year}-12-31`)
        .orderBy('day')
        .execute(),
    }));
  });

  app.post('/api/calendar', async (req) => {
    const a = requireAuth(req, ['owner', 'desk', 'staff']);
    const body = parse(z.object({ day: isoDate, kind: z.enum(['public_holiday', 'clinic_closed']), name: z.string().trim().min(1).max(40) }), req.body);
    const saved = await inTx(db, dbContext(req), async (trx) => {
      if (a.role !== 'owner') {
        if (body.kind !== 'clinic_closed') throw forbidden('공휴일 등록은 원장님만 할 수 있습니다.');
        if (!(await mayEnterCompensatory(trx, a))) throw forbidden('치과 휴진일은 원장님과 중간관리자(원장님이 지정한 직원의 개인 로그인)만 등록할 수 있습니다.');
      }
      const used = await trx.selectFrom('leave.request').select('id').where('leave_date', '=', body.day).where('status', '=', 'approved').executeTakeFirst();
      await trx.insertInto('core.calendar_day').values(body).execute();
      const shortMonth = body.kind === 'clinic_closed' ? await noticeIfClinicDaysDropped(trx, body.day, a.role === 'owner') : null;
      const review = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM leave.compensatory_notice
        WHERE created_at = now()
          AND reason = 'closure'
          AND leave.week_monday(day) = leave.week_monday(${body.day}::date)
      `.execute(trx);
      return {
        ok: true,
        // 이미 승인된 연차가 있는 날을 휴일로 바꾸면 그 연차는 차감 대상이 아니게 된다 → 원장이 확인하도록 알림
        warning: used ? '이 날짜에 이미 승인된 연차가 있습니다. 휴일에는 연차를 쓰지 않으므로 해당 신청을 확인해 주세요.' : null,
        compensatoryCancelled: (review.rows[0]?.n ?? 0) > 0 ? '이 주의 보상반차를 자동 취소했습니다. 알림에서 확인해 주세요.' : null,
        shortMonth,
      };
    });
    // 휴일·휴진은 연차 소정근로일을 바꾼다 → 모든 직원 통장 대조(시스템 작업, 원장 역할, PR-3)
    const reconciled = await reconcileAll(db, todayOf(deps), { reason: `달력 날짜 추가(${body.day})`, createdBy: a.role === 'owner' ? a.accountId : null });
    publishDentweb();
    return { ...saved, reconciled: summarizeReconcile(reconciled) };
  });

  app.delete('/api/calendar/:day', async (req) => {
    const a = requireAuth(req, ['owner', 'desk', 'staff']);
    const { day } = parse(z.object({ day: isoDate }), req.params);
    const removed = await inTx(db, dbContext(req), async (trx) => {
      const row = await trx.selectFrom('core.calendar_day').select('kind').where('day', '=', day).executeTakeFirst();
      if (!row) throw notFound('달력 날짜');
      if (a.role !== 'owner') {
        if (row.kind !== 'clinic_closed' || !(await mayEnterCompensatory(trx, a))) {
          throw forbidden('치과 휴진일만 지울 수 있습니다.');
        }
      }
      if (row.kind === 'art62_substitution') throw conflict('art62_day', '제62조 휴무일은 이미 연차 차감 기록과 연결되어 있어 여기서 지울 수 없습니다.');
      await trx.deleteFrom('core.calendar_day').where('day', '=', day).execute();
      return { ok: true };
    });
    const reconciled = await reconcileAll(db, todayOf(deps), { reason: `달력 날짜 삭제(${day})`, createdBy: a.role === 'owner' ? a.accountId : null });
    publishDentweb();
    return { ...removed, reconciled: summarizeReconcile(reconciled) };
  });

}
