// Keeps the game running: restarts it after a crash or if it stops answering.
import { fork, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

let child: ChildProcess, stopping = false, delay = 500, misses = 0;
function start() {
  const born = Date.now();
  misses = 0;
  child = fork(join(import.meta.dirname, 'main.ts'));
  child.on('exit', code => {
    if (stopping) process.exit(0);
    delay = Date.now() - born > 60_000 ? 500 : Math.min(delay * 2, 30_000);
    console.error(`Game stopped (${code}). Restarting in ${delay} ms`);
    setTimeout(start, delay);
  });
}
start();
setInterval(async () => {
  try {
    await fetch(`http://${process.env.HOST || '127.0.0.1'}:${process.env.PORT || 8080}/healthz`, { signal: AbortSignal.timeout(5000) });
    misses = 0;
  } catch { if (++misses >= 3) { misses = 0; child.kill('SIGKILL'); } }
}, 10_000);
const stop = () => { stopping = true; if (child.connected) child.send('stop'); setTimeout(() => process.exit(0), 6000); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
