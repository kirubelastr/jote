import { DatabaseSync } from 'node:sqlite';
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
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, role TEXT NOT NULL CHECK(role IN ('owner','cashier','viewer')), password TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS admin_sessions(
  hash TEXT PRIMARY KEY, admin INTEGER NOT NULL REFERENCES admins(id), expires INTEGER NOT NULL, seen INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS admin_log(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, admin TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, level TEXT NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS events_by_time ON events(ts);
CREATE TRIGGER IF NOT EXISTS admin_log_no_update BEFORE UPDATE ON admin_log BEGIN SELECT RAISE(ABORT, 'admin log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS admin_log_no_delete BEFORE DELETE ON admin_log BEGIN SELECT RAISE(ABORT, 'admin log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS bets_final BEFORE UPDATE ON bets WHEN OLD.status <> 'open' BEGIN SELECT RAISE(ABORT, 'bet is settled'); END;
`;

export class Store {
  db: DatabaseSync;
  private statements = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private receiptKey: string;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    // FULL: a confirmed bet survives a crash or power cut.
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(SCHEMA);
    for (const t of ['tables', 'rounds']) // databases made before public draws
      if (!this.get('SELECT 1 FROM pragma_table_info(?) WHERE name = ?', t, 'draw')) this.db.exec(`ALTER TABLE ${t} ADD COLUMN draw INTEGER NOT NULL DEFAULT 0`);
    if (!this.get("SELECT 1 FROM pragma_table_info('tables') WHERE name = 'open'")) this.db.exec('ALTER TABLE tables ADD COLUMN open INTEGER NOT NULL DEFAULT 1');
    if (!this.get("SELECT 1 FROM pragma_table_info('accounts') WHERE name = 'seen'")) // databases made before the admin page
      this.tx(() => {
        for (const c of ['created', 'seen', 'blocked']) this.db.exec(`ALTER TABLE accounts ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`);
        this.db.exec("UPDATE accounts SET created = coalesce((SELECT ts FROM ledger WHERE reason = 'welcome' AND ref = CAST(accounts.id AS TEXT)), 0)");
      });
    this.db.exec('CREATE INDEX IF NOT EXISTS accounts_seen ON accounts(seen); CREATE INDEX IF NOT EXISTS accounts_created ON accounts(created)');
    this.db.exec('CREATE INDEX IF NOT EXISTS drawing_tables ON tables(draw) WHERE draw > 0');
    this.tx(() => {
      if (this.get('SELECT 1 FROM accounts WHERE id = ?', MINT)) return;
      this.run("INSERT INTO accounts(id,kind,name) VALUES(?,'mint','Mint')", MINT);
      this.run("INSERT INTO accounts(id,kind,name) VALUES(?,'house','House')", HOUSE);
      this.run("INSERT INTO meta VALUES('receipt_key', ?)", randomBytes(32).toString('hex'));
      this.move(MINT, HOUSE, HOUSE_START, 'bankroll', 'start');
    });
    this.receiptKey = this.get<{ v: string }>("SELECT v FROM meta WHERE k='receipt_key'")!.v;
  }

  private prep(sql: string) {
    let s = this.statements.get(sql);
    if (!s) this.statements.set(sql, (s = this.db.prepare(sql)));
    return s;
  }
  get<T = Record<string, unknown>>(sql: string, ...args: (string | number)[]) {
    return this.prep(sql).get(...args) as T | undefined;
  }
  all<T = Record<string, unknown>>(sql: string, ...args: (string | number)[]) {
    return this.prep(sql).all(...args) as T[];
  }
  run(sql: string, ...args: (string | number)[]) { return this.prep(sql).run(...args); }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** The only way coins move. Call inside tx(). UNIQUE(reason, ref) makes double payment impossible. */
  move(src: number, dst: number, amount: number, reason: string, ref: string) {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('bad amount');
    const taken = this.run(
      "UPDATE accounts SET balance = balance - ? WHERE id = ? AND (kind = 'mint' OR balance >= ?)", amount, src, amount);
    if (taken.changes !== 1) throw new GameError('Not enough coins', 409);
    this.run('UPDATE accounts SET balance = balance + ? WHERE id = ?', amount, dst);
    const prev = this.get<{ hash: string }>('SELECT hash FROM ledger ORDER BY id DESC LIMIT 1')?.hash ?? '';
    const ts = Date.now();
    this.run('INSERT INTO ledger(ts,src,dst,amount,reason,ref,hash) VALUES(?,?,?,?,?,?,?)',
      ts, src, dst, amount, reason, ref, sha256([prev, ts, src, dst, amount, reason, ref].join('|')));
  }

  account(id: number) { return this.get<Account>('SELECT * FROM accounts WHERE id = ?', id)!; }

  newGuest(name: string, look: string): string {
    return this.tx(() => {
      const id = Number(this.run("INSERT INTO accounts(kind,name,look,created) VALUES('guest',?,?,?)", name, look, Date.now()).lastInsertRowid);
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

  paused() { return this.get<{ v: string }>("SELECT v FROM meta WHERE k = 'paused'")?.v === '1'; }
  setPaused(on: boolean) { this.run("INSERT INTO meta VALUES('paused', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", on ? '1' : '0'); }
  adminDid(admin: string, action: string, detail: string) {
    this.run('INSERT INTO admin_log(ts,admin,action,detail) VALUES(?,?,?,?)', Date.now(), admin, action, detail);
  }

  receipt(bet: number) {
    return `${bet}-${createHmac('sha256', this.receiptKey).update(String(bet)).digest('hex').slice(0, 16)}`;
  }

  audit(): string[] {
    const problems: string[] = [];
    const sums = new Map<number, number>();
    let prev = '', id = 0;
    const rows = this.db.prepare('SELECT * FROM ledger ORDER BY id').iterate() as Iterable<any>;
    for (const r of rows) {
      if (r.id !== ++id) { problems.push(`ledger row missing before ${r.id}`); id = r.id; }
      if (r.hash !== sha256([prev, r.ts, r.src, r.dst, r.amount, r.reason, r.ref].join('|'))) problems.push(`ledger row ${r.id} changed`);
      prev = r.hash;
      sums.set(r.src, (sums.get(r.src) ?? 0) - r.amount);
      sums.set(r.dst, (sums.get(r.dst) ?? 0) + r.amount);
    }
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
