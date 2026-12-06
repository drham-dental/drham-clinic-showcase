// 가짜 데이터 넣기 (ToDo 3.8). `pnpm seed` — 미리보기·개발용 DB에만.
//
// - 실제 직원 정보 0건: Design.md 가짜 명단 8명(닥터함치과)만 넣는다.
// - 1년치 연차 신청(승인·대기·시기변경·취소), QR 출퇴근, 결근·무급휴직 예외, 제62조 휴무일, 출퇴근 보정 예시.
// - 연차 통장은 계산 엔진(@dental/engine)이 계산한 기록을 그대로 넣는다(손으로 만든 숫자 없음).
// - 운영 서버(PRODUCTION=1)나 이미 데이터가 있는 DB에서는 실행을 거부한다.
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  addDays,
  checkRequest,
  computeLeave,
  d,
  DEFAULT_SETTINGS,
  eachDay,
  makeCalendar,
  scheduledMinutesOn,
  todayInSeoul,
  Temporal,
  type AttendanceException,
  type LeaveInput,
  type LeaveUsage,
  type PlainDate,
  type Weekday,
  type WorkTerm,
} from '@dental/engine';
import { hashSecret, INITIAL_ADMIN_LOGIN_ID, INITIAL_ADMIN_PASSWORD } from '@dental/security';
import { FAKE_ART62, FAKE_CLINIC_NAME, FAKE_DENTIST, FAKE_HOLIDAYS, FAKE_LABELS, FAKE_QUEUE, FAKE_RETIREE, FAKE_STAFF, FAKE_STATION_PLACES, fakeCardToken, fakeMaskName, PREVIEW_DESK_LOGIN, PREVIEW_STAFF_PIN, rng } from './fake-data.ts';

const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest();

export interface SeedSummary {
  staff: number;
  requests: number;
  ledgerEntries: number;
  punches: number;
  balances: Record<string, number>;
}

function toEngineTerm(f: (typeof FAKE_STAFF)[number]): WorkTerm {
  const dailyMinutes: Partial<Record<Weekday, number>> = {};
  const dailyBreakMinutes: Partial<Record<Weekday, number>> = {};
  f.dailyMinutes.forEach((m, i) => {
    if (m > 0) dailyMinutes[(i + 1) as Weekday] = m;
  });
  f.dailyBreakMinutes?.forEach((m, i) => {
    if (f.dailyMinutes[i]! > 0) dailyBreakMinutes[(i + 1) as Weekday] = m;
  });
  return { start: d(f.hireDate), end: null, employmentType: f.employmentType, dailyMinutes, dailyBreakMinutes };
}

/** 서울 시각 문자열 → timestamptz 입력값 */
function seoul(date: PlainDate, hhmm: string, plusMinutes = 0): string {
  const t = Temporal.PlainTime.from(hhmm).add({ minutes: plusMinutes });
  return `${date.toString()}T${t.toString({ smallestUnit: 'minute' })}:00+09:00`;
}

/**
 * migrator 역할 연결(표의 주인)로 가짜 데이터를 넣는다. 한 트랜잭션이라 중간에 실패하면 아무것도 남지 않는다.
 * @param today 기준일(기본: 오늘 서울 날짜)
 */
export async function seedDatabase(client: pg.ClientBase, today: PlainDate): Promise<SeedSummary> {
  if (process.env.PRODUCTION === '1') throw new Error('[거부] 운영 모드(PRODUCTION=1)에서는 가짜 데이터를 넣지 않습니다.');
  const kind = await client.query("SELECT value #>> '{}' AS v FROM core.setting WHERE key = 'data_kind'");
  const count = await client.query('SELECT count(*)::int AS n FROM core.staff');
  if (kind.rows[0]?.v !== 'empty' || count.rows[0].n > 0) {
    throw new Error('[거부] 이미 데이터가 있는 DB입니다. 가짜 데이터는 빈 미리보기 DB에만 넣습니다.');
  }

  await client.query('BEGIN');
  try {
    const random = rng(20261019);
    await client.query("UPDATE core.setting SET value = to_jsonb($1::text) WHERE key = 'clinic_name'", [FAKE_CLINIC_NAME]);
    await client.query(`UPDATE core.setting SET value = '"fake"' WHERE key = 'data_kind'`);

    // 원장 계정: 첫 설치 흐름(C3)과 같게 admin / 12345, 첫 로그인에서 비밀번호·OTP·복구 코드 설정 필수
    const owner = await client.query(
      `INSERT INTO core.account (role, login_id, password_hash, must_change_password) VALUES ('owner', $1, $2, true) RETURNING id`,
      [INITIAL_ADMIN_LOGIN_ID, await hashSecret(INITIAL_ADMIN_PASSWORD)],
    );
    const pinHash = await hashSecret(PREVIEW_STAFF_PIN);
    const deskHash = await hashSecret(PREVIEW_DESK_LOGIN.password);
    const ownerId: string = owner.rows[0].id;
    const devices: Record<string, string> = {};
    for (const [name, purpose, location] of [['출퇴근 태블릿', 'kiosk', null], ['데스크 PC 1', 'desk', '데스크'], ['원장실 PC', 'owner', '원장실']] as const) {
      const r = await client.query(
        'INSERT INTO core.device (name, purpose, token_hash, registered_by, location) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [name, purpose, sha256(randomBytes(32)), ownerId, location],
      );
      devices[purpose] = r.rows[0].id;
    }
    // 메신저 자리(0020, 2026-10-24 원장 결정): 체어 1~3·진료실 1~2·상담실 공용 PC(가짜 — 기기 토큰 원문은 버림)
    for (const place of FAKE_STATION_PLACES) {
      await client.query(
        `INSERT INTO core.device (name, purpose, token_hash, registered_by, location) VALUES ($1, 'station', $2, $3, $4)`,
        [`${place} PC(가짜)`, sha256(randomBytes(32)), ownerId, place],
      );
    }

    // 달력
    for (const [day, name] of FAKE_HOLIDAYS) {
      await client.query(`INSERT INTO core.calendar_day (day, kind, name) VALUES ($1, 'public_holiday', $2)`, [day, name]);
    }
    const agreement = await client.query(
      `INSERT INTO leave.art62_agreement (agreement_no, agreed_on, worker_rep_name, valid_period, target_description, original_location, registered_by)
       VALUES ($1, $2, $3, daterange($4::date, $5::date, '[]'), $6, $7, $8) RETURNING id`,
      [FAKE_ART62.agreementNo, FAKE_ART62.agreedOn, FAKE_ART62.workerRepName, FAKE_ART62.validFrom, FAKE_ART62.validTo,
        FAKE_ART62.description, FAKE_ART62.originalLocation, ownerId],
    );
    const agreementId: string = agreement.rows[0].id;
    for (const day of FAKE_ART62.days) {
      await client.query(
        `INSERT INTO core.calendar_day (day, kind, name, agreement_id) VALUES ($1, 'art62_substitution', '징검다리 휴무(연차 대체)', $2)`,
        [day, agreementId],
      );
    }
    const calendar = makeCalendar(FAKE_HOLIDAYS.map(([day]) => day));

    const summary: SeedSummary = { staff: 0, requests: 0, ledgerEntries: 0, punches: 0, balances: {} };
    let correctionStaffId: string | null = null;

    for (const [index, f] of FAKE_STAFF.entries()) {
      const s = await client.query(
        'INSERT INTO core.staff (name, job_title, hire_date, phone) VALUES ($1, $2, $3, $4) RETURNING id',
        [f.name, f.jobTitle, f.hireDate, f.phone],
      );
      const staffId: string = s.rows[0].id;
      summary.staff++;
      await client.query(
        'INSERT INTO core.staff_private (staff_id, gender, birth_date, address, career) VALUES ($1, $2, $3, $4, $5)',
        [staffId, f.gender, f.birthDate, `가상시 가상구 숲속로 ${index + 1}길 (가짜 주소)`, '가상 경력(가짜)'],
      );
      await client.query(
        `INSERT INTO core.work_term (staff_id, period, employment_type, daily_minutes, daily_break_minutes, contract_issued)
         VALUES ($1, daterange($2::date, NULL, '[)'), $3, $4, $5, true)`,
        [staffId, f.hireDate, f.employmentType, f.dailyMinutes, f.dailyBreakMinutes],
      );
      const acc = await client.query(
        `INSERT INTO core.account (staff_id, role, pin_hash, pin_is_initial) VALUES ($1, 'staff', $2, false) RETURNING id`,
        [staffId, pinHash],
      );
      const staffAccountId: string = acc.rows[0].id;
      if (f.role === 'desk') {
        await client.query(
          `INSERT INTO core.account (staff_id, role, login_id, password_hash, password_changed_at) VALUES ($1, 'desk', $2, $3, now())`,
          [staffId, PREVIEW_DESK_LOGIN.loginId, deskHash],
        );
      }
      const card = await client.query(
        `INSERT INTO attendance.card (staff_id, medium, token_hash, issued_by) VALUES ($1, 'qr', $2, $3) RETURNING id`,
        [staffId, sha256(fakeCardToken(index)), ownerId],
      );
      const cardId: string = card.rows[0].id;

      // 예외(가짜): 최별 결근 1일, 이바다 무급휴직 2주
      const exceptions: AttendanceException[] = [];
      if (f.name === '최별') exceptions.push({ start: d('2026-04-14'), end: d('2026-04-14'), kind: 'absence' });
      if (f.name === '이바다') exceptions.push({ start: d('2026-07-01'), end: d('2026-07-14'), kind: 'unpaid_leave' });
      for (const e of exceptions) {
        await client.query(
          `INSERT INTO leave.attendance_exception (staff_id, period, kind, treatment, created_by)
           VALUES ($1, daterange($2::date, $3::date, '[]'), $4, $5, $6)`,
          [staffId, e.start.toString(), e.end.toString(), e.kind, e.kind === 'absence' ? 'absent' : 'excluded', ownerId],
        );
      }

      const term = toEngineTerm(f);
      const input: LeaveInput = {
        employee: { id: staffId, hireDate: d(f.hireDate), lastWorkDate: null },
        terms: [term],
        calendar,
        exceptions,
        usages: [],
        settings: DEFAULT_SETTINGS,
      };

      // 연차 신청: 지난 1년 동안 한 달에 한 번꼴로 종일·반차(잔여 안에서만, 엔진의 신청 검사 통과분만)
      const usages: LeaveUsage[] = [];
      const requestRows: { usage: LeaveUsage; status: string; channel: string; requestedOn: PlainDate; reason?: string }[] = [];
      const yearAgo = addDays(today, -365);
      const from = Temporal.PlainDate.compare(yearAgo, d(f.hireDate)) > 0 ? yearAgo : d(f.hireDate);
      for (let day = addDays(from, 20 + Math.floor(random() * 10)); Temporal.PlainDate.compare(day, addDays(today, 30)) < 0; day = addDays(day, 25 + Math.floor(random() * 20))) {
        let target = day;
        for (let k = 0; k < 7 && scheduledMinutesOn([term], calendar, target) === 0; k++) target = addDays(target, 1);
        if (scheduledMinutesOn([term], calendar, target) === 0) continue;
        const usage: LeaveUsage = { id: crypto.randomUUID(), date: target, unit: random() < 0.3 ? 'half_am' : 'full' };
        // 신청일은 오늘을 넘지 않는다(미래 날짜의 '신청 시각'이 화면에 보이지 않게)
        const requestedOn = Temporal.PlainDate.compare(addDays(target, -7), today) > 0 ? addDays(today, -Math.floor(random() * 3)) : addDays(target, -7);
        const check = checkRequest({ ...input, usages }, requestedOn, [usage]);
        if (!check.ok) continue;
        const future = Temporal.PlainDate.compare(target, today) > 0;
        const status = future && random() < 0.6 ? 'pending' : 'approved';
        if (status === 'approved') usages.push(usage);
        requestRows.push({ usage, status, channel: random() < 0.15 ? 'desk_proxy' : 'self', requestedOn });
      }
      // 날짜에 따라 위 무작위 신청에 '신청 중'이 하나도 없을 수 있다(예: 기준일 2026-10-25·27) — 동료 달력 화면(E2E 3d)이
      // 늘 '신청 중'을 보이도록 이바다에게 앞으로 1~4주 안의 신청 중 1건을 둔다(이미 있으면 그대로). 매달 첫 주는 피한다 —
      // E2E가 '다음 달 첫 빈 날'에 새로 신청하므로 그 칸이 붐벼 '+N'에 가려지지 않게
      if (f.name === '이바다' && !requestRows.some((r) => r.status === 'pending')) {
        for (let k = 7; k < 28; k++) {
          const target = addDays(today, k);
          if (target.day <= 7 || scheduledMinutesOn([term], calendar, target) === 0) continue;
          if (requestRows.some((r) => Temporal.PlainDate.compare(r.usage.date, target) === 0)) continue;
          const usage: LeaveUsage = { id: crypto.randomUUID(), date: target, unit: 'full' };
          if (!checkRequest({ ...input, usages }, today, [usage]).ok) continue;
          requestRows.push({ usage, status: 'pending', channel: 'self', requestedOn: today });
          break;
        }
      }
      // 이바다 신청 화면은 본인 날을 고를 수 없다. 무작위 미래 휴가가 그 날과만 겹치면 '쉬는 사람' 버튼이 없다
      // (E2E 3g 휴대폰). 최별에게, 이바다가 근무하고 본인 신청이 없는 날에 신청 중 1건을 둔다. 매달 1~7일은 피한다.
      if (f.name === '최별') {
        const placed = await client.query<{ name: string; day: string }>(
          `SELECT s.name, r.leave_date::text AS day
           FROM leave.request r JOIN core.staff s ON s.id = r.staff_id
           WHERE r.status IN ('pending', 'approved') AND r.leave_date > $1::date AND r.leave_date <= ($1::date + 62)`,
          [today.toString()],
        );
        const seaOff = new Set(placed.rows.filter((r) => r.name === '이바다').map((r) => r.day));
        const othersOff = new Set(placed.rows.filter((r) => r.name !== '이바다').map((r) => r.day));
        for (const r of requestRows) {
          if ((r.status === 'pending' || r.status === 'approved') && Temporal.PlainDate.compare(r.usage.date, today) > 0) othersOff.add(r.usage.date.toString());
        }
        const seaTerm = toEngineTerm(FAKE_STAFF.find((s) => s.name === '이바다')!);
        const seaCanPick = [...othersOff].some((day) => !seaOff.has(day) && d(day).day > 7 && scheduledMinutesOn([seaTerm], calendar, d(day)) > 0);
        if (!seaCanPick) {
          for (let k = 8; k <= 55; k++) {
            const target = addDays(today, k);
            if (target.day <= 7 || scheduledMinutesOn([term], calendar, target) === 0 || scheduledMinutesOn([seaTerm], calendar, target) === 0) continue;
            if (seaOff.has(target.toString()) || requestRows.some((r) => Temporal.PlainDate.compare(r.usage.date, target) === 0)) continue;
            const usage: LeaveUsage = { id: crypto.randomUUID(), date: target, unit: 'full' };
            if (!checkRequest({ ...input, usages }, today, [usage]).ok) continue;
            requestRows.push({ usage, status: 'pending', channel: 'self', requestedOn: today });
            break;
          }
        }
      }
      // 시기변경 요청 1건(사유 필수)과 직원 취소 1건 — 김하늘만
      if (f.name === '김하늘') {
        requestRows.push({ usage: { id: crypto.randomUUID(), date: d('2026-11-16'), unit: 'full' }, status: 'reschedule_requested', channel: 'self', requestedOn: addDays(today, -2), reason: '같은 날 위생사 2명 부재로 진료 운영이 어렵습니다(가짜 사유)' });
        requestRows.push({ usage: { id: crypto.randomUUID(), date: d('2026-11-20'), unit: 'half_pm' }, status: 'cancelled_by_staff', channel: 'self', requestedOn: addDays(today, -5) });
      }
      // 제62조 휴무일 일괄 차감(잔여가 있는 정규직만. 부족하면 차감 없이 유급 휴무 — 결정 ⑩)
      for (const day of FAKE_ART62.days) {
        const usage: LeaveUsage = { id: crypto.randomUUID(), date: d(day), unit: 'full', agreementId: FAKE_ART62.agreementNo };
        if (Temporal.PlainDate.compare(d(day), d(f.hireDate)) < 0) continue;
        if (checkRequest({ ...input, usages }, addDays(d(day), -14), [usage]).ok) {
          usages.push(usage);
          requestRows.push({ usage, status: 'approved', channel: 'art62_bulk', requestedOn: addDays(d(day), -14) });
        }
      }

      for (const r of requestRows) {
        const minutes = scheduledMinutesOn([term], calendar, r.usage.date) / (r.usage.unit === 'full' ? 1 : 2);
        const decided = r.status === 'approved' || r.status === 'reschedule_requested';
        await client.query(
          `INSERT INTO leave.request (id, staff_id, leave_date, unit, minutes, status, channel, requested_by, requested_at,
             requested_device, decided_by, decided_at, reschedule_reason, agreement_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [r.usage.id, staffId, r.usage.date.toString(), r.usage.unit, minutes, r.status, r.channel,
            r.channel === 'art62_bulk' ? ownerId : staffAccountId, seoul(r.requestedOn, '10:00'),
            r.channel === 'art62_bulk' ? devices.owner : devices.kiosk,
            decided ? ownerId : null, decided ? seoul(r.requestedOn, '18:30') : null, r.reason ?? null,
            r.channel === 'art62_bulk' ? agreementId : null],
        );
        summary.requests++;
      }

      // 연차 통장 = 계산 엔진 결과. 승인된 미래 사용도 승인 순간 통장에 기록한다(Concept 부록 B2-8)
      const result = computeLeave({ ...input, usages }, today);
      for (const e of [...result.events, ...result.scheduledUses]) {
        await client.query(
          `INSERT INTO leave.ledger (staff_id, entry_key, kind, effective_date, minutes, expires_on, period, allocations,
             legal_refs, explanation, needs_review, review_reasons, request_id, agreement_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::date IS NULL THEN NULL ELSE daterange($7::date, $8::date, '[]') END,
             $9, $10, $11, $12, $13, $14, $15, $16)`,
          [staffId, e.key, e.kind, e.date.toString(), e.minutes, e.expiresOn?.toString() ?? null,
            e.period?.start.toString() ?? null, e.period?.end.toString() ?? null,
            e.allocations ? JSON.stringify(e.allocations) : null, e.legalRefs, e.explanation, e.needsReview, e.reviewReasons,
            e.kind === 'use' ? e.usage!.id : null, e.usage?.agreementId ? agreementId : null, null],
        );
        summary.ledgerEntries++;
      }
      summary.balances[f.name] = result.remainingMinutes;

      // QR 출퇴근: 지난 1년(입사 후) 소정근로일. 연차·결근·무급휴직 날은 없음. 가끔 퇴근 미기록.
      const offDays = new Set([...usages.filter((u) => u.unit === 'full').map((u) => u.date.toString())]);
      const halfDays = new Map(usages.filter((u) => u.unit !== 'full').map((u) => [u.date.toString(), u.unit]));
      for (const e of exceptions) for (const x of eachDay(e.start, e.end)) offDays.add(x.toString());
      let missingOut = 0;
      for (const day of eachDay(from, addDays(today, -1))) {
        const minutes = scheduledMinutesOn([term], calendar, day);
        if (minutes === 0 || offDays.has(day.toString()) || FAKE_ART62.days.includes(day.toString())) continue;
        const brk = f.dailyBreakMinutes?.[day.dayOfWeek - 1] ?? 0;
        const half = halfDays.get(day.toString());
        const workMinutes = half ? minutes / 2 : minutes;
        const inShift = half === 'half_am' ? workMinutes : 0;
        const inAt = seoul(day, f.startTime, inShift + Math.floor(random() * 9) - 4);
        const outAt = seoul(day, f.startTime, inShift + workMinutes + (half ? 0 : brk) + Math.floor(random() * 12));
        await client.query(
          `INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method, card_id, device_id)
           VALUES ($1, $2, $3, 'in', 'qr', $4, $5)`,
          [staffId, day.toString(), inAt, cardId, devices.kiosk],
        );
        summary.punches++;
        if (random() < 0.01 && missingOut < 2) {
          missingOut++;
          continue; // 퇴근 미기록(보정 예시)
        }
        await client.query(
          `INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method, card_id, device_id)
           VALUES ($1, $2, $3, 'out', 'qr', $4, $5)`,
          [staffId, day.toString(), outAt, cardId, devices.kiosk],
        );
        summary.punches++;
      }

      if (f.name === '박구름') correctionStaffId = staffId;
    }

    // 보정 예시(박구름): 데스크 보정 요청(확인 대기) 1건, 원장이 직접 고친 것 1건 — 데스크 계정이 만들어진 뒤에
    if (correctionStaffId) {
      const deskAcc = await client.query(`SELECT id FROM core.account WHERE role = 'desk'`);
      const lastDays = await client.query(
        `SELECT work_date::text AS day FROM attendance.punch WHERE staff_id = $1 GROUP BY work_date ORDER BY work_date DESC LIMIT 2`,
        [correctionStaffId],
      );
      const [d1, d2] = lastDays.rows.map((r) => d(r.day));
      if (d1 && d2) {
        await client.query(
          `INSERT INTO attendance.correction (staff_id, work_date, field, new_time, reason, status, requested_by)
           VALUES ($1, $2, 'clock_out', $3, '퇴근 찍기를 잊음(가짜 사유)', 'pending', $4)`,
          [correctionStaffId, d1.toString(), seoul(d1, '16:05'), deskAcc.rows[0].id],
        );
        await client.query(
          `INSERT INTO attendance.correction (staff_id, work_date, field, new_time, reason, status, requested_by, confirmed_by, confirmed_at)
           VALUES ($1, $2, 'clock_in', $3, '태블릿 오류로 늦게 찍힘(가짜 사유)', 'confirmed', $4, $4, now())`,
          [correctionStaffId, d2.toString(), seoul(d2, '09:30'), ownerId],
        );
      }
    }

    await seedRetiree(client, today);
    await seedDentistAndLabels(client, today, ownerId, pinHash, summary);
    await seedOps(client, today, random);
    await seedQueue(client);

    await client.query('COMMIT');
    return summary;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

/** 두 번째 원장(가짜, 기준일 입사 — 기록 없음)과 메신저 표시 라벨(0022 Q28) */
async function seedDentistAndLabels(client: pg.ClientBase, today: PlainDate, ownerId: string, pinHash: string, summary: SeedSummary) {
  const f = FAKE_DENTIST;
  const s = await client.query('INSERT INTO core.staff (name, job_title, hire_date, phone) VALUES ($1, $2, $3, $4) RETURNING id', [f.name, f.jobTitle, today.toString(), f.phone]);
  const staffId: string = s.rows[0].id;
  summary.staff++;
  summary.balances[f.name] = 0;
  await client.query('INSERT INTO core.staff_private (staff_id, gender, birth_date, address, career) VALUES ($1, $2, $3, $4, $5)', [
    staffId, f.gender, f.birthDate, `가상시 가상구 숲속로 ${FAKE_STAFF.length + 1}길 (가짜 주소)`, '가상 경력(가짜)',
  ]);
  await client.query(
    `INSERT INTO core.work_term (staff_id, period, employment_type, daily_minutes, daily_break_minutes, contract_issued)
     VALUES ($1, daterange($2::date, NULL, '[)'), 'regular', '{480,480,480,480,480,0,0}', '{60,60,60,60,60,0,0}', true)`,
    [staffId, today.toString()],
  );
  await client.query(`INSERT INTO core.account (staff_id, role, pin_hash, pin_is_initial) VALUES ($1, 'staff', $2, false)`, [staffId, pinHash]);
  await client.query(`INSERT INTO attendance.card (staff_id, medium, token_hash, issued_by) VALUES ($1, 'qr', $2, $3)`, [staffId, sha256(fakeCardToken(FAKE_STAFF.length)), ownerId]);
  await client.query('INSERT INTO core.person_label (staff_id, display_name, updated_by) VALUES ($1, $2, $3)', [staffId, f.displayName, ownerId]);
  for (const l of FAKE_LABELS) {
    await client.query(
      `INSERT INTO core.person_label (staff_id, display_prefix, updated_by) SELECT id, $2, $3 FROM core.staff WHERE name = $1 AND status = 'active'`,
      [l.name, l.prefix, ownerId],
    );
  }
}

/** 퇴사한 가짜 직원: 계정은 막고 카드·연차 기록 없음. 마지막 근무일 다음 날로 근로조건 끝 */
async function seedRetiree(client: pg.ClientBase, today: PlainDate) {
  const last = addDays(today, -FAKE_RETIREE.lastWorkDaysAgo);
  const s = await client.query(
    `INSERT INTO core.staff (name, job_title, hire_date, phone, status, last_work_date) VALUES ($1, $2, $3, $4, 'retired', $5) RETURNING id`,
    [FAKE_RETIREE.name, FAKE_RETIREE.jobTitle, FAKE_RETIREE.hireDate, FAKE_RETIREE.phone, last.toString()],
  );
  await client.query(
    `INSERT INTO core.work_term (staff_id, period, employment_type, daily_minutes, daily_break_minutes, contract_issued)
     VALUES ($1, daterange($2::date, $3::date, '[)'), 'regular', '{480,480,480,480,480,0,0}', '{60,60,60,60,60,0,0}', true)`,
    [s.rows[0].id, FAKE_RETIREE.hireDate, addDays(last, 1).toString()],
  );
  await client.query(`INSERT INTO core.account (staff_id, role, pin_hash, disabled_at) VALUES ($1, 'staff', $2, now())`, [s.rows[0].id, 'disabled-fake']);
}

/**
 * 대시보드 미리보기용 운영 기록(가짜): 최근 10일 NAS 백업(하루 3회, 3일 전 낮 1회 실패), 월간 자동 복원 시험,
 * 분기 리허설 1건, 호스트 감시 1건. 지금 시각보다 뒤의 회차는 넣지 않는다.
 */
async function seedOps(client: pg.ClientBase, today: PlainDate, random: () => number) {
  const now = Date.now();
  for (let i = 10; i >= 0; i--) {
    const day = addDays(today, -i);
    for (const hhmm of ['02:00', '12:30', '19:30']) {
      const started = new Date(seoul(day, hhmm));
      const minutes = 2 + Math.floor(random() * 3);
      const finished = new Date(started.getTime() + minutes * 60_000);
      if (finished.getTime() > now) continue;
      const failed = i === 3 && hhmm === '12:30';
      await client.query(
        `INSERT INTO ops.backup_run (started_at, finished_at, kind, target, ok, byte_size, checksum, message)
         VALUES ($1, $2, $3, 'nas', $4, $5, $6, $7)`,
        [started, finished, day.day === 1 && hhmm === '02:00' ? 'monthly' : 'daily', !failed,
          failed ? null : 41_000_000 + Math.floor(random() * 6_000_000),
          failed ? null : createHash('sha256').update(`fake-backup-${day}-${hhmm}`).digest('hex'),
          failed ? 'NAS 공유 폴더에 연결하지 못함(가짜 — 다음 회차 성공)' : null],
      );
    }
  }
  // 매월 1일 03:30 자동 복원 시험(지난 두 달), 분기 리허설(수동) 1건
  for (const back of [1, 0]) {
    const first = today.with({ day: 1 }).subtract({ months: back });
    const at = new Date(seoul(first, '03:30'));
    if (at.getTime() > now) continue;
    await client.query(`INSERT INTO ops.restore_test (at, source, ok, duration_seconds, details) VALUES ($1, 'nas', true, $2, '{"fake": true}')`, [at, 170 + Math.floor(random() * 40)]);
  }
  await client.query(
    `INSERT INTO ops.restore_test (at, source, ok, duration_seconds, details) VALUES ($1, 'rehearsal', true, 5400, '{"manual": true, "note": "원장 PC 가상 머신(가짜)"}')`,
    [new Date(seoul(addDays(today, -40), '12:00'))],
  );
  await client.query(`INSERT INTO ops.health_snapshot (at, metrics) VALUES (now() - interval '1 minute', $1)`, [
    {
      fake: true,
      cpu: { percent: 7 },
      memory: { percent: 38, total_bytes: 16 * 2 ** 30 },
      disk: { percent: 12, free_bytes: 410 * 2 ** 30 },
      temp: { celsius: 46 },
      uptime_seconds: 3 * 86_400 + 4 * 3600,
      boot_at: new Date(now - (3 * 86_400 + 4 * 3600) * 1000).toISOString(),
      time_sync: { synchronized: true },
      smart: { passed: true },
      nas: { connected: true, free_bytes: 1.6 * 2 ** 40, total_bytes: 2 * 2 ** 40 },
      containers: { running: 3, expected: 3 },
      cert: { days_left: 340 },
      updates: { security: 0, reboot_required: false },
      boot_check: { ok: true, problems: '' },
    },
  ]);
}

/** 대기실 TV 미리보기용 대기 순번(가짜). 가린 이름은 메신저 서버 규칙과 같은 모양(fakeMaskName)으로 넣는다.
 *  화면은 오늘(서울)만 보여 준다. 자정이 막 지난 뒤에도 빠지지 않게, 시각은 오늘 0시보다 앞으로 가지 않는다. */
async function seedQueue(client: pg.ClientBase) {
  for (const [i, q] of FAKE_QUEUE.entries()) {
    await client.query(
      `INSERT INTO messenger.queue_entry (patient_name, masked_name, status, department, sort_order, reception_no, created_at, called_at)
       VALUES (
         $1, $2, $3, $4, $5, $6,
         GREATEST(now() - make_interval(mins => $7::int), ((now() AT TIME ZONE 'Asia/Seoul')::date) AT TIME ZONE 'Asia/Seoul'),
         CASE WHEN $3 = 'waiting' THEN NULL
              ELSE GREATEST(now() - make_interval(mins => $7::int - 5), ((now() AT TIME ZONE 'Asia/Seoul')::date) AT TIME ZONE 'Asia/Seoul')
         END)`,
      [q.name, fakeMaskName(q.name), q.status, q.department, i + 1, q.receptionNo, q.minutesAgo],
    );
  }
}

// 명령줄: node seed/seed.ts [--today YYYY-MM-DD]
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_MIGRATOR_URL;
  if (!url) {
    console.error('[중단] DATABASE_MIGRATOR_URL(미리보기 DB의 migrator 접속 주소)이 필요합니다.');
    process.exit(1);
  }
  const i = process.argv.indexOf('--today');
  const today = i > 0 ? d(process.argv[i + 1]!) : todayInSeoul(Temporal.Now.instant());
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const s = await seedDatabase(client, today);
    console.log(`[완료] 가짜 데이터: 직원 ${s.staff}명, 연차 신청 ${s.requests}건, 통장 기록 ${s.ledgerEntries}건, 출퇴근 ${s.punches}건 (기준일 ${today})`);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
