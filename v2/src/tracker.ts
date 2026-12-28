export class Tracker {
  readonly started = Date.now();
  private minutes = new Map<number, { requests: number; refused: number; errors: number }>();
  private times: number[] = [];
  private at = 0;

  request(status: number, ms: number) {
    const m = Math.floor(Date.now() / 60_000);
    let slot = this.minutes.get(m);
    if (!slot) {
      this.minutes.set(m, slot = { requests: 0, refused: 0, errors: 0 });
      for (const k of this.minutes.keys()) if (k <= m - 60) this.minutes.delete(k);
    }
    slot.requests++;
    if (status >= 500) slot.errors++; else if (status >= 400) slot.refused++;
    this.times[this.at++ % 1000] = ms;
  }
  view() {
    const now = Math.floor(Date.now() / 60_000), hour = { requests: 0, refused: 0, errors: 0 };
    for (const [k, v] of this.minutes) if (k > now - 60) { hour.requests += v.requests; hour.refused += v.refused; hour.errors += v.errors; }
    const sorted = [...this.times].sort((a, b) => a - b);
    return {
      startedAt: this.started, hour,
      typicalMs: sorted[Math.floor(sorted.length * .5)] ?? 0, slowMs: sorted[Math.floor(sorted.length * .95)] ?? 0,
    };
  }
}
