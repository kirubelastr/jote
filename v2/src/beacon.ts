import { sha256 } from './fair.ts';

/** A public source of random numbers that nobody, including the house, can predict or change. */
export type Beacon = {
  /** The first draw number that has not been published yet. */
  next(now: number): number;
  /** When that draw can be read, in milliseconds. */
  time(draw: number): number;
  get(draw: number): Promise<string>;
  /** How long to wait for a draw, in milliseconds, before the game finishes the spin by itself. */
  patience: number;
};

// drand "quicknet": one draw every 3 seconds, signed jointly by many independent organisations.
// The house commits to its secret and to a future draw number, so it cannot steer the result.
// Players' browsers read the same draw from the network themselves (public/verify.js).
export const CHAIN = '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971';
const GENESIS = 1_692_803_367_000, PERIOD = 3000;
const RELAYS = ['https://api.drand.sh', 'https://drand.cloudflare.com'];

export function checkDraw(draw: number, d: { round?: unknown; randomness?: unknown; signature?: unknown }): string {
  if (d.round !== draw || typeof d.randomness !== 'string' || typeof d.signature !== 'string' || !/^[0-9a-f]{96}$/.test(d.signature)
    || sha256(Buffer.from(d.signature, 'hex')) !== d.randomness) throw new Error(`bad answer for draw ${draw}`);
  return d.randomness;
}

export const drand: Beacon = {
  patience: 4000,
  next: now => Math.floor((now + 1000 - GENESIS) / PERIOD) + 2,
  time: draw => GENESIS + (draw - 1) * PERIOD + 300,
  // Two separate companies serve the same draws. The first good answer wins.
  get: draw => Promise.any(RELAYS.map(async url => {
    const r = await fetch(`${url}/${CHAIN}/public/${draw}`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(`${url} answered ${r.status}`);
    return checkDraw(draw, await r.json() as object);
  })),
};
