/**
 * Park awards, as in RollerCoaster Tycoon 2 (OpenRCT2 `Award.cpp`): once a month, if fewer than MAX_AWARDS are held,
 * one award kind (not held now) is drawn at random and given if the park qualifies; an award lasts AWARD_MONTHS
 * months. Each good award brings a quarter more visitors, each bad one a quarter fewer (RCT2
 * `calculateGuestGenerationProbability`: probability ± probability / 4 per award).
 *
 * The conditions are RCT2's, with its shares of guests kept (litter thoughts > guests / 16 and so on). Absolute counts
 * meant for RCT parks of a thousand and more guests and dozens of rides are about halved here (6 coasters → 3,
 * 10 gentle rides → 5, 20 staff → 10, 4 toilets → 3). RCT's water rides, custom-designed rides and ride colours
 * awards have no counterpart in this game and are left out. "Safest" (no crashes in RCT, there are none here) counts
 * rides standing broken down instead.
 */

export type AwardKind =
  | 'untidy'
  | 'tidy'
  | 'coasters'
  | 'value'
  | 'beautiful'
  | 'worstValue'
  | 'safest'
  | 'staff'
  | 'food'
  | 'worstFood'
  | 'toilets'
  | 'disappointing'
  | 'confusing'
  | 'gentle';

export const AWARD_KINDS: AwardKind[] = [
  'untidy', 'tidy', 'coasters', 'value', 'beautiful', 'worstValue', 'safest', 'staff', 'food', 'worstFood', 'toilets',
  'disappointing', 'confusing', 'gentle',
];

/** Good awards draw visitors, bad ones keep them away. */
export const AWARD_GOOD: Record<AwardKind, boolean> = {
  untidy: false, tidy: true, coasters: true, value: true, beautiful: true, worstValue: false, safest: true,
  staff: true, food: true, worstFood: false, toilets: true, disappointing: false, confusing: false, gentle: true,
};

export const AWARD_ICON: Record<AwardKind, string> = {
  untidy: '🗑️', tidy: '✨', coasters: '🎢', value: '💰', beautiful: '🌷', worstValue: '💸', safest: '🛡️',
  staff: '👷', food: '🍔', worstFood: '🤢', toilets: '🚻', disappointing: '😞', confusing: '😵‍💫', gentle: '🎠',
};

export const MAX_AWARDS = 4;
export const AWARD_MONTHS = 5;

export interface Award {
  k: AwardKind;
  /** Months it is still held. */
  months: number;
}

/** What the awards are judged on, gathered by the simulation once a month. */
export interface ParkStats {
  /** Guests in the park. */
  guests: number;
  /** Guests who had each thought lately (Simulation.thoughtCounts). */
  thoughts: (emote: string) => number;
  /** Litter and vomit on the paths. */
  dirt: number;
  payEntry: boolean;
  fee: number;
  /** What the rides are worth to a visitor (Simulation.valueForMoney). */
  worth: number;
  staff: { janitor: number; mechanic: number; guard: number; entertainer: number };
  /** Food and drink stalls, and how many kinds of them. */
  foodShops: number;
  foodKinds: number;
  toilets: number;
  rating: number;
  /** Tested rides; of them coasters, gentle ones, broken down now, and with nobody on or waiting now. */
  rides: number;
  coasters: number;
  gentle: number;
  broken: number;
  empty: number;
}

/** Does the park earn this award now (given the awards it holds)? RCT2 conditions, see the header. */
export function qualifies(k: AwardKind, s: ParkStats, held: Set<AwardKind>): boolean {
  const untidy = s.thoughts('dirty') + s.thoughts('vandalism');
  switch (k) {
    case 'untidy':
      return !held.has('beautiful') && !held.has('staff') && !held.has('tidy') && untidy > s.guests / 16;
    case 'tidy':
      // RCT: "very clean" thoughts > guests / 64; here: hardly any litter about, per guest the same.
      return !held.has('untidy') && !held.has('disappointing') && s.guests > 0 && s.dirt <= s.guests / 64 && untidy <= 5;
    case 'coasters':
      return s.coasters >= 3;
    case 'value':
      // RCT: rides worth at least £10 and the entry fee under half of that (prices here are about three times RCT's).
      return !held.has('worstValue') && !held.has('disappointing') && s.payEntry && s.worth >= 30 && s.fee + 1 < s.worth / 2;
    case 'beautiful':
      return !held.has('untidy') && !held.has('disappointing') && s.thoughts('scenery') > s.guests / 128 && untidy <= 15;
    case 'worstValue':
      return !held.has('value') && s.payEntry && s.fee > 0 && s.fee > s.worth;
    case 'safest':
      return s.thoughts('vandalism') <= 2 && s.rides > 0 && s.broken === 0;
    case 'staff': {
      const st = s.staff;
      const total = st.janitor + st.mechanic + st.guard + st.entertainer;
      return !held.has('untidy') && st.janitor > 0 && st.mechanic > 0 && st.guard > 0 && st.entertainer > 0 && total >= 10 && total >= s.guests / 32;
    }
    case 'food':
      return !held.has('worstFood') && s.foodShops >= 7 && s.foodKinds >= 4 && s.foodShops >= s.guests / 128 && s.thoughts('hungry') <= 12;
    case 'worstFood':
      return !held.has('food') && s.foodKinds <= 2 && s.foodShops <= s.guests / 256 && s.thoughts('hungry') > 15;
    case 'toilets':
      return s.toilets >= 3 && s.toilets >= s.guests / 128 && s.thoughts('toilet') <= 16;
    case 'disappointing':
      // RCT: rating 650 or lower and at least half the rides unpopular; here "unpopular" = nobody on it or waiting.
      return !held.has('value') && s.rides > 0 && s.rating <= 650 && s.empty >= Math.floor(s.rides / 2);
    case 'confusing':
      return s.thoughts('lost') >= 10 && s.thoughts('lost') >= s.guests / 64;
    case 'gentle':
      return s.gentle >= 5;
  }
}

/**
 * A new month: held awards run down; then, if there's room, one kind not held is drawn and given if earned.
 * Returns the new award, if any.
 */
export function monthlyAwards(awards: Award[], s: ParkStats, roll = Math.random): AwardKind | null {
  for (const a of awards) a.months--;
  for (let i = awards.length - 1; i >= 0; i--) if (awards[i].months <= 0) awards.splice(i, 1);
  if (awards.length >= MAX_AWARDS) return null;
  const held = new Set(awards.map((a) => a.k));
  const free = AWARD_KINDS.filter((k) => !held.has(k));
  const k = free[Math.floor(roll() * free.length)];
  if (!k || !qualifies(k, s, held)) return null;
  awards.push({ k, months: AWARD_MONTHS });
  return k;
}

/** How the awards held change the number of visitors (× 1.25 per good award, × 0.75 per bad one). */
export function awardVisitors(awards: Award[]): number {
  let f = 1;
  for (const a of awards) f *= AWARD_GOOD[a.k] ? 1.25 : 0.75;
  return f;
}
