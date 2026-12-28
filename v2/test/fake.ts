import type { Beacon } from '../src/beacon.ts';
import { sha256 } from '../src/fair.ts';
export const fakeBeacon = (): Beacon => { let n = 1; return { next: () => n++, time: () => 0, patience: 50, get: async d => sha256('test' + d) }; };
