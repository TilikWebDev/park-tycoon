/**
 * Marketing campaigns, as in RollerCoaster Tycoon 2 (OpenRCT2 `Marketing.cpp`): six kinds, paid per week up front,
 * running 1–12 weeks. While one runs it brings extra visitors on top of the usual flow (whatever the rating or the
 * crowd), some of them with a voucher: free or half-price entry, a free ride, a free snack or drink. Ride
 * advertising sends its visitors straight to that ride.
 */

import type { Building } from './World';

export type CampaignKind = 'freeEntry' | 'freeRide' | 'halfEntry' | 'freeFood' | 'park' | 'ride';
export const CAMPAIGN_KINDS: CampaignKind[] = ['park', 'ride', 'freeEntry', 'halfEntry', 'freeRide', 'freeFood'];

/** One running campaign: what, for which ride / which stall kind, and game days left. */
export interface Campaign {
  k: CampaignKind;
  /** Ride id (freeRide, ride). */
  b?: number;
  /** Building kind id of the stall (freeFood). */
  d?: string;
  days: number;
}

/** A voucher a campaign visitor carries (used once). */
export interface Voucher {
  k: 'entry' | 'half' | 'ride' | 'food';
  b?: number;
  d?: string;
}

export const DAYS_PER_WEEK = 7;
export const MAX_WEEKS = 12;

/**
 * Price per week. RCT2: vouchers £50, park advertising £350, ride advertising £200 — the same proportions, scaled to
 * this game's money (a late park makes ~1500 a month, ~350 a week: park advertising takes about a third of it).
 */
export const CAMPAIGN_WEEK_COST: Record<CampaignKind, number> = { freeEntry: 15, freeRide: 15, halfEntry: 15, freeFood: 15, park: 100, ride: 60 };

/**
 * Extra visitors a second. RCT2 rolls each tick (40 a second) against 400, 300, 200, 200, 250, 200 out of 65 536 —
 * e.g. park advertising ≈ 0.15 visitors a second (+30 % for a park drawing ~0.5 a second).
 */
export const CAMPAIGN_RATE: Record<CampaignKind, number> = {
  freeEntry: (400 * 40) / 65536,
  freeRide: (300 * 40) / 65536,
  halfEntry: (200 * 40) / 65536,
  freeFood: (200 * 40) / 65536,
  park: (250 * 40) / 65536,
  ride: (200 * 40) / 65536,
};
/**
 * A voucher worth little draws 8 times fewer visitors (RCT2: free entry with a fee under £4, half price under £6, a
 * free ride under £0.30 — about three times that here, where prices are about three times RCT's).
 */
export const CHEAP_FREE_ENTRY = 12;
export const CHEAP_HALF_ENTRY = 18;
export const CHEAP_RIDE = 1;

/** Visitors a second this campaign brings now. */
export function campaignRate(c: Campaign, fee: number, ride: Building | undefined, ridePrice: number): number {
  const r = CAMPAIGN_RATE[c.k];
  if (c.k === 'freeEntry' && fee < CHEAP_FREE_ENTRY) return r / 8;
  if (c.k === 'halfEntry' && fee < CHEAP_HALF_ENTRY) return r / 8;
  if (c.k === 'freeRide' && (!ride || ridePrice < CHEAP_RIDE)) return r / 8;
  return r;
}

/** The voucher a visitor from this campaign gets (none for advertising). */
export function campaignVoucher(c: Campaign): Voucher | null {
  switch (c.k) {
    case 'freeEntry':
      return { k: 'entry' };
    case 'halfEntry':
      return { k: 'half' };
    case 'freeRide':
      return { k: 'ride', b: c.b };
    case 'freeFood':
      return { k: 'food', d: c.d };
    default:
      return null;
  }
}

/** Does the campaign need a ride / a stall kind to be picked? */
export function campaignTarget(k: CampaignKind): 'ride' | 'stall' | null {
  return k === 'freeRide' || k === 'ride' ? 'ride' : k === 'freeFood' ? 'stall' : null;
}

/**
 * Can it run in this park? (RCT2: entry vouchers only with an entrance fee, free-ride vouchers only when rides are
 * paid for.)
 */
export function campaignAllowed(k: CampaignKind, payEntry: boolean): boolean {
  if (k === 'freeEntry' || k === 'halfEntry') return payEntry;
  if (k === 'freeRide') return !payEntry;
  return true;
}
