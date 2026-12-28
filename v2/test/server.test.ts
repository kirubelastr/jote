import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AddressInfo, connect } from 'node:net';
import { fork } from 'node:child_process';
import { sha256 } from '../src/fair.ts';
import { createServer } from '../src/server.ts';
import { CHAIN, checkDraw, drand } from '../src/beacon.ts';
import { fakeBeacon } from './fake.ts';
import { HOUSE, Store } from '../src/store.ts';

const dir = mkdtempSync(join(tmpdir(), 'jote-'));
const beacon = fakeBeacon();
const app = createServer({ dataDir: dir, trustProxy: false, rateLimits: false, beacon });
let base = '';
before(async () => { await new Promise<void>(r => app.server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`; });
after(async () => { app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); rmSync(dir, { recursive: true, force: true }); });

async function call(path: string, body?: unknown, token?: string) {
  const r = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return { status: r.status, body: await r.json() as any };
}
const guest = async () => (await call('guest', { name: 'Abebe', look: '12' })).body.token as string;
const seated = async (code?: string) => { const t = await guest(); return { t, table: (await call('sit', code ? { code } : {}, t)).body.table }; };
const place = (t: string, x: object = {}) => call('bet', { stake: 10, request: randomUUID(), ...x }, t);
const bet = async (t: string, x: object = {}) => {
  const r = await place(t, x), table = r.body.table;
  if (r.status !== 200) return r;
  if (table.seats.filter(Boolean).length === 1 && table.seats[table.seat - 1].ready && !table.draw) try { app.games.start(table.code); } catch { /* another copy of this bet started it */ }
  await app.games.draws();
  return call('me', undefined, t);
};
const mine = (r: any) => r.body.table.last.bets.find((b: any) => b.me);

test('started by an admin: one player and the house', async () => {
  const { t, table } = await seated();
  assert.equal(table.seats.filter(Boolean).length, 1);
  const r = await bet(t);
  assert.equal(r.body.balance, 990 + mine(r).payout);
  assert.equal(r.body.table.last.seats.length, r.body.table.last.mults.length);
});

test('one player never starts a spin: the bet waits, and can be cancelled once', async () => {
  const a = await seated();
  const r = (await place(a.t)).body;
  assert.deepEqual([r.balance, r.table.spinsIn, r.table.draw], [990, null, null]);
  app.games.tick(Date.now() + 3600_000); await app.games.draws();
  assert.equal((await call('me', undefined, a.t)).body.table.last, null);
  const back = await Promise.all(Array.from({ length: 10 }, () => call('cancel', {}, a.t)));
  assert.ok(back.every(x => x.status === 200 && x.body.balance === 1000 && !x.body.table.seats[0].ready));
  assert.deepEqual(app.store.audit(), []);
});

test('two players: a short wait for others, no way back, then one spin; a full table starts at once', async () => {
  const a = await seated(), b = await seated(a.table.code);
  await place(a.t);
  const both = (await place(b.t)).body.table;
  assert.ok(both.spinsIn > 10_000 && both.spinsIn <= 15_000 && !both.draw);
  assert.equal((await call('cancel', {}, a.t)).status, 409);
  app.games.tick(Date.now() + 10_000);
  assert.equal((await call('me', undefined, a.t)).body.table.draw, null);
  app.games.tick(Date.now() + 16_000); await app.games.draws();
  assert.deepEqual((await call('me', undefined, a.t)).body.table.last.bets.map((x: any) => x.seat), [1, 2]);
  const c = await seated(a.table.code), d = await seated(a.table.code);
  for (const p of [a, b, c]) assert.equal((await place(p.t)).body.table.draw, null);
  assert.ok((await place(d.t)).body.table.draw > 0);
  await app.games.draws();
});

test('finding players: open tables are shared, the one with a waiting bet first; private ones never', async () => {
  const find = async (t: string) => (await call('sit', { find: true }, t)).body.table;
  app.store.run('UPDATE accounts SET seen = 0');
  const hidden = await seated(), a = await guest(), at = await find(a);
  assert.ok(at.open && at.code !== hidden.table.code);
  assert.equal((await find(a)).code, at.code, 'stays when nobody else is there');
  const b = await guest(), other = app.games.sit(app.store.session(b)!, null, null).table!;
  app.store.run('UPDATE tables SET open = 1 WHERE code = ?', other.code);
  await place(b);
  const joined = [];
  for (let i = 0; i < 4; i++) joined.push((await find(await guest())).code);
  assert.deepEqual(joined.slice(0, 3), Array(3).fill(other.code));
  assert.equal(joined[3], at.code, 'a full table is skipped');
});

test('search engines and shared links get everything they need', async () => {
  const html = await (await fetch(base + '/')).text();
  for (const part of [/<title>[^<]{20,60}<\/title>/, /name="description" content="[^"]{70,160}"/, /rel="canonical" href="https:/]) assert.match(html, part);
  assert.equal(JSON.parse(/ld\+json">(.*?)<\/script>/.exec(html)![1]).name, 'Jote');
  const site = /rel="canonical" href="([^"]+)"/.exec(html)![1];
  const files = [...html.matchAll(/(?:href|src)="(\/[\w.-]+)"/g)].map(m => m[1]);
  const manifest = await (await fetch(base + '/site.webmanifest')).json() as { icons: { src: string }[] };
  for (const f of [...files, ...manifest.icons.map(i => i.src), /og:image" content="([^"]+)"/.exec(html)![1].replace(site, '/'), '/robots.txt', '/sitemap.xml']) assert.equal((await fetch(base + f)).status, 200, f);
  assert.ok((await (await fetch(base + '/sitemap.xml')).text()).includes(`<loc>${site}</loc>`));
});

test('demo: opens with a demo player that bets by itself and never sways the result', async () => {
  const t = (await call('guest', { demo: true })).body.token as string;
  const { table } = (await call('sit', { find: true }, t)).body;
  assert.deepEqual([table.open, table.seats.map((s: any) => s?.name ?? null)], [false, ['Guest', 'Demo', null, null]]);
  const bet = (await place(t, { request: 'r'.repeat(20) })).body.table;
  assert.ok(bet.seats[1].ready && bet.spinsIn > 0 && bet.spinsIn <= 5000);
  app.games.tick(Date.now() + 6000); await app.games.draws();
  const { last } = (await call('me', undefined, t)).body.table;
  assert.equal(last.bets.length, 2);
  assert.deepEqual([last.clientSeed.split('+')[0], last.clientSeed.split('+').length], ['r'.repeat(20), 2], 'only the real player and the public draw');
  assert.equal((await call('sit', { code: table.code, seat: 4 }, t)).body.table.seats.filter(Boolean).length, 2, 'can change seat');
  const next = (await call('sit', {}, t)).body.table;
  assert.notEqual(next.code, table.code); assert.equal(next.seats.filter(Boolean).length, 2);
  assert.equal(app.store.get('SELECT 1 FROM seats WHERE code = ?', table.code), undefined, 'the old demo player went home');
  assert.deepEqual(app.store.audit(), []);
});

test('demo coins and online coins never meet at one table', async () => {
  const t = (await call('guest', { demo: true })).body.token as string, demo = (await call('sit', {}, t)).body.table, online = await seated();
  assert.equal((await call('sit', { code: online.table.code }, t)).status, 409);
  assert.equal((await call('sit', { code: demo.code }, online.t)).status, 404);
  await place(online.t);
  assert.notEqual((await call('sit', { find: true }, t)).body.table.code, online.table.code);
  assert.equal((await call('demo', {}, online.t)).status, 404, 'nobody can bring a demo player to an online table');
});

test('someone who closed the page does not keep a waiting player stuck', async () => {
  const a = await seated(), b = await seated(a.table.code);
  await place(a.t);
  app.games.tick();
  assert.ok((await call('me', undefined, a.t)).body.table.seats[1]);
  app.store.run('UPDATE accounts SET seen = seen - 200000 WHERE id = ?', app.store.session(b.t)!);
  app.games.tick();
  const { seats } = (await call('me', undefined, a.t)).body.table;
  assert.ok(seats[0].ready && !seats[1]);
});

test('a waiting bet goes back when its table is closed for being idle', async () => {
  const a = await seated();
  await place(a.t);
  app.games.closeIdle(Date.now() + 2 * 3600_000);
  const me = (await call('me', undefined, a.t)).body;
  assert.deepEqual([me.table, me.balance], [null, 1000]);
  assert.deepEqual(app.store.audit(), []);
});

test('friends: it waits for everyone, then pays all from one spin', async () => {
  const a = await seated(), b = await seated(a.table.code), c = await seated(a.table.code);
  assert.deepEqual([a.table.seat, b.table.seat, c.table.seat], [1, 2, 3]);
  const first = await bet(a.t);
  assert.equal(first.body.table.last, null);
  assert.equal(first.body.table.spinsIn, null);
  assert.equal((await call('sit', {}, a.t)).status, 409, 'cannot leave after betting');
  assert.equal((await call('stake', { stake: 400 }, b.t)).status, 409, 'cannot raise the bet after someone bet');
  assert.ok((await bet(b.t)).body.table.spinsIn > 60_000);
  assert.ok((await place(c.t)).body.table.spinsIn <= 15_000);
  app.games.tick(Date.now() + 16_000); await app.games.draws();
  const last = (await call('me', undefined, c.t)).body.table.last;
  assert.deepEqual(last.bets.map((x: any) => x.seat), [1, 2, 3]);
  assert.equal((await call('me', undefined, a.t)).body.table.last.id, last.id);
});

test('a slow friend cannot block the table, and loses the seat after three misses', async () => {
  const a = await seated(), b = await seated(a.table.code), c = await seated(a.table.code);
  for (let i = 0; i < 3; i++) { await place(a.t); await place(c.t); app.games.tick(Date.now() + 76_000); await app.games.draws(); }
  const me = (await call('me', undefined, a.t)).body;
  assert.equal(me.table.last.bets.length, 2);
  assert.equal(me.table.seats[1], null);
  const other = (await call('me', undefined, b.t)).body;
  assert.deepEqual([other.table, other.balance], [null, 1000]);
});

test('seats: taken, full and unknown tables are refused; players can move and be customised', async () => {
  const a = await seated(), b = await seated(a.table.code);
  assert.equal((await call('sit', { code: a.table.code, seat: 1 }, b.t)).status, 409);
  assert.equal((await call('sit', { code: a.table.code, seat: 4 }, b.t)).body.table.seat, 4);
  await seated(a.table.code); await seated(a.table.code);
  assert.equal((await call('sit', { code: a.table.code }, await guest())).status, 409);
  assert.equal((await call('sit', { code: 'ZZZZZ' }, a.t)).status, 404);
  assert.equal((await call('profile', { name: 'ሰላም 1', look: '75' }, a.t)).body.table.seats[0].look, '75');
  for (const bad of [{ name: '<img>', look: '00' }, { name: '', look: '00' }, { name: 'x'.repeat(17), look: '00' }, { name: 'ok', look: '99' }])
    assert.equal((await call('profile', bad, a.t)).status, 400);
});

test('a friend changing the bet never surprises you', async () => {
  const a = await seated(), b = await seated(a.table.code);
  await call('stake', { stake: 400 }, b.t);
  const r = await bet(a.t, { stake: 10 });
  assert.equal(r.status, 409);
  assert.equal((await call('me', undefined, a.t)).body.balance, 1000);
});

test('no login, no play; bad bets take nothing', async () => {
  assert.equal((await call('me')).status, 401);
  assert.equal((await bet('x'.repeat(43))).status, 401);
  const { t } = await seated();
  for (const bad of [{ stake: -10 }, { stake: 10.5 }, { stake: '10' }, { stake: null }, { stake: 1e9 }, { request: "' OR 1=1 --xxxxxx" }, { request: 5 }])
    assert.equal((await bet(t, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await call('stake', { stake: 15 }, t)).status, 400);
  assert.equal((await bet(await guest())).status, 409);
  assert.equal((await call('me', undefined, t)).body.balance, 1000);
});

test('old results are listed, newest first', async () => {
  const { t } = await seated();
  let r;
  for (let i = 0; i < 52; i++) r = await bet(t);
  const { history, last } = r!.body.table;
  assert.equal(history.length, 50);
  assert.deepEqual(history[0], { id: last.id, seats: last.seats, mults: last.mults });
  assert.ok(history.every((h: any, i: number) => !i || h.id < history[i - 1].id));
});

test('sending your own result changes nothing', async () => {
  const { t } = await seated();
  const r = await bet(t, { mult: 100, payout: 1e6, balance: 1e9, seat: 2 });
  assert.equal(mine(r).seat, 1);
  assert.equal(r.body.balance, 990 + mine(r).payout);
});

test('50 copies of one bet are charged once', async () => {
  const { t } = await seated(), request = randomUUID();
  const all = await Promise.all(Array.from({ length: 50 }, () => bet(t, { request })));
  assert.equal(new Set(all.map(r => r.body.table.last.id)).size, 1);
  assert.equal((await call('me', undefined, t)).body.balance, 990 + mine(all[0]).payout);
});

test('a balance never goes below zero, even with 100 bets at once', async () => {
  const { t } = await seated();
  await call('stake', { stake: 400 }, t);
  const all = await Promise.all(Array.from({ length: 100 }, () => bet(t, { stake: 400 })));
  assert.ok(all.every(r => r.status === 200 || r.status === 409));
  assert.ok((await call('me', undefined, t)).body.balance >= 0);
});

test('free coins only when empty, and not twice in a row', async () => {
  const { t } = await seated();
  assert.equal((await call('refill', {}, t)).status, 409);
  const id = app.store.get<any>('SELECT max(id) id FROM accounts')!.id;
  app.store.tx(() => app.store.move(id, HOUSE, 1000, 'test', randomUUID()));
  const all = await Promise.all([1, 2, 3].map(() => call('refill', {}, t)));
  assert.equal(all.filter(r => r.status === 200).length, 1);
  assert.equal((await call('me', undefined, t)).body.balance, 500);
});

test('no secrets leak: the next secret is hidden, the last one matches its promise', async () => {
  const { t, table } = await seated();
  const secret = app.store.get<any>('SELECT server_seed FROM tables WHERE code = ?', table.code)!.server_seed;
  assert.equal(table.nextHash, sha256(secret));
  assert.ok(!JSON.stringify((await call('me', undefined, t)).body).includes(secret));
  const r = (await bet(t)).body.table;
  assert.equal(r.last.serverSeed, secret);
  assert.equal(r.last.hash, table.nextHash);
  const next = app.store.get<any>('SELECT server_seed FROM tables WHERE code = ?', table.code)!.server_seed;
  assert.ok(!JSON.stringify(r).includes(next));
  assert.ok(!app.store.get('SELECT 1 FROM sessions WHERE hash = ?', t), 'sessions are stored hashed');
});

test('the result waits for a public draw: no late bets, and the draw is part of the result', async () => {
  const a = await seated(), b = await seated(a.table.code);
  beacon.hold = true;
  await place(a.t);
  app.games.start(a.table.code);
  const waiting = (await call('me', undefined, b.t)).body.table;
  assert.ok(waiting.draw > 0 && waiting.last === null);
  assert.equal((await place(b.t)).status, 409, 'betting is closed once the draw is chosen');
  beacon.hold = false;
  await app.games.draws();
  const last = (await call('me', undefined, a.t)).body.table.last;
  assert.equal(last.draw, waiting.draw);
  assert.equal(last.clientSeed.split('+').at(-1), await beacon.get(last.draw));
});

test('public draws: always in the future, and a wrong answer is refused', () => {
  for (let now = 1_798_477_000_000; now < 1_798_477_010_000; now += 137) assert.ok(drand.time(drand.next(now)) - now > 1000 && drand.time(drand.next(now)) - now < 5000);
  const real = { round: 35224614, randomness: '4ad85dc40919ebbaa99f21219047f5b7a6407708d23495a64d4067149398cdd4', signature: '85dc525dc368aab5821881bb839b88b319fae6b6cddf0f0dafa8314f98186dd7bf537688bd63dd786078c960ede50199' };
  assert.equal(checkDraw(35224614, real), real.randomness);
  assert.throws(() => checkDraw(35224615, real));
  assert.throws(() => checkDraw(35224614, { ...real, randomness: '0'.repeat(64) }));
  assert.throws(() => checkDraw(35224614, {}));
  assert.equal(CHAIN.length, 64);
});

test('public network down or frozen: the built-in randomizer finishes the spin, and later spins do not wait', async () => {
  for (const broken of [() => Promise.reject(new Error('offline')), () => new Promise<string>(() => {})]) {
    const beacon = { ...fakeBeacon(), get: broken }, d = mkdtempSync(join(tmpdir(), 'jote-'));
    const { games, store, server } = createServer({ dataDir: d, trustProxy: false, rateLimits: false, beacon });
    const id = store.session(store.newGuest('A', '00'))!;
    const promised = games.sit(id, null, null).table!.nextHash;
    const { code } = games.bet(id, 10, 'a'.repeat(16)).table!;
    games.start(code);
    assert.ok(games.view(id).table!.draw);
    await games.draws();
    const first = games.view(id).table!.last!;
    assert.deepEqual([first.draw, first.clientSeed, first.hash], [null, 'a'.repeat(16), promised]);
    games.bet(id, 10, 'b'.repeat(16)); games.start(code);
    const second = games.view(id).table!;
    assert.ok(second.draw === null && second.last!.id > first.id, 'spins at once while the network is down');
    assert.deepEqual(store.audit(), []);
    await new Promise<void>(r => server.listen(0, r)); await new Promise(r => server.close(r)); rmSync(d, { recursive: true, force: true });
  }
});

test('receipts: a real one checks out, a forged one does not, and only mine are listed', async () => {
  const { t } = await seated();
  await bet(t);
  const list = (await call('receipts', undefined, t)).body;
  assert.equal(list.length, 1);
  assert.equal((await call('receipt/' + list[0].receipt)).body.valid, true);
  assert.equal((await call(`receipt/${list[0].receipt.split('-')[0]}-0000000000000000`)).body.valid, false);
});

test('attacks on the web server', async () => {
  for (const p of ['/../package.json', '/..%2f.env', '/data/game.db', '/src/odds.ts', '/ARCHITECTURE.md', '/%00'])
    assert.equal((await fetch(base + p)).status, 404, p);
  for (const p of ['/nope', '/a/b/c', '/.env', '/.git/config', '/nope.js', '/nope?x=1', '/nope.']) {
    const r = await fetch(base + p), html = await r.text();
    assert.deepEqual([r.status, r.headers.get('content-type'), /Page not found/.test(html), r.headers.has('content-security-policy')], [404, 'text/html; charset=utf-8', true, true], p);
  }
  assert.equal((await fetch(base + '/nope', { method: 'POST' })).headers.get('content-type'), 'application/json');
  assert.equal((await fetch(base + '/api/guest', { method: 'POST', body: '{}' })).status, 415);
  const json = { 'Content-Type': 'application/json' };
  for (const body of ['{', '[]', 'null', '{"__proto__":{"name":"x"}}']) assert.equal((await fetch(base + '/api/guest', { method: 'POST', body, headers: json })).status, 400);
  assert.equal(await fetch(base + '/api/guest', { method: 'POST', body: 'x'.repeat(200_000), headers: json }).then(r => r.status, () => 413), 413);
  await new Promise<void>(r => { const s = connect(Number(new URL(base).port), '127.0.0.1', () => s.end('\x00\xff garbage\r\n\r\n')); s.on('close', () => r()); s.on('error', () => {}); s.resume(); });
  assert.match((await fetch(base + '/')).headers.get('content-security-policy')!, /default-src 'none'/);
  assert.equal((await fetch(base + '/healthz')).status, 200);
});

test('the ledger refuses edits, and the audit catches tampering', () => {
  assert.deepEqual(app.store.audit(), []);
  assert.throws(() => app.store.db.exec('UPDATE ledger SET amount = 1'), /append-only/);
  assert.throws(() => app.store.db.exec('DELETE FROM ledger'), /append-only/);
  assert.throws(() => app.store.db.exec("UPDATE bets SET payout = 999 WHERE status = 'done'"), /settled/);
  app.store.db.exec(`UPDATE accounts SET balance = balance + 1 WHERE id = ${HOUSE}`);
  assert.equal(app.store.audit().length, 1);
  app.store.db.exec(`UPDATE accounts SET balance = balance - 1 WHERE id = ${HOUSE}`);
});

test('betting pauses if the house could not pay the top prize', async () => {
  const { t } = await seated(), full = app.store.account(HOUSE).balance;
  app.store.db.exec(`UPDATE accounts SET balance = 99 WHERE id = ${HOUSE}`);
  const r = await bet(t);
  app.store.db.exec(`UPDATE accounts SET balance = ${full} WHERE id = ${HOUSE}`);
  assert.equal(r.status, 503);
  assert.equal((await call('me', undefined, t)).body.balance, 1000);
});

test('empty tables are cleaned up, busy ones are kept', async () => {
  const a = await seated(), b = await seated(), c = await seated(b.table.code);
  await place(b.t); await place(c.t);
  app.games.closeIdle(Date.now() + 2 * 3600_000);
  assert.equal((await call('me', undefined, a.t)).body.table, null);
  assert.equal((await call('me', undefined, b.t)).body.table.code, b.table.code);
});

test('floods and mass account creation are slowed down', async t => {
  const d = mkdtempSync(join(tmpdir(), 'jote-')), { server } = createServer({ dataDir: d, trustProxy: false, rateLimits: true });
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); rmSync(d, { recursive: true, force: true }); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
  const made = await Promise.all(Array.from({ length: 40 }, () => fetch(url + 'guest', { method: 'POST', body: '{"name":"a","look":"00"}', headers: { 'Content-Type': 'application/json' } }).then(r => r.status)));
  assert.ok(made.includes(200) && made.filter(s => s === 200).length <= 11);
  const seen: number[] = [];
  await Promise.all(Array.from({ length: 20 }, async () => { for (let i = 0; i < 20; i++) seen.push((await fetch(url + 'odds')).status); }));
  assert.ok(seen.includes(429));
});

test('killed in the middle of betting: no confirmed bet lost, open bets finish after restart', async () => {
  const data = mkdtempSync(join(tmpdir(), 'jote-crash-')), port = 10_000 + process.pid % 10_000, url = `http://127.0.0.1:${port}/api/`;
  const env = { ...process.env, PORT: String(port), DATA_DIR: data };
  const child = fork(join(import.meta.dirname, 'child.ts'), { silent: true, env });
  for (let i = 0; i < 100; i++) if (await fetch(url + 'odds').then(() => true, () => new Promise(r => setTimeout(() => r(false), 100)))) break;
  const post = async (p: string, body: object, token = '') => { const r = await fetch(url + p, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } }); return { status: r.status, body: await r.json() as any }; };
  const player = async (code?: string) => { const t = (await post('guest', { name: 'P', look: '00' })).body.token; return { t, code: (await post('sit', code ? { code } : {}, t)).body.table.code }; };
  const waiting = await player(); await player(waiting.code);
  await post('bet', { stake: 10, request: randomUUID() }, waiting.t);
  const done: { id: number; paid: number }[] = [], accepted: string[] = [];
  const loops = Array.from({ length: 8 }, async () => {
    const p = await player(), four = [p, await player(p.code), await player(p.code), await player(p.code)];
    let seen = 0;
    for (;;) {
      for (const x of four) {
        const request = randomUUID(), r = await post('bet', { stake: 10, request }, x.t);
        if (r.status !== 200) return;
        accepted.push(request);
      }
      for (;;) { const l = (await fetch(url + 'me', { headers: { Authorization: `Bearer ${p.t}` } }).then(r => r.json()) as any).table?.last; if (l && l.id !== seen) { seen = l.id; done.push({ id: l.id, paid: l.bets.reduce((n: number, b: any) => n + b.payout, 0) }); break; } await new Promise(r => setTimeout(r, 20)); }
    }
  }).map(p => p.catch(() => {}));
  await new Promise(r => setTimeout(r, 1000));
  child.kill('SIGKILL');
  await Promise.all(loops);
  const again = createServer({ dataDir: data, trustProxy: false, rateLimits: true, beacon: fakeBeacon() }), store: Store = again.store;
  console.log('  confirmed spins before the kill:', done.length);
  assert.ok(done.length > 20);
  for (const r of accepted) assert.ok(store.get('SELECT 1 FROM bets WHERE request = ?', r), 'an accepted bet was lost');
  for (const d of done) assert.equal(store.get<any>('SELECT sum(payout) payout FROM bets WHERE round = ?', d.id)?.payout, d.paid);
  assert.ok(store.get("SELECT 1 FROM bets WHERE status = 'open'"));
  again.games.tick(Date.now() + 76_000);
  await again.games.draws();
  assert.ok(again.games.waiting().some(t => t.code === waiting.code), 'one player alone still waits');
  for (const t of again.games.waiting()) again.games.start(t.code);
  await again.games.draws();
  assert.equal(store.get("SELECT 1 FROM bets WHERE status = 'open'"), undefined);
  assert.deepEqual(store.audit(), []);
  await new Promise<void>(r => again.server.listen(0, r)); await new Promise(r => again.server.close(r));
  rmSync(data, { recursive: true, force: true });
});
