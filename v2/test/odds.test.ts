import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { newSeed, sha256, spinResult } from '../src/fair.ts';
import * as o from '../src/odds.ts';
import { recompute } from '../public/verify.js';

test('house edge is between 5% and 8%, and the odds shown to players add up to it', () => {
  assert.ok(1 - o.returned() >= 0.05 && 1 - o.returned() <= 0.08);
  assert.ok(Math.abs(o.chances().reduce((s, c) => s + c.chance, 0) - 1) < 1e-9);
  for (const p of [...o.PAIRS, ...o.TRIPLES, ...o.QUADS]) assert.ok(Math.max(...p) <= o.MAX_MULT);
  for (const list of [o.PAIRS, o.TRIPLES, o.QUADS]) assert.equal(list.flat().reduce((a, b) => a + b), 600, 'every prize wheel pays the same on average');
  for (const list of [o.GROUPS, o.PAIRS, o.TRIPLES, o.QUADS]) {
    if (list !== o.GROUPS) assert.equal(new Set(list.map(String)).size, list.length, 'no slice is repeated');
    list.forEach((p, i) => assert.notEqual(p.toSorted().join(), list[(i + 1) % list.length].toSorted().join(), 'the same prizes never sit side by side'));
  }
  for (const s of o.STAKES) for (const c of o.chances()) assert.equal(o.payout(s, c.mult), s * c.mult / 10);
});

test('all four can be paid, and no player has a better place than another', () => {
  assert.equal(o.GROUPS.filter(g => g.length === 4).length, 2);
  for (const seat of [1, 2, 3, 4]) assert.equal(o.GROUPS.filter(g => g.includes(seat)).length, 8);
  const orders = o.ordersFor([1, 2, 3, 4]);
  assert.equal(new Set(orders.map(String)).size, 8);
  for (const place of [0, 1, 2, 3]) assert.deepEqual(orders.map(x => x[place]).sort().join(''), '11223344');
});

test('one million spins: seats equal, every slice lands equally often, house keeps about 6%', async () => {
  const N = 1_000_000, back = [0, 0, 0, 0];
  const groups = Array(12).fill(0), patterns = Array(16).fill(0);
  await Promise.all([0, 1, 2, 3].map(async i => {
    const [r] = await once(new Worker(join(import.meta.dirname, 'spins.ts'), { workerData: { from: i * N / 4, to: (i + 1) * N / 4 } }), 'message');
    r.back.forEach((b: number, s: number) => { back[s] += b; });
    r.groups.forEach((n: number, k: number) => { groups[k] += n; });
    r.patterns.forEach((n: number, k: number) => { patterns[k] += n; });
  }));
  const seats = back.map(b => b / N / 10);
  console.log('  returned per seat', seats, '| slice counts:', Math.min(...patterns), 'to', Math.max(...patterns));
  for (const s of seats) assert.ok(Math.abs(s - o.returned()) < 0.012, String(s));
  for (const n of groups) assert.ok(Math.abs(n / N * 12 - 1) < 0.02);
  for (const n of patterns) assert.ok(Math.abs(n / N * 16 - 1) < 0.02);
});

test('the browser checker gets the same result as the server', async () => {
  const odds = { groups: o.GROUPS, pairs: o.PAIRS, triples: o.TRIPLES, quads: o.QUADS };
  for (let i = 0; i < 300; i++) {
    const seed = newSeed(), a = spinResult(seed, 'c' + i), b = await recompute(seed, 'c' + i, odds);
    assert.deepEqual([b.hash, b.seats, b.mults], [sha256(seed), a.seats, a.mults]);
  }
});
