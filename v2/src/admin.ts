import http from 'node:http';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Desk } from './desk.ts';
import { sha256 } from './fair.ts';
import type { Games } from './games.ts';
import { HEADERS, Limiter, int, loadFiles, readJson, sendFile, text } from './http.ts';
import type { Log } from './log.ts';
import { returned } from './odds.ts';
import { type Account, type Bet, GameError, HOUSE, HOUSE_START, type Round, type Store } from './store.ts';
import type { Tracker } from './tracker.ts';

type Admin = { id: number; name: string; role: 'owner' | 'cashier' | 'viewer'; password: string };
const hashPassword = promisify(scrypt) as (p: string, salt: string, len: number, o: object) => Promise<Buffer>;
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION = 8 * 3600_000, IDLE = 30 * 60_000, DAY = 86_400_000;
export const ADMIN_NAME = /^[a-z0-9]{2,20}$/;

export async function makePassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await hashPassword(password, salt, 32, COST)).toString('hex')}`;
}
async function checkPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await hashPassword(password, salt, 32, COST), Buffer.from(hash, 'hex'));
}
export async function saveAdmin(store: Store, name: string, role: Admin['role'], password: string) {
  const hash = await makePassword(password);
  store.tx(() => {
    store.run('INSERT INTO admins(name,role,password) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET role = excluded.role, password = excluded.password', name, role, hash);
    store.run('DELETE FROM admin_sessions WHERE admin = (SELECT id FROM admins WHERE name = ?)', name);
    store.adminDid('setup', 'password set', `${name} (${role})`);
  });
}

/** The admin site. It has its own port that only this computer can reach.
 * Viewers can look. Cashiers can also run the control desk. Owners can also pause betting and block players.
 * By design nobody here can choose a result or change a player's balance. */
export function createAdmin(x: { store: Store; games: Games; desk: Desk; log: Log; tracker: Tracker; dataDir: string; problems: string[]; lastBackup: () => number; gamePort: () => number }) {
  const { store, log } = x;
  const files = loadFiles(join(import.meta.dirname, '..', 'admin'));
  const headers = { ...HEADERS, 'Content-Security-Policy': HEADERS['Content-Security-Policy'].replace(/connect-src[^;]*/, "connect-src 'self'") };
  const apiHeaders = { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const tries = new Limiter(5 / 900, 5);
  const nobody = makePassword(randomBytes(16).toString('hex'));

  async function login(req: http.IncomingMessage, res: http.ServerResponse) {
    const b = await readJson(req);
    const name = typeof b.name === 'string' ? b.name.trim().toLowerCase().slice(0, 20) : '';
    if (!tries.allow(ADMIN_NAME.test(name) ? name : '?')) throw new GameError('Too many tries. Wait a few minutes', 429);
    const admin = store.get<Admin>('SELECT * FROM admins WHERE name = ?', name);
    // Unknown names take just as long, so names cannot be guessed.
    const ok = await checkPassword(typeof b.password === 'string' ? b.password.slice(0, 200) : '', admin?.password ?? await nobody);
    if (!admin || !ok) {
      if (ADMIN_NAME.test(name)) store.adminDid(name, 'sign-in failed', '');
      log.warn('admin sign-in failed');
      throw new GameError('Wrong name or password', 401);
    }
    const token = randomBytes(32).toString('base64url'), now = Date.now();
    store.run('INSERT INTO admin_sessions VALUES(?,?,?,?)', sha256(token), admin.id, now + SESSION, now);
    store.adminDid(admin.name, 'signed in', '');
    res.setHeader('Set-Cookie', `jote_admin=${token}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${SESSION / 1000}`);
    return { name: admin.name, role: admin.role, gamePort: x.gamePort() };
  }
  function who(req: http.IncomingMessage) {
    const token = /(?:^|;\s*)jote_admin=([\w-]{43})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1], now = Date.now();
    if (!token) throw new GameError('Please sign in', 401);
    const hash = sha256(token);
    const a = store.get<Admin & { seen: number }>('SELECT a.*, s.seen FROM admin_sessions s JOIN admins a ON a.id = s.admin WHERE s.hash = ? AND s.expires > ? AND s.seen > ?', hash, now, now - IDLE);
    if (!a) throw new GameError('Please sign in', 401);
    return { ...a, hash };
  }

  let cached: { at: number; body: object } | undefined;
  function overview() {
    if (cached && Date.now() - cached.at < 2000) return cached.body;
    const now = Date.now(), midnight = new Date().setHours(0, 0, 0, 0);
    const start = new Date(midnight); start.setDate(start.getDate() - 13);
    const byDay = new Map(store.all<{ day: string; bets: number; staked: number; paid: number; players: number; spins: number }>(
      `SELECT date(created / 1000, 'unixepoch', 'localtime') day, count(*) bets, sum(stake) staked, sum(payout) paid,
        count(DISTINCT account) players, count(DISTINCT round) spins FROM bets WHERE created >= ? AND status = 'done' GROUP BY day`, start.getTime()).map(d => [d.day, d]));
    const days = Array.from({ length: 14 }, (_, i) => {
      const d = new Date(start); d.setDate(d.getDate() + i);
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return byDay.get(day) ?? { day, bets: 0, staked: 0, paid: 0, players: 0, spins: 0 };
    });
    const one = (sql: string, ...a: number[]) => store.get<{ n: number }>(sql, ...a)!.n;
    const size = (f: string) => { try { return statSync(join(x.dataDir, f)).size; } catch { return 0; } };
    const body = {
      now, days, expectedKeep: 1 - returned(),
      house: { balance: store.account(HOUSE).balance, sinceStart: store.account(HOUSE).balance - HOUSE_START },
      playing: one('SELECT count(*) n FROM accounts WHERE seen > ?', now - 120_000),
      players: one("SELECT count(*) n FROM accounts WHERE kind = 'guest'"),
      joined: one("SELECT count(*) n FROM accounts WHERE kind = 'guest' AND created >= ?", midnight),
      tables: one('SELECT count(*) n FROM tables WHERE active > ?', now - 600_000),
      openBets: one("SELECT count(*) n FROM bets WHERE status = 'open'"),
      paused: store.paused(), ledgerProblems: x.problems.length,
      health: { ...x.tracker.view(), databaseMb: Math.round((size('game.db') + size('game.db-wal')) / 1e5) / 10, lastBackup: x.lastBackup() },
      problemsToday: one('SELECT count(*) n FROM events WHERE ts >= ?', midnight),
    };
    cached = { at: now, body };
    return body;
  }

  const page = (q: URLSearchParams) => { const n = Number(q.get('before')); return Number.isSafeInteger(n) && n > 0 ? n : Number.MAX_SAFE_INTEGER; };
  const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;
  const PLAYER = 'id, name, balance, created, seen, blocked';
  function players(q: URLSearchParams) {
    const find = (q.get('q') ?? '').trim().slice(0, 40);
    if (/^\d{1,15}$/.test(find)) return store.all(`SELECT ${PLAYER} FROM accounts WHERE kind = 'guest' AND id = ?`, Number(find));
    return store.all(`SELECT ${PLAYER} FROM accounts WHERE kind = 'guest' AND id < ? AND name LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 50`, page(q), like(find));
  }
  function player(id: number) {
    const a = store.get<Account>(`SELECT ${PLAYER} FROM accounts WHERE kind IN ('guest', 'demo') AND id = ?`, id);
    if (!a) throw new GameError('No such player', 404);
    const sums = store.get("SELECT count(*) bets, coalesce(sum(stake), 0) staked, coalesce(sum(payout), 0) paid FROM bets WHERE account = ? AND status = 'done'", id)!;
    return { ...a, ...sums, recent: store.all("SELECT id, round, code, seat, stake, mult, payout, created FROM bets WHERE account = ? AND status = 'done' ORDER BY id DESC LIMIT 20", id) };
  }
  function rounds(q: URLSearchParams) {
    const find = (q.get('q') ?? '').trim();
    let where = 'id < ?', args: (string | number)[] = [page(q)], receipt: string | null = null;
    if (/^\d{1,15}-[0-9a-fA-F]{16}$/.test(find)) {
      const r = x.games.checkReceipt(find.toLowerCase());
      receipt = r.valid ? 'done' : 'false';
      const bet = Number(find.split('-')[0]), waiting = !r.valid && store.receipt(bet) === find.toLowerCase() && store.get<Bet>('SELECT status FROM bets WHERE id = ?', bet);
      if (waiting) receipt = waiting.status;
      where = 'id = ?'; args = ['round' in r && r.round ? r.round : 0];
    } else if (/^\d{4}-\d\d-\d\d$/.test(find)) {
      const from = new Date(find + 'T00:00:00').getTime();
      if (Number.isNaN(from)) throw new GameError('That date does not exist');
      where += ' AND created >= ? AND created < ?'; args.push(from, from + DAY);
    } else if (/^\d{1,15}$/.test(find)) { where = 'id = ?'; args = [Number(find)]; }
    else if (/^[A-Za-z0-9]{5}$/.test(find)) { where += ' AND code = ?'; args.push(find.toUpperCase()); }
    else if (find) throw new GameError('Search by receipt, spin number, table code or date like 2027-01-31');
    const list = store.all<Round>(`SELECT id, code, result, created, draw FROM rounds WHERE ${where} ORDER BY id DESC LIMIT 50`, ...args).map(r => {
      const { seats, mults } = JSON.parse(r.result) as { seats: number[]; mults: number[] };
      const bets = store.all<Bet & { name: string }>('SELECT b.seat, b.account, a.name, b.stake, b.payout FROM bets b JOIN accounts a ON a.id = b.account WHERE b.round = ? ORDER BY b.seat', r.id);
      return { id: r.id, code: r.code, created: r.created, public: r.draw > 0, seats, mults, bets };
    });
    return { receipt, list };
  }

  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<unknown> {
    const route = `${req.method} ${url.pathname}`, q = url.searchParams;
    // Another website, or the game itself, can never act as a signed-in admin.
    if (req.method !== 'GET' && req.headers.origin !== `http://${req.headers.host}`) throw new GameError('Not allowed', 403);
    if (route === 'POST /api/login') return login(req, res);
    const me = who(req);
    if (!req.headers['x-refresh']) store.run('UPDATE admin_sessions SET seen = ? WHERE hash = ?', Date.now(), me.hash);
    switch (route) {
      case 'GET /api/me': return { name: me.name, role: me.role, gamePort: x.gamePort() };
      case 'GET /api/overview': return overview();
      case 'GET /api/desk': return x.desk.view();
      case 'GET /api/waiting': return x.games.waiting();
      case 'GET /api/players': return players(q);
      case 'GET /api/player': return player(int(Number(q.get('id')), 1, Number.MAX_SAFE_INTEGER));
      case 'GET /api/rounds': return rounds(q);
      case 'GET /api/events': return store.all('SELECT * FROM events WHERE id < ? ORDER BY id DESC LIMIT 50', page(q));
      case 'GET /api/actions': return store.all('SELECT * FROM admin_log WHERE id < ? ORDER BY id DESC LIMIT 50', page(q));
      case 'POST /api/logout':
        store.run('DELETE FROM admin_sessions WHERE hash = ?', me.hash);
        store.adminDid(me.name, 'signed out', '');
        res.setHeader('Set-Cookie', 'jote_admin=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0');
        return {};
    }
    if (req.method !== 'POST') throw new GameError('Not found', 404);
    if (url.pathname.startsWith('/api/desk/') && me.role !== 'viewer') {
      const b = await readJson(req);
      if (route === 'POST /api/desk/bets') {
        if (x.problems.length) throw new GameError('Betting is locked. The coin record does not add up', 503);
        if (!Array.isArray(b.players)) throw new GameError('Invalid request');
        const list = [...new Set(b.players.map(n => int(n, 1, 4)))].sort(), stake = int(b.stake, 1, 1e6);
        x.desk.takeBets(list, stake);
        store.adminDid(me.name, 'took bets', `players ${list.join(', ')}, ${stake} coins each`);
      } else if (route === 'POST /api/desk/spin') { x.desk.spin(); store.adminDid(me.name, 'started spin', ''); }
      else if (route === 'POST /api/desk/cancel') { x.desk.cancel(); store.adminDid(me.name, 'cancelled bets', ''); }
      else throw new GameError('Not found', 404);
      return x.desk.view();
    }
    if (route === 'POST /api/start' && me.role !== 'viewer') {
      const code = text((await readJson(req)).code, /^[A-Z0-9]{5}$/);
      if (x.problems.length) throw new GameError('Betting is locked. The coin record does not add up', 503);
      x.games.start(code);
      store.adminDid(me.name, 'started table', code);
      return x.games.waiting();
    }
    if (me.role !== 'owner') throw new GameError('Only an owner can do this', 403);
    const b = await readJson(req);
    if (typeof b.on !== 'boolean') throw new GameError('Invalid request');
    const on = b.on;
    if (route === 'POST /api/pause') {
      store.tx(() => { store.setPaused(on); store.adminDid(me.name, on ? 'paused betting' : 'opened betting', ''); });
    } else if (route === 'POST /api/block') {
      const id = int(b.id, 1, Number.MAX_SAFE_INTEGER), reason = text(b.reason ?? '', /^[^\p{Cc}]{0,120}$/u);
      store.tx(() => {
        if (store.run("UPDATE accounts SET blocked = ? WHERE id = ? AND kind = 'guest'", on ? 1 : 0, id).changes !== 1) throw new GameError('No such player', 404);
        store.adminDid(me.name, on ? 'blocked player' : 'unblocked player', `${id}${reason ? ': ' + reason : ''}`);
      });
    } else throw new GameError('Not found', 404);
    cached = undefined;
    log.info('admin action', { admin: me.name, route });
    return {};
  }

  return http.createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, async (req, res) => {
    try {
      // Only these names: a hostile website pointing its own name at this computer gets nothing.
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) throw new GameError('Not allowed', 403);
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        const out = JSON.stringify(await api(req, res, url));
        res.writeHead(200, apiHeaders).end(out);
      } else sendFile(files, url.pathname, req, res, headers);
    } catch (e) {
      const known = e instanceof GameError;
      if (!known) log.error('admin page failed', e);
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(known ? e.status : 500, apiHeaders).end(JSON.stringify({ error: known ? e.message : 'Something went wrong. See the logs' }));
    }
  });
}
