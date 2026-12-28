import { parentPort, workerData } from 'node:worker_threads';
import { spinResult } from '../src/fair.ts';
const back = [0, 0, 0, 0];
const groups = Array(10).fill(0), patterns = Array(16).fill(0);
for (let n = workerData.from; n < workerData.to; n++) {
  const r = spinResult('server', 'client' + n);
  r.seats.forEach((s, i) => { back[s - 1] += r.mults[i]; });
  groups[r.group]++; patterns[r.pattern]++;
}
parentPort!.postMessage({ back, groups, patterns });
