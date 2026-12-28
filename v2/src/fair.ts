import { createHash, createHmac, randomBytes } from 'node:crypto';
import { GROUPS, patternsFor, permutations } from './odds.ts';

export const newSeed = () => randomBytes(32).toString('hex');
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** Unbiased numbers from HMAC-SHA256(serverSeed, clientSeed:counter). public/verify.js repeats this in the browser. */
function stream(serverSeed: string, clientSeed: string) {
  let counter = 0;
  return (max: number): number => {
    const limit = 2 ** 48 - (2 ** 48 % max);
    for (;;) {
      const n = createHmac('sha256', serverSeed).update(`${clientSeed}:${counter++}`).digest().readUIntBE(0, 6);
      if (n < limit) return n % max;
    }
  };
}

export function spinResult(serverSeed: string, clientSeed: string) {
  const next = stream(serverSeed, clientSeed);
  const group = next(GROUPS.length);
  const orders = permutations(GROUPS[group]);
  const order = next(orders.length);
  const patterns = patternsFor(orders[order].length);
  const pattern = next(patterns.length);
  return { group, order, pattern, seats: orders[order], mults: patterns[pattern] };
}
export type Result = ReturnType<typeof spinResult>;
