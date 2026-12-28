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
import { HEADERS } from '../src/http.ts';
import { createServer } from '../src/server.ts';
import { openStore } from '../src/node-db.ts';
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
  for (const p of ['me', 'bets', 'bet?id=1', 'money', 'ticket?code=1', 'control', 'admins', 'overview', 'players', 'player?id=3', 'rounds', 'events', 'actions']) assert.equal((await admin(p)).status, 401, p);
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
  assert.equal(app.store.get("SELECT 1 FROM bets b JOIN accounts a ON a.id = b.account WHERE a.kind = 'demo'"), undefined);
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

test('an owner adds, resets and removes admins; nobody else can, and not themselves', async () => {
  const boss = await signIn('boss'), desk = await signIn('desk');
  assert.equal((await admin('admins', { body: { name: 'marta', role: 'cashier' }, cookie: desk })).status, 403);
  assert.equal((await admin('admins', { cookie: desk })).status, 404);
  for (const body of [{ name: 'x', role: 'viewer' }, { name: 'marta', role: 'king' }]) assert.equal((await admin('admins', { body, cookie: boss })).status, 400);
  const first = (await admin('admins', { body: { name: 'Marta', role: 'cashier' }, cookie: boss })).body.password;
  const cookie = (await admin('login', { body: { name: 'marta', password: first } })).cookie.split(';')[0];
  assert.deepEqual([(await admin('me', { cookie })).body.role, (await admin('desk', { cookie })).status], ['cashier', 403], 'nothing works before they choose their own password');
  const second = (await admin('admins', { body: { name: 'marta', role: 'viewer' }, cookie: boss })).body.password;
  assert.equal((await admin('me', { cookie })).status, 401, 'a new password signs them out');
  assert.equal((await admin('login', { body: { name: 'marta', password: first } })).status, 401);
  assert.equal((await admin('login', { body: { name: 'marta', password: second } })).status, 200);
  for (const path of ['admins', 'admins/remove']) assert.equal((await admin(path, { body: { name: 'boss', role: 'viewer' }, cookie: boss })).status, 409);
  assert.equal((await admin('admins/remove', { body: { name: 'marta' }, cookie: boss })).status, 200);
  assert.equal((await admin('login', { body: { name: 'marta', password: second } })).status, 401);
  const all = JSON.stringify([(await admin('admins', { cookie: boss })).body, (await admin('actions', { cookie: boss })).body]);
  assert.ok(!all.includes(first) && !all.includes(second) && !all.includes('marta","role'));
});

async function own(name: string, first: string) {
  let cookie = (await admin('login', { body: { name, password: first } })).cookie.split(';')[0];
  const next = randomBytes(9).toString('hex');
  for (const body of [{ old: first, next: 'short' }, { old: first, next: first }]) assert.equal((await admin('password', { body, cookie })).status, 400);
  assert.equal((await admin('password', { body: { old: 'wrong', next }, cookie })).status, 409);
  assert.equal((await admin('password', { body: { old: first, next }, cookie })).status, 200);
  assert.equal((await admin('me', { cookie })).status, 401, 'signed out everywhere');
  assert.equal((await admin('login', { body: { name, password: first } })).status, 401);
  cookie = (await admin('login', { body: { name, password: next } })).cookie.split(';')[0];
  assert.equal((await admin('overview', { cookie })).status, 200);
  return cookie;
}

test('once there are two owners, no owner alone can make, change or remove an owner', async () => {
  const boss = await signIn('boss'), ask = (path: string, body: object, cookie = boss) => admin(path, { body, cookie });
  const almaz = await own('almaz', (await ask('admins', { name: 'almaz', role: 'owner' })).body.password);
  assert.ok((await ask('admins', { name: 'kebede', role: 'viewer' })).body.password, 'others still need one owner');
  for (const [path, body] of [['admins', { name: 'kebede', role: 'owner' }], ['admins', { name: 'almaz', role: 'viewer' }], ['admins', { name: 'spare', role: 'owner' }], ['admins/remove', { name: 'almaz' }]] as const) {
    assert.deepEqual((await ask(path, body)).body, { waiting: true });
    assert.equal((await ask(path, body)).status, 409, 'asked once');
    const { asked, list } = (await admin('admins', { cookie: almaz })).body;
    assert.equal(list.find((a: any) => a.name === 'almaz').role, 'owner', 'nothing changed yet');
    assert.equal((await ask('approve', { id: asked[0].id, yes: true })).status, 403, 'not by the one who asked');
    assert.equal((await ask('approve', { id: asked[0].id, yes: true }, await signIn('desk'))).status, 403);
    assert.equal((await ask('approve', { id: asked[0].id, yes: false }, almaz)).status, 200);
    assert.equal((await ask('approve', { id: asked[0].id, yes: true }, almaz)).status, 409, 'answered once');
  }
  await ask('admins', { name: 'spare', role: 'owner' });
  const { asked } = (await admin('admins', { cookie: almaz })).body, both = await Promise.all([1, 2].map(() => ask('approve', { id: asked[0].id, yes: true }, almaz)));
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
  assert.match(both.find(r => r.status === 200)!.body.password, /^\w{5}(-\w{5}){3}$/);
  for (const name of ['spare', 'almaz']) {
    await ask('admins/remove', { name });
    const id = (await admin('admins', { cookie: almaz })).body.asked[0].id;
    assert.equal((await ask('approve', { id, yes: true }, almaz)).status, 200);
  }
  assert.equal((await admin('me', { cookie: almaz })).status, 401);
  assert.equal((await ask('admins/remove', { name: 'kebede' })).status, 200);
});

test('tickets: scanned, paid exactly once, and false or losing ones never', async () => {
  const cookie = await signIn('desk'), viewer = await signIn('helper'), look = async (code: string) => (await admin('ticket?code=' + encodeURIComponent(code), { cookie })).body;
  const pay = (code: string, c = cookie) => admin('ticket/pay', { body: { code }, cookie: c });
  const handed = () => app.store.get<{ n: number; s: number }>('SELECT count(*) n, coalesce(sum(amount), 0) s FROM ticket_payouts')!;
  let won = '', lost = '';
  while (!won || !lost) {
    const { bets } = (await admin('desk/bets', { body: { players: [1, 2], stake: 10 }, cookie })).body;
    assert.equal((await look(bets[0].receipt)).state, 'open'); assert.equal((await pay(bets[0].receipt)).status, 409);
    await admin('desk/spin', { body: {}, cookie }); await app.games.draws();
    for (const b of app.desk.view().last!.bets) if (b.payout) won = b.receipt; else lost = b.receipt;
  }
  const t = await look(` ${won.toUpperCase()} `), earlier = handed();
  assert.deepEqual([t.state, t.number, t.amount], ['won', Number(won.split('-')[0]), t.mult]);
  assert.equal((await pay(won, viewer)).status, 403);
  const all = await Promise.all(Array.from({ length: 10 }, () => pay(won)));
  assert.equal(all.filter(r => r.status === 200).length, 1);
  assert.deepEqual({ ...handed() }, { n: earlier.n + 1, s: earlier.s + t.amount });
  assert.deepEqual([(await look(won)).state, (await look(won)).paidBy], ['paid', 'desk']);
  assert.equal((await look(lost)).state, 'lost'); assert.equal((await pay(lost)).status, 409);
  const forged = won.slice(0, -1) + (won.endsWith('0') ? '1' : '0');
  assert.deepEqual(await look(forged), { state: 'false' }); assert.equal((await pay(forged)).status, 409);
  for (const bad of ['', won.split('-')[0], "1-' OR 1=1"]) assert.equal((await admin('ticket?code=' + encodeURIComponent(bad), { cookie })).status, 400);
  assert.throws(() => app.store.db.exec('UPDATE ticket_payouts SET amount = 1'), /append-only/); assert.throws(() => app.store.db.exec('DELETE FROM ticket_payouts'), /append-only/);
  const back = (await admin('desk/bets', { body: { players: [4], stake: 50 }, cookie })).body.bets[0].receipt;
  await admin('desk/cancel', { body: {}, cookie });
  assert.deepEqual([(await look(back)).state, (await look(back)).amount, (await pay(back)).status, (await pay(back)).status], ['refund', 50, 200, 409]);
  const bets = async (q: string) => (await admin('bets?' + q, { cookie })).body, number = Number(won.split('-')[0]);
  const row = (await bets('q=' + number)).find((b: any) => b.id === number), d = (await admin('bet?id=' + number, { cookie })).body;
  assert.deepEqual(d.moves.map((m: any) => [m.reason, m.amount]), [['stake', 10], ['payout', t.amount]]); assert.equal(row.tx, d.moves[0].id); assert.equal(d.paid.admin, 'desk');
  for (const m of d.moves) assert.ok((await bets('q=' + m.id)).some((b: any) => b.id === number), 'found by transaction number');
  assert.ok((await bets('q=' + d.round)).some((b: any) => b.id === number), 'found by spin');
  for (const [state, ok] of [['won', (b: any) => b.payout > 0], ['lost', (b: any) => b.status === 'done' && !b.payout], ['cancelled', (b: any) => b.status === 'refunded'], ['paid', (b: any) => b.paidAt], ['unpaid', (b: any) => b.kind === 'desk' && !b.paidAt && (b.payout || b.status === 'refunded')]] as const) { const list = await bets('where=desk&state=' + state); assert.ok(list.length && list.every(ok), state); }
  const day = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  assert.ok((await bets(`from=${day}&to=${day}`)).length); assert.equal((await bets('to=2020-01-01')).length, 0);
  for (const bad of ['state=x', 'where=constructor', 'from=2026-02-30']) assert.equal((await admin('bets?' + bad, { cookie })).status, 400, bad);
  assert.equal((await admin('bet?id=999999', { cookie })).status, 404);
  assert.ok(!JSON.stringify([row, d, await bets('')]).includes(won.split('-')[1]), 'the secret part of a ticket is never listed');
  const p = await player(); await bet(p.t); await start(p.t);
  assert.ok((await bets('where=online&q=SAR')).some((b: any) => b.account === p.id));
  const online = (await play('receipts', undefined, p.t)).body[0].receipt;
  assert.equal((await look(online)).state, 'online'); assert.equal((await pay(online)).status, 409);
});

test('money report: every day adds up to the coin, also at midnight, with the demo player kept apart', async () => {
  const { Money } = await import('../src/money.ts'), path = join(dir, 'money.db'), s = openStore(path), DAY = 86_400_000, clock = 180;
  const player = s.session(s.newGuest('Old', '00'))!, trial = s.session(s.newGuest('Guest', '00', 'trial'))!, demo = Number(s.run("INSERT INTO accounts(kind,name) VALUES('demo','Demo')").lastInsertRowid), desk = Number(s.run("INSERT INTO accounts(kind,name) VALUES('desk','Player 1')").lastInsertRowid);
  s.tx(() => { for (const id of [player, demo, desk]) s.move(1, id, 100_000, 'gift', String(id)); });
  const money = new Money(s, clock), midnight = money.start(Date.now()), expect = new Map<string, any>(); let n = 0;
  for (const at of [midnight, midnight - 1, midnight - DAY, midnight - DAY - 1, midnight - 3 * DAY + 5, midnight - 40 * DAY]) for (const [who, stake, payout] of [[player, 100, 0], [player, 50, 125], [demo, 10, 100], [trial, 20, 0], [desk, 400, 40]]) {
    const round = Number(s.run("INSERT INTO rounds(code,server_seed,client_seed,result,created) VALUES('AAAAA','','','{}',?)", at).lastInsertRowid);
    const id = Number(s.run("INSERT INTO bets(account,request,code,round,seat,stake,payout,status,created) VALUES(?,?,'AAAAA',?,1,?,?,'done',?)", who, String(++n), round, stake, payout, at - 30_000).lastInsertRowid);
    s.tx(() => { s.move(who, 2, stake, 'stake', String(id)); if (payout) s.move(2, who, payout, 'payout', String(id)); });
    const day = money.name(at), d = expect.get(day) ?? { spins: 0, bets: 0, staked: 0, paid: 0, deskStaked: 0, deskPaid: 0, demoStaked: 0, demoPaid: 0 }; expect.set(day, d); if (who !== demo && who !== trial) d.spins++;
    if (who === demo || who === trial) { d.demoStaked += stake; d.demoPaid += payout; } else { d.bets++; d.staked += stake; d.paid += payout; if (who === desk) { d.deskStaked += stake; d.deskPaid += payout; } }
  }
  const first = money.name(midnight - 40 * DAY), today = money.name(Date.now());
  for (let again = 0; again < 2; again++) {
    const r = money.report(first, today);
    assert.equal(r.days.length, 41); assert.equal(r.correct, true);
    for (const d of r.days) { const e = expect.get(d.day) ?? { spins: 0, staked: 0, paid: 0 }; for (const k of Object.keys(e)) assert.equal((d as any)[k], e[k], `${d.day} ${k}`); }
    const t = r.total;
    assert.equal(s.account(2).balance - 10_000_000, t.staked - t.paid + t.demoStaked - t.demoPaid, 'the same as the house balance');
    assert.deepEqual({ ...r.waiting }, { n: 6, amount: 240 });
  }
  for (const [a, b] of [[today, first], ['2026-02-30', today], ['x', today], ['2020-01-01', today], [first, '2999-01-01']]) assert.throws(() => money.report(a, b));
  s.db.exec('DROP TRIGGER bets_final'); s.run('UPDATE bets SET payout = payout + 1 WHERE id = 1'); money.forget();
  assert.equal(money.report(first, today).correct, false, 'a changed amount is noticed');
  s.db.close();
  const cookie = await signIn('helper'), live = (await admin('money', { cookie })).body;
  assert.deepEqual([live.days.length, live.correct], [1, true]);
  assert.equal(live.total.handedOut, app.store.get<any>('SELECT sum(amount) n FROM ticket_payouts').n);
});

test('checking every coin finds a change, locks betting, and opens it again once it is right', async () => {
  const cookie = await signIn('boss'), p = await player();
  assert.equal((await admin('check', { body: {}, cookie })).body.problems, 0);
  app.store.db.exec(`UPDATE accounts SET balance = balance + 1 WHERE id = ${p.id}`);
  assert.equal((await admin('check', { body: {}, cookie })).body.problems, 1);
  assert.equal((await bet(p.t)).status, 503);
  assert.notEqual(app.store.meta('ledger_problem'), '');
  app.store.db.exec(`UPDATE accounts SET balance = balance - 1 WHERE id = ${p.id}`);
  assert.equal((await admin('check', { body: {}, cookie })).body.problems, 0);
  assert.equal((await bet(p.t)).status, 200);
  assert.equal(app.store.meta('ledger_problem'), '');
});

test('Cloudflare gets the same settings from GitHub as from v2', () => {
  const read = (...path: string[]) => JSON.parse(readFileSync(join(import.meta.dirname, '..', ...path), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  for (const [folder, file, to] of [['', 'wrangler.jsonc', 'v2/'], ['admin-site', 'wrangler.admin.jsonc', '../v2/']]) {
    const online = read('..', folder, 'wrangler.jsonc'), here = read(file);
    assert.deepEqual([online.main, online.assets.directory], [to + here.main, to + here.assets.directory]);
    for (const c of [online, here]) { delete c.main; delete c.assets.directory; delete c.$schema; }
    assert.deepEqual(online, here);
  }
});

test('the headers Cloudflare sends with files match the ones here', () => {
  for (const [folder, connect] of [['public', HEADERS['Content-Security-Policy']], ['admin', HEADERS['Content-Security-Policy'].replace(/connect-src[^;]*/, "connect-src 'self'")]]) {
    const text = readFileSync(join(import.meta.dirname, '..', folder, '_headers'), 'utf8').replaceAll('\r', '');
    for (const [k, v] of Object.entries({ ...HEADERS, 'Content-Security-Policy': connect })) assert.ok(text.includes(`  ${k}: ${v}\n`), `${folder}: ${k}`);
  }
});

test('guessing passwords is stopped after five tries, even with the right one', async () => {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await admin('login', { body: { name: 'guess', password: 'wrong' } })).status);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
  const burst = await Promise.all(Array.from({ length: 12 }, () => admin('login', { body: { name: 'burst', password: 'wrong' } })));
  assert.equal(burst.filter(r => r.status === 401).length, 5, 'also when all come at once');
});

test('a database from before the admin page is upgraded', () => {
  const path = join(dir, 'old.db'), s = openStore(path), id = s.session(s.newGuest('Old', '00'))!;
  s.db.close();
  const raw = new DatabaseSync(path);
  raw.exec('DROP INDEX accounts_seen; DROP INDEX accounts_created; ALTER TABLE accounts DROP COLUMN seen; ALTER TABLE accounts DROP COLUMN blocked; ALTER TABLE accounts DROP COLUMN created; ALTER TABLE tables DROP COLUMN open'); raw.close();
  const next = openStore(path);
  assert.ok(next.account(id).created > Date.now() - 60_000);
  assert.deepEqual([next.account(id).blocked, next.audit()], [0, []]);
  next.db.close();
});
