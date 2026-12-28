import type { Beacon } from '../src/beacon.ts';
import { sha256 } from '../src/fair.ts';
/** Draws are ready at once, unless a test holds them back. */
export const fakeBeacon = () => { let n = 1; const f: Beacon & { hold: boolean } = { hold: false, next: () => n++, time: () => f.hold ? Infinity : 0, patience: 50, get: async (d: number) => sha256('test' + d) }; return f; };
