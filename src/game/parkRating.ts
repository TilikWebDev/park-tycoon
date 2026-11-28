import { rideRatings } from './ratings';
import type { World } from './World';

/**
 * Park rating 0..999, computed the way classic tycoon games do it (the well-known RollerCoaster Tycoon 2 formula,
 * as documented by OpenRCT2), adapted to our scales: start at 1150 and subtract penalties.
 *
 * - guests:      −150 … +3   — more guests in the park is better (up to 300 here, 2000 in the original)
 * - happiness:   −500 … 0    — share of happy guests (happiness > 50)
 * - uptime:      −200 … 0    — rides working, not standing broken (average uptime)
 * - balance:     −100 … 0    — average excitement / intensity close to what guests like most
 * - rides:       −200 … 0    — total excitement + intensity of all rides: more and better rides
 * - litter:      −600 … 0    — litter and vomit lying on the paths
 *
 * Ride ratings are converted to the original's units (rating × 100 / 8): our 0–10 scale × 12.5.
 */

export interface ParkRatingParts {
  guests: number;
  happiness: number;
  uptime: number;
  balance: number;
  rides: number;
  litter: number;
}
export const RATING_PARTS: (keyof ParkRatingParts)[] = ['guests', 'happiness', 'uptime', 'balance', 'rides', 'litter'];

/** Each part's worst value: shown in the park window to say how much is lost where. */
export const RATING_PART_MIN: ParkRatingParts = { guests: -150, happiness: -500, uptime: -200, balance: -100, rides: -200, litter: -600 };

export const RATING_BASE = 1150;
export const RATING_MAX = 999;

/** Ratings in original units: what an "ideal" average ride has (the original's 46 and 65). */
const IDEAL_EXCITEMENT = 46;
const IDEAL_INTENSITY = 65;
const UNITS = 12.5;
/** Our parks are ~6–7 times smaller than the original's: 300 guests here = the original's 2000. */
const GUEST_SCALE = 2000 / 300;

export interface GuestMood {
  count: number;
  happy: number;
}

export function computeParkRating(world: World, guests: GuestMood): { total: number; parts: ParkRatingParts } {
  const parts: ParkRatingParts = { guests: 0, happiness: 0, uptime: 0, balance: 0, rides: 0, litter: 0 };

  // The original counts up to 2000 guests; our parks hold a few hundred, so a guest here counts as GUEST_SCALE.
  parts.guests = -150 + Math.floor(Math.min(2000, guests.count * GUEST_SCALE) / 13);
  // No guests yet: nobody is unhappy either — count it as half happy instead of the full −500.
  parts.happiness = guests.count > 0 ? -500 + 2 * Math.min(250, Math.floor((guests.happy * 300) / guests.count)) : -250;

  let rides = 0;
  let uptime = 0;
  let rated = 0;
  let excitement = 0;
  let intensity = 0;
  for (const b of world.buildings.values()) {
    if (b.def.category !== 'ride') continue;
    rides++;
    uptime += 100 - b.downtime;
    const r = b.tested ? rideRatings(world, b) : null;
    if (!r) continue;
    rated++;
    excitement += r.excitement * UNITS;
    intensity += r.intensity * UNITS;
  }
  parts.uptime = rides ? -200 + Math.round((uptime / rides) * 2) : -200;
  parts.balance = -100;
  if (rated) {
    const ex = Math.min(Math.abs(excitement / rated - IDEAL_EXCITEMENT) / 2, 50);
    const int = Math.min(Math.abs(intensity / rated - IDEAL_INTENSITY) / 2, 50);
    parts.balance = Math.round(-ex - int);
  }
  parts.rides = -200 + Math.floor((Math.min(1000, excitement) + Math.min(1000, intensity)) / 10);

  const dirt = world.dirtStats();
  parts.litter = -600 + 4 * (150 - Math.min(150, dirt.litter + dirt.vomit));

  const sum = RATING_PARTS.reduce((s, k) => s + parts[k], RATING_BASE);
  return { total: Math.max(0, Math.min(RATING_MAX, Math.round(sum))), parts };
}

/**
 * How likely a would-be visitor actually comes, 0..1 (the original: 50 + clamp(rating − 200, 50, 650) out of 700).
 * A great park (850+) gets everyone, a park at 250 or less about one in seven.
 */
export function visitChance(rating: number): number {
  return (50 + Math.max(50, Math.min(650, rating - 200))) / 700;
}
