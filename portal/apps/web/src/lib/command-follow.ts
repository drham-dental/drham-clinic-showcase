// '지금 백업'처럼 호스트가 잠시 뒤 끝내는 요청만, 그 결과가 보일 때까지만 몇 번 다시 읽는다.
// 결과가 오거나 횟수를 채우면 멈춘다. 화면을 켜 둔 동안 계속 읽지 않는다.

export const COMMAND_FOLLOW_TRIES = 4;
export const COMMAND_FOLLOW_GAP_MS = 15_000;

export function commandSettled(commands: { id: string; finished_at: string | null }[] | undefined, id: string): boolean {
  return commands?.some((c) => c.id === id && c.finished_at !== null) ?? false;
}

/** read 가 true 이거나 tries 번 읽으면 멈춘다. 돌려준 함수를 부르면 기다림을 취소한다. */
export function followCommandResult(opts: {
  read: () => Promise<boolean>;
  tries?: number;
  gapMs?: number;
  schedule?: (fn: () => void, ms: number) => number;
  cancel?: (id: number) => void;
}): () => void {
  const tries = opts.tries ?? COMMAND_FOLLOW_TRIES;
  const gapMs = opts.gapMs ?? COMMAND_FOLLOW_GAP_MS;
  const schedule = opts.schedule ?? ((fn, ms) => window.setTimeout(fn, ms) as unknown as number);
  const cancel = opts.cancel ?? ((id) => window.clearTimeout(id));
  let n = 0;
  let timer: number | null = null;
  let stopped = false;
  const step = () => {
    if (stopped) return;
    timer = schedule(() => {
      void (async () => {
        if (stopped) return;
        n += 1;
        const done = await opts.read().catch(() => false);
        if (stopped || done || n >= tries) return;
        step();
      })();
    }, gapMs);
  };
  step();
  return () => {
    stopped = true;
    if (timer !== null) cancel(timer);
  };
}
