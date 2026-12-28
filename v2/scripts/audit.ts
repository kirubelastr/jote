import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { openStore } from '../src/node-db.ts';
import { HOUSE } from '../src/store.ts';

const path = process.argv[2] ?? join(process.env.DATA_DIR || join(import.meta.dirname, '..', 'data'), 'game.db');
if (!existsSync(path)) { console.error('No database at', path); process.exit(1); }
const store = openStore(path);
const problems = store.audit();
const t = store.get<{ n: number; s: number; p: number }>("SELECT count(*) n, coalesce(sum(stake),0) s, coalesce(sum(payout),0) p FROM bets WHERE status = 'done'")!;
console.log(problems.length ? problems : 'Ledger OK: every coin accounted for');
console.log(`Bets ${t.n} | staked ${t.s} | paid ${t.p} | house kept ${t.s ? (100 * (1 - t.p / t.s)).toFixed(2) : 0}% | house balance ${store.account(HOUSE).balance}`);
process.exitCode = problems.length ? 1 : 0;
