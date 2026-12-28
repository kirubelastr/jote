import { createHmac, randomBytes } from 'node:crypto';
import { sha256 } from './fair.ts';

export const MINT = 1;
export const HOUSE = 2;
export const HOUSE_START = 10_000_000;

export type Account = { id: number; kind: string; name: string; look: string; balance: number; last_refill: number; created: number; seen: number; blocked: number };
export type Bet = {
  id: number; account: number; request: string; code: string; round: number | null; seat: number;
  stake: number; mult: number; payout: number; status: 'open' | 'done' | 'refunded'; created: number;
};
export type Round = { id: number; code: string; server_seed: string; client_seed: string; result: string; created: number; draw: number };
export type Table = { code: string; stake: number; server_seed: string; deadline: number; last_round: number | null; active: number; open: number; draw: number };

export class GameError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export type Arg = string | number;
/** What the game needs from SQLite. Everything happens at once, without waiting, so nothing can slip in between. */
export interface Db {
  all(sql: string, args: Arg[]): unknown[];
  run(sql: string, args: Arg[]): { readonly changes: number | bigint; readonly lastInsertRowid: number | bigint };
  exec(sql: string): void;
  /** All or nothing. */
  tx<T>(fn: () => T): T;
  close(): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS accounts(
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, look TEXT NOT NULL DEFAULT '00',
  balance INTEGER NOT NULL DEFAULT 0 CHECK(kind = 'mint' OR balance >= 0),
  last_refill INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE IF NOT EXISTS sessions(
  hash TEXT PRIMARY KEY, account INTEGER NOT NULL REFERENCES accounts(id), expires INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS ledger(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL,
  src INTEGER NOT NULL REFERENCES accounts(id), dst INTEGER NOT NULL REFERENCES accounts(id),
  amount INTEGER NOT NULL CHECK(amount > 0), reason TEXT NOT NULL, ref TEXT NOT NULL,
  hash TEXT NOT NULL, UNIQUE(reason, ref)) STRICT;
CREATE TABLE IF NOT EXISTS tables(
  code TEXT PRIMARY KEY, stake INTEGER NOT NULL, server_seed TEXT NOT NULL, deadline INTEGER NOT NULL DEFAULT 0,
  last_round INTEGER, active INTEGER NOT NULL, draw INTEGER NOT NULL DEFAULT 0,
  open INTEGER NOT NULL DEFAULT 1) STRICT;
CREATE TABLE IF NOT EXISTS seats(
  code TEXT NOT NULL REFERENCES tables(code), seat INTEGER NOT NULL CHECK(seat BETWEEN 1 AND 4),
  account INTEGER NOT NULL UNIQUE REFERENCES accounts(id), skips INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(code, seat)) STRICT;
CREATE TABLE IF NOT EXISTS rounds(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL, server_seed TEXT NOT NULL, client_seed TEXT NOT NULL,
  result TEXT NOT NULL, created INTEGER NOT NULL, draw INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE IF NOT EXISTS bets(
  id INTEGER PRIMARY KEY, account INTEGER NOT NULL REFERENCES accounts(id), request TEXT NOT NULL,
  code TEXT NOT NULL, round INTEGER REFERENCES rounds(id), seat INTEGER NOT NULL,
  stake INTEGER NOT NULL CHECK(stake > 0), mult INTEGER NOT NULL DEFAULT 0, payout INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(account, request)) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_open_bet ON bets(account) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS open_bets ON bets(code) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS table_rounds ON rounds(code, id);
CREATE INDEX IF NOT EXISTS round_bets ON bets(round);
CREATE INDEX IF NOT EXISTS my_bets ON bets(account, id);
CREATE INDEX IF NOT EXISTS due_tables ON tables(deadline) WHERE deadline > 0;
CREATE INDEX IF NOT EXISTS bets_by_time ON bets(created);
CREATE INDEX IF NOT EXISTS rounds_by_time ON rounds(created);
CREATE TABLE IF NOT EXISTS admins(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, role TEXT NOT NULL CHECK(role IN ('owner','cashier','viewer')), password TEXT NOT NULL,
  fresh INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE IF NOT EXISTS approvals(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, asked_by TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('save','remove')),
  name TEXT NOT NULL, role TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open') STRICT;
CREATE TABLE IF NOT EXISTS ticket_payouts(
  bet INTEGER PRIMARY KEY REFERENCES bets(id), ts INTEGER NOT NULL, admin TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0)) STRICT;
CREATE INDEX IF NOT EXISTS ticket_payouts_by_time ON ticket_payouts(ts);
CREATE TABLE IF NOT EXISTS admin_sessions(
  hash TEXT PRIMARY KEY, admin INTEGER NOT NULL REFERENCES admins(id), expires INTEGER NOT NULL, seen INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS admin_log(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, admin TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS admin_log_by_time ON admin_log(ts);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, level TEXT NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS events_by_time ON events(ts);
CREATE INDEX IF NOT EXISTS accounts_seen ON accounts(seen);
CREATE INDEX IF NOT EXISTS accounts_created ON accounts(created);
CREATE INDEX IF NOT EXISTS drawing_tables ON tables(draw) WHERE draw > 0;
CREATE TRIGGER IF NOT EXISTS ticket_payouts_no_update BEFORE UPDATE ON ticket_payouts BEGIN SELECT RAISE(ABORT, 'ticket payouts are append-only'); END;
CREATE TRIGGER IF NOT EXISTS ticket_payouts_no_delete BEFORE DELETE ON ticket_payouts BEGIN SELECT RAISE(ABORT, 'ticket payouts are append-only'); END;
CREATE TRIGGER IF NOT EXISTS admin_log_no_update BEFORE UPDATE ON admin_log BEGIN SELECT RAISE(ABORT, 'admin log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS admin_log_no_delete BEFORE DELETE ON admin_log BEGIN SELECT RAISE(ABORT, 'admin log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS bets_final BEFORE UPDATE ON bets WHEN OLD.status <> 'open' BEGIN SELECT RAISE(ABORT, 'bet is settled'); END;
`;

export class Store {
  readonly db: Db;
  private receiptKey: string;

  constructor(db: Db) {
    this.db = db;
    db.exec(SCHEMA);
    this.tx(() => {
      if (this.get('SELECT 1 FROM accounts WHERE id = ?', MINT)) return;
      this.run("INSERT INTO accounts(id,kind,name) VALUES(?,'mint','Mint')", MINT);
      this.run("INSERT INTO accounts(id,kind,name) VALUES(?,'house','House')", HOUSE);
      this.run("INSERT INTO meta VALUES('receipt_key', ?)", randomBytes(32).toString('hex'));
      this.move(MINT, HOUSE, HOUSE_START, 'bankroll', 'start');
    });
    this.receiptKey = this.get<{ v: string }>("SELECT v FROM meta WHERE k='receipt_key'")!.v;
  }

  get<T = Record<string, unknown>>(sql: string, ...args: Arg[]) { return this.db.all(sql, args)[0] as T | undefined; }
  all<T = Record<string, unknown>>(sql: string, ...args: Arg[]) { return this.db.all(sql, args) as T[]; }
  run(sql: string, ...args: Arg[]) { return this.db.run(sql, args); }
  tx<T>(fn: () => T): T { return this.db.tx(fn); }

  /** The only way coins move. Call inside tx(). UNIQUE(reason, ref) makes double payment impossible. */
  move(src: number, dst: number, amount: number, reason: string, ref: string) {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('bad amount');
    const taken = this.run(
      "UPDATE accounts SET balance = balance - ? WHERE id = ? AND (kind = 'mint' OR balance >= ?)", amount, src, amount);
    if (Number(taken.changes) !== 1) throw new GameError('Not enough coins', 409);
    this.run('UPDATE accounts SET balance = balance + ? WHERE id = ?', amount, dst);
    const prev = this.get<{ hash: string }>('SELECT hash FROM ledger ORDER BY id DESC LIMIT 1')?.hash ?? '';
    const ts = Date.now();
    this.run('INSERT INTO ledger(ts,src,dst,amount,reason,ref,hash) VALUES(?,?,?,?,?,?,?)',
      ts, src, dst, amount, reason, ref, sha256([prev, ts, src, dst, amount, reason, ref].join('|')));
  }

  account(id: number) { return this.get<Account>('SELECT * FROM accounts WHERE id = ?', id)!; }

  newGuest(name: string, look: string, kind: 'guest' | 'trial' = 'guest'): string {
    return this.tx(() => {
      const id = Number(this.run("INSERT INTO accounts(kind,name,look,created) VALUES(?,?,?,?)", kind, name, look, Date.now()).lastInsertRowid);
      this.move(MINT, id, 1000, 'welcome', String(id));
      const token = randomBytes(32).toString('base64url');
      this.run('INSERT INTO sessions VALUES(?,?,?)', sha256(token), id, Date.now() + 90 * 86_400_000);
      return token;
    });
  }
  session(token: string) {
    return this.get<{ account: number }>('SELECT account FROM sessions WHERE hash = ? AND expires > ?',
      sha256(token), Date.now())?.account;
  }

  paused() { return this.meta('paused') === '1'; }
  setPaused(on: boolean) { this.setMeta('paused', on ? '1' : '0'); }
  meta(k: string) { return this.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', k)?.v ?? ''; }
  setMeta(k: string, v: string) { this.run('INSERT INTO meta VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v); }
  setLedgerProblem(text: string) { this.setMeta('ledger_problem', text); }
  adminDid(admin: string, action: string, detail: string) {
    this.run('INSERT INTO admin_log(ts,admin,action,detail) VALUES(?,?,?,?)', Date.now(), admin, action, detail);
  }

  receipt(bet: number) {
    return `${bet}-${createHmac('sha256', this.receiptKey).update(String(bet)).digest('hex').slice(0, 16)}`;
  }

  /** Checks that the newest rows are in order and unchanged. Cheap enough for every start. */
  auditNewest(rows: number): string[] {
    const last = this.get<{ n: number | null }>('SELECT max(id) n FROM ledger')?.n ?? 0, from = Math.max(0, last - rows);
    return this.chain(from, from ? this.get<{ hash: string }>('SELECT hash FROM ledger WHERE id = ?', from)?.hash ?? '' : '', () => {});
  }
  private chain(id: number, prev: string, each: (r: any) => void) {
    const problems: string[] = [];
    for (;;) {
      const rows = this.all<any>('SELECT * FROM ledger WHERE id > ? ORDER BY id LIMIT 2000', id);
      if (!rows.length) return problems;
      for (const r of rows) {
        if (r.id !== ++id) { problems.push(`ledger row missing before ${r.id}`); id = r.id; }
        if (r.hash !== sha256([prev, r.ts, r.src, r.dst, r.amount, r.reason, r.ref].join('|'))) problems.push(`ledger row ${r.id} changed`);
        prev = r.hash;
        each(r);
      }
    }
  }
  /** Recomputes every balance from the first coin on. */
  audit(): string[] {
    const sums = new Map<number, number>();
    const problems = this.chain(0, '', r => {
      sums.set(r.src, (sums.get(r.src) ?? 0) - r.amount);
      sums.set(r.dst, (sums.get(r.dst) ?? 0) + r.amount);
    });
    for (const a of this.all<Account>('SELECT * FROM accounts'))
      if (a.balance !== (sums.get(a.id) ?? 0)) problems.push(`account ${a.id} balance does not match ledger`);
    const unpaid = this.get<{ n: number }>(`SELECT count(*) n FROM bets b WHERE status = 'done' AND payout > 0
      AND NOT EXISTS(SELECT 1 FROM ledger l WHERE l.reason='payout' AND l.ref=CAST(b.id AS TEXT) AND l.amount=b.payout AND l.dst=b.account)`)!.n;
    const lost = this.get<{ n: number }>(`SELECT count(*) n FROM bets b WHERE status = 'refunded'
      AND NOT EXISTS(SELECT 1 FROM ledger l WHERE l.reason='refund' AND l.ref=CAST(b.id AS TEXT) AND l.amount=b.stake AND l.dst=b.account)`)!.n;
    if (lost) problems.push(`${lost} cancelled bets not refunded`);
    if (unpaid) problems.push(`${unpaid} settled bets not paid`);
    return problems;
  }
}
