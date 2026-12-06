// 병원 휴무일 연차 일괄 차감 (근로기준법 제62조, ToDo 4.6, 테스트 S8·S9·S16).
//
// - 근로자대표와의 서면 합의서를 먼저 등록한다(종이 원본 보관 위치 필수).
// - 합의서 없이 진행하려 하면 경고하고 원장 확인을 받아야 진행된다(S8). 그 사실을 신청 기록에 남긴다.
// - 합의서가 있으면 각 사용 기록에 합의서가 연결된다(S9).
// - 연차가 부족한 직원(잔여 0, 입사 직후, 알바 연차 꺼짐)은 차감하지 않고 '유급 휴무(합의서 제5조 A안, 통상임금 100%)'로
//   기록한다. 결근·무급으로 처리하지 않는다(S16, 결정 ⑩).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { checkRequest, computeLeave, scheduledMinutesOn, type LeaveUsage } from '@dental/engine';
import { dbContext, requireAuth, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { ApiError, conflict } from '../errors.ts';
import { recordConvertedHalfDayUses } from '../services/compensatory.ts';
import { ledgerRow, loadLeaveInput } from '../services/leave.ts';
import { queueDesiredPublish } from '../services/leaveSync.ts';
import { isoDate, parse, uuid, z } from '../validate.ts';
import { lockStaff, parseDay, todayOf } from './common.ts';

export const PAID_OFF_LABEL = '유급 휴무(합의서 제5조, 통상임금 100%) — 연차 차감 없음, 결근·무급 아님';
const PAID_OFF_REASON: Record<string, string> = {
  insufficient_balance: '연차 잔여 부족',
  no_leave_entitlement: '아직 발생한 연차 없음',
  parttime_leave_off: '파트타임 연차 꺼짐(1차 버전)',
};

export function registerArt62Routes(app: FastifyInstance, deps: AppDeps): void {
  const { db, clock } = deps;

  app.get('/api/art62/agreements', async (req) => {
    requireAuth(req, ['owner']);
    return inTx(db, dbContext(req), async (trx) => ({
      agreements: await trx
        .selectFrom('leave.art62_agreement')
        .select(['id', 'agreement_no', 'agreed_on', 'worker_rep_name', 'valid_period', 'target_description', 'original_location', 'registered_at'])
        .orderBy('agreed_on', 'desc')
        .execute(),
    }));
  });

  app.post('/api/art62/agreements', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(
      z.object({
        agreementNo: z.string().trim().min(1).max(40),
        agreedOn: isoDate,
        workerRepName: z.string().trim().min(1).max(40),
        validFrom: isoDate,
        validTo: isoDate,
        targetDescription: z.string().trim().min(1).max(500),
        originalLocation: z.string().trim().min(1).max(100),
      }),
      req.body,
    );
    return inTx(db, dbContext(req), async (trx) => ({
      agreement: await trx
        .insertInto('leave.art62_agreement')
        .values({
          agreement_no: body.agreementNo,
          agreed_on: body.agreedOn,
          worker_rep_name: body.workerRepName,
          valid_period: sql<string>`daterange(${body.validFrom}::date, ${body.validTo}::date, '[]')`,
          target_description: body.targetDescription,
          original_location: body.originalLocation,
          registered_by: a.accountId,
        })
        .returning(['id', 'agreement_no'])
        .executeTakeFirstOrThrow(),
    }));
  });

  /** 휴무일 일괄 차감. 합의서 없이 하려면 confirmWithoutAgreement=true가 있어야 진행(S8) */
  app.post('/api/art62/apply', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(
      z.object({
        day: isoDate,
        name: z.string().trim().min(1).max(40).optional(),
        agreementId: uuid.optional(),
        confirmWithoutAgreement: z.boolean().optional(),
      }),
      req.body,
    );
    const day = parseDay(body.day);
    const today = todayOf(deps);
    const publishDentweb = () => queueDesiredPublish(deps, app.log);
    if (!body.agreementId && !body.confirmWithoutAgreement) {
      throw new ApiError(
        409,
        'agreement_missing',
        '제62조 서면 합의서가 등록되지 않았습니다. 합의 없이 연차를 일괄 차감하면 법 위반이 될 수 있습니다. ' +
          '합의서를 먼저 등록하거나, 그래도 진행하려면 확인을 눌러 주세요.',
        { needsConfirm: true },
      );
    }
    const applied = await inTx(db, dbContext(req), async (trx) => {
      let agreement: { id: string; agreement_no: string } | null = null;
      if (body.agreementId) {
        agreement =
          (await trx
            .selectFrom('leave.art62_agreement')
            .select(['id', 'agreement_no'])
            .where('id', '=', body.agreementId)
            .where(sql<boolean>`valid_period @> ${body.day}::date`)
            .executeTakeFirst()) ?? null;
        if (!agreement) throw conflict('agreement_not_valid', '이 합의서는 그 날짜에 효력이 없습니다(유효 기간 확인).');
      }
      const existing = await trx.selectFrom('core.calendar_day').select(['kind']).where('day', '=', body.day).executeTakeFirst();
      if (existing && existing.kind !== 'art62_substitution') throw conflict('not_working_day', '이미 공휴일·휴무일로 등록된 날입니다(소정근로일이 아니라 연차를 쓰지 않음).');
      if (!existing) {
        await trx
          .insertInto('core.calendar_day')
          .values({ day: body.day, kind: 'art62_substitution', name: body.name ?? '병원 휴무일(연차 대체)', agreement_id: agreement?.id ?? null })
          .execute();
      }

      const staff = await trx
        .selectFrom('core.staff')
        .select(['id', 'name'])
        .where('status', '=', 'active')
        .where('hire_date', '<=', body.day)
        .where((eb) => eb.or([eb('last_work_date', 'is', null), eb('last_work_date', '>=', body.day)]))
        .orderBy('name')
        .execute();
      const deducted: { staffId: string; name: string; minutes: number }[] = [];
      const paidOff: { staffId: string; name: string; reason: string; reasonLabel: string; label: string }[] = [];
      const skipped: { staffId: string; name: string; reason: string }[] = [];
      const now = clock();
      for (const s of staff) {
        await lockStaff(trx, s.id);
        const input = await loadLeaveInput(trx, s.id);
        if (scheduledMinutesOn(input.terms, input.calendar, day) === 0) {
          skipped.push({ staffId: s.id, name: s.name, reason: '그날 근무일이 아님' });
          continue;
        }
        const already = await trx
          .selectFrom('leave.request')
          .select('id')
          .where('staff_id', '=', s.id)
          .where('leave_date', '=', body.day)
          .where('status', 'in', ['pending', 'approved'])
          .executeTakeFirst();
        const offAlready = await trx.selectFrom('leave.art62_paid_off').select('day').where('staff_id', '=', s.id).where('day', '=', body.day).executeTakeFirst();
        if (already || offAlready) {
          skipped.push({ staffId: s.id, name: s.name, reason: already ? '이미 그날 연차 신청이 있음' : '이미 유급 휴무로 처리됨' });
          continue;
        }
        const id = randomUUID();
        const usage: LeaveUsage = { id, date: day, unit: 'full', ...(agreement ? { agreementId: agreement.agreement_no } : {}) };
        const check = checkRequest(input, today, [usage]);
        const before = computeLeave(input, today);
        if (!check.ok) {
          const reason =
            before.leaveStatus === 'no_leave' ? 'no_leave_entitlement' : before.leaveStatus === 'parttime_disabled' ? 'parttime_leave_off' : before.grants.length === 0 ? 'no_leave_entitlement' : 'insufficient_balance';
          await trx
            .insertInto('leave.art62_paid_off')
            .values({ staff_id: s.id, day: body.day, agreement_id: agreement?.id ?? null, reason, created_by: a.accountId })
            .execute();
          paidOff.push({ staffId: s.id, name: s.name, reason, reasonLabel: PAID_OFF_REASON[reason]!, label: PAID_OFF_LABEL });
          continue;
        }
        await trx
          .insertInto('leave.request')
          .values({
            id,
            staff_id: s.id,
            leave_date: body.day,
            unit: 'full',
            minutes: check.minutes,
            status: 'approved',
            channel: 'art62_bulk',
            requested_by: a.accountId,
            requested_device: req.device!.id,
            decided_by: a.accountId,
            decided_at: now,
            agreement_id: agreement?.id ?? null,
            art62_without_agreement: !agreement,
          })
          .execute();
        const after = computeLeave({ ...input, usages: [...(input.usages ?? []), usage] }, today);
        const use = [...after.events, ...after.scheduledUses].find((e) => e.kind === 'use' && e.usage?.id === id);
        if (use) {
          await trx
            .insertInto('leave.ledger')
            .values(ledgerRow(use, s.id, { requestId: id, agreementId: agreement?.id ?? null, createdBy: a.accountId }))
            .onConflict((oc) => oc.column('entry_key').doNothing())
            .execute();
        }
        await recordConvertedHalfDayUses(trx, s.id, today, a.accountId);
        deducted.push({ staffId: s.id, name: s.name, minutes: check.minutes });
      }
      return {
        day: body.day,
        agreement: agreement ? { id: agreement.id, agreementNo: agreement.agreement_no } : null,
        withoutAgreement: !agreement,
        deducted,
        paidOff,
        skipped,
      };
    });
    publishDentweb();
    return applied;
  });

  /** 휴무일별 유급 휴무 처리 목록 */
  app.get('/api/art62/paid-off', async (req) => {
    requireAuth(req, ['owner', 'desk']);
    const q = parse(z.object({ day: isoDate }), req.query);
    return inTx(db, dbContext(req), async (trx) => {
      const rows = await trx
        .selectFrom('leave.art62_paid_off as p')
        .innerJoin('core.staff_names as s', 's.id', 'p.staff_id')
        .select(['p.staff_id', 's.name', 'p.reason', 'p.agreement_id'])
        .where('p.day', '=', q.day)
        .execute();
      return { day: q.day, paidOff: rows.map((r) => ({ ...r, reasonLabel: PAID_OFF_REASON[r.reason], label: PAID_OFF_LABEL })) };
    });
  });
}
