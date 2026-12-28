import { type Arg, type Bet, GameError, type Store } from './store.ts';

const WHY: Record<string, string> = {
  false: 'This ticket is not real', online: 'This is an online bet. Its coins were added automatically', open: 'This spin has not happened yet', lost: 'This ticket did not win', paid: 'This ticket was already paid',
};
const UNPAID = "a.kind = 'desk' AND p.bet IS NULL AND (b.status = 'refunded' OR b.status = 'done' AND b.payout > 0)";
const STATES: Record<string, string> = {
  open: "b.status = 'open'", won: "b.status = 'done' AND b.payout > 0", lost: "b.status = 'done' AND b.payout = 0", cancelled: "b.status = 'refunded'", unpaid: UNPAID, paid: 'p.bet IS NOT NULL',
};
const KINDS: Record<string, string> = { online: "a.kind = 'guest'", desk: "a.kind = 'desk'", demo: "a.kind IN ('demo', 'trial')" };
const LIST = `SELECT b.id, b.created, a.kind, a.name, b.account, b.code, b.seat, b.round, b.stake, b.mult, b.payout, b.status, l.id tx, p.ts paidAt, ${UNPAID} unpaid
  FROM bets b JOIN accounts a ON a.id = b.account LEFT JOIN ledger l ON l.reason = 'stake' AND l.ref = CAST(b.id AS TEXT) LEFT JOIN ticket_payouts p ON p.bet = b.id`;

/** Paper tickets from the control desk. The code holds a secret signature, so it cannot be made up, and each ticket is paid once. */
export class Tickets {
  private store: Store;
  constructor(store: Store) { this.store = store; }

  /** Bets of every kind. The whole ticket code is never in here: with it, someone could mark a ticket as paid without holding it. */
  list(o: { find: string; state: string; where: string; from: number; to: number; before: number }) {
    const where = ['b.id < ?', 'b.created >= ?', 'b.created < ?'], args: Arg[] = [o.before, o.from, o.to], { find } = o;
    if (o.state) { if (!Object.hasOwn(STATES, o.state)) throw new GameError('Invalid filter'); where.push(`(${STATES[o.state]})`); }
    if (o.where) { if (!Object.hasOwn(KINDS, o.where)) throw new GameError('Invalid filter'); where.push(KINDS[o.where]); }
    if (/^\d{1,15}$/.test(find)) {
      const n = Number(find), tx = Number(this.store.get<{ ref: string }>("SELECT ref FROM ledger WHERE id = ? AND reason IN ('stake', 'payout', 'refund')", n)?.ref ?? 0);
      where.push('(b.id IN (?, ?) OR b.round = ?)'); args.push(n, tx, n);
    } else if (find) { where.push('(b.code = ? OR instr(lower(a.name), lower(?)) > 0)'); args.push(find.toUpperCase(), find); }
    return this.store.all(`${LIST} WHERE ${where.join(' AND ')} ORDER BY b.id DESC LIMIT 50`, ...args);
  }
  detail(id: number) {
    const b = this.store.get(`${LIST} WHERE b.id = ?`, id);
    if (!b) throw new GameError('No such ticket', 404);
    return {
      ...b, paid: this.store.get('SELECT ts, admin, amount FROM ticket_payouts WHERE bet = ?', id) ?? null,
      moves: this.store.all("SELECT id, ts, reason, amount FROM ledger WHERE reason IN ('stake', 'payout', 'refund') AND ref = ? ORDER BY id", String(id)),
    };
  }

  look(code: string) {
    const id = Number(code.split('-')[0]);
    if (this.store.receipt(id) !== code) return { state: 'false' as const };
    const b = this.store.get<Bet & { kind: string }>('SELECT b.*, a.kind FROM bets b JOIN accounts a ON a.id = b.account WHERE b.id = ?', id);
    if (!b) return { state: 'false' as const };
    const paid = this.store.get<{ ts: number; admin: string; amount: number }>('SELECT * FROM ticket_payouts WHERE bet = ?', id);
    const state = b.kind !== 'desk' ? 'online' : paid ? 'paid' : b.status === 'open' ? 'open' : b.status === 'refunded' ? 'refund' : b.payout ? 'won' : 'lost';
    return { state, code, number: id, seat: b.seat, stake: b.stake, mult: b.mult, round: b.round, created: b.created, amount: paid?.amount ?? (b.status === 'refunded' ? b.stake : b.payout), paidAt: paid?.ts, paidBy: paid?.admin } as const;
  }
  pay(code: string, admin: string) {
    return this.store.tx(() => {
      const t = this.look(code);
      if (t.state !== 'won' && t.state !== 'refund') throw new GameError(WHY[t.state], 409);
      this.store.run('INSERT INTO ticket_payouts(bet,ts,admin,amount) VALUES(?,?,?,?)', t.number, Date.now(), admin, t.amount);
      this.store.adminDid(admin, t.state === 'won' ? 'paid ticket' : 'gave ticket coins back', `ticket ${t.number}, ${t.amount} coins`);
      return this.look(code);
    });
  }
}
