import { randomInt, randomUUID } from 'node:crypto';
import { newSeed } from './fair.ts';
import type { Games } from './games.ts';
import { STAKES } from './odds.ts';
import { type Bet, GameError, HOUSE, MINT, type Store, type Table } from './store.ts';

/** The control desk: a worker chooses which of the four players play, takes the bets, prints receipts and spins.
 * It uses the same bets, ledger and random results as every other table, so nobody at the desk can choose a result. */
export class Desk {
  private store: Store;
  private games: Games;
  readonly code: string;
  private accounts: number[];
  constructor(store: Store, games: Games) {
    this.store = store;
    this.games = games;
    this.code = store.tx(() => {
      let code = store.get<{ v: string }>("SELECT v FROM meta WHERE k = 'desk'")?.v;
      if (!code) {
        do code = 'D' + randomInt(1000, 10_000); while (store.get('SELECT 1 FROM tables WHERE code = ?', code));
        store.run("INSERT INTO meta VALUES('desk', ?)", code);
        store.run('INSERT INTO tables(code,stake,server_seed,active) VALUES(?,?,?,?)', code, STAKES[0], newSeed(), Date.now());
        for (const n of [1, 2, 3, 4]) store.run("INSERT INTO accounts(kind,name,created) VALUES('desk',?,?)", `Player ${n}`, Date.now());
      }
      return code;
    });
    this.accounts = store.all<{ id: number }>("SELECT id FROM accounts WHERE kind = 'desk' ORDER BY id").map(a => a.id);
    games.desk = this.code;
  }
  private table() { return this.store.get<Table>('SELECT * FROM tables WHERE code = ?', this.code)!; }
  private open() { return this.store.all<Bet>("SELECT * FROM bets WHERE code = ? AND status = 'open' ORDER BY seat", this.code); }

  view() {
    const t = this.table(), open = this.open();
    const last = t.last_round ? this.store.get<{ id: number; result: string; created: number }>('SELECT id, result, created FROM rounds WHERE id = ?', t.last_round)! : null;
    const slip = (b: Bet) => ({ seat: b.seat, stake: b.stake, mult: b.mult, payout: b.payout, done: b.status === 'done', created: b.created, receipt: this.store.receipt(b.id), round: b.round });
    const { seats, mults } = last ? JSON.parse(last.result) as { seats: number[]; mults: number[] } : { seats: [], mults: [] };
    return {
      code: this.code, stakes: STAKES, stake: t.stake, paused: this.store.paused(),
      step: t.draw ? 'spinning' : open.length ? 'ready' : 'choose', bets: open.map(slip),
      last: last && { id: last.id, created: last.created, seats, mults, bets: this.store.all<Bet>('SELECT * FROM bets WHERE round = ? ORDER BY seat', last.id).map(slip) },
    };
  }
  takeBets(players: number[], stake: number) {
    this.store.tx(() => {
      if (!players.length) throw new GameError('Choose at least one player');
      if (!STAKES.includes(stake)) throw new GameError('Choose one of the listed bets');
      if (this.open().length) throw new GameError('Finish this spin first', 409);
      this.store.run('DELETE FROM seats WHERE code = ?', this.code);
      this.store.run('UPDATE tables SET stake = ? WHERE code = ?', stake, this.code);
      for (const n of players) this.store.run('INSERT INTO seats(code,seat,account) VALUES(?,?,?)', this.code, n, this.accounts[n - 1]);
      for (const n of players) {
        const id = this.accounts[n - 1];
        // Desk players always start a bet with exactly the coins for it. Everything is in the ledger.
        const has = this.store.account(id).balance, request = randomUUID();
        if (has > stake) this.store.move(id, MINT, has - stake, 'desk-out', request);
        if (has < stake) this.store.move(MINT, id, stake - has, 'desk-in', request);
        this.games.place(id, stake, request);
      }
    });
  }
  spin() { this.store.tx(() => { if (this.table().draw || !this.open().length) throw new GameError('There are no bets to spin', 409); this.games.close(this.table()); }); }
  cancel() {
    this.store.tx(() => {
      if (this.table().draw) throw new GameError('It is already spinning', 409);
      const open = this.open();
      if (!open.length) throw new GameError('There are no bets to cancel', 409);
      for (const b of open) {
        this.store.run("UPDATE bets SET status = 'refunded' WHERE id = ?", b.id);
        this.store.move(HOUSE, b.account, b.stake, 'refund', String(b.id));
      }
    });
  }
}
