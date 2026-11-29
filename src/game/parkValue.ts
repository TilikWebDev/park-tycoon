import { ageFactor, rideRatings } from './ratings';
import type { World } from './World';

/**
 * Park value, tycoon style: what the park is worth, from its rides and their ratings plus the guests in it.
 * Rides: build cost × age (same curve as their fair price) × excitement now vs. base (scenery around raises it)
 * × reliability (a worn ride is worth less). Shops and facilities: half their cost. Every guest in the park adds
 * GUEST_VALUE. Decor counts through the excitement of the rides near it; paths and path items count nothing.
 */
export const GUEST_VALUE = 10;
/** Parts of the value shown in the Park window. */
export const VALUE_PARTS = ['rides', 'shops', 'guests'] as const;
const SHOP_SHARE = 0.5;
/** A ride at 0 % reliability keeps this share of its value. */
const WORN_SHARE = 0.75;

export interface ParkValueParts {
  rides: number;
  shops: number;
  guests: number;
  total: number;
}

export function computeParkValue(world: World, guestsInPark: number): ParkValueParts {
  let rides = 0;
  let shops = 0;
  for (const b of world.buildings.values()) {
    const cat = b.def.category;
    if (cat === 'decor') continue;
    if (cat === 'ride') {
      const base = b.def.ratings;
      const now = rideRatings(world, b);
      const excitement = base && now && base.excitement > 0 ? now.excitement / base.excitement : 1;
      const worn = WORN_SHARE + (1 - WORN_SHARE) * Math.max(0, Math.min(100, b.reliability)) / 100;
      rides += b.def.cost * ageFactor(world, b) * excitement * worn;
    } else shops += b.def.cost * SHOP_SHARE;
  }
  const r = Math.round(rides);
  const s = Math.round(shops);
  const g = guestsInPark * GUEST_VALUE;
  return { rides: r, shops: s, guests: g, total: r + s + g };
}
