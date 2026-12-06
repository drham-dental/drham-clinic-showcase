// 호스트가 받아 둔 공휴일 폴더를 지켜본다. 한 시간마다 시각을 보지 않는다.
// 폴더를 본다. 파일 inode를 보면 원자적 교체(임시 파일 → rename) 뒤에 감시가 죽는다.
import { watch, type FSWatcher } from 'node:fs';
import { feedStampChanged, holidayFeedStamp } from './services/holidaySource.ts';

type Log = { error: (o: object, m: string) => void };

/** 파일이 바뀌면 run 을 한 번 부른다. 시각이 그대로면 부르지 않는다. run 이 성공하면 시각을 기억한다. */
export function startHolidayFeedWatch(
  dir: string,
  run: () => Promise<boolean>,
  log: Log,
  debounceMs = 400,
): { stop(): void } {
  let stopped = false;
  let stamp = holidayFeedStamp(dir);
  let running = false;
  let pending = false;
  let timer: NodeJS.Timeout | null = null;
  let watcher: FSWatcher | null = null;

  const kick = () => {
    if (stopped) return;
    if (running) {
      pending = true;
      return;
    }
    const next = holidayFeedStamp(dir);
    if (!feedStampChanged(stamp, next)) return;
    running = true;
    void run()
      .then((ok) => {
        if (ok) stamp = holidayFeedStamp(dir);
      })
      .catch((error: unknown) => {
        log.error({ err: (error as Error).message }, '공휴일 파일 반영 실패');
      })
      .finally(() => {
        running = false;
        if (pending && !stopped) {
          pending = false;
          kick();
        }
      });
  };

  const arm = () => {
    if (stopped) return;
    try {
      watcher = watch(dir, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          kick();
        }, debounceMs);
        timer.unref();
      });
    } catch (error) {
      log.error({ err: (error as Error).message }, '공휴일 폴더를 지켜보지 못합니다');
      return;
    }
    watcher.on('error', (error) => {
      log.error({ err: error.message }, '공휴일 폴더 감시가 끊겼습니다');
      watcher?.close();
      watcher = null;
      if (!stopped) queueMicrotask(arm);
    });
  };
  arm();

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      watcher?.close();
      watcher = null;
    },
  };
}
