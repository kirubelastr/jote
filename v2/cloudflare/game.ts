import { DurableObject } from 'cloudflare:workers';
import { ADMIN_NAME, saveHash } from '../src/admin.ts';
import { type App, createApp } from '../src/app.ts';
import { drand } from '../src/beacon.ts';
import type { Answer, Call } from '../src/http.ts';
import { type Arg, type Db, Store } from '../src/store.ts';
import { Tracker } from '../src/tracker.ts';
import { answer, noPage, readCall, refuse } from './web.ts';

class CloudDb implements Db {
  private storage: DurableObjectStorage;
  constructor(storage: DurableObjectStorage) { this.storage = storage; }
  all(sql: string, args: Arg[]) { return this.storage.sql.exec(sql, ...args).toArray(); }
  run(sql: string, args: Arg[]) {
    this.storage.sql.exec(sql, ...args).toArray();
    const one = (what: string) => Number(this.storage.sql.exec<{ n: number }>(`SELECT ${what} n`).one().n);
    return { get changes() { return one('changes()'); }, get lastInsertRowid() { return one('last_insert_rowid()'); } };
  }
  exec(sql: string) { this.storage.sql.exec(sql).toArray(); }
  tx<T>(fn: () => T): T { return this.storage.transactionSync(fn); }
  close() {}
}

const line = (level: string, event: string, fields: object) => JSON.stringify({ level, event, ...fields });
/** Goes to Workers Logs. Never pass passwords, session keys or secrets here. */
const cloudLog = () => ({
  onProblem: (() => {}) as (level: 'info' | 'warn' | 'error', event: string, detail: string) => void,
  info(event: string, fields: object = {}) { console.log(line('info', event, fields)); },
  warn(event: string, fields: object = {}) { console.warn(line('warn', event, fields)); this.tell('warn', event, fields); },
  error(event: string, error: unknown, fields: object = {}) {
    const all = { ...fields, error: error instanceof Error ? error.stack ?? error.message : String(error) };
    console.error(line('error', event, all)); this.tell('error', event, all);
  },
  tell(level: 'warn' | 'error', event: string, fields: object) { try { this.onProblem(level, event, JSON.stringify(fields).slice(0, 2000)); } catch { /* logging must never break the game */ } },
});

/** The whole game: one object, one database. Every coin has to come from the same house, so it is not split up. */
export class Jote extends DurableObject<Env> {
  private app: App;
  private store: Store;
  private swept = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new Store(new CloudDb(ctx.storage));
    const known = this.store.meta('ledger_problem'), log = cloudLog();
    this.app = createApp({
      store: this.store, log, tracker: new Tracker(), beacon: drand, rateLimits: true, build: env.VERSION.id || 'local', clock: Number(env.CLOCK_MINUTES),
      problems: [...(known ? [known] : []), ...this.store.auditNewest(500)],
      health: () => ({ databaseMb: Math.round(ctx.storage.sql.databaseSize / 1e5) / 10, cloud: true }),
      gameAddress: () => ({ gameUrl: env.GAME_URL }),
    });
    this.setOwner((env as Env & { OWNER?: string }).OWNER);
  }

  /** The first admin comes from the OWNER secret, "name:salt:hash". Setting a new one also resets a lost password. */
  private setOwner(secret: string | undefined) {
    if (!secret || this.store.meta('owner_secret') === secret) return;
    const at = secret.indexOf(':'), name = secret.slice(0, at), hash = secret.slice(at + 1).trim();
    if (!ADMIN_NAME.test(name) || !/^[0-9a-f]{32}:[0-9a-f]{64}$/.test(hash)) { console.error('The OWNER secret is not in the right form'); return; }
    saveHash(this.store, name, 'owner', hash);
    this.store.setMeta('owner_secret', secret);
  }

  async game(call: Call): Promise<Answer> {
    const out = await this.app.game(call);
    await this.plan(call.method);
    return out;
  }
  async admin(call: Call): Promise<Answer> {
    const out = await this.app.admin(call);
    await this.plan(call.method);
    return out;
  }
  healthy() { return this.app.healthy(); }

  async alarm() {
    await this.app.tick();
    await this.app.draw();
    if (Date.now() - this.swept > 600_000) { this.swept = Date.now(); await this.app.sweep(); }
    await this.plan('ALARM');
  }
  /** Sets the alarm for the next spin or clean-up. With nothing to do there is no alarm, and the object can sleep. */
  private async plan(why: string) {
    if (why === 'GET' && this.planned) return;
    this.planned = true;
    const next = this.app.healthy() ? this.app.games.nextWork() : null;
    if (next === null) return;
    const at = Math.max(next, Date.now() + (why === 'ALARM' ? 500 : 0)), now = await this.ctx.storage.getAlarm();
    if (now === null || at < now) await this.ctx.storage.setAlarm(at);
  }
  private planned = false;
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname, ip = request.headers.get('cf-connecting-ip') ?? 'local';
    if (path === '/healthz') { const ok = await env.JOTE.getByName('main').healthy(); return Response.json({ ok }, { status: ok ? 200 : 503 }); }
    // No such file: this answers with 404.html. Browsers opening a wrong address get it without starting the Worker.
    if (!path.startsWith('/api/')) return noPage(request, env.ASSETS);
    if (!(await env.FLOOD.limit({ key: ip })).success) return refuse(429, 'Too fast. Wait a moment');
    return answer(() => readCall(request, ip), call => env.JOTE.getByName('main').game(call));
  },
} satisfies ExportedHandler<Env>;
