import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { HEADERS } from '../../src/http.ts';
import { ADMIN, GAME, admin, bet, call, guest, result, signIn, wait } from './run.ts';

test('files come with the strict headers, and the game address has no admin or source files', async () => {
  const page = await fetch(GAME + '/');
  assert.match(await page.text(), /<title>Jote/);
  for (const [k, v] of Object.entries(HEADERS)) assert.equal(page.headers.get(k), v, k);
  for (const p of ['/admin.js', '/src/store.ts', '/cloudflare/game.ts', '/wrangler.jsonc', '/_headers', '/admin', '/admin/', '/.dev.vars']) assert.equal((await fetch(GAME + p)).status, 404, p);
  for (const [site, name] of [[GAME, 'Go to the game'], [ADMIN, 'Go to the admin site']]) for (const p of ['/nope', '/a/b/c', '/.env', '/.git/config', '/nope.js', '/nope?x=1', '/nope.'])
    for (const mode of ['navigate', 'cors']) {
      const r = await fetch(site + p, { headers: { 'Sec-Fetch-Mode': mode } }), html = await r.text();
      assert.deepEqual([r.status, html.includes(name), r.headers.has('content-security-policy')], [404, true, true], `${site}${p} ${mode}`);
    }
  for (const p of ['overview', 'waiting', 'admins']) assert.equal((await call(p)).status, 401, p);
  assert.match(await (await fetch(ADMIN + '/')).text(), /<title>Jote admin/);
});

test('bad requests are refused before they reach the game', async () => {
  const post = (body: string, type = 'application/json') => fetch(GAME + '/api/guest', { method: 'POST', body, headers: { 'Content-Type': type } }).then(r => r.status);
  assert.deepEqual([await post('{}', 'text/plain'), await post('{'), await post('[]'), await post('x'.repeat(200_000))], [415, 400, 400, 413]);
  assert.equal((await fetch(GAME + '/api/me', { method: 'DELETE' })).status, 404);
  assert.equal((await call('me', undefined, 'x'.repeat(43))).status, 401);
});

test('one player waits and can cancel; 30 copies of one bet are charged once', async () => {
  const t = await guest(); await call('sit', {}, t);
  const request = randomUUID(), all = [];
  for (let i = 0; i < 2; i++) all.push(...await Promise.all(Array.from({ length: 9 }, () => bet(t, request))));
  assert.ok(all.every(r => r.status === 200 && r.body.balance === 990 && r.body.table.spinsIn === null));
  await wait(1500);
  assert.equal((await call('cancel', {}, t)).body.balance, 1000);
});

test('two players: the alarm closes betting and pays, with nobody asking', async () => {
  const a = await guest(), b = await guest('ሰላም');
  const { code } = (await call('sit', {}, a)).body.table;
  await call('sit', { code }, b); await bet(a);
  const from = Date.now();
  assert.ok((await bet(b)).body.table.spinsIn > 10_000);
  await wait(23_000);
  const v = (await call('me', undefined, a)).body;
  assert.equal(v.table.last?.bets.length, 2, 'paid while no one was looking');
  assert.equal(v.balance, 990 + v.table.last.bets.find((x: any) => x.me).payout);
  console.log(`  finished within ${((Date.now() - from) / 1000).toFixed(0)} s, public draw: ${v.table.last.draw ?? 'not reachable, used the built-in one'}`);
});

test('demo player: joins, bets and the spin finishes', async () => {
  const t = (await call('guest', { demo: true })).body.token;
  assert.equal((await call('sit', {}, t)).body.table.seats[1].name, 'Demo');
  await bet(t);
  assert.equal((await result(t)).table.last.bets.length, 2);
});

test('admin: sign-in, other websites refused, start a waiting table, every coin correct', async () => {
  assert.equal((await admin('overview')).status, 401);
  assert.equal((await admin('login', { name: 'boss', password: 'wrong' })).status, 401);
  const r = await signIn();
  assert.deepEqual([r.status, r.body.role], [200, 'owner']);
  assert.match(r.cookie, /HttpOnly; SameSite=Strict/);
  for (const origin of ['https://evil.example', GAME, null]) assert.equal((await admin('pause', { on: true }, origin)).status, 403);
  const t = await guest('Sara'); await call('sit', {}, t);
  const { code } = (await bet(t)).body.table;
  assert.ok((await admin('waiting')).body.some((w: any) => w.code === code));
  assert.equal((await admin('start', { code })).status, 200);
  assert.equal((await result(t)).table.last.bets.length, 1);
  assert.equal((await admin('desk/bets', { players: [1, 3], stake: 50 })).status, 200);
  await admin('desk/spin', {});
  for (let i = 0; i < 80 && (await admin('desk')).body.step !== 'choose'; i++) await wait(250);
  assert.equal((await admin('desk')).body.last.bets.length, 2);
  const { password: made } = (await admin('admins', { name: 'marta', role: 'cashier' })).body;
  assert.match(made, /^\w{5}(-\w{5}){3}$/);
  const ticket = (await admin('desk')).body.last.bets[0].receipt, seen = (await admin('ticket?code=' + ticket)).body;
  const paid = await Promise.all([1, 2, 3, 4].map(() => admin('ticket/pay', { code: ticket })));
  assert.equal(paid.filter(r => r.status === 200).length, seen.state === 'won' ? 1 : 0);
  const m = (await admin('money')).body;
  assert.deepEqual([m.correct, m.total.deskStaked, m.total.handedOut], [true, 100, seen.state === 'won' ? seen.amount : 0]); assert.ok(m.total.demoStaked >= 10);
  const o = (await admin('overview')).body;
  assert.equal(o.days.length, 14); assert.ok(o.days.at(-1).spins >= 3 && o.health.cloud);
  assert.equal((await admin('players?q=' + encodeURIComponent('ሰላምሰላምሰላምሰላምሰላምሰላም'))).status, 200, 'long Amharic search');
  assert.equal((await admin('players?q=' + encodeURIComponent('ሰላ'))).body.length, 1);
  assert.equal((await admin('check', {})).body.problems, 0);
});
