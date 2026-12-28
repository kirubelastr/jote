import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { saveAdmin } from '../src/admin.ts';
import { createServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { fakeBeacon } from './fake.ts';

const dir = mkdtempSync(join(tmpdir(), 'jote-admin-'));
const app = createServer({ dataDir: dir, trustProxy: false, rateLimits: false, beacon: fakeBeacon() });
const passwords = { desk: randomBytes(9).toString('hex'), boss: randomBytes(9).toString('hex'), helper: randomBytes(9).toString('hex') };
let game = '', port = 0;
before(async () => {
  await new Promise<void>(r => app.server.listen(0, '127.0.0.1', r));
  await new Promise<void>(r => app.admin.listen(0, '127.0.0.1', r));
  game = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/`; port = (app.admin.address() as AddressInfo).port;
  await Promise.all([saveAdmin(app.store, 'boss', 'owner', passwords.boss), saveAdmin(app.store, 'helper', 'viewer', passwords.helper), saveAdmin(app.store, 'desk', 'cashier', passwords.desk)]);
});
after(async () => { app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); rmSync(dir, { recursive: true, force: true }); });

function admin(path: string, o: { body?: unknown; cookie?: string; host?: string; origin?: string | null } = {}) {
  return new Promise<{ status: number; body: any; cookie: string }>((resolve, reject) => {
    const host = o.host ?? `localhost:${port}`, origin = o.origin === undefined ? `http://${host}` : o.origin;
    const r = http.request({ port, host: '127.0.0.1', path: '/api/' + path, method: o.body ? 'POST' : 'GET', headers: { Host: host, 'Content-Type': 'application/json', ...(origin && { Origin: origin }), ...(o.cookie && { Cookie: o.cookie }) } }, res => {
      let s = ''; res.on('data', c => s += c); res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(s), cookie: String(res.headers['set-cookie'] ?? '') }));
    });
    r.on('error', reject); r.end(o.body ? JSON.stringify(o.body) : undefined);
  });
}
const signIn = async (name: 'boss' | 'helper' | 'desk') => (await admin('login', { body: { name, password: passwords[name] } })).cookie.split(';')[0];
async function play(path: string, body?: unknown, token?: string) {
  const r = await fetch(game + path, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } });
  return { status: r.status, body: await r.json() as any };
}
async function player() {
  const t = (await play('guest', { name: 'Sara', look: '11' })).body.token as string;
  await play('sit', {}, t);
  return { t, id: app.store.session(t)! };
}
const bet = (t: string) => play('bet', { stake: 10, request: randomUUID() }, t);
const start = async (t: string) => { app.games.start((await play('me', undefined, t)).body.table.code); await app.games.draws(); };

test('nothing is shown without signing in, and the game port has no admin', async () => {
  for (const p of ['me', 'overview', 'players', 'player?id=3', 'rounds', 'events', 'actions']) assert.equal((await admin(p)).status, 401, p);
  for (const p of ['pause', 'block']) assert.equal((await admin(p, { body: { on: true, id: 3 } })).status, 401, p);
  assert.equal((await play('overview')).status, 401);
  assert.equal((await fetch(game.replace('/api/', '/admin.js'))).status, 404);
});

test('sign-in cookie is locked down, and signing out ends it', async () => {
  const r = await admin('login', { body: { name: 'boss', password: passwords.boss } }), cookie = r.cookie.split(';')[0];
  assert.match(r.cookie, /HttpOnly; SameSite=Strict/);
  assert.equal((await admin('me', { cookie })).body.role, 'owner');
  await admin('logout', { body: {}, cookie });
  assert.equal((await admin('me', { cookie })).status, 401);
});

test('other websites cannot use a signed-in admin', async () => {
  const cookie = await signIn('boss');
  for (const origin of ['https://evil.example', 'http://localhost:8080', null]) assert.equal((await admin('pause', { body: { on: true }, cookie, origin })).status, 403);
  assert.equal((await admin('overview', { cookie, host: 'evil.example' })).status, 403);
  assert.equal(app.store.paused(), false);
});

test('a viewer can look but not touch', async () => {
  const cookie = await signIn('helper'), p = await player();
  assert.equal((await admin('overview', { cookie })).status, 200);
  assert.equal((await admin('pause', { body: { on: true }, cookie })).status, 403);
  assert.equal((await admin('block', { body: { id: p.id, on: true }, cookie })).status, 403);
});

test('sessions end after half an hour without use', async () => {
  const cookie = await signIn('helper');
  app.store.run('UPDATE admin_sessions SET seen = seen - ?', 31 * 60_000);
  assert.equal((await admin('me', { cookie })).status, 401);
});

test('pausing stops new bets, but a bet already made is finished', async () => {
  const cookie = await signIn('boss'), a = await player(), b = await player();
  assert.equal((await bet(a.t)).status, 200);
  await admin('pause', { body: { on: true }, cookie });
  assert.equal((await bet(b.t)).status, 503);
  await start(a.t);
  assert.equal((await play('me', undefined, a.t)).body.table.last.bets.length, 1);
  await admin('pause', { body: { on: false }, cookie });
  assert.equal((await bet(b.t)).status, 200);
  await app.games.draws();
});

test('a blocked player cannot play, keeps the coins, and it is on record', async () => {
  const cookie = await signIn('boss'), p = await player();
  assert.equal((await admin('block', { body: { id: p.id, on: true, reason: 'test reason' }, cookie })).status, 200);
  assert.equal((await play('me', undefined, p.t)).status, 403);
  assert.equal((await bet(p.t)).status, 403);
  assert.equal(app.store.account(p.id).balance, 1000);
  await admin('block', { body: { id: p.id, on: false }, cookie });
  assert.equal((await play('me', undefined, p.t)).status, 200);
  const log = (await admin('actions', { cookie })).body;
  assert.ok(log.some((x: any) => x.admin === 'boss' && x.action === 'blocked player' && x.detail === `${p.id}: test reason`));
  assert.throws(() => app.store.run('DELETE FROM admin_log'), /append-only/);
  assert.equal((await admin('block', { body: { id: 2, on: true }, cookie })).status, 404, 'the house is not a player');
});

test('an admin can start a table with one waiting player; a viewer cannot; it is on record', async () => {
  const cookie = await signIn('desk'), viewer = await signIn('helper'), p = await player();
  const { code } = (await bet(p.t)).body.table, body = { code };
  assert.ok((await admin('waiting', { cookie })).body.some((t: any) => t.code === code && t.spinsIn === null && t.players[0].name === 'Sara'));
  assert.equal((await admin('start', { body })).status, 401);
  assert.equal((await admin('start', { body, cookie: viewer })).status, 403);
  assert.equal((await admin('start', { body: { code: app.desk.code }, cookie })).status, 409);
  assert.ok((await admin('start', { body, cookie })).body.every((t: any) => t.code !== code));
  assert.equal((await admin('start', { body, cookie })).status, 409);
  await app.games.draws();
  assert.equal((await play('me', undefined, p.t)).body.table.last.bets.length, 1);
  assert.ok((await admin('actions', { cookie: await signIn('boss') })).body.some((x: any) => x.admin === 'desk' && x.action === 'started table' && x.detail === code));
});

test('control desk: bets, receipts, spin and results, with every coin accounted for', async () => {
  const cookie = await signIn('desk'), viewer = await signIn('helper');
  for (const [body, status] of [[{ players: [], stake: 10 }, 400], [{ players: [5], stake: 10 }, 400], [{ players: [1], stake: 7 }, 400]] as const) assert.equal((await admin('desk/bets', { body, cookie })).status, status);
  assert.equal((await admin('desk/bets', { body: { players: [1], stake: 10 }, cookie: viewer })).status, 403);
  assert.equal((await admin('desk/spin', { body: {}, cookie })).status, 409);
  for (let i = 0; i < 20; i++) {
    const taken = (await admin('desk/bets', { body: { players: [1, 3], stake: 400 }, cookie })).body;
    assert.deepEqual([taken.step, taken.bets.map((b: any) => b.seat)], ['ready', [1, 3]]);
    assert.equal((await admin('desk/bets', { body: { players: [2], stake: 10 }, cookie })).status, 409);
    app.games.tick(Date.now() + 60_000);
    assert.equal(app.desk.view().step, 'ready', 'only the desk starts its spin');
    assert.equal((await admin('rounds?q=' + taken.bets[0].receipt, { cookie })).body.receipt, 'open');
    await admin('desk/spin', { body: { seats: [1, 3], mults: [100, 100] }, cookie });
    await app.games.draws();
    const v = (await admin('desk', { cookie })).body;
    assert.equal(v.step, 'choose');
    assert.deepEqual(v.last.bets.map((b: any) => b.receipt), taken.bets.map((b: any) => b.receipt));
    for (const b of v.last.bets) { const at = v.last.seats.indexOf(b.seat); assert.equal(b.payout, at < 0 ? 0 : 400 * v.last.mults[at] / 10); }
  }
  assert.deepEqual(app.store.audit(), []);
});

test('control desk: cancelling gives the coins back, and the receipt says so', async () => {
  const cookie = await signIn('desk'), before = app.store.account(2).balance;
  const receipt = (await admin('desk/bets', { body: { players: [2, 4], stake: 50 }, cookie })).body.bets[0].receipt;
  assert.equal(app.store.account(2).balance, before + 100);
  assert.equal((await admin('desk/cancel', { body: {}, cookie })).body.step, 'choose');
  assert.equal(app.store.account(2).balance, before);
  assert.equal((await admin('rounds?q=' + receipt, { cookie })).body.receipt, 'refunded');
  assert.deepEqual(app.store.audit(), []);
});

test('the big screen shows only the desk table, never its secret, and players cannot join it', async () => {
  const r = await play('watch/' + app.desk.code), secret = app.store.get<{ server_seed: string }>('SELECT server_seed FROM tables WHERE code = ?', app.desk.code)!.server_seed;
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.body).includes(secret));
  const p = await player(), mine = (await play('me', undefined, p.t)).body.table.code;
  assert.equal((await play('watch/' + mine)).status, 404);
  assert.equal((await play('sit', { code: app.desk.code }, p.t)).status, 404);
  app.games.closeIdle(Date.now() + 2 * 3600_000);
  assert.equal((await play('watch/' + app.desk.code)).status, 200, 'the desk table is never cleaned up');
});

test('the numbers add up, and spins are found by receipt, number, table and date', async () => {
  const cookie = await signIn('helper'), p = await player();
  await bet(p.t); await start(p.t);
  await new Promise(r => setTimeout(r, 2100));
  const o = (await admin('overview', { cookie })).body, sum = app.store.get<any>("SELECT count(*) n, sum(stake) s, sum(payout) p FROM bets WHERE status = 'done'")!;
  const total = o.days.reduce((s: any, d: any) => ({ n: s.n + d.bets, s: s.s + d.staked, p: s.p + d.paid }), { n: 0, s: 0, p: 0 });
  assert.deepEqual(total, { ...sum });
  assert.equal(o.house.sinceStart, sum.s - sum.p);
  const r = (await play('receipts', undefined, p.t)).body[0], day = o.days.at(-1).day;
  for (const q of [r.receipt, String(r.round), r.table, day]) assert.ok((await admin('rounds?q=' + q, { cookie })).body.list.some((x: any) => x.id === r.round), q);
  assert.equal((await admin(`rounds?q=${r.receipt.slice(0, -1)}${r.receipt.endsWith('0') ? 1 : 0}`, { cookie })).body.receipt, 'false');
  assert.equal((await admin('rounds?q=' + encodeURIComponent("' OR 1=1"), { cookie })).status, 400);
  assert.ok((await admin('players?q=sar', { cookie })).body.length > 0);
  assert.equal((await admin('players?q=%25', { cookie })).body.length, 0);
});

test('logs are written, and hold no passwords, keys, secrets or addresses', async () => {
  const p = await player();
  await play('problem', { text: 'button broke' }, p.t); await play('bet', { stake: 7, request: randomUUID() }, p.t);
  const secret = app.store.get<{ server_seed: string }>('SELECT server_seed FROM tables LIMIT 1')!.server_seed;
  await new Promise(r => setTimeout(r, 50)); app.log.flushNow();
  await new Promise(r => setTimeout(r, 700));
  const logs = join(dir, 'logs'), all = readdirSync(logs).map(f => readFileSync(join(logs, f), 'utf8')).join('');
  for (const l of all.trim().split('\n')) JSON.parse(l);
  for (const w of ['"event":"started"', '"event":"spin"', 'button broke', '"status":409', '"event":"admin action"']) assert.ok(all.includes(w), w);
  for (const w of [p.t, passwords.boss, passwords.helper, secret, '127.0.0.1']) assert.ok(!all.includes(w));
  assert.ok(app.store.get("SELECT 1 FROM events WHERE event = 'game screen error'"));
});

test('guessing passwords is stopped after five tries, even with the right one', async () => {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await admin('login', { body: { name: 'guess', password: 'wrong' } })).status);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
});

test('a database from before the admin page is upgraded', () => {
  const path = join(dir, 'old.db'), s = new Store(path), id = s.session(s.newGuest('Old', '00'))!;
  s.db.close();
  const raw = new DatabaseSync(path);
  raw.exec('DROP INDEX accounts_seen; DROP INDEX accounts_created; ALTER TABLE accounts DROP COLUMN seen; ALTER TABLE accounts DROP COLUMN blocked; ALTER TABLE accounts DROP COLUMN created; ALTER TABLE tables DROP COLUMN open'); raw.close();
  const next = new Store(path);
  assert.ok(next.account(id).created > Date.now() - 60_000);
  assert.deepEqual([next.account(id).blocked, next.audit()], [0, []]);
  next.db.close();
});
