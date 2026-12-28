import { appendFile, appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type Level = 'info' | 'warn' | 'error';
const KEEP_DAYS = 30, DAY_LIMIT = 100_000_000, FULL = 5_000_000;

/** One JSON object per line, one file per day. Lines are written in batches so logging never slows a spin.
 * Never pass passwords, session keys or secrets here. */
export class Log {
  private dir: string;
  private lines: string[] = [];
  private waiting = 0;
  private size = 0;
  private day = '';
  private busy = false;
  private timer: ReturnType<typeof setInterval>;
  /** Warnings and errors are also handed over here, for the admin page. */
  onProblem: (level: Level, event: string, detail: string) => void = () => {};

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.timer = setInterval(() => this.flush(), 500);
    this.timer.unref();
    this.clean();
  }
  info(event: string, fields: object = {}) { this.write('info', event, fields); }
  warn(event: string, fields: object = {}) { this.write('warn', event, fields); }
  error(event: string, error: unknown, fields: object = {}) {
    this.write('error', event, { ...fields, error: error instanceof Error ? error.stack ?? error.message : String(error) });
  }

  private file() { return join(this.dir, `${this.day}.log`); }
  private write(level: Level, event: string, fields: object) {
    const now = new Date(), day = now.toISOString().slice(0, 10);
    if (day !== this.day) {
      this.flushNow();
      this.day = day;
      try { this.size = statSync(this.file()).size; } catch { this.size = 0; }
    }
    const line = JSON.stringify({ time: now.toISOString(), level, event, ...fields }) + '\n';
    if (level !== 'info') {
      console.error(line.trimEnd());
      try { this.onProblem(level, event, JSON.stringify(fields).slice(0, 2000)); } catch { /* logging must never break the game */ }
    }
    // A flood must not fill the disk or the memory.
    if (this.size > DAY_LIMIT || this.waiting > FULL) return;
    this.size += line.length;
    this.waiting += line.length;
    this.lines.push(line);
  }
  private take() { const text = this.lines.join(''); this.lines = []; this.waiting = 0; return text; }
  private flush() {
    if (this.busy || !this.lines.length) return;
    this.busy = true;
    appendFile(this.file(), this.take(), e => { this.busy = false; if (e) console.error('log not written', e.message); });
  }
  flushNow() {
    if (this.lines.length) try { appendFileSync(this.file(), this.take()); } catch (e) { console.error('log not written', e); }
  }
  clean() {
    const oldest = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const f of readdirSync(this.dir)) if (/^\d{4}-\d\d-\d\d\.log$/.test(f) && f < oldest) rmSync(join(this.dir, f), { force: true });
  }
  close() { clearInterval(this.timer); this.flushNow(); }
}
