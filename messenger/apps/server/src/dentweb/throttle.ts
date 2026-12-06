/** 프로세스 메모리의 슬라이딩 윈도우. 다시 켜면 비워진다(기본 제한). */
export class SlidingThrottle {
  private hits: number[] = [];

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  take(): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const t = this.now();
    this.hits = this.hits.filter((x) => t - x < this.windowMs);
    if (this.hits.length >= this.limit) {
      const oldest = this.hits[0] ?? t;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - t) / 1000));
      return { ok: false, retryAfterSeconds };
    }
    this.hits.push(t);
    return { ok: true };
  }
}
