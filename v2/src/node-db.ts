import { DatabaseSync } from 'node:sqlite';
import { type Arg, type Db, Store } from './store.ts';

/** SQLite in a file on this computer. */
export class NodeDb implements Db {
  readonly raw: DatabaseSync;
  private statements = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    // FULL: a confirmed bet survives a crash or power cut.
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.upgrade();
  }
  private prep(sql: string) {
    let s = this.statements.get(sql);
    if (!s) this.statements.set(sql, (s = this.raw.prepare(sql)));
    return s;
  }
  all(sql: string, args: Arg[]) { return this.prep(sql).all(...args); }
  run(sql: string, args: Arg[]) { return this.prep(sql).run(...args); }
  exec(sql: string) { this.raw.exec(sql); }
  tx<T>(fn: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      if (this.raw.isTransaction) this.raw.exec('ROLLBACK');
      throw e;
    }
  }
  close() { this.raw.close(); }

  private upgrade() {
    const has = (table: string, column: string) => this.all('SELECT 1 FROM pragma_table_info(?) WHERE name = ?', [table, column]).length > 0;
    if (has('admins', 'name') && !has('admins', 'fresh')) this.exec('ALTER TABLE admins ADD COLUMN fresh INTEGER NOT NULL DEFAULT 0');
    if (!has('tables', 'code')) return;
    for (const t of ['tables', 'rounds']) // databases made before public draws
      if (!has(t, 'draw')) this.exec(`ALTER TABLE ${t} ADD COLUMN draw INTEGER NOT NULL DEFAULT 0`);
    if (!has('tables', 'open')) this.exec('ALTER TABLE tables ADD COLUMN open INTEGER NOT NULL DEFAULT 1');
    if (!has('accounts', 'seen')) // databases made before the admin page
      this.tx(() => {
        for (const c of ['created', 'seen', 'blocked']) this.exec(`ALTER TABLE accounts ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`);
        this.exec("UPDATE accounts SET created = coalesce((SELECT ts FROM ledger WHERE reason = 'welcome' AND ref = CAST(accounts.id AS TEXT)), 0)");
      });
  }
}
export const openStore = (path: string) => new Store(new NodeDb(path));
