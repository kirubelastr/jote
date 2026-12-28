import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Desk } from './desk.ts';
import { sha256 } from './fair.ts';
import type { Games } from './games.ts';
import { type Answer, type Call, HEADERS, Limiter, int, text } from './http.ts';
import type { Logger } from './log.ts';
import { Money } from './money.ts';
import { returned } from './odds.ts';
import { type Account, type Bet, GameError, HOUSE, HOUSE_START, type Round, type Store } from './store.ts';
import { Tickets } from './tickets.ts';
import type { Tracker } from './tracker.ts';

type Admin = { id: number; name: string; role: 'owner' | 'cashier' | 'viewer'; password: string; fresh: number };
const hashPassword = promisify(scrypt) as (p: string, salt: string, len: number, o: object) => Promise<Buffer>;
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION = 8 * 3600_000, IDLE = 30 * 60_000, DAY = 86_400_000, TRIES = 5, LOCK = 15 * 60_000;
const ROLES = ['owner', 'cashier', 'viewer'] as const;
export const ADMIN_NAME = /^[a-z0-9]{2,20}$/;

export async function makePassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await hashPassword(password, salt, 32, COST)).toString('hex')}`;
}
async function checkPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await hashPassword(password, salt, 32, COST), Buffer.from(hash, 'hex'));
}
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
export const newPassword = () => Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-');
export async function saveAdmin(store: Store, name: string, role: Admin['role'], password: string, by = 'setup') { saveHash(store, name, role, await makePassword(password), by); }
export function saveHash(store: Store, name: string, role: Admin['role'], hash: string, by = 'setup') { store.tx(() => writeAdmin(store, name, role, hash, by)); }
/** Call inside tx(). A password made for someone else only works until they choose their own. */
function writeAdmin(store: Store, name: string, role: Admin['role'], hash: string, by: string) {
  store.run('INSERT INTO admins(name,role,password,fresh) VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET role = excluded.role, password = excluded.password, fresh = excluded.fresh', name, role, hash, by === 'setup' ? 0 : 1);
  store.run('DELETE FROM admin_sessions WHERE admin = (SELECT id FROM admins WHERE name = ?)', name);
  store.adminDid(by, 'password set', `${name} (${role})`);
}

/** The admin side. It never shares an address with the game.
 * Viewers can look. Cashiers can also run the control desk and pay tickets. Owners can also pause betting and block players.
 * By design nobody here can choose a result or change a player's balance, and one owner alone cannot change another owner. */
export function createAdmin(x: { store: Store; games: Games; desk: Desk; log: Logger; tracker: Tracker; problems: string[]; clock: number; health: () => object; gameAddress: () => object }) {
  const { store, log } = x;
  const headers = { ...HEADERS, 'Content-Security-Policy': HEADERS['Content-Security-Policy'].replace(/connect-src[^;]*/, "connect-src 'self'") };
  const money = new Money(store, x.clock), tickets = new Tickets(store);
  const apiHeaders = { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const signIns = new Limiter(2, 40), checking = new Map<string, number>();
  const nobody = makePassword(randomBytes(16).toString('hex'));

  type Extra = Record<string, string>;
  /** Five wrong passwords in 15 minutes lock that name, also when they come all at once. */
  async function rightPassword(name: string, password: unknown, stored: string) {
    const failed = store.get<{ n: number }>("SELECT count(*) n FROM admin_log WHERE ts > ? AND admin = ? AND action = 'sign-in failed'", Date.now() - LOCK, name)!.n, now = checking.get(name) ?? 0;
    if (failed + now >= TRIES || !signIns.allow('all')) throw new GameError('Too many tries. Wait a few minutes', 429);
    checking.set(name, now + 1);
    let ok = false;
    try { ok = await checkPassword(typeof password === 'string' ? password.slice(0, 200) : '', stored); }
    finally { const left = checking.get(name)! - 1; if (left) checking.set(name, left); else checking.delete(name); }
    if (!ok) { store.adminDid(name, 'sign-in failed', ''); log.warn('admin sign-in failed'); }
    return ok;
  }
  async function login(c: Call, extra: Extra) {
    const b = c.body ?? {};
    const name = typeof b.name === 'string' ? b.name.trim().toLowerCase().slice(0, 20) : '';
    if (!ADMIN_NAME.test(name)) throw new GameError('Wrong name or password', 401);
    const admin = store.get<Admin>('SELECT * FROM admins WHERE name = ?', name);
    // Unknown names take just as long, so names cannot be guessed.
    if (!await rightPassword(name, b.password, admin?.password ?? await nobody) || !admin) throw new GameError('Wrong name or password', 401);
    const token = randomBytes(32).toString('base64url'), at = Date.now();
    store.run('INSERT INTO admin_sessions VALUES(?,?,?,?)', sha256(token), admin.id, at + SESSION, at);
    store.adminDid(admin.name, 'signed in', '');
    extra['Set-Cookie'] = `jote_admin=${token}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${SESSION / 1000}${c.site?.startsWith('https:') ? '; Secure' : ''}`;
    return { name: admin.name, role: admin.role, fresh: !!admin.fresh, ...x.gameAddress() };
  }
  function who(c: Call) {
    const token = /(?:^|;\s*)jote_admin=([\w-]{43})(?:;|$)/.exec(c.cookie ?? '')?.[1], now = Date.now();
    if (!token) throw new GameError('Please sign in', 401);
    const hash = sha256(token);
    const a = store.get<Admin & { seen: number }>('SELECT a.*, s.seen FROM admin_sessions s JOIN admins a ON a.id = s.admin WHERE s.hash = ? AND s.expires > ? AND s.seen > ?', hash, now, now - IDLE);
    if (!a) throw new GameError('Please sign in', 401);
    return { ...a, hash };
  }

  let cached: { at: number; body: object } | undefined;
  function overview() {
    if (cached && Date.now() - cached.at < 2000) return cached.body;
    const now = Date.now(), today = money.start(now), days = money.days(today - 13 * DAY, today);
    const one = (sql: string, ...a: number[]) => store.get<{ n: number }>(sql, ...a)!.n;
    const body = {
      now, days, expectedKeep: 1 - returned(),
      house: { balance: store.account(HOUSE).balance, sinceStart: store.account(HOUSE).balance - HOUSE_START },
      playing: one('SELECT count(*) n FROM accounts WHERE seen > ?', now - 120_000),
      players: one("SELECT count(*) n FROM accounts WHERE kind = 'guest'"),
      joined: one("SELECT count(*) n FROM accounts WHERE kind = 'guest' AND created >= ?", today),
      tables: one('SELECT count(*) n FROM tables WHERE active > ?', now - 600_000),
      openBets: one("SELECT count(*) n FROM bets WHERE status = 'open'"),
      paused: store.paused(), ledgerProblems: x.problems.length,
      health: { ...x.tracker.view(), ...x.health() },
      problemsToday: one('SELECT count(*) n FROM events WHERE ts >= ?', today),
    };
    cached = { at: now, body };
    return body;
  }

  const page = (q: URLSearchParams) => { const n = Number(q.get('before')); return Number.isSafeInteger(n) && n > 0 ? n : Number.MAX_SAFE_INTEGER; };
  const PLAYER = 'id, name, balance, created, seen, blocked';
  function players(q: URLSearchParams) {
    const find = (q.get('q') ?? '').trim().slice(0, 40);
    if (/^\d{1,15}$/.test(find)) return store.all(`SELECT ${PLAYER} FROM accounts WHERE kind = 'guest' AND id = ?`, Number(find));
    return store.all(`SELECT ${PLAYER} FROM accounts WHERE kind = 'guest' AND id < ? AND instr(lower(name), lower(?)) > 0 ORDER BY id DESC LIMIT 50`, page(q), find);
  }
  function player(id: number) {
    const a = store.get<Account>(`SELECT ${PLAYER} FROM accounts WHERE kind IN ('guest', 'demo', 'trial') AND id = ?`, id);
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
      const from = money.parse(find);
      where += ' AND created >= ? AND created < ?'; args.push(from, from + DAY);
    } else if (/^\d{1,15}$/.test(find)) { where = 'id = ?'; args = [Number(find)]; }
    else if (/^[A-Za-z0-9]{5}$/.test(find)) { where += ' AND code = ?'; args.push(find.toUpperCase()); }
    else if (find) throw new GameError('Search by receipt, spin number, table code or date like 2027-01-31');
    const list = store.all<Round>(`SELECT id, code, result, created, draw FROM rounds WHERE ${where} ORDER BY id DESC LIMIT 50`, ...args).map(r => {
      const { seats, mults } = JSON.parse(r.result) as { seats: number[]; mults: number[] };
      const bets = store.all<Bet & { name: string }>('SELECT b.id, b.seat, b.account, a.name, b.stake, b.payout FROM bets b JOIN accounts a ON a.id = b.account WHERE b.round = ? ORDER BY b.seat', r.id);
      return { id: r.id, code: r.code, created: r.created, public: r.draw > 0, seats, mults, bets };
    });
    return { receipt, list };
  }

  type Asked = { id: number; ts: number; asked_by: string; action: 'save' | 'remove'; name: string; role: Admin['role'] };
  const ticketCode = (v: unknown) => {
    const code = typeof v === 'string' ? v.trim().toLowerCase() : '';
    if (!/^\d{1,15}-[0-9a-f]{16}$/.test(code)) throw new GameError('Scan the barcode, or type the whole code under it');
    return code;
  };
  const owners = () => store.get<{ n: number }>("SELECT count(*) n FROM admins WHERE role = 'owner' AND fresh = 0")!.n;
  /** Call inside tx(). */
  function apply(action: Asked['action'], name: string, role: Admin['role'], password: string, hash: string, by: string) {
    if (action === 'save') { writeAdmin(store, name, role, hash, by); return { password, name }; }
    store.run('DELETE FROM admin_sessions WHERE admin = (SELECT id FROM admins WHERE name = ?)', name);
    if (Number(store.run('DELETE FROM admins WHERE name = ?', name).changes) !== 1) throw new GameError('No such admin', 404);
    store.adminDid(by, 'removed admin', name);
    return {};
  }
  /** Anything that makes, changes or removes an owner needs a second owner, as soon as there are two. */
  async function change(c: Call, action: Asked['action'], name: string, role: Admin['role']) {
    const password = newPassword(), hash = await makePassword(password);
    return store.tx(() => {
      const me = who(c), target = store.get<Admin>('SELECT * FROM admins WHERE name = ?', name);
      if (me.role !== 'owner') throw new GameError('Only an owner can do this', 403);
      if (action === 'remove' && !target) throw new GameError('No such admin', 404);
      if ((target?.role !== 'owner' && role !== 'owner') || owners() < 2) return apply(action, name, role, password, hash, me.name);
      if (store.get("SELECT 1 FROM approvals WHERE state = 'open' AND name = ? AND ts > ?", name, Date.now() - DAY)) throw new GameError('A request for this name is already waiting', 409);
      store.run('INSERT INTO approvals(ts,asked_by,action,name,role) VALUES(?,?,?,?,?)', Date.now(), me.name, action, name, role);
      store.adminDid(me.name, 'asked another owner', `${action} ${name}${action === 'save' ? ` (${role})` : ''}`);
      return { waiting: true };
    });
  }

  async function api(c: Call, extra: Extra): Promise<unknown> {
    const route = `${c.method} ${c.path}`, q = new URLSearchParams(c.query), b = c.body ?? {};
    // Another website, or the game itself, can never act as a signed-in admin.
    if (c.method !== 'GET' && (!c.site || c.origin !== c.site)) throw new GameError('Not allowed', 403);
    if (route === 'POST /api/login') return login(c, extra);
    const me = who(c);
    if (!c.refresh) store.run('UPDATE admin_sessions SET seen = ? WHERE hash = ?', Date.now(), me.hash);
    if (me.fresh && !['GET /api/me', 'POST /api/password', 'POST /api/logout'].includes(route)) throw new GameError('Choose your own password first', 403);
    switch (route) {
      case 'GET /api/me': return { name: me.name, role: me.role, fresh: !!me.fresh, ...x.gameAddress() };
      case 'GET /api/overview': return overview();
      case 'GET /api/money': { const today = money.name(Date.now()); return money.report(q.get('from') || today, q.get('to') || today); }
      case 'GET /api/desk': return x.desk.view();
      case 'GET /api/bets': {
        const from = q.get('from'), to = q.get('to');
        return tickets.list({ find: (q.get('q') ?? '').trim().slice(0, 40), state: q.get('state') ?? '', where: q.get('where') ?? '', before: page(q), from: from ? money.parse(from) : 0, to: to ? money.parse(to) + DAY : Number.MAX_SAFE_INTEGER });
      }
      case 'GET /api/bet': return tickets.detail(int(Number(q.get('id')), 1, Number.MAX_SAFE_INTEGER));
      case 'GET /api/ticket': return tickets.look(ticketCode(q.get('code')));
      case 'GET /api/control': return { desk: x.desk.view(), waiting: x.games.waiting() };
      case 'GET /api/waiting': return x.games.waiting();
      case 'GET /api/players': return players(q);
      case 'GET /api/player': return player(int(Number(q.get('id')), 1, Number.MAX_SAFE_INTEGER));
      case 'GET /api/rounds': return rounds(q);
      case 'GET /api/events': return store.all('SELECT * FROM events WHERE id < ? ORDER BY id DESC LIMIT 50', page(q));
      case 'GET /api/actions': return store.all('SELECT * FROM admin_log WHERE id < ? ORDER BY id DESC LIMIT 50', page(q));
      case 'POST /api/password': {
        const next = typeof b.next === 'string' ? b.next : '';
        if (next.length < 10 || next.length > 200) throw new GameError('Use at least 10 letters, numbers or signs');
        if (next === b.old) throw new GameError('Choose a different password');
        if (!await rightPassword(me.name, b.old, me.password)) throw new GameError('The old password is wrong', 409);
        const hash = await makePassword(next);
        store.tx(() => {
          if (Number(store.run('UPDATE admins SET password = ?, fresh = 0 WHERE id = ? AND password = ?', hash, me.id, me.password).changes) !== 1) throw new GameError('Please sign in again', 409);
          store.run('DELETE FROM admin_sessions WHERE admin = ?', me.id);
          store.adminDid(me.name, 'changed own password', '');
        });
        return {};
      }
      case 'POST /api/logout':
        store.run('DELETE FROM admin_sessions WHERE hash = ?', me.hash);
        store.adminDid(me.name, 'signed out', '');
        extra['Set-Cookie'] = 'jote_admin=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0';
        return {};
    }
    if (route === 'GET /api/admins' && me.role === 'owner') return { list: store.all('SELECT name, role, fresh FROM admins ORDER BY name'), owners: owners(), asked: store.all("SELECT id, ts, asked_by, action, name, role FROM approvals WHERE state = 'open' AND ts > ? ORDER BY id", Date.now() - DAY) };
    if (c.method !== 'POST') throw new GameError('Not found', 404);
    if (route === 'POST /api/ticket/pay' && me.role !== 'viewer') {
      if (x.problems.length) throw new GameError('Paying is locked. The coin record does not add up', 503);
      return tickets.pay(ticketCode(b.code), me.name);
    }
    if (c.path.startsWith('/api/desk/') && me.role !== 'viewer') {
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
      const code = text(b.code, /^[A-Z0-9]{5}$/);
      if (x.problems.length) throw new GameError('Betting is locked. The coin record does not add up', 503);
      x.games.start(code);
      store.adminDid(me.name, 'started table', code);
      return x.games.waiting();
    }
    if (me.role !== 'owner') throw new GameError('Only an owner can do this', 403);
    if (route === 'POST /api/admins') {
      const name = typeof b.name === 'string' ? b.name.trim().toLowerCase() : '', role = ROLES.find(r => r === b.role);
      if (!ADMIN_NAME.test(name)) throw new GameError('Use 2 to 20 letters or numbers for the name');
      if (!role) throw new GameError('Choose a role');
      if (name === me.name && role !== 'owner') throw new GameError('You cannot take away your own owner role', 409);
      return change(c, 'save', name, role);
    }
    if (route === 'POST /api/admins/remove') {
      const name = text(b.name, ADMIN_NAME);
      if (name === me.name) throw new GameError('You cannot remove yourself', 409);
      return change(c, 'remove', name, 'viewer');
    }
    if (route === 'POST /api/approve') {
      const id = int(b.id, 1, Number.MAX_SAFE_INTEGER), password = newPassword(), hash = b.yes === true ? await makePassword(password) : '';
      return store.tx(() => {
        const now = who(c), a = store.get<Asked>("SELECT * FROM approvals WHERE id = ? AND state = 'open' AND ts > ?", id, Date.now() - DAY);
        if (now.role !== 'owner') throw new GameError('Only an owner can do this', 403);
        if (!a) throw new GameError('That request is not waiting any more', 409);
        store.run('UPDATE approvals SET state = ? WHERE id = ?', hash ? 'done' : 'refused', id);
        if (!hash) { store.adminDid(me.name, 'refused request', `${a.action} ${a.name}, asked by ${a.asked_by}`); return {}; }
        if (a.asked_by === me.name) throw new GameError('Another owner has to approve this', 403);
        if (store.get<Admin>('SELECT role FROM admins WHERE name = ?', a.asked_by)?.role !== 'owner') throw new GameError('The person who asked is not an owner any more', 409);
        store.adminDid(me.name, 'approved request', `${a.action} ${a.name}, asked by ${a.asked_by}`);
        return apply(a.action, a.name, a.role, password, hash, me.name);
      });
    }
    if (route === 'POST /api/check') {
      money.forget();
      x.problems.splice(0, Infinity, ...store.audit());
      if (x.problems.length) log.error('LEDGER PROBLEM - betting is locked', x.problems.slice(0, 5).join('; '));
      store.tx(() => { store.setLedgerProblem(x.problems[0] ?? ''); store.adminDid(me.name, 'checked every coin', x.problems.length ? `${x.problems.length} problems` : 'all correct'); });
      cached = undefined;
      return { problems: x.problems.length };
    }
    if (typeof b.on !== 'boolean') throw new GameError('Invalid request');
    const on = b.on;
    if (route === 'POST /api/pause') {
      store.tx(() => { store.setPaused(on); store.adminDid(me.name, on ? 'paused betting' : 'opened betting', ''); });
    } else if (route === 'POST /api/block') {
      const id = int(b.id, 1, Number.MAX_SAFE_INTEGER), reason = text(b.reason ?? '', /^[^\p{Cc}]{0,120}$/u);
      store.tx(() => {
        if (Number(store.run("UPDATE accounts SET blocked = ? WHERE id = ? AND kind IN ('guest', 'trial')", on ? 1 : 0, id).changes) !== 1) throw new GameError('No such player', 404);
        store.adminDid(me.name, on ? 'blocked player' : 'unblocked player', `${id}${reason ? ': ' + reason : ''}`);
      });
    } else throw new GameError('Not found', 404);
    cached = undefined;
    log.info('admin action', { admin: me.name, route });
    return {};
  }

  return async (c: Call): Promise<Answer> => {
    const extra: Extra = {};
    try {
      const body = JSON.stringify(await api(c, extra));
      return { status: 200, body, headers: { ...apiHeaders, ...extra } };
    } catch (e) {
      const known = e instanceof GameError;
      if (!known) log.error('admin page failed', e);
      return { status: known ? e.status : 500, body: JSON.stringify({ error: known ? e.message : 'Something went wrong. See the logs' }), headers: apiHeaders };
    }
  };
}
