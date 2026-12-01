import { ageMonths } from './ratings';
import type { Building, World } from './World';

/**
 * Ride wear and breakdowns, tycoon style (RCT). Every ride session wears a ride down (more for intense rides, more
 * with age); the lower its reliability, the likelier it breaks down. Two kinds of breakdown:
 * - 'stop': an emergency stop in the middle of a session — the ride freezes with the riders on it (they get annoyed)
 *   until a mechanic repairs it, then the session goes on;
 * - 'worn': at the end of a session — the riders get off, the ride stays closed until it is repaired.
 * A broken ride calls the nearest free mechanic by radio. Mechanics also inspect each ride at the interval the player
 * sets for it (RCT: every 10 / 20 / 30 … minutes or never); like in RCT an inspection or repair gives back only part
 * of the lost reliability, and old rides can't be brought back to new.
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

/**
 * Inspection intervals the player picks per ride, seconds of game time (a game day is 4 s): a week, two weeks, a
 * month, never (0); and the default (index).
 */
export const INSPECT_INTERVALS = [28, 56, 120, 0] as const;
export const INSPECT_DEFAULT = 1;
/** An inspection or repair gives back this share of the reliability lost since (RCT gives back up to 25 %). */
export const SERVICE_RESTORE = 0.4;
/** Of all breakdowns, this share are emergency stops in the middle of a session (the rest: at its end). */
const STOP_SHARE = 0.4;
/** An emergency stop happens somewhere in this part of the session. */
const STOP_WINDOW: [number, number] = [0.25, 0.75];
/** Seconds a mechanic works on a ride. */
export const REPAIR_TIME = 6;
export const INSPECT_TIME = 3;

/** The numbers the economy model reads (src/dev/economy.ts) to work out breakdowns by formula. */
export const MAINTENANCE = {
  WEAR_BASE, WEAR_PER_INTENSITY, AGE_WEAR, BREAK_FACTOR, MAX_GRACE_MONTHS, MAX_LOSS_PER_MONTH, MAX_MIN, SERVICE_RESTORE,
} as const;

/** The best reliability a ride of this age can be serviced to. */
export function maxReliability(world: World, b: Building): number {
  const m = ageMonths(world, b);
  return m <= MAX_GRACE_MONTHS ? NEW_RELIABILITY : Math.max(MAX_MIN, NEW_RELIABILITY - (m - MAX_GRACE_MONTHS) * MAX_LOSS_PER_MONTH);
}

/** Chance that a session of this ride ends in some breakdown. */
function breakChance(b: Building): number {
  return ((NEW_RELIABILITY - b.reliability) / NEW_RELIABILITY) * BREAK_FACTOR;
}

/** At the start of a session: where (share of the session) it will stop with an emergency, or -1 for no stop. */
export function planStop(b: Building, roll: number, where: number): number {
  return roll < breakChance(b) * STOP_SHARE ? STOP_WINDOW[0] + (STOP_WINDOW[1] - STOP_WINDOW[0]) * where : -1;
}

/** Wears the ride after a session; returns true if it broke down (worn out at the end of the session). */
export function wearAndBreak(world: World, b: Building, roll: number): boolean {
  const intensity = b.def.ratings?.intensity ?? 0;
  const wear = (WEAR_BASE + intensity * WEAR_PER_INTENSITY) * (1 + ageMonths(world, b) * AGE_WEAR);
  b.reliability = Math.max(0, b.reliability - wear);
  return roll < breakChance(b) * (1 - STOP_SHARE);
}

/**
 * A mechanic finished with the ride: part of the lost reliability comes back (up to the best for its age); a broken
 * ride works again — after an emergency stop the session goes on from where it stopped.
 */
export function service(world: World, b: Building): void {
  const max = maxReliability(world, b);
  if (b.reliability < max) b.reliability += (max - b.reliability) * SERVICE_RESTORE;
  b.inspected = world.time;
  if (b.phase === 'broken') {
    if (b.breakdown === 'stop') b.phase = 'running';
    else {
      b.phase = 'loading';
      b.phaseTime = 0;
    }
    b.breakdown = '';
  }
}

/** Seconds between inspections of this ride; 0 = never inspected. */
export function inspectInterval(b: Building): number {
  return INSPECT_INTERVALS[b.inspectEvery] ?? INSPECT_INTERVALS[INSPECT_DEFAULT];
}

export function needsInspection(world: World, b: Building): boolean {
  const every = inspectInterval(b);
  return b.def.category === 'ride' && b.tested && every > 0 && world.time - b.inspected >= every;
}
