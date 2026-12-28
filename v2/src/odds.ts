// Every number that decides the house edge lives in this file.
// Each wheel has equal slices, and every slice on a wheel is equally likely.
// The lists are in the order the slices sit on the wheel, so similar prizes are spread apart.
// Multipliers are whole tenths (16 = 1.6x), so money never touches decimals.

/** Change this when the lists below change, so old spins are not checked against new wheels. */
export const VERSION = 2;

export function permutations(a: number[]): number[][] {
  if (a.length < 2) return [a];
  const out = new Map<string, number[]>();
  a.forEach((x, i) => {
    for (const rest of permutations([...a.slice(0, i), ...a.slice(i + 1)])) out.set([x, ...rest].join(), [x, ...rest]);
  });
  return [...out.values()];
}

/** Wheel 1: which seats get paid. */
export const GROUPS = [[1, 2], [2, 3, 4], [1, 3], [1, 2, 4], [3, 4], [1, 4], [1, 2, 3], [2, 4], [1, 3, 4], [2, 3]];

/** Wheel 3: what they get. 16 slices each; both lists add up to 600 tenths, so the players' share is the same. */
export const PAIRS = [
  [100, 10], [16, 20], [24, 8], [10, 15], [20, 12], [8, 28], [18, 10], [10, 16],
  [50, 10], [12, 20], [28, 8], [10, 18], [20, 16], [8, 24], [16, 10], [15, 10],
];
export const TRIPLES = [
  [100, 10, 10], [16, 12, 8], [5, 15, 10], [8, 16, 12], [12, 8, 8], [15, 10, 5], [12, 8, 16], [10, 5, 15],
  [8, 12, 8], [16, 8, 12], [5, 10, 15], [12, 16, 8], [8, 8, 12], [15, 5, 10], [8, 12, 16], [10, 15, 5],
];
export const patternsFor = (seats: number) => (seats === 2 ? PAIRS : TRIPLES);

/** Chance that one seat lands on each multiplier, highest first. The order wheel makes all seats equal. */
export function chances(): { mult: number; chance: number }[] {
  const m = new Map<number, number>([[0, 1]]);
  for (const g of GROUPS) for (const p of patternsFor(g.length)) for (const v of p) {
    const c = 1 / GROUPS.length / patternsFor(g.length).length / 4;
    m.set(v, (m.get(v) ?? 0) + c);
    m.set(0, m.get(0)! - c);
  }
  return [...m].map(([mult, chance]) => ({ mult, chance })).sort((a, b) => b.mult - a.mult);
}
/** Exact share of stakes a seat gets back over many spins. */
export const returned = () => chances().reduce((s, c) => s + c.chance * c.mult / 10, 0);

export const MAX_MULT = 100;
export const STAKES = [10, 20, 50, 100, 200, 400];
export const payout = (stake: number, tenths: number) => Math.floor((stake * tenths) / 10);
