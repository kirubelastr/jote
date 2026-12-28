import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import { createApp } from './app.ts';
import { type Beacon, drand } from './beacon.ts';
import { type Answer, BODY_LIMIT, type Call, HEADERS, parseBody } from './http.ts';
import { Log } from './log.ts';
import { NodeDb } from './node-db.ts';
import { VERSION } from './odds.ts';
import { GameError, Store } from './store.ts';
import { Tracker } from './tracker.ts';

export type Config = { dataDir: string; trustProxy: boolean; rateLimits: boolean; beacon?: Beacon };

const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', jpg: 'image/jpeg', mp3: 'audio/mpeg',
  png: 'image/png', svg: 'image/svg+xml', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8', xml: 'application/xml', webmanifest: 'application/manifest+json' };
type Files = Map<string, { body: Buffer; type: string; etag: string }>;

/** Files are loaded once into a fixed list, so no URL can reach any other file. */
function loadFiles(root: string): Files {
  const files: Files = new Map();
  for (const f of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const full = join(f.parentPath, f.name), body = readFileSync(full);
    const url = '/' + full.slice(root.length + 1).replaceAll('\\', '/');
    const type = TYPES[f.name.split('.').pop()!];
    if (type) files.set(url.replace(/index\.html$/, ''), { body, type, etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 20)}"` });
  }
  return files;
}
function sendFile(files: Files, path: string, req: http.IncomingMessage, res: http.ServerResponse, headers: object) {
  const read = req.method === 'GET' || req.method === 'HEAD', file = files.get(path), lost = files.get('/404.html');
  if (!file && lost && read) return void res.writeHead(404, { ...headers, 'Content-Type': lost.type, 'Cache-Control': 'no-store' }).end(req.method === 'HEAD' ? undefined : lost.body);
  if (!file || !read) throw new GameError('Not found', 404);
  const h = { ...headers, 'Content-Type': file.type, ETag: file.etag, 'Cache-Control': 'no-cache' };
  if (req.headers['if-none-match'] === file.etag) res.writeHead(304, h).end();
  else res.writeHead(200, h).end(req.method === 'HEAD' ? undefined : file.body);
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (!req.headers['content-type']?.startsWith('application/json')) return reject(new GameError('JSON only', 415));
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      if ((size += c.length) > BODY_LIMIT) { reject(new GameError('Too large', 413)); req.pause(); } else chunks.push(c);
    });
    req.on('error', reject);
    req.on('end', () => { try { resolve(parseBody(Buffer.concat(chunks).toString())); } catch (e) { reject(e); } });
  });
}

/** Runs the game on this computer: files, a disk database, logs and backups around the shared app. */
export function createServer(cfg: Config) {
  mkdirSync(join(cfg.dataDir, 'backups'), { recursive: true });
  const log = new Log(join(cfg.dataDir, 'logs')), db = new NodeDb(join(cfg.dataDir, 'game.db')), store = new Store(db);
  const root = join(import.meta.dirname, '..'), files = loadFiles(join(root, 'public')), adminFiles = loadFiles(join(root, 'admin'));
  const build = createHash('sha256').update([...files.values()].map(f => f.etag).join() + VERSION).digest('hex').slice(0, 12);
  const backups = () => readdirSync(join(cfg.dataDir, 'backups')).filter(f => f.endsWith('.db')).sort();
  let lastBackup = backups().length ? statSync(join(cfg.dataDir, 'backups', backups().at(-1)!)).mtimeMs : 0;
  const size = (f: string) => { try { return statSync(join(cfg.dataDir, f)).size; } catch { return 0; } };
  const app = createApp({
    store, log, tracker: new Tracker(), beacon: cfg.beacon ?? drand, rateLimits: cfg.rateLimits, build, problems: store.audit(), clock: -new Date().getTimezoneOffset(),
    health: () => ({ databaseMb: Math.round((size('game.db') + size('game.db-wal')) / 1e5) / 10, memoryMb: Math.round(process.memoryUsage().rss / 1e6), lastBackup }),
    gameAddress: () => { const a = server.address(); return { gamePort: a && typeof a === 'object' ? a.port : 0 }; },
  });

  const listen = (statics: Files, api: (c: Call) => Promise<Answer>, headers: object, allowed?: RegExp) =>
    http.createServer({ requestTimeout: 10_000, headersTimeout: 5_000, keepAliveTimeout: 20_000, maxHeaderSize: 8192 }, async (req, res) => {
      const fail = (status: number, error: string) => {
        if (res.headersSent) { res.destroy(); return; }
        res.writeHead(status, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(status === 413 && { Connection: 'close' }) }).end(JSON.stringify({ error }));
      };
      try {
        if (allowed && !allowed.test(req.headers.host ?? '')) throw new GameError('Not allowed', 403);
        const [path, query] = (req.url ?? '/').split('?', 2);
        if (path === '/healthz') { res.writeHead(app.healthy() ? 200 : 503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: app.healthy() })); return; }
        if (!path.startsWith('/api/')) return sendFile(statics, path, req, res, headers);
        const forwarded = cfg.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim() : '';
        const answer = await api({
          method: req.method ?? '', path, query, ip: forwarded || req.socket.remoteAddress || '?', body: req.method === 'POST' ? await readBody(req) : undefined,
          token: /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? '')?.[1], cookie: req.headers.cookie, origin: req.headers.origin,
          site: `http://${req.headers.host}`, refresh: !!req.headers['x-refresh'],
        });
        res.writeHead(answer.status, answer.headers).end(answer.body);
      } catch (e) {
        if (e instanceof GameError) return fail(e.status, e.message);
        log.error('request failed', e);
        fail(500, 'Something went wrong. Your coins are safe');
      }
    });
  const server = listen(files, app.game, HEADERS);
  // Only these names: a hostile website pointing its own name at this computer gets nothing.
  const admin = listen(adminFiles, app.admin, { ...HEADERS, 'Content-Security-Policy': HEADERS['Content-Security-Policy'].replace(/connect-src[^;]*/, "connect-src 'self'") }, /^(localhost|127\.0\.0\.1)(:\d+)?$/);
  server.maxConnections = 10_000;

  const save = async () => {
    try {
      const dir = join(cfg.dataDir, 'backups');
      await backup(db.raw, join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.db`));
      for (const old of backups().slice(0, -24)) rmSync(join(dir, old));
      lastBackup = Date.now();
      log.info('backup saved');
    } catch (e) { log.error('backup failed', e); }
  };
  const sweep = () => { void app.sweep(); log.clean(); };
  const timers = [setInterval(app.tick, 1000), setInterval(app.draw, 200), setInterval(sweep, 60_000), setInterval(save, 3600_000)];
  sweep();
  log.info('started', { version: VERSION, build });
  server.on('close', () => { timers.forEach(clearInterval); admin.close(); admin.closeAllConnections(); log.info('stopped'); log.close(); db.close(); });
  return { server, admin, store, games: app.games, desk: app.desk, log };
}
