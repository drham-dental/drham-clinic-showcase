// 연차 권한의 '사람'(리뷰 수정 1차 PR-2, 정리안 D, 2026-11-26 원장 결정 Q1).
//
// - 중간관리자 = core.staff.can_request_leave_for_others(화면 이름표만 '중간관리자', 원장이 직원 상세에서 지정).
//   **개인 직원 로그인(role staff)** 에서만 중간관리자다. 데스크 공용 계정(role desk)은 플래그와 상관없이 아니다(Q1).
//   DB 도 같은 규칙: core.staff_may_proxy_leave() 가 계정 역할 staff 를 본다(0052).
// - 자리(기기 용도)는 보지 않는다(2026-12-01 18:38 원장님: "컴퓨터 위치에 따라 권한을 주지 말고 … 두명이 로그인할경우
//   중간관리자메뉴를 띄워주게 하자 / 어디 컴퓨터에서 로그인 하더라도"). 예전 Q2 의 '데스크·원장실 자리만' 조건을 없앴다.
//   등록된 기기·업무망·무조작 자동 로그아웃 같은 공통 조건은 로그인 쪽(auth.ts)에서 그대로 걸린다.
// - 메뉴 표시(/api/auth/me 의 leaveManager)와 API 권한(requireOwnerOrManager 등)이 같은 함수를 쓴다.
import type { FastifyRequest } from 'fastify';
import type { AuthInfo } from './auth.ts';
import type { Trx } from './db/index.ts';
import { forbidden } from './errors.ts';

/** 이 로그인이 중간관리자인지(개인 직원 로그인 + 플래그). 어느 기기든 같다. 원장은 false(원장은 원장 화면을 쓴다) */
export async function isLeaveManager(trx: Trx, auth: AuthInfo | null): Promise<boolean> {
  if (!auth || auth.role !== 'staff' || !auth.staffId) return false;
  const row = await trx.selectFrom('core.staff').select('can_request_leave_for_others').where('id', '=', auth.staffId).executeTakeFirst();
  return row?.can_request_leave_for_others === true;
}

/** 원장이거나 중간관리자여야 한다. 아니면 403 */
export async function requireOwnerOrManager(trx: Trx, req: FastifyRequest, message: string): Promise<'owner' | 'manager'> {
  if (req.auth?.role === 'owner') return 'owner';
  if (await isLeaveManager(trx, req.auth)) return 'manager';
  throw forbidden(message);
}
