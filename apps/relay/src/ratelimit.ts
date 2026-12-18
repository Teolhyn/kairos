/** Fixed-window rate limits: per key, and across all keys (new keys are free to make). */
export class RateLimit {
  private readonly hits = new Map<string, number[]>();
  private all: number[] = [];

  constructor(
    private readonly perKey: number,
    private readonly global: number,
    private readonly windowMs: number,
  ) {}

  /** Why `key` must wait, or undefined when it may go now. Does not count a hit. */
  check(key: string, now = Date.now()): "key" | "global" | undefined {
    if (this.recent(this.hits.get(key) ?? [], now).length >= this.perKey) return "key";
    this.all = this.recent(this.all, now);
    if (this.all.length >= this.global) return "global";
    return undefined;
  }

  /** Counts one hit for `key`. */
  hit(key: string, now = Date.now()) {
    this.hits.set(key, [...this.recent(this.hits.get(key) ?? [], now), now]);
    this.all.push(now);
    for (const [k, times] of this.hits) if (!this.recent(times, now).length) this.hits.delete(k);
  }

  private recent(times: number[], now: number) {
    return times.filter((t) => now - t < this.windowMs);
  }
}
