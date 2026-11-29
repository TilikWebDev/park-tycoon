import { BUILDING_BY_ID, type MenuId } from './buildings';

/**
 * Research, tycoon style: a new park starts with a few basic buildings; the rest are researched one by one. Research
 * is funded every month (the player picks the level in the finance window): more money — faster. It gives the money
 * a purpose all game long: there is always a next ride to save for, and research itself costs.
 * As in the tycoons, the player picks which kinds of buildings to research (priorities by build-menu category); the
 * next item is the first one in RESEARCH order among the checked kinds. What is being researched stays a surprise
 * until the last stage (see `stage`); the build menu doesn't list it.
 */

export type Funding = 0 | 1 | 2 | 3;
export const FUNDING_LEVELS: Funding[] = [0, 1, 2, 3];
/** Coins a month and research points a month for each funding level (none, low, normal, high). */
export const FUNDING_COST = [0, 100, 250, 500];
// +25 % (v0.45.3, balance audit): with the newer rides the last items came after three years, the coaster at ~34 mo.
export const FUNDING_POINTS = [0, 1.25, 2.75, 5];
/** A new park funds research at this level. */
export const DEFAULT_FUNDING: Funding = 1;

/** Available from the start: one gentle ride, food, a drink, a toilet, decor. */
export const START_UNLOCKED = new Set([
  'carousel', 'burger', 'drinks', 'toilet', 'tree', 'pine', 'bush', 'flowers', 'lamp', 'bench', 'sign',
]);

/**
 * What gets researched and how many points each needs. Within a category this is the order things come in (cheaper
 * first, the coaster last); with every category checked rides and the shops and services alternate.
 */
export const RESEARCH: { id: string; points: number }[] = [
  { id: 'icecream', points: 2 },
  { id: 'teacups', points: 3 },
  { id: 'bumper', points: 4 },
  { id: 'hotdog', points: 2 },
  { id: 'balloons', points: 2 },
  { id: 'spiral', points: 3 },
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
  // Added after the coaster (v0.39): a late shop, and older saves' research order stays as it was.
  { id: 'souvenirs', points: 3 },
  // v0.42: added at the end, so older saves keep their order.
  { id: 'drop', points: 6 },
  // v0.48: at the end as well (first aid, a service).
  { id: 'firstaid', points: 3 },
];

/** Research priorities: the build-menu categories the player can check. */
export type ResearchCategory = Exclude<MenuId, 'paths'>;
export const RESEARCH_CATEGORIES: ResearchCategory[] = ['rides', 'food', 'facilities', 'decor'];

export function categoryOf(id: string): ResearchCategory {
  return BUILDING_BY_ID.get(id)!.menu as ResearchCategory;
}

export interface ResearchState {
  funding: Funding;
  /** Points put into the current item. */
  points: number;
  /** Ids of the researched items. */
  done: Set<string>;
  /** Item being researched now (null — everything is done). */
  current: string | null;
  /** Checked categories: the next item comes from these. */
  categories: Set<ResearchCategory>;
}

export function newResearch(): ResearchState {
  const r: ResearchState = { funding: DEFAULT_FUNDING, points: 0, done: new Set(), current: null, categories: new Set(RESEARCH_CATEGORIES) };
  r.current = pickNext(r);
  return r;
}

/** Restores research from a save; ids it doesn't know are dropped, a bad current item is picked anew. */
export function restoreResearch(funding: number, points: number, done: string[], current: string | null | undefined, categories?: string[]): ResearchState {
  const known = new Set(RESEARCH.map((x) => x.id));
  const r: ResearchState = {
    funding: Math.max(0, Math.min(3, funding | 0)) as Funding,
    points: Math.max(0, points || 0),
    done: new Set(done.filter((id) => known.has(id))),
    current: null,
    categories: new Set((categories ?? RESEARCH_CATEGORIES).filter((c): c is ResearchCategory => (RESEARCH_CATEGORIES as string[]).includes(c))),
  };
  r.current = current && known.has(current) && !r.done.has(current) ? current : pickNext(r);
  if (!r.current) r.points = 0;
  return r;
}

/** Everything researched: parks saved before research existed keep everything they could build. */
export function allResearched(): ResearchState {
  return restoreResearch(DEFAULT_FUNDING, 0, RESEARCH.map((x) => x.id), null);
}

/** Whether anything is left to research in a category. */
export function hasLeft(r: ResearchState, cat: ResearchCategory): boolean {
  return RESEARCH.some((x) => !r.done.has(x.id) && categoryOf(x.id) === cat);
}

/**
 * The next item to research: the first not-done one in a checked category. If nothing is left in the checked
 * categories (or none is checked), research goes on in the others rather than burning money on nothing.
 */
function pickNext(r: ResearchState): string | null {
  const left = RESEARCH.filter((x) => !r.done.has(x.id));
  return (left.find((x) => r.categories.has(categoryOf(x.id))) ?? left[0])?.id ?? null;
}

/**
 * Checks or unchecks a category; returns false if refused. At least one category with something left to research
 * stays checked: unchecking the last one does nothing. An item whose name the player doesn't know yet (before the
 * last stage) and whose category got unchecked is dropped for one from the checked ones; the points carry over.
 */
export function setCategory(r: ResearchState, cat: ResearchCategory, on: boolean): boolean {
  if (on) r.categories.add(cat);
  else {
    const othersOn = RESEARCH_CATEGORIES.some((c) => c !== cat && r.categories.has(c) && hasLeft(r, c));
    if (!othersOn && hasLeft(r, cat)) return false;
    r.categories.delete(cat);
  }
  if (r.current && !revealed(r)) r.current = pickNext(r);
  return true;
}

export function isUnlocked(r: ResearchState, id: string): boolean {
  if (START_UNLOCKED.has(id)) return true;
  return !RESEARCH.some((x) => x.id === id) || r.done.has(id);
}

/** The item being researched now, or null when everything is done. */
export function current(r: ResearchState): { id: string; points: number } | null {
  return r.current ? RESEARCH.find((x) => x.id === r.current)! : null;
}

/** Share of the current item done, 0..1. */
export function progress(r: ResearchState): number {
  const c = current(r);
  return c ? Math.min(1, r.points / c.points) : 1;
}

/**
 * Stage of the current item, as in the tycoons: 0 — initial research, 1 — designing, 2 — completing the design.
 * Only the kind of building (ride, shop…) is known before the last stage; its name shows up at the last one.
 */
export type Stage = 0 | 1 | 2;
export function stage(r: ResearchState): Stage {
  return Math.min(2, Math.floor(progress(r) * 3)) as Stage;
}

/** Whether the player already knows what the current item is (the last stage). */
export function revealed(r: ResearchState): boolean {
  return !!current(r) && stage(r) === 2;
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
    r.done.add(c.id);
    r.current = pickNext(r);
    out.push(c.id);
  }
  if (!current(r)) r.points = 0;
  return out;
}

/** Monthly cost now: nothing once everything is researched. */
export function monthlyCost(r: ResearchState): number {
  return current(r) ? FUNDING_COST[r.funding] : 0;
}
