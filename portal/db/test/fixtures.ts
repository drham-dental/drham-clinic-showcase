// 테스트용 가짜 직원·계정·기기. migrator(표의 주인) 연결로 넣는다.
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest();

export interface Person {
  staffId: string;
  accountId: string;
}

export interface World {
  ownerAccountId: string;
  kioskDeviceId: string;
  deskDeviceId: string;
  a: Person; // 직원 A
  b: Person; // 직원 B
  desk: Person; // 데스크 직원(직원 계정 + 데스크 계정)
  deskAccountId: string;
}

export async function addStaff(c: pg.ClientBase, name: string, hire = '2025-03-02', weekly: number[] = [480, 480, 480, 480, 480, 0, 0]): Promise<Person> {
  const s = await c.query(`INSERT INTO core.staff (name, job_title, hire_date, phone) VALUES ($1, '치과위생사', $2, '010-0000-9999') RETURNING id`, [name, hire]);
  const staffId: string = s.rows[0].id;
  await c.query(`INSERT INTO core.staff_private (staff_id, gender, birth_date, address) VALUES ($1, 'female', '1995-01-01', '가상시 가상로 1')`, [staffId]);
  await c.query(`INSERT INTO core.work_term (staff_id, period, employment_type, daily_minutes) VALUES ($1, daterange($2::date, NULL), 'regular', $3)`, [staffId, hire, weekly]);
  const a = await c.query(`INSERT INTO core.account (staff_id, role, pin_hash) VALUES ($1, 'staff', 'x') RETURNING id`, [staffId]);
  return { staffId, accountId: a.rows[0].id };
}

export async function makeWorld(c: pg.ClientBase): Promise<World> {
  const owner = await c.query(`INSERT INTO core.account (role, login_id, password_hash) VALUES ('owner', 'admin', 'x') RETURNING id`);
  const dev = async (purpose: string) =>
    (await c.query(`INSERT INTO core.device (name, purpose, token_hash) VALUES ($1, $1, $2) RETURNING id`, [purpose, sha256(randomBytes(16))])).rows[0].id as string;
  const a = await addStaff(c, '가짜직원가');
  const b = await addStaff(c, '가짜직원나');
  const desk = await addStaff(c, '가짜데스크');
  const deskAcc = await c.query(`INSERT INTO core.account (staff_id, role, login_id, password_hash) VALUES ($1, 'desk', 'desk1', 'x') RETURNING id`, [desk.staffId]);
  return { ownerAccountId: owner.rows[0].id, kioskDeviceId: await dev('kiosk'), deskDeviceId: await dev('desk'), a, b, desk, deskAccountId: deskAcc.rows[0].id };
}

/** QR 카드 발급(토큰 원문을 돌려줌, DB에는 해시만) */
export async function issueCard(c: pg.ClientBase, staffId: string, token = randomBytes(24).toString('base64url')): Promise<string> {
  await c.query(`INSERT INTO attendance.card (staff_id, token_hash) VALUES ($1, $2)`, [staffId, sha256(token)]);
  return token;
}

/** 원장 승인된 연차 1건 + 통장 사용 기록 */
export async function ledgerGrant(c: pg.ClientBase, staffId: string, key: string, minutes = 480): Promise<number> {
  const r = await c.query(
    `INSERT INTO leave.ledger (staff_id, entry_key, kind, effective_date, minutes, expires_on, explanation)
     VALUES ($1, $2, 'grant_monthly', '2025-04-02', $3, '2026-03-01', '테스트 발생') RETURNING id`,
    [staffId, key, minutes],
  );
  return Number(r.rows[0].id);
}
