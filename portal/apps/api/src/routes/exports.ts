// 엑셀 내보내기 (ToDo 4.10): 직원별 연차 대장, 월별 근무시간표. 원장 전용, 내보낼 때마다 접속 기록 1건.
// 인쇄용 화면(브라우저 'PDF로 저장')은 화면 단계(ToDo 5)에서 같은 API 응답으로 만든다.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { citations, COMPENSATORY_EXPORT_LABEL, hoursText, KIND_LABEL, type LeaveResult } from '@dental/engine';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { workDays } from '../services/attendance.ts';
import { leaveSummary } from '../services/reconcile.ts';
import { parse, uuid, z } from '../validate.ts';
import { buildXlsx, type Cell, type Sheet } from '../xlsx.ts';
import { parseDay, seoulDateTime, todayOf } from './common.ts';

const BREAK_SOURCE: Record<string, string> = {
  recorded: '실제 기록',
  waiver: '휴게 미사용 요청',
  schedule: '근무표',
  legal_minimum: '법정 최소(기본값)',
  none: '',
};

function send(reply: FastifyReply, file: Buffer, name: string) {
  return reply
    .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('content-disposition', `attachment; filename="export.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`)
    .header('cache-control', 'no-store')
    .send(file);
}

function hm(t: Date | null): string {
  const x = seoulDateTime(t);
  return x ? x.toPlainTime().toString({ smallestUnit: 'minute' }) : '';
}

export function registerExportRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db } = deps;

  app.get('/api/exports/leave-ledger.xlsx', async (req, reply) => {
    requireAuth(req, ['owner']);
    const q = parse(z.object({ staffId: uuid.optional() }), req.query);
    const today = todayOf(deps);
    const file = await inTx(db, dbContext(req), async (trx) => {
      let query = trx.selectFrom('core.staff').select(['id', 'name', 'status']).orderBy('name');
      if (q.staffId) query = query.where('id', '=', q.staffId);
      const staff = await query.execute();
      const summary: Cell[][] = [['이름', '상태', '1일 기준', '잔여', '승인 대기', '신청 가능', '소멸 수당 대상(분)', '퇴직 정산(분)', '원장 확인 필요']];
      const sheets: Sheet[] = [];
      for (const s of staff) {
        const { result } = await leaveSummary(trx, s.id, today);
        summary.push(summaryRow(s.name, s.status, result));
        if (result.leaveStatus !== 'active') continue;
        const rows: Cell[][] = [['날짜', '종류', '분', '시간', '사용 가능 마지막 날', '설명', '법 근거', '원장 확인 필요']];
        for (const e of [...result.events, ...result.scheduledUses]) {
          rows.push([
            e.date.toString(),
            KIND_LABEL[e.kind] + (result.scheduledUses.includes(e) ? '(예정)' : ''),
            e.minutes,
            hoursText(Math.abs(e.minutes)),
            e.expiresOn?.toString() ?? '',
            e.explanation,
            citations(e.legalRefs, e.date).join(', '),
            e.needsReview ? e.reviewReasons.join(' / ') : '',
          ]);
        }
        sheets.push({ name: s.name, rows, widths: [12, 22, 8, 10, 16, 60, 24, 40] });
      }
      await logAccess(trx, 'export', 'leave-ledger', { staff_count: staff.length, as_of: today.toString() });
      return buildXlsx([{ name: '요약', rows: summary, widths: [12, 8, 12, 16, 16, 16, 14, 12, 40] }, ...sheets]);
    });
    return send(reply, file, `연차대장_${today.toString()}.xlsx`);
  });

  app.get('/api/exports/monthly-hours.xlsx', async (req, reply) => {
    requireAuth(req, ['owner']);
    const q = parse(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }), req.query);
    const from = parseDay(`${q.month}-01`);
    const to = from.with({ day: from.daysInMonth });
    const file = await inTx(db, dbContext(req), async (trx) => {
      const staff = await trx
        .selectFrom('core.staff')
        .select(['id', 'name'])
        .where('hire_date', '<=', to.toString())
        .where((eb) => eb.or([eb('last_work_date', 'is', null), eb('last_work_date', '>=', from.toString())]))
        .orderBy('name')
        .execute();
      const detail: Cell[][] = [['이름', '날짜', '소정(분)', '출근', '퇴근', '체류(분)', '휴게(분)', '휴게 기준', '실근로(분)', '실근로', '보정', '경고·확인']];
      const summary: Cell[][] = [['이름', '소정 합계(분)', '실근로 합계(분)', '실근로 합계', '경고 수']];
      for (const s of staff) {
        const { days } = await workDays(trx, s.id, from, to);
        let net = 0;
        let sched = 0;
        let warns = 0;
        for (const x of days) {
          net += x.netMinutes;
          sched += x.scheduledMinutes ?? 0;
          warns += x.warnings.length;
          if (!x.clockIn && !x.clockOut && x.scheduledMinutes === 0) continue;
          detail.push([
            s.name,
            x.date.toString(),
            x.scheduledMinutes,
            hm(x.clockIn),
            hm(x.clockOut),
            x.grossMinutes,
            x.breakMinutes,
            BREAK_SOURCE[x.breakSource],
            x.netMinutes,
            hoursText(x.netMinutes),
            x.corrected ? '보정됨' : '',
            [...x.warnings.map((w) => w.message), ...x.reviewReasons].join(' / '),
          ]);
        }
        summary.push([s.name, sched, net, hoursText(net), warns]);
      }
      const comp = await trx
        .selectFrom('leave.compensatory_half_day as c')
        .innerJoin('core.staff as s', 's.id', 'c.staff_id')
        .select(['s.name', 'c.day'])
        .where('c.status', '=', 'active')
        .where('c.day', '>=', from.toString())
        .where('c.day', '<=', to.toString())
        .orderBy('c.day')
        .orderBy('s.name')
        .execute();
      const compRows: Cell[][] = [['이름', '날짜', '구분'], ...comp.map((c) => [c.name, c.day, COMPENSATORY_EXPORT_LABEL])];
      await logAccess(trx, 'export', 'monthly-hours', { month: q.month, staff_count: staff.length });
      return buildXlsx([
        { name: `${q.month} 요약`, rows: summary, widths: [12, 14, 16, 14, 10] },
        { name: `${q.month} 일별`, rows: detail, widths: [12, 12, 9, 8, 8, 9, 9, 16, 10, 12, 8, 60] },
        { name: '보상휴가', rows: compRows, widths: [12, 12, 18] },
      ]);
    });
    return send(reply, file, `월별근무시간_${q.month}.xlsx`);
  });
}

function summaryRow(name: string, status: string, r: LeaveResult): Cell[] {
  const st = status === 'active' ? '재직' : '퇴사';
  if (r.leaveStatus === 'no_leave') return [name, st, '', '연차 없음', '', '', '', '', ''];
  if (r.leaveStatus === 'parttime_disabled') return [name, st, '', '파트타임: 1차 버전 연차 미표시', '', '', '', '', ''];
  const day = r.dayBasis?.minutes;
  const t = (m: number) => (day ? `${Math.round((m / day) * 100) / 100}일 (${hoursText(m)})` : hoursText(m));
  return [
    name,
    st,
    day ? hoursText(day) : '',
    t(r.remainingMinutes),
    t(r.pendingMinutes),
    t(r.availableMinutes),
    r.payable.expiredMinutes,
    r.payable.settlementMinutes,
    r.needsReview ? r.reviewReasons.join(' / ') : '',
  ];
}
