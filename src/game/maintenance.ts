import { ageMonths } from './ratings';
import type { Building, World } from './World';

/**
 * Ride wear and breakdowns, tycoon style. Every ride session wears a ride down (more for intense rides, more with
 * age); the lower its reliability, the likelier it breaks down at the end of a session. A broken ride stands until
 * a mechanic repairs it. Mechanics also inspect rides regularly, which brings reliability back up — but old rides
 * can't be brought back to new.
 */

/** Reliability, 0..100. */
export const NEW_RELIABILITY = 100;
/** Reliability lost per session: base + per point of intensity, times (1 + AGE_WEAR per month of age). */
const WEAR_BASE = 0.9;
const WEAR_PER_INTENSITY = 0.15;
const AGE_WEAR = 0.05;
/** Chance to break at the end of a session = (100 - reliability) / 100 × this. */
const BREAK_FACTOR = 0.3;
/** Rides can be serviced back to 100 for this many months, then 3 points less a month, down to 55. */
const MAX_GRACE_MONTHS = 6;
const MAX_LOSS_PER_MONTH = 3;
const MAX_MIN = 55;

/** A ride is due for inspection this long after the last one, seconds of game time. */
export const INSPECT_EVERY = 60;
/** Seconds a mechanic works on a ride. */
export const REPAIR_TIME = 6;
export const INSPECT_TIME = 3;

/** The best reliability a ride of this age can be serviced to. */
export function maxReliability(world: World, b: Building): number {
  const m = ageMonths(world, b);
  return m <= MAX_GRACE_MONTHS ? NEW_RELIABILITY : Math.max(MAX_MIN, NEW_RELIABILITY - (m - MAX_GRACE_MONTHS) * MAX_LOSS_PER_MONTH);
}

/** Wears the ride after a session; returns true if it broke down. */
export function wearAndBreak(world: World, b: Building, roll: number): boolean {
  const intensity = b.def.ratings?.intensity ?? 0;
  const wear = (WEAR_BASE + intensity * WEAR_PER_INTENSITY) * (1 + ageMonths(world, b) * AGE_WEAR);
  b.reliability = Math.max(0, b.reliability - wear);
  return roll < ((NEW_RELIABILITY - b.reliability) / NEW_RELIABILITY) * BREAK_FACTOR;
}

/** A mechanic finished with the ride: repaired if broken, reliability back to the best for its age. */
export function service(world: World, b: Building): void {
  b.reliability = Math.max(b.reliability, maxReliability(world, b));
  b.inspected = world.time;
  if (b.phase === 'broken') {
    b.phase = 'loading';
    b.phaseTime = 0;
  }
}

export function needsInspection(world: World, b: Building): boolean {
  return b.def.category === 'ride' && b.tested && world.time - b.inspected >= INSPECT_EVERY;
}
