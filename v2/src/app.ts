import { createHmac, randomBytes } from 'node:crypto';
import { createAdmin } from './admin.ts';
import type { Beacon } from './beacon.ts';
import { Desk } from './desk.ts';
import { Games } from './games.ts';
import { type Answer, type Call, HEADERS, Limiter, int, text } from './http.ts';
import type { Logger } from './log.ts';
import { GROUPS, PAIRS, QUADS, STAKES, TRIPLES, VERSION, chances, returned } from './odds.ts';
import { GameError, type Store } from './store.ts';
import type { Tracker } from './tracker.ts';

const API_HEADERS = { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const REQUEST_ID = /^[A-Za-z0-9-]{16,64}$/;
const LOOK = /^[0-7][0-5]$/;
const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]{0,15}$/u;

export type AppConfig = {
  store: Store; log: Logger; tracker: Tracker; beacon: Beacon; rateLimits: boolean; build: string;
  /** Problems found in the coin record. While there are any, no coins move. */
  problems: string[];
  /** Minutes the players' clock is ahead of UTC, so "today" starts at their midnight. */
  clock: number;
  health: () => object; gameAddress: () => object;
};

/** The whole game without a web server or a disk, so it runs the same on Cloudflare and on a computer. */
export function createApp(cfg: AppConfig) {
  const { store, log, tracker, problems } = cfg;
  let noted = 0;
  log.onProblem = (level, event, detail) => { if (noted++ < 60) store.run('INSERT INTO events(ts,level,event,detail) VALUES(?,?,?,?)', Date.now(), level, event, detail); };
  const games = new Games(store, cfg.beacon, log);
  const desk = new Desk(store, games);
  if (problems.length) log.error('LEDGER PROBLEM - betting is locked', problems.slice(0, 5).join('; '));
  const apiHeaders = { ...API_HEADERS, 'X-Build': cfg.build };
  const byIp = new Limiter(40, 120), byAccount = new Limiter(8, 20), guests = new Limiter(1 / 30, 10), demos = new Limiter(1 / 15, 20);
  const reports = new Limiter(1 / 30, 5);
  const visitorKey = randomBytes(16), visitor = (ip: string) => createHmac('sha256', visitorKey).update(ip).digest('hex').slice(0, 10);
  const seen = new Map<number, number>();
  const sawPlayer = (id: number) => {
    const now = Date.now();
    if (now - (seen.get(id) ?? 0) < 60_000) return;
    if (seen.size > 50_000) seen.clear();
    seen.set(id, now);
    store.run('UPDATE accounts SET seen = ? WHERE id = ?', now, id);
  };
  const limit = (l: Limiter, key: string) => { if (cfg.rateLimits && !l.allow(key)) throw new GameError('Too fast. Wait a moment', 429); };
  const odds = JSON.stringify({ version: VERSION, stakes: STAKES, groups: GROUPS, pairs: PAIRS, triples: TRIPLES, quads: QUADS, returned: returned(), chances: chances() });

  function api(c: Call, note: { player?: number }): unknown {
    const { path } = c, route = `${c.method} ${path}`, b = c.body ?? {};
    if (route === 'GET /api/odds') return odds;
    if (c.method === 'GET' && path.startsWith('/api/receipt/'))
      return games.checkReceipt(text(path.slice(13), /^\d{1,15}-[0-9a-f]{16}$/));
    if (c.method === 'GET' && path.startsWith('/api/watch/')) return games.watch(path.slice(11));
    if (route === 'POST /api/guest') {
      const demo = b.demo === true;
      limit(demo ? demos : guests, c.ip);
      return { token: demo ? store.newGuest('Guest', '00', 'trial') : store.newGuest(text(b.name, NAME), text(b.look, LOOK)) };
    }

    const id = c.token && /^[\w-]{43}$/.test(c.token) && store.session(c.token);
    if (!id) throw new GameError('Please sign in', 401);
    note.player = id;
    limit(byAccount, String(id));
    if (store.account(id).blocked) throw new GameError('This account is blocked', 403);
    sawPlayer(id);
    if (route === 'GET /api/me') return games.view(id);
    if (route === 'GET /api/receipts') return games.receipts(id);
    if (c.method !== 'POST') throw new GameError('Not found', 404);
    if (path === '/api/problem') {
      if (reports.allow(String(id))) log.warn('game screen error', { player: id, text: typeof b.text === 'string' ? b.text.slice(0, 500) : '' });
      return {};
    }
    if (problems.length) throw new GameError('The game is paused for a safety check', 503);
    switch (path) {
      case '/api/sit': return games.sit(id, b.code == null ? null : text(b.code, /^[A-Z0-9]{5}$/), b.seat == null ? null : int(b.seat, 1, 4), b.find === true);
      case '/api/stake': return games.setStake(id, int(b.stake, 1, 1e6));
      case '/api/bet': return games.bet(id, int(b.stake, 1, 1e6), text(b.request, REQUEST_ID));
      case '/api/cancel': return games.cancel(id);
      case '/api/refill': return games.refill(id);
      case '/api/profile': return games.profile(id, text(b.name, NAME), text(b.look, LOOK));
    }
    throw new GameError('Not found', 404);
  }

  async function game(c: Call): Promise<Answer> {
    const from = performance.now(), id = randomBytes(6).toString('hex'), note: { player?: number } = {};
    let status = 200, body: string;
    try {
      limit(byIp, c.ip);
      const out = api(c, note);
      body = typeof out === 'string' ? out : JSON.stringify(out);
    } catch (e) {
      const known = e instanceof GameError;
      if (!known) log.error('request failed', e, { id, path: c.path.slice(0, 100) });
      status = known ? e.status : 500;
      body = JSON.stringify({ error: known ? e.message : 'Something went wrong. Your coins are safe' });
    }
    const ms = Math.round((performance.now() - from) * 10) / 10;
    tracker.request(status, ms);
    if (c.method !== 'GET' || status >= 400 || ms > 500)
      log.info('request', { id, method: c.method, path: c.path.startsWith('/api/receipt/') ? '/api/receipt/' : c.path.slice(0, 100), status, ms, visitor: visitor(c.ip), ...note });
    return { status, body, headers: { ...apiHeaders, 'X-Request-Id': id } };
  }

  const guard = async (what: string, fn: () => unknown) => { try { await fn(); } catch (e) { log.error(what, e); } };
  return {
    store, games, desk, game, log,
    admin: createAdmin({ store, games, desk, log, tracker, problems, clock: cfg.clock, health: cfg.health, gameAddress: cfg.gameAddress }),
    healthy: () => !problems.length,
    // A locked ledger must not move any coins, not even automatically.
    tick: () => guard('spin failed', () => { if (!problems.length) games.tick(); }),
    draw: () => guard('draw failed', () => { if (!problems.length) return games.draws(); }),
    sweep: () => guard('cleanup failed', () => {
      if (!problems.length) games.closeIdle();
      noted = 0;
      store.run('DELETE FROM admin_sessions WHERE expires < ?', Date.now());
      store.run('DELETE FROM events WHERE id <= (SELECT max(id) FROM events) - 5000');
    }),
  };
}
export type App = ReturnType<typeof createApp>;
