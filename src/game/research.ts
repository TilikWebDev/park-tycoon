/**
 * Research, tycoon style: a new park starts with a few basic buildings; the rest are researched one by one in a fixed
 * order. Research is funded every month (the player picks the level in the finance window): more money — faster.
 * It gives the money a purpose all game long: there is always a next ride to save for, and research itself costs.
 */

export type Funding = 0 | 1 | 2 | 3;
export const FUNDING_LEVELS: Funding[] = [0, 1, 2, 3];
/** Coins a month and research points a month for each funding level (none, low, normal, high). */
export const FUNDING_COST = [0, 100, 250, 500];
export const FUNDING_POINTS = [0, 1, 2.2, 4];
/** A new park funds research at this level. */
export const DEFAULT_FUNDING: Funding = 1;

/** Available from the start: one gentle ride, food, a drink, a toilet, decor. */
export const START_UNLOCKED = new Set([
  'carousel', 'burger', 'drinks', 'toilet', 'tree', 'pine', 'bush', 'flowers', 'lamp', 'bench',
]);

/**
 * What gets researched, in order, and how many points each needs. Cheaper things first, the coaster last; rides
 * and the shops and services that go with a bigger park alternate.
 */
export const RESEARCH: { id: string; points: number }[] = [
  { id: 'icecream', points: 2 },
  { id: 'bumper', points: 4 },
  { id: 'hotdog', points: 2 },
  { id: 'balloons', points: 2 },
  { id: 'umbrellas', points: 2 },
  { id: 'ferris', points: 4 },
  { id: 'popcorn', points: 2 },
  { id: 'fountain', points: 2 },
  { id: 'ghost', points: 5 },
  { id: 'info', points: 3 },
  { id: 'coffee', points: 3 },
  { id: 'foodcourt', points: 4 },
  { id: 'atm', points: 3 },
  { id: 'cottoncandy', points: 2 },
  { id: 'coaster', points: 8 },
];

export interface ResearchState {
  funding: Funding;
  /** Points put into the current item. */
  points: number;
  /** How many items of RESEARCH are done (they are done in order). */
  done: number;
}

export function newResearch(): ResearchState {
  return { funding: DEFAULT_FUNDING, points: 0, done: 0 };
}

export function isUnlocked(r: ResearchState, id: string): boolean {
  if (START_UNLOCKED.has(id)) return true;
  const i = RESEARCH.findIndex((x) => x.id === id);
  return i < 0 || i < r.done;
}

/** The item being researched now, or null when everything is done. */
export function current(r: ResearchState): { id: string; points: number } | null {
  return RESEARCH[r.done] ?? null;
}

/** Share of the current item done, 0..1. */
export function progress(r: ResearchState): number {
  const c = current(r);
  return c ? Math.min(1, r.points / c.points) : 1;
}

/** Months left until the current item is done at the current funding (Infinity with no funding). */
export function monthsLeft(r: ResearchState): number {
  const c = current(r);
  if (!c) return 0;
  const rate = FUNDING_POINTS[r.funding];
  return rate > 0 ? Math.max(0, (c.points - r.points) / rate) : Infinity;
}

/** Adds a share of a month of research; returns the ids finished meanwhile. */
export function advance(r: ResearchState, monthShare: number): string[] {
  const out: string[] = [];
  if (!current(r)) return out;
  r.points += FUNDING_POINTS[r.funding] * monthShare;
  for (let c = current(r); c && r.points >= c.points; c = current(r)) {
    r.points -= c.points;
    r.done++;
    out.push(c.id);
  }
  if (!current(r)) r.points = 0;
  return out;
}

/** Monthly cost now: nothing once everything is researched. */
export function monthlyCost(r: ResearchState): number {
  return current(r) ? FUNDING_COST[r.funding] : 0;
}
