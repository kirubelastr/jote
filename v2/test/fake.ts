import type { Beacon } from '../src/beacon.ts';
import { sha256 } from '../src/fair.ts';
/** Instant draws, so tests need no internet. */
export const fakeBeacon = (): Beacon => { let n = 1; return { next: () => n++, time: () => 0, patience: 50, get: async d => sha256('test' + d) }; };
