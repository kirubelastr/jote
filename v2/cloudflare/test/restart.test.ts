import test from 'node:test';
import assert from 'node:assert/strict';
import { admin, bet, call, guest, killAndRestart, result, signIn } from './run.ts';

test('killed with a bet waiting: nothing is lost, and it goes on after the restart', async () => {
  assert.equal((await signIn()).status, 200);
  const a = await guest(), b = await guest();
  const { code } = (await call('sit', {}, a)).body.table;
  await call('sit', { code }, b); await bet(a); await bet(b);
  await killAndRestart();
  assert.equal((await admin('me')).body.name, 'boss', 'still signed in');
  assert.equal((await result(a)).table.last.bets.length, 2);
  assert.equal((await admin('check', {})).body.problems, 0);
  const m = (await admin('money')).body;
  assert.deepEqual([m.total.bets, m.total.staked, m.correct], [2, 20, true]);
});
