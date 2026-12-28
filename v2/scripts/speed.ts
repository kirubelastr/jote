// Measures bets and payouts over HTTP on this computer, saved to disk each time.
// Public draws are instant here; in real play each spin also waits 1 to 5 seconds for its draw.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer } from '../src/server.ts';
import { fakeBeacon } from '../test/fake.ts';

const dir = mkdtempSync(join(tmpdir(), 'jote-speed-'));
const { server, store, games } = createServer({ dataDir: dir, trustProxy: false, rateLimits: false, beacon: fakeBeacon() });
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const post = async (path: string, body: object, token = '') =>
  (await fetch(base + path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } })).json() as any;
for (const players of [1, 50]) {
  const times: number[] = [], start = performance.now();
  await Promise.all(Array.from({ length: players }, async () => {
    const { token } = await post('/api/guest', { name: 'Speed', look: '00' });
    await post('/api/sit', {}, token);
    for (let i = 0; i < 2000 / players; i++) {
      const t = performance.now();
      const r = await post('/api/bet', { stake: 10, request: randomUUID() }, token);
      if (r.error) break;
      await games.draws();
      times.push(performance.now() - t);
    }
  }));
  times.sort((a, b) => a - b);
  console.log(`${players} player(s): ${times.length} spins, ${(times.length / (performance.now() - start) * 1000).toFixed(0)}/s, typical ${times[times.length >> 1].toFixed(1)} ms, slowest 1% ${times[Math.floor(times.length * 0.99)].toFixed(1)} ms`);
}
console.log('Ledger problems:', store.audit().length);
server.closeAllConnections();
await new Promise(r => server.close(r));
rmSync(dir, { recursive: true, force: true });
