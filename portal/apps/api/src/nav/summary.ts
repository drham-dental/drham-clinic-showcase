// 메신저 원장 요약이 읽을 수 있는 확인 항목. 환자 정보는 넣지 않는다.
// 승인 대기 건수(count)는 GET /portal/api/leave/pending-count 와 같다.
// 새 칸(loginRequired, expired, hint, href, attention)은 덧붙인 것이다. 예전 클라이언트는 count 만 읽는다.
import { sql } from 'kysely';
import type { Trx } from '../db/index.ts';
import { weekReport } from '../services/attendance.ts';
import { d } from '@dental/engine';

export interface AttentionItem {
  code: 'pin_locked' | 'missing_clock_in' | 'backup';
  level: 'red' | 'yellow';
  message: string;
  href: string;
}

export interface NavSummary {
  /** 연차 승인 대기. 원장 세션일 때만 */
  count?: number;
  loginRequired: boolean;
  expired: boolean;
  /** 로그인이 없을 때 한 줄. 있으면 메신저 줄이 비지 않는다 */
  hint: string | null;
  /** 힌트를 누르면 여는 주소. 원장·데스크 로그인 */
  href: string | null;
  attention: AttentionItem[];
}

export const RELOGIN_HREF = '/admin/login';

export function loggedOutSummary(expired: boolean): NavSummary {
  return {
    loginRequired: true,
    expired,
    hint: expired ? '로그인이 만료되었습니다. 다시 로그인해 주세요.' : '다시 로그인해 주세요.',
    href: RELOGIN_HREF,
    attention: [],
  };
}

/** 원장 세션에서만. PIN 잠김·출근 미기록·백업 실패 */
export async function ownerSummary(trx: Trx, today: string, now: Date): Promise<NavSummary> {
  const pending = await trx
    .selectFrom('leave.request')
    .select(sql<number>`count(*)::int`.as('count'))
    .where('status', '=', 'pending')
    .executeTakeFirstOrThrow();
  const accounts = await trx
    .selectFrom('core.account')
    .select(['role', 'locked_at', 'locked_until'])
    .where('disabled_at', 'is', null)
    .execute();
  const pinLocked = accounts.filter((a) => a.role === 'staff' && (a.locked_at || (a.locked_until && new Date(a.locked_until) > now))).length;
  const staff = await trx.selectFrom('core.staff').select('id').where('status', '=', 'active').execute();
  let missing = 0;
  for (const s of staff) {
    const week = await weekReport(trx, s.id, d(today));
    missing += week.days.filter((x) => x.date.toString() < today && (x.scheduledMinutes ?? 0) > 0 && !x.clockIn && !x.clockOut && !x.leave).length;
  }
  const backup = (await sql<{ ok: boolean; message: string }>`SELECT * FROM ops.backup_warning()`.execute(trx)).rows[0];
  const attention: AttentionItem[] = [];
  if (backup && !backup.ok) attention.push({ code: 'backup', level: 'red', message: backup.message, href: '/owner/system' });
  if (pinLocked) attention.push({ code: 'pin_locked', level: 'yellow', message: `PIN 잠김 ${pinLocked}명`, href: '/settings/attendance' });
  if (missing) attention.push({ code: 'missing_clock_in', level: 'yellow', message: `출근 미기록 ${missing}건`, href: '/owner/hours' });
  return { count: pending.count, loginRequired: false, expired: false, hint: null, href: null, attention };
}
