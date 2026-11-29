/**
 * Weather, tycoon style: sunny, cloudy and rainy spells follow each other on the calendar (a spell lasts some game
 * days). Rain keeps part of the visitors at home, and guests without an umbrella get wet and lose happiness —
 * an umbrella stall sells umbrellas then.
 */

export type Weather = 'sunny' | 'cloudy' | 'rain';

export interface WeatherState {
  kind: Weather;
  /** Game days left in this spell. */
  days: number;
}

/** What comes after a spell: chances of each kind, and how many game days the next spell lasts. */
const NEXT: Record<Weather, [Weather, number][]> = {
  sunny: [['sunny', 0.35], ['cloudy', 0.45], ['rain', 0.2]],
  cloudy: [['sunny', 0.45], ['cloudy', 0.15], ['rain', 0.4]],
  rain: [['sunny', 0.3], ['cloudy', 0.7]],
};
const DAYS: Record<Weather, [number, number]> = { sunny: [12, 30], cloudy: [5, 12], rain: [5, 12] };

/** Share of would-be visitors who still come in the rain. */
export const RAIN_VISITORS = 0.55;

export function newWeather(): WeatherState {
  // A new park opens on a sunny day.
  return { kind: 'sunny', days: 20 };
}

/**
 * One game day passes; returns true when the weather changed. `rainFactor` makes a rainy spell likelier (autumn) or
 * rarer (summer) than the base chances.
 */
export function advanceWeather(w: WeatherState, rainFactor = 1, roll = Math.random, len = Math.random): boolean {
  w.days--;
  if (w.days > 0) return false;
  const options = NEXT[w.kind].map(([kind, p]) => [kind, kind === 'rain' ? p * rainFactor : p] as const);
  const total = options.reduce((s, [, p]) => s + p, 0);
  let r = roll() * total;
  let next: Weather = w.kind;
  for (const [kind, p] of options) {
    if ((r -= p) <= 0) {
      next = kind;
      break;
    }
  }
  const [a, b] = DAYS[next];
  const changed = next !== w.kind;
  w.kind = next;
  w.days = Math.round(a + len() * (b - a));
  return changed;
}
