/**
 * Day and night. A full day–night cycle takes CYCLE_SECONDS of game time — on its own clock, not the calendar
 * (a calendar day is only a few seconds, the light would flicker). The cycle starts in the morning:
 * day → dusk → night → dawn.
 */
export const CYCLE_SECONDS = 300;

/** Parts of the cycle (0..1): when dusk starts, when it is fully dark, when dawn starts, when it is fully day. */
const DUSK = 0.55;
const NIGHT = 0.65;
const DAWN = 0.9;
const DAY = 1.0;

export type DayPart = 'day' | 'dusk' | 'night' | 'dawn';

/** Position in the cycle, 0..1. */
export function cyclePos(time: number): number {
  return (((time % CYCLE_SECONDS) + CYCLE_SECONDS) % CYCLE_SECONDS) / CYCLE_SECONDS;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** How dark it is: 0 in the day, 1 at night, smooth at dusk and dawn. */
export function darkness(time: number): number {
  const p = cyclePos(time);
  if (p < DUSK) return 0;
  if (p < NIGHT) return smooth((p - DUSK) / (NIGHT - DUSK));
  if (p < DAWN) return 1;
  return 1 - smooth((p - DAWN) / (DAY - DAWN));
}

export function dayPart(time: number): DayPart {
  const p = cyclePos(time);
  if (p < DUSK) return 'day';
  if (p < NIGHT) return 'dusk';
  if (p < DAWN) return 'night';
  return 'dawn';
}

/** Guests notice the dark (and lamps light up fully) from this darkness on. */
export const DARK = 0.6;
