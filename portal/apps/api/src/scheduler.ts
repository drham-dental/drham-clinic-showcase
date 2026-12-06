// 매일 00:10(서울) 연차 발생 작업 + 서버를 켤 때 따라잡기 (ToDo 4.11, S15).
// 같은 주기에 보관·파기(Q29 ①②③ 알림까지, services/retention.ts)도 한 번. 새 타이머는 만들지 않는다.
// 공휴일: 켤 때 한 번, 그 뒤는 호스트 공휴일 폴더의 파일이 바뀔 때(원자적 교체 포함). 주기적으로 다시 보지 않는다.
// 받아 오기는 호스트 타이머(03:10, 최대 15분 흩어짐). 앱은 네트워크로 받지 않는다(HOLIDAY_FETCH_NETWORK=1 일 때만).
// 덴트웹 연차 표시: DENTWEB_LEAVE_SYNC=on 일 때만. desired.json·closed_days.json은 사건이 날 때. history.json은 매일 03:10(서울).
import { Temporal, TIME_ZONE } from '@dental/engine';
import type { AppDeps } from './auth.ts';
import { startHolidayFeedWatch } from './holidayWatch.ts';
import { runAccrual, type AccrualOutcome } from './services/accrual.ts';
import { runHolidaySync, type HolidaySyncOutcome } from './services/holidaySync.ts';
import { runRetention, type RetentionOutcome } from './services/retention.ts';
import { createHolidaySource, fileHolidaySource } from './services/holidaySource.ts';
import { publishClosedDays, publishDesiredLeaveSync, publishLeaveHistory } from './services/leaveSync.ts';
import { todayOf } from './time.ts';

export { feedStampChanged } from './services/holidaySource.ts';

/** history.json은 매일 이 시각(서울) 한 번. */
export const LEAVE_HISTORY_HOUR = 3;
export const LEAVE_HISTORY_MINUTE = 10;

/** now 다음의 00:10(서울)까지 남은 밀리초 */
export function msUntilNextRun(now: Date, hour = 0, minute = 10): number {
  const zdt = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(TIME_ZONE);
  let next = zdt.with({ hour, minute, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 });
  if (Temporal.ZonedDateTime.compare(next, zdt) <= 0) next = next.add({ days: 1 });
  return next.epochMilliseconds - now.getTime();
}

/** 다음 월요일 03:10(서울). isoWeekday 1=월 … 7=일. 그 시각이 지났으면 다음 주 */
export function msUntilNextWeekly(now: Date, isoWeekday = 1, hour = 3, minute = 10): number {
  const zdt = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(TIME_ZONE);
  let next = zdt.with({ hour, minute, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 });
  const delta = (isoWeekday - next.dayOfWeek + 7) % 7;
  next = next.add({ days: delta });
  if (Temporal.ZonedDateTime.compare(next, zdt) <= 0) next = next.add({ days: 7 });
  return next.epochMilliseconds - now.getTime();
}

export interface Scheduler {
  /** 지금 한 번(기동 시 따라잡기) */
  runNow(): Promise<AccrualOutcome>;
  /** 보관·파기(Q29). 00:10 연차 작업 바로 뒤와 기동 시 한 번. 던지지 않는다 */
  runRetention(): Promise<RetentionOutcome>;
  /** 올해·내년 공식 공휴일. 네트워크가 실패해도 던지지 않는다 */
  runHolidays(): Promise<HolidaySyncOutcome>;
  /** 오늘 이후 표시 목록. 동기화가 꺼져 있으면 바로 돌아온다 */
  publishDesired(): Promise<void>;
  /** 오늘 이후 공휴일·휴진. 동기화가 꺼져 있으면 바로 돌아온다 */
  publishClosedDays(): Promise<void>;
  /** 어제까지의 대조 목록. 동기화가 꺼져 있으면 바로 돌아온다 */
  publishHistory(): Promise<void>;
  stop(): void;
}

export function startScheduler(deps: AppDeps, log: { info: (o: object, m: string) => void; error: (o: object, m: string) => void }): Scheduler {
  let timer: NodeJS.Timeout | null = null;
  let historyTimer: NodeJS.Timeout | null = null;
  let feedWatch: { stop(): void } | null = null;
  let stopped = false;
  const run = async () => {
    const outcome = await runAccrual(deps.db, todayOf(deps), { logKey: deps.config.secrets.SESSION_SECRET });
    (outcome.ok ? log.info : log.error)(outcome, '연차 자동 발생 작업');
    return outcome;
  };
  const retention = async () => {
    const outcome = await runRetention(deps.db, deps.clock());
    (outcome.ok ? log.info : log.error)(outcome, '보관·파기 일일 작업(Q29)');
    return outcome;
  };
  const publishDesired = () => publishDesiredLeaveSync(deps);
  const publishClosed = () => publishClosedDays(deps);
  const publishHistory = () => publishLeaveHistory(deps);
  const runHolidays = async () => {
    const source = deps.config.holidayFetchNetwork ? createHolidaySource(deps.config.holidayApiKey) : fileHolidaySource(deps.config.holidayFeedDir);
    const outcome = await runHolidaySync(deps.db, source, todayOf(deps).toString(), log);
    // 새 공휴일이 보상반차를 지우면 표시 목록과 휴진일 파일도 바로 다시 계산한다
    if (outcome.ok && outcome.inserted > 0 && deps.config.dentwebLeaveSync) {
      try {
        await publishDesired();
      } catch (error) {
        log.error({ err: (error as Error).message }, '덴트웹 연차 표시 파일을 쓰지 못했습니다');
      }
      try {
        await publishClosed();
      } catch (error) {
        log.error({ err: (error as Error).message }, '덴트웹 휴진일 파일을 쓰지 못했습니다');
      }
    }
    return outcome;
  };
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        await run();
      } catch (error) {
        log.error({ err: (error as Error).message }, '연차 자동 발생 작업 실패');
      }
      await retention();
      schedule();
    }, msUntilNextRun(deps.clock()));
    timer.unref();
  };
  const scheduleHistory = () => {
    if (stopped || !deps.config.dentwebLeaveSync) return;
    historyTimer = setTimeout(async () => {
      try {
        await publishHistory();
      } catch (error) {
        log.error({ err: (error as Error).message }, '덴트웹 연차 대조 파일을 쓰지 못했습니다');
      }
      scheduleHistory();
    }, msUntilNextRun(deps.clock(), LEAVE_HISTORY_HOUR, LEAVE_HISTORY_MINUTE));
    historyTimer.unref();
  };
  schedule();
  if (!deps.config.holidayFetchNetwork) {
    feedWatch = startHolidayFeedWatch(deps.config.holidayFeedDir, async () => {
      try {
        const outcome = await runHolidays();
        return outcome.ok;
      } catch (error) {
        log.error({ err: (error as Error).message }, '공휴일 갱신 실패');
        return false;
      }
    }, log);
  }
  scheduleHistory();
  return {
    runNow: run,
    runRetention: retention,
    runHolidays,
    publishDesired,
    publishClosedDays: publishClosed,
    publishHistory,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      feedWatch?.stop();
      if (historyTimer) clearTimeout(historyTimer);
    },
  };
}
