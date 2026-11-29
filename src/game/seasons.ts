/**
 * Seasons, from the calendar month (a game month is two minutes). Summer brings the most visitors and thirst, winter
 * the fewest; autumn and spring rain more often. The view tints the grass a little for each season.
 */
import { FIRST_MONTH } from './economy';

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

/** Season of a park month (0 = the opening month, March). */
export function seasonOf(parkMonth: number): Season {
  const m = (parkMonth + FIRST_MONTH) % 12; // 0 = January
  if (m >= 2 && m <= 4) return 'spring';
  if (m >= 5 && m <= 7) return 'summer';
  if (m >= 8 && m <= 10) return 'autumn';
  return 'winter';
}

/** Share of would-be visitors who come (on top of the park rating and the weather). */
export const SEASON_VISITORS: Record<Season, number> = { spring: 0.9, summer: 1, autumn: 0.8, winter: 0.55 };
/** How fast guests get thirsty compared with spring. */
export const SEASON_THIRST: Record<Season, number> = { spring: 1, summer: 1.3, autumn: 0.95, winter: 0.75 };
/** How much likelier a rainy spell is than in spring. */
export const SEASON_RAIN: Record<Season, number> = { spring: 1, summer: 0.6, autumn: 1.4, winter: 1.2 };
export const SEASON_ICON: Record<Season, string> = { spring: '🌸', summer: '🌞', autumn: '🍂', winter: '❄️' };
