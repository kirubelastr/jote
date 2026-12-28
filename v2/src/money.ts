import { GameError, type Store } from './store.ts';

/** The demo player and the people who try the demo. */
const DEMO = "a.kind IN ('demo', 'trial')";
const DAY = 86_400_000, LONGEST = 366;
const NOTHING = { spins: 0, players: 0, bets: 0, staked: 0, paid: 0, deskStaked: 0, deskPaid: 0, demoStaked: 0, demoPaid: 0 };
export type Day = typeof NOTHING & { day: string };

/** Coins per day, counted at the moment of the spin, so a bet and its prize are always on the same day.
 * Everything in the demo is kept apart and never counted as house gains. */
export class Money {
  private store: Store;
  private offset: number;
  // A finished day never changes, so it is added up once.
  private done = new Map<string, Day>();
  private checked = new Map<string, boolean>();
  constructor(store: Store, clockMinutes: number) { this.store = store; this.offset = clockMinutes * 60_000; }

  forget() { this.done.clear(); this.checked.clear(); }
  start(ts: number) { return Math.floor((ts + this.offset) / DAY) * DAY - this.offset; }
  name(ts: number) { return new Date(ts + this.offset).toISOString().slice(0, 10); }
  /** When a day like 2027-01-31 starts for the players. */
  parse(day: string) {
    const ts = /^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(day + 'T00:00:00Z') : NaN;
    if (Number.isNaN(ts) || new Date(ts).toISOString().slice(0, 10) !== day) throw new GameError('That date does not exist');
    return ts - this.offset;
  }
  private collect<T>(from: number, to: number, known: Map<string, T>, load: (from: number, to: number) => Map<string, T>, empty: (day: string) => T) {
    const today = this.start(Date.now()), starts = Array.from({ length: Math.round((to - from) / DAY) + 1 }, (_, i) => from + i * DAY);
    const missing = starts.filter(s => s >= today || !known.has(this.name(s)));
    const fresh = missing.length ? load(missing[0], missing.at(-1)! + DAY) : new Map<string, T>();
    return starts.map(s => {
      const day = this.name(s), v = missing.includes(s) ? fresh.get(day) ?? empty(day) : known.get(day)!;
      if (s < today) known.set(day, v);
      return v;
    });
  }
  days(from: number, to: number) {
    return this.collect<Day>(from, to, this.done, (a, b) => new Map(this.store.all<Day>(
      `SELECT date((r.created + ${this.offset}) / 1000, 'unixepoch') day, count(DISTINCT CASE WHEN NOT ${DEMO} THEN r.id END) spins,
        count(DISTINCT CASE WHEN a.kind = 'guest' THEN a.id END) players, sum(NOT ${DEMO}) bets,
        sum(CASE WHEN ${DEMO} THEN 0 ELSE b.stake END) staked, sum(CASE WHEN ${DEMO} THEN 0 ELSE b.payout END) paid,
        sum(CASE WHEN a.kind = 'desk' THEN b.stake ELSE 0 END) deskStaked, sum(CASE WHEN a.kind = 'desk' THEN b.payout ELSE 0 END) deskPaid,
        sum(CASE WHEN ${DEMO} THEN b.stake ELSE 0 END) demoStaked, sum(CASE WHEN ${DEMO} THEN b.payout ELSE 0 END) demoPaid
      FROM rounds r JOIN bets b ON b.round = r.id JOIN accounts a ON a.id = b.account WHERE r.created >= ? AND r.created < ? GROUP BY day`, a, b).map(d => [d.day, d])),
    day => ({ day, ...NOTHING }));
  }
  /** True for each day where every bet and prize is in the coin record with exactly the same amount. */
  private correct(from: number, to: number) {
    return this.collect<boolean>(from, to, this.checked, (a, b) => new Map(this.store.all<{ day: string; wrong: number }>(
      `SELECT date((r.created + ${this.offset}) / 1000, 'unixepoch') day, sum(s.amount IS NOT b.stake OR coalesce(p.amount, 0) <> b.payout) wrong
      FROM rounds r JOIN bets b ON b.round = r.id
      LEFT JOIN ledger s ON s.reason = 'stake' AND s.ref = CAST(b.id AS TEXT) LEFT JOIN ledger p ON p.reason = 'payout' AND p.ref = CAST(b.id AS TEXT)
      WHERE r.created >= ? AND r.created < ? GROUP BY day`, a, b).map(d => [d.day, !d.wrong])), () => true);
  }
  report(first: string, last: string) {
    const now = Date.now(), from = this.parse(first), to = this.parse(last), s = this.store;
    if (from > to) throw new GameError('The first day must be before the last day');
    if (to > this.start(now)) throw new GameError('That day has not come yet');
    if ((to - from) / DAY >= LONGEST) throw new GameError('Choose one year or less');
    const correct = this.correct(from, to);
    const handed = new Map(s.all<{ day: string; n: number; amount: number }>(`SELECT date((ts + ${this.offset}) / 1000, 'unixepoch') day, count(*) n, sum(amount) amount FROM ticket_payouts WHERE ts >= ? AND ts < ? GROUP BY day`, from, to + DAY).map(d => [d.day, d]));
    const days = this.days(from, to).map((d, i) => ({ ...d, correct: correct[i], tickets: handed.get(d.day)?.n ?? 0, handedOut: handed.get(d.day)?.amount ?? 0 }));
    const total = { ...NOTHING, tickets: 0, handedOut: 0 };
    for (const d of days) for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += d[k];
    total.players = s.get<{ n: number }>("SELECT count(DISTINCT a.id) n FROM rounds r JOIN bets b ON b.round = r.id JOIN accounts a ON a.id = b.account WHERE a.kind = 'guest' AND r.created >= ? AND r.created < ?", from, to + DAY)!.n;
    // All days: a ticket from last week can still be brought in.
    const waiting = s.get<{ n: number; amount: number }>(`SELECT count(*) n, coalesce(sum(CASE status WHEN 'done' THEN payout ELSE stake END), 0) amount FROM bets
      WHERE account IN (SELECT id FROM accounts WHERE kind = 'desk') AND (status = 'refunded' OR status = 'done' AND payout > 0) AND id NOT IN (SELECT bet FROM ticket_payouts)`)!;
    return { now, today: this.name(now), from: first, to: last, days, total, waiting, correct: correct.every(Boolean) };
  }
}
