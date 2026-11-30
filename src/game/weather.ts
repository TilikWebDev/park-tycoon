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

/**
 * RCT2 (OpenRCT2 `Weather.cpp`): the weather is rolled again every 1920 ticks (48 s) from the climate's table, and
 * may stay the same. Here one period is WEATHER_PERIOD game days (12 days = 48 s), so a rain lasts 48 s, 96 s… — long
 * enough to walk to an umbrella stall (v0.54.4; spells used to be 5–12 days, 20–48 s, and most guests were still on
 * their way when it stopped). The table keeps rain at about a fifth of the time, sun about half.
 */
export const WEATHER_PERIOD = 12;
/** What comes after a period: chances of each kind. */
const NEXT: Record<Weather, [Weather, number][]> = {
  sunny: [['sunny', 0.6], ['cloudy', 0.3], ['rain', 0.1]],
  cloudy: [['sunny', 0.5], ['cloudy', 0.2], ['rain', 0.3]],
  rain: [['sunny', 0.3], ['cloudy', 0.5], ['rain', 0.2]],
};

/** Share of would-be visitors who still come in the rain. */
export const RAIN_VISITORS = 0.55;

export function newWeather(): WeatherState {
  // A new park opens on a sunny day.
  return { kind: 'sunny', days: 2 * WEATHER_PERIOD };
}

/**
 * One game day passes; returns true when the weather changed. `rainFactor` makes a rainy spell likelier (autumn) or
 * rarer (summer) than the base chances.
 */
export function advanceWeather(w: WeatherState, rainFactor = 1, roll = Math.random): boolean {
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
  const changed = next !== w.kind;
  w.kind = next;
  w.days = WEATHER_PERIOD;
  return changed;
}
