import http from 'node:http';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import { GROUPS, PAIRS, STAKES, TRIPLES, VERSION, chances, returned } from './odds.ts';
import { type Beacon, drand } from './beacon.ts';
import { Games } from './games.ts';
import { GameError, Store } from './store.ts';
import { createAdmin } from './admin.ts';
import { Desk } from './desk.ts';
import { HEADERS, Limiter, int, loadFiles, readJson, sendFile, text } from './http.ts';
import { Log } from './log.ts';
import { Tracker } from './tracker.ts';

export type Config = { dataDir: string; trustProxy: boolean; rateLimits: boolean; beacon?: Beacon };

const API_HEADERS = { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

const REQUEST_ID = /^[A-Za-z0-9-]{16,64}$/;
const LOOK = /^[0-7][0-5]$/; // symbol, colour
const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]{0,15}$/u;

export function createServer(cfg: Config) {
  mkdirSync(join(cfg.dataDir, 'backups'), { recursive: true });
  const log = new Log(join(cfg.dataDir, 'logs')), tracker = new Tracker();
  const store = new Store(join(cfg.dataDir, 'game.db'));
  let noted = 0; // at most 60 a minute reach the database; the log file has the rest
  log.onProblem = (level, event, detail) => { if (noted++ < 60) store.run('INSERT INTO events(ts,level,event,detail) VALUES(?,?,?,?)', Date.now(), level, event, detail); };
  const games = new Games(store, cfg.beacon ?? drand, log);
  const desk = new Desk(store, games);
  const problems = store.audit();
  if (problems.length) log.error('LEDGER PROBLEM - betting is locked', problems.slice(0, 5).join('; '));
  const files = loadFiles(join(import.meta.dirname, '..', 'public'));
  // An open page reloads itself when this changes, so nobody plays with an old screen after an update.
  const build = createHash('sha256').update([...files.values()].map(f => f.etag).join() + VERSION).digest('hex').slice(0, 12);
  const apiHeaders = { ...API_HEADERS, 'X-Build': build };
  const byIp = new Limiter(40, 120), byAccount = new Limiter(8, 20), guests = new Limiter(1 / 30, 10);
  const reports = new Limiter(1 / 30, 5);
  // Visitors are told apart in the logs by a code that changes at every start, never by their address.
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
  const odds = JSON.stringify({ version: VERSION, stakes: STAKES, groups: GROUPS, pairs: PAIRS, triples: TRIPLES, returned: returned(), chances: chances() });

  async function api(req: http.IncomingMessage, path: string, ip: string, note: { player?: number }): Promise<unknown> {
    const route = `${req.method} ${path}`;
    if (route === 'GET /api/odds') return odds;
    if (req.method === 'GET' && path.startsWith('/api/receipt/'))
      return games.checkReceipt(text(path.slice(13), /^\d{1,15}-[0-9a-f]{16}$/));
    if (req.method === 'GET' && path.startsWith('/api/watch/')) return games.watch(path.slice(11));
    if (route === 'POST /api/guest') {
      limit(guests, ip);
      const b = await readJson(req);
      return { token: store.newGuest(text(b.name, NAME), text(b.look, LOOK)) };
    }

    const token = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
    const id = token && store.session(token);
    if (!id) throw new GameError('Please sign in', 401);
    note.player = id;
    limit(byAccount, String(id));
    if (store.account(id).blocked) throw new GameError('This account is blocked', 403);
    sawPlayer(id);
    if (route === 'GET /api/me') return games.view(id);
    if (route === 'GET /api/receipts') return games.receipts(id);
    if (req.method !== 'POST') throw new GameError('Not found', 404);
    const b = await readJson(req);
    if (path === '/api/problem') { // the game screen reports its own errors
      if (reports.allow(String(id))) log.warn('game screen error', { player: id, text: typeof b.text === 'string' ? b.text.slice(0, 500) : '' });
      return {};
    }
    if (problems.length) throw new GameError('The game is paused for a safety check', 503);
    switch (path) {
      case '/api/sit': return games.sit(id, b.code == null ? null : text(b.code, /^[A-Z0-9]{5}$/), b.seat == null ? null : int(b.seat, 1, 4));
      case '/api/stake': return games.setStake(id, int(b.stake, 1, 1e6));
      case '/api/bet': return games.bet(id, int(b.stake, 1, 1e6), text(b.request, REQUEST_ID));
      case '/api/refill': return games.refill(id);
      case '/api/profile': return games.profile(id, text(b.name, NAME), text(b.look, LOOK));
    }
    throw new GameError('Not found', 404);
  }

  const server = http.createServer({ requestTimeout: 10_000, headersTimeout: 5_000, keepAliveTimeout: 20_000, maxHeaderSize: 8192 }, async (req, res) => {
    const path = (req.url ?? '/').split('?')[0], from = performance.now(), requestId = randomBytes(6).toString('hex'), note: { player?: number } = {};
    let who = '';
    res.setHeader('X-Request-Id', requestId);
    res.on('close', () => {
      if (path === '/healthz') return;
      const ms = Math.round((performance.now() - from) * 10) / 10, status = res.statusCode;
      tracker.request(status, ms);
      // Quiet page refreshes are only counted. Everything that changes something, fails or is slow gets a line.
      if (req.method !== 'GET' || status >= 400 || ms > 500)
        log.info('request', { id: requestId, method: req.method, path: path.startsWith('/api/receipt/') ? '/api/receipt/' : path.slice(0, 100), status, ms, visitor: who && visitor(who), ...note });
    });
    try {
      if (path === '/healthz') { res.writeHead(problems.length ? 503 : 200, API_HEADERS).end(JSON.stringify({ ok: !problems.length })); return; }
      const forwarded = cfg.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim() : '';
      const ip = forwarded || req.socket.remoteAddress || '?';
      who = ip;
      limit(byIp, ip);
      if (path.startsWith('/api/')) {
        const out = await api(req, path, ip, note);
        res.writeHead(200, apiHeaders).end(typeof out === 'string' ? out : JSON.stringify(out));
        return;
      }
      sendFile(files, path, req, res, HEADERS);
    } catch (e) {
      const known = e instanceof GameError;
      if (!known) log.error('request failed', e, { id: requestId, path: path.slice(0, 100) });
      if (res.headersSent) { res.destroy(); return; }
      const status = known ? e.status : 500;
      res.writeHead(status, status === 413 ? { ...API_HEADERS, Connection: 'close' } : API_HEADERS)
        .end(JSON.stringify({ error: known ? e.message : 'Something went wrong. Your coins are safe' }));
    }
  });
  server.maxConnections = 10_000;

  const guard = (what: string, fn: () => unknown) => async () => { try { await fn(); } catch (e) { log.error(what, e); } };
  // A locked ledger must not move any coins, not even automatically.
  const tick = guard('spin failed', () => { if (!problems.length) games.tick(); });
  const draw = guard('draw failed', () => { if (!problems.length) return games.draws(); });
  const sweep = guard('cleanup failed', () => {
    games.closeIdle();
    noted = 0;
    store.run('DELETE FROM admin_sessions WHERE expires < ?', Date.now());
    store.run('DELETE FROM events WHERE id <= (SELECT max(id) FROM events) - 5000');
    log.clean();
  });
  const backups = () => readdirSync(join(cfg.dataDir, 'backups')).filter(f => f.endsWith('.db')).sort();
  let lastBackup = backups().length ? statSync(join(cfg.dataDir, 'backups', backups().at(-1)!)).mtimeMs : 0;
  const save = guard('backup failed', async () => {
    const dir = join(cfg.dataDir, 'backups');
    await backup(store.db, join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.db`));
    for (const old of backups().slice(0, -24)) rmSync(join(dir, old));
    lastBackup = Date.now();
    log.info('backup saved');
  });
  const timers = [setInterval(tick, 1000), setInterval(draw, 200), setInterval(sweep, 60_000), setInterval(save, 3600_000)];
  sweep();
  const admin = createAdmin({ store, games, desk, log, tracker, dataDir: cfg.dataDir, problems, lastBackup: () => lastBackup, gamePort: () => { const a = server.address(); return a && typeof a === 'object' ? a.port : 0; } });
  log.info('started', { version: VERSION, build });
  server.on('close', () => { timers.forEach(clearInterval); admin.close(); admin.closeAllConnections(); log.info('stopped'); log.close(); tracker.close(); store.db.close(); });
  return { server, admin, store, games, desk, log };
}
