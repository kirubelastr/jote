// Repeats the server's calculation in the browser. Must match src/fair.ts and src/odds.ts.
const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export function permutations(a) {
  if (a.length < 2) return [a];
  const out = new Map();
  a.forEach((x, i) => { for (const r of permutations([...a.slice(0, i), ...a.slice(i + 1)])) out.set([x, ...r].join(), [x, ...r]); });
  return [...out.values()];
}
export const ordersFor = seats => seats.length < 4 ? permutations(seats) : [seats, [...seats].reverse()].flatMap(a => a.map((_, i) => [...a.slice(i), ...a.slice(0, i)]));
export const patternsFor = (odds, seats) => seats === 2 ? odds.pairs : seats === 3 ? odds.triples : odds.quads;
export async function recompute(serverSeed, clientSeed, odds) {
  const hash = hex(await crypto.subtle.digest('SHA-256', enc.encode(serverSeed)));
  const key = await crypto.subtle.importKey('raw', enc.encode(serverSeed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  let counter = 0;
  const next = async max => {
    const limit = 2 ** 48 - (2 ** 48 % max);
    for (;;) {
      const n = parseInt(hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${clientSeed}:${counter++}`))).slice(0, 12), 16);
      if (n < limit) return n % max;
    }
  };
  const orders = ordersFor(odds.groups[await next(odds.groups.length)]);
  const seats = orders[await next(orders.length)];
  const patterns = patternsFor(odds, seats.length);
  return { hash, seats, mults: patterns[await next(patterns.length)] };
}

export async function publicDraw(draw) {
  const urls = ['https://api.drand.sh', 'https://drand.cloudflare.com'];
  try {
    return await Promise.any(urls.map(async u => {
      const r = await fetch(`${u}/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971/public/${draw}`, { signal: AbortSignal.timeout(6000) });
      const d = await r.json();
      if (d.round !== draw || !/^[0-9a-f]{64}$/.test(d.randomness)) throw new Error('bad draw');
      return d.randomness;
    }));
  } catch { return null; }
}
