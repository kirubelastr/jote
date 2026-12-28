import { randomInt } from 'node:crypto';
import type { Beacon } from './beacon.ts';
import type { Log } from './log.ts';
import { type Result, newSeed, sha256, spinResult } from './fair.ts';
import { MAX_MULT, STAKES, VERSION, payout } from './odds.ts';
import { type Account, type Bet, GameError, HOUSE, MINT, type Round, Store, type Table } from './store.ts';

const REFILL_WAIT = 10 * 60_000;
const WAIT_FOR_OTHERS = 75_000; // longer than one whole spin on screen, so nobody misses a bet while watching
const IDLE_TABLE = 3600_000;
const STAY_LOCAL = 60_000; // after a failed public draw, spin without one for this long
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
type Seat = { code: string; seat: number; account: number; skips: number; name: string; look: string };

/** One table has four seats. Empty seats belong to the house. Betting closes when everyone seated has bet;
 * the result mixes the table's secret, the players' random ids and, when it can be reached, a public draw. */
export class Games {
  store: Store;
  desk = ''; // table run by the control desk: nobody can join it, and only the desk starts its spins
  private beacon: Beacon;
  private log?: Log;
  private localUntil = 0;
  private jobs = new Map<number, Promise<void>>();
  constructor(store: Store, beacon: Beacon, log?: Log) { this.store = store; this.beacon = beacon; this.log = log; }

  private table(code: string) { return this.store.get<Table>('SELECT * FROM tables WHERE code = ?', code); }
  private seats(code: string) {
    return this.store.all<Seat>('SELECT s.*, a.name, a.look FROM seats s JOIN accounts a ON a.id = s.account WHERE code = ? ORDER BY seat', code);
  }
  private seatOf(id: number) { return this.store.get<Seat>('SELECT * FROM seats WHERE account = ?', id); }
  private openBets(code: string) { return this.store.all<Bet>("SELECT * FROM bets WHERE code = ? AND status = 'open' ORDER BY seat", code); }
  private mustBeFree(id: number) {
    if (this.store.get("SELECT 1 FROM bets WHERE account = ? AND status = 'open'", id)) throw new GameError('Wait for this spin to finish', 409);
  }

  view(id: number) {
    const a = this.store.account(id), at = this.seatOf(id);
    return { name: a.name, look: a.look, balance: a.balance, refillAt: a.balance < STAKES[0] ? a.last_refill + REFILL_WAIT : null, now: Date.now(), table: at ? this.tableView(at.code, id, at.seat) : null };
  }
  /** The big screen: only the desk's table can be watched. */
  watch(code: string) {
    if (!this.desk || code !== this.desk) throw new GameError('Not found', 404);
    return { name: '', balance: 0, refillAt: null, now: Date.now(), table: this.tableView(code, 0, 0) };
  }
  private tableView(code: string, id: number, seat: number) {
    const t = this.table(code);
    if (!t) return null;
      const ready = new Set(this.openBets(t.code).map(b => b.account));
      const taken = new Map(this.seats(t.code).map(s => [s.seat, s]));
      const round = t.last_round ? this.store.get<Round>('SELECT * FROM rounds WHERE id = ?', t.last_round)! : null;
      return {
        code: t.code, stake: t.stake, seat, nextHash: sha256(t.server_seed),
        spinsIn: t.deadline ? Math.max(0, t.deadline - Date.now()) : null,
        draw: t.draw || null,
        seats: [1, 2, 3, 4].map(n => {
          const s = taken.get(n);
          return s ? { name: s.name, look: s.look, me: s.account === id, ready: ready.has(s.account) } : null;
        }),
        last: round && this.roundView(round, id),
        history: this.store.all<Round>('SELECT id, result FROM rounds WHERE code = ? ORDER BY id DESC LIMIT 12', t.code)
          .map(r => { const { seats, mults } = JSON.parse(r.result) as Result; return { id: r.id, seats, mults }; }),
      };
  }

  private roundView(r: Round, id: number) {
    const bets = this.store.all<Bet & { name: string }>('SELECT b.*, a.name FROM bets b JOIN accounts a ON a.id = b.account WHERE round = ? ORDER BY seat', r.id);
    return {
      id: r.id, draw: r.draw || null, serverSeed: r.server_seed, clientSeed: r.client_seed, hash: sha256(r.server_seed), ...(JSON.parse(r.result) as Result & { version?: number }),
      bets: bets.map(b => ({ seat: b.seat, name: b.name, me: b.account === id, stake: b.stake, mult: b.mult, payout: b.payout })),
    };
  }

  /** No code: open a new table. With a code: join it, or change seat if already there. */
  sit(id: number, code: string | null, seat: number | null) {
    return this.store.tx(() => {
      this.mustBeFree(id);
      const s = this.store;
      if (code && (code === this.desk || !this.table(code))) throw new GameError('No table has that code', 404);
      if (!code) {
        do code = Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join(''); while (this.table(code));
        s.run('INSERT INTO tables(code,stake,server_seed,active) VALUES(?,?,?,?)', code, STAKES[0], newSeed(), Date.now());
      }
      const taken = this.seats(code).filter(x => x.account !== id).map(x => x.seat);
      const mine = this.seatOf(id);
      const free = [1, 2, 3, 4].filter(n => !taken.includes(n));
      if (!free.length) throw new GameError('This table is full', 409);
      if (seat && !free.includes(seat)) throw new GameError('That seat is taken', 409);
      const next = seat ?? (mine?.code === code ? mine.seat : free[0]);
      s.run('DELETE FROM seats WHERE account = ?', id);
      s.run('INSERT INTO seats(code,seat,account) VALUES(?,?,?)', code, next, id);
      s.run('UPDATE tables SET active = ? WHERE code = ?', Date.now(), code);
      return this.view(id);
    });
  }

  setStake(id: number, stake: number) {
    return this.store.tx(() => {
      if (!STAKES.includes(stake)) throw new GameError('Choose one of the listed bets');
      const at = this.seatOf(id);
      if (!at) throw new GameError('Join a table first', 409);
      if (this.openBets(at.code).length) throw new GameError('Someone has already bet', 409);
      this.store.run('UPDATE tables SET stake = ? WHERE code = ?', stake, at.code);
      return this.view(id);
    });
  }

  bet(id: number, stake: number, request: string) { return this.store.tx(() => this.place(id, stake, request)); }
  /** Call inside tx(). `stake` is what the player saw on screen, so a friend changing the bet can never surprise them. */
  place(id: number, stake: number, request: string) {
      const s = this.store;
      // Same request id (double tap, lost connection): never charged twice.
      if (s.get('SELECT 1 FROM bets WHERE account = ? AND request = ?', id, request)) return this.view(id);
      if (s.paused()) throw new GameError('Betting is paused for now. Your coins are safe', 503);
      this.mustBeFree(id);
      const at = this.seatOf(id);
      if (!at) throw new GameError('Join a table first', 409);
      const t = this.table(at.code)!;
      if (t.draw) throw new GameError('Wait for this spin to finish', 409);
      if (t.stake !== stake) throw new GameError(`The bet is now ${t.stake} coins. Check and bet again`, 409);
      // The house must always be able to pay every open bet's top prize.
      const open = s.get<{ n: number }>("SELECT coalesce(sum(stake),0) n FROM bets WHERE status = 'open'")!.n;
      if (s.account(HOUSE).balance < payout(open + stake, MAX_MULT)) throw new GameError('Bets are paused. Please try later', 503);
      const bet = Number(s.run("INSERT INTO bets(account,request,code,seat,stake,status,created) VALUES(?,?,?,?,?,'open',?)",
        id, request, t.code, at.seat, stake, Date.now()).lastInsertRowid);
      s.move(id, HOUSE, stake, 'stake', String(bet));
      s.run('UPDATE seats SET skips = 0 WHERE account = ?', id);
      if (t.code === this.desk) return this.view(id);
      if (this.openBets(t.code).length === this.seats(t.code).length) this.close(t);
      else s.run('UPDATE tables SET active = ?, deadline = CASE deadline WHEN 0 THEN ? ELSE deadline END WHERE code = ?',
        Date.now(), Date.now() + WAIT_FOR_OTHERS, t.code);
      return this.view(id);
  }

  /** No more bets. Picks a public draw that is still in the future, or spins at once if that network is down. */
  close(t: Table) {
    const played = new Set(this.openBets(t.code).map(b => b.account));
    for (const x of this.seats(t.code)) if (!played.has(x.account)) {
      if (x.skips >= 2) this.store.run('DELETE FROM seats WHERE account = ?', x.account);
      else this.store.run('UPDATE seats SET skips = skips + 1 WHERE account = ?', x.account);
    }
    const local = Date.now() < this.localUntil;
    this.store.run('UPDATE tables SET deadline = 0, draw = ?, active = ? WHERE code = ?', local ? 0 : this.beacon.next(Date.now()), Date.now(), t.code);
    if (local) this.spin(t, 0, '');
  }

  /** Runs often: reads each public draw once and finishes every table waiting for it. */
  async draws(now = Date.now()) {
    const due = this.store.all<{ draw: number }>('SELECT DISTINCT draw FROM tables WHERE draw > 0').filter(t => this.beacon.time(t.draw) <= now);
    await Promise.all(due.map(({ draw }) => {
      if (!this.jobs.has(draw)) this.jobs.set(draw, this.finish(draw).finally(() => this.jobs.delete(draw)));
      return this.jobs.get(draw);
    }));
  }
  private async finish(draw: number) {
    let value = '';
    const patience = new AbortController(), late = setTimeout(() => patience.abort(), this.beacon.patience);
    const over = new Promise<string>(r => patience.signal.addEventListener('abort', () => r('')));
    while (!value && !patience.signal.aborted) {
      value = await Promise.race([this.beacon.get(draw).catch(() => ''), over]);
      if (!value) await Promise.race([new Promise(r => setTimeout(r, 300)), over]);
    }
    clearTimeout(late);
    if (!value) { this.localUntil = Date.now() + STAY_LOCAL; this.log?.warn('public draw did not answer, using the built-in randomizer', { draw }); }
    for (const { code } of this.store.all<Table>('SELECT code FROM tables WHERE draw = ?', draw)) {
      try { this.store.tx(() => { const t = this.table(code); if (t?.draw === draw) this.spin(t, value ? draw : 0, value); }); }
      catch (e) { this.log?.error('spin failed', e, { table: code }); }
    }
  }
  private spin(t: Table, draw: number, publicDraw: string) {
    const s = this.store, bets = this.openBets(t.code), now = Date.now();
    // The secret was promised (as a hash) before anyone bet. Mixed in: the players' random ids and the public draw, if any.
    const clientSeed = [...bets.map(b => b.request), ...(draw ? [publicDraw] : [])].join('+');
    const result = spinResult(t.server_seed, clientSeed);
    const round = Number(s.run('INSERT INTO rounds(code,server_seed,client_seed,result,created,draw) VALUES(?,?,?,?,?,?)',
      t.code, t.server_seed, clientSeed, JSON.stringify({ ...result, version: VERSION }), now, draw).lastInsertRowid);
    for (const b of bets) {
      const at = result.seats.indexOf(b.seat), mult = at < 0 ? 0 : result.mults[at], won = payout(b.stake, mult);
      s.run("UPDATE bets SET round=?, mult=?, payout=?, status='done' WHERE id=?", round, mult, won, b.id);
      if (won) s.move(HOUSE, b.account, won, 'payout', String(b.id));
    }
    s.run('UPDATE tables SET server_seed=?, draw=0, last_round=?, active=? WHERE code=?', newSeed(), round, now, t.code);
    this.log?.info('spin', { round, table: t.code, bets: bets.length, staked: bets.reduce((n, b) => n + b.stake, 0), publicDraw: draw > 0 });
  }

  /** Runs every second: closes betting on tables that waited long enough. Also picks up bets left open by a crash. */
  tick(now = Date.now()) {
    for (const { code } of this.store.all<Table>('SELECT code FROM tables WHERE deadline > 0 AND deadline <= ?', now))
      this.store.tx(() => { const t = this.table(code); if (t?.deadline) this.close(t); });
  }
  closeIdle(now = Date.now()) {
    this.store.tx(() => {
      for (const { code } of this.store.all<Table>('SELECT code FROM tables WHERE deadline = 0 AND draw = 0 AND active < ? AND code <> ? LIMIT 500', now - IDLE_TABLE, this.desk)) {
        this.store.run('DELETE FROM seats WHERE code = ?', code);
        this.store.run('DELETE FROM tables WHERE code = ?', code);
      }
      this.store.run('DELETE FROM sessions WHERE expires < ?', now);
    });
  }

  refill(id: number) {
    return this.store.tx(() => {
      const a: Account = this.store.account(id), now = Date.now();
      this.mustBeFree(id);
      if (a.balance >= STAKES[0]) throw new GameError('You still have coins to play', 409);
      if (now < a.last_refill + REFILL_WAIT) throw new GameError('Free coins are not ready yet', 429);
      this.store.run('UPDATE accounts SET last_refill = ? WHERE id = ?', now, id);
      this.store.move(MINT, id, 500, 'refill', `${id}:${now}`);
      return this.view(id);
    });
  }

  profile(id: number, name: string, look: string) {
    this.store.run('UPDATE accounts SET name = ?, look = ? WHERE id = ?', name, look, id);
    return this.view(id);
  }

  receipts(id: number) {
    return this.store.all<Bet>("SELECT * FROM bets WHERE account = ? AND status = 'done' ORDER BY id DESC LIMIT 30", id)
      .map(b => ({ ...this.receiptView(b), receipt: this.store.receipt(b.id) }));
  }
  private receiptView(b: Bet) { return { seat: b.seat, stake: b.stake, mult: b.mult, payout: b.payout, round: b.round, table: b.code, created: b.created }; }
  checkReceipt(code: string) {
    const id = Number(code.split('-')[0]);
    const b = this.store.get<Bet>("SELECT * FROM bets WHERE id = ? AND status = 'done'", id);
    return b && this.store.receipt(id) === code ? { valid: true, ...this.receiptView(b) } : { valid: false };
  }
}
