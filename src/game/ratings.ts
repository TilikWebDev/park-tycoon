import { footprint, type Ratings } from './buildings';
import { MONTH_SECONDS } from './economy';
import type { Building, World } from './World';

/** Decor within this many cells of a ride's footprint makes it more exciting. */
const SCENERY_RADIUS = 3;
const SCENERY_PER_ITEM = 0.06;
const SCENERY_MAX = 0.8;
/**
 * Rides keep full value for this many months, then lose 1.5 % a month down to 70 % (was 2 % down to 60 %: the
 * first ride of a park spent most of its life at 60 % of its price and never paid back — balance audit).
 */
const AGE_GRACE_MONTHS = 6;
const AGE_LOSS_PER_MONTH = 0.015;
const AGE_MIN_VALUE = 0.7;
/** Fair ticket price of a ride: base + per point of excitement (carousel 5, bumper cars 8, coaster 13). */
const FAIR_BASE = 2;
const FAIR_PER_EXCITEMENT = 1.6;

export type RatingLevel = 'low' | 'medium' | 'high' | 'veryHigh' | 'extreme';

export function ratingLevel(v: number): RatingLevel {
  if (v < 2) return 'low';
  if (v < 4) return 'medium';
  if (v < 6) return 'high';
  if (v < 8) return 'veryHigh';
  return 'extreme';
}

const cache = new Map<number, { version: number; ratings: Ratings }>();

/** Ratings of a ride now: base ratings + scenery bonus to excitement. Null if not a ride. */
export function rideRatings(world: World, b: Building): Ratings | null {
  const base = b.def.ratings;
  if (!base) return null;
  const hit = cache.get(b.id);
  if (hit && hit.version === world.version) return hit.ratings;
  const ratings = { ...base, excitement: base.excitement + sceneryBonus(world, b) };
  cache.set(b.id, { version: world.version, ratings });
  return ratings;
}

/** Decor items (trees, flowers, fountains…) around the ride. */
function sceneryBonus(world: World, b: Building): number {
  const f = footprint(b.def, b.rot);
  let n = 0;
  for (const o of world.buildings.values()) {
    if (o.def.category !== 'decor') continue;
    const of = footprint(o.def, o.rot);
    const dx = Math.max(o.x - (b.x + f.w - 1), b.x - (o.x + of.w - 1), 0);
    const dy = Math.max(o.y - (b.y + f.h - 1), b.y - (o.y + of.h - 1), 0);
    if (Math.max(dx, dy) <= SCENERY_RADIUS) n += of.w * of.h;
  }
  return Math.min(SCENERY_MAX, n * SCENERY_PER_ITEM);
}

export function ageMonths(world: World, b: Building): number {
  return Math.max(0, (world.time - b.built) / MONTH_SECONDS);
}

/** Share of the value an aging ride still has. */
export function ageFactor(world: World, b: Building): number {
  const m = ageMonths(world, b);
  return m <= AGE_GRACE_MONTHS ? 1 : Math.max(AGE_MIN_VALUE, 1 - (m - AGE_GRACE_MONTHS) * AGE_LOSS_PER_MONTH);
}

/**
 * What guests think is a fair price. Rides: from excitement (an extreme ride is worth more), lowered with age.
 * Shops and facilities: the default price of the building.
 */
export function fairPrice(world: World, b: Building): number {
  const r = rideRatings(world, b);
  if (!r) return b.def.price;
  return Math.max(1, Math.round(fairNew(r) * ageFactor(world, b)));
}

/** Fair price of a new ride with these ratings (very intense rides are a little less "worth it" for most people). */
export function fairNew(r: Ratings): number {
  const thrillPenalty = r.intensity > 8 ? 0.85 : 1;
  return (FAIR_BASE + r.excitement * FAIR_PER_EXCITEMENT) * thrillPenalty;
}
