// 경로(route)들이 함께 쓰는 도우미: 요청 횟수 제한, 직원별 잠금(+ 시각 도우미 다시 내보내기).
import { sql } from 'kysely';
import type { Trx } from '../db/index.ts';
import { tooMany } from '../errors.ts';

export { parseDay, seoulDateTime, seoulTimestamp, todayOf } from '../time.ts';

/** 같은 직원의 연차 계산·기록을 한 번에 하나씩(동시에 두 신청이 같은 잔액을 쓰지 않게) */
export async function lockStaff(trx: Trx, staffId: string, scope = 'leave'): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${scope}:${staffId}`}, 0))`.execute(trx);
}

/**
 * 간단한 요청 횟수 제한(메모리). 등록 코드·로그인처럼 추측 공격이 가능한 곳에 쓴다.
 * 계정 잠금(5회)과 별개로, 한 기기(IP)가 짧은 시간에 너무 많이 시도하지 못하게 한다.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly clock: () => Date;

  constructor(limit: number, windowMs: number, clock: () => Date) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.clock = clock;
  }

  /** 한 번 시도. 한도를 넘으면 429 */
  hit(key: string): void {
    const now = this.clock().getTime();
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    }
    const cur = this.hits.get(key);
    if (!cur || cur.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    cur.count++;
    if (cur.count > this.limit) throw tooMany();
  }
}

/**
 * 실패만 세는 제한(메모리). 출퇴근 태블릿 PIN 처럼 정상 사용은 많고(아침에 여러 직원이 연달아) 틀린 시도만 막아야 하는 곳.
 * 직원별 5회 잠금과 별개로, 한 기기에서 여러 직원 이름을 번갈아 고르며 PIN 을 맞혀 보는 것을 막는다.
 */
export class FailureLimiter {
  private readonly fails = new Map<string, { count: number; resetAt: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly clock: () => Date;

  constructor(limit: number, windowMs: number, clock: () => Date) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.clock = clock;
  }

  /** 이미 한도만큼 틀렸으면 429(시도 전에 부름) */
  check(key: string): void {
    const cur = this.fails.get(key);
    if (cur && cur.resetAt > this.clock().getTime() && cur.count >= this.limit) throw tooMany();
  }

  /** 틀린 시도 한 번 */
  fail(key: string): void {
    const now = this.clock().getTime();
    if (this.fails.size > 10_000) {
      for (const [k, v] of this.fails) if (v.resetAt <= now) this.fails.delete(k);
    }
    const cur = this.fails.get(key);
    if (!cur || cur.resetAt <= now) this.fails.set(key, { count: 1, resetAt: now + this.windowMs });
    else cur.count++;
  }
}
