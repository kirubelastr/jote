import { join } from 'node:path';
import { createServer } from '../src/server.ts';

const env = process.env, port = Number(env.PORT || 8080), host = env.HOST || '127.0.0.1';
const { server, admin, log } = createServer({
  dataDir: env.DATA_DIR || join(import.meta.dirname, '..', 'data'),
  trustProxy: env.TRUST_PROXY === '1', rateLimits: true,
});
server.on('error', e => { log.error('game could not start', e); log.flushNow(); process.exit(1); });
// The admin page is only for this computer. If its port is taken, the game still runs.
const adminPort = Number(env.ADMIN_PORT || 8081);
admin.on('error', e => log.error(`admin page could not start on port ${adminPort}`, e));
process.on('uncaughtException', e => { log.error('crash', e); log.flushNow(); process.exit(1); });
server.listen(port, host, () => {
  console.log(`Jote is ready: http://localhost:${port}/`);
  admin.listen(adminPort, '127.0.0.1', () => console.log(`Admin page:    http://localhost:${adminPort}/`));
});
const stop = () => { server.close(() => process.exit(0)); server.closeIdleConnections(); setTimeout(() => process.exit(0), 5000).unref(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('message', m => { if (m === 'stop') stop(); });
