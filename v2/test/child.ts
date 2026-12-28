import { createServer } from '../src/server.ts';
import { fakeBeacon } from './fake.ts';
createServer({ dataDir: process.env.DATA_DIR!, trustProxy: false, rateLimits: false, beacon: fakeBeacon() }).server.listen(Number(process.env.PORT), '127.0.0.1');
