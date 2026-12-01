/**
 * Economy model (dev only, not part of the game): the whole economy worked out from the game's own numbers and
 * formulas — no park is built and no time is simulated, so it runs in a blink and gives the same answer every time.
 * Run from the terminal: `npm run economy` (see scripts/economy.mjs). Everything it reads comes from the game code
 * (building definitions, Simulation `TUNING`, maintenance `MAINTENANCE`, ratings `fairPrice`), so the tables follow any
 * change to the balance.
 *
 * What it can't know (it doesn't play): how full a ride really is — that depends on the park (how many guests, where
 * things stand). Such numbers take an assumed load (`load`) and say so.
 */
import { BUILDINGS, NEEDS, type BuildingDef, type Need } from '../game/buildings';
import { MONTH_SECONDS, STAFF_WAGE } from '../game/economy';
import { INSPECT_INTERVALS, INSPECT_TIME, MAINTENANCE, REPAIR_TIME } from '../game/maintenance';
import { fairPrice } from '../game/ratings';
import { ENTER_TIME, GUEST_MONEY, GUEST_THRILL, RIDE_WALK_TIME, STEP_WALK_TIME, TUNING, type GuestKind } from '../game/Simulation';
import type { Building, World } from '../game/World';

export interface EconomyOptions {
  /** Share of a ride's / stall's capacity actually used, for the money and breakdown columns (0..1). */
  load: number;
  /** Age of the rides, months (value and reliability drop with age). */
  age: number;
  /** Inspection interval index (INSPECT_INTERVALS: a week, two weeks, a month, never). */
  inspect: number;
  /** Guests one stall is meant to serve, for its money column. */
  guestsPerStall: number;
}

export const DEFAULT_OPTIONS: EconomyOptions = { load: 0.5, age: 0, inspect: 1, guestsPerStall: 40 };

const M = MONTH_SECONDS;
const round = (v: number, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

// ---------- guests ----------

/**
 * Who comes, per arrival by day in a park with a thrill ride (Simulation `spawn`): a family (1–2 parents, 1–2 kids),
 * else an elderly couple or one, else teenagers (alone or 2–3), else one adult. Returns guests per arrival by kind.
 */
export function guestMix(): Record<GuestKind, number> {
  const t = TUNING;
  const family = t.FAMILY_SHARE;
  const elder = (1 - family) * t.ELDER_SHARE_DAY;
  const teen = (1 - family) * (1 - t.ELDER_SHARE_DAY) * t.TEEN_SHARE_DAY;
  const adult = (1 - family) * (1 - t.ELDER_SHARE_DAY) * (1 - t.TEEN_SHARE_DAY);
  return {
    adult: family * (1 + t.SECOND_PARENT) + adult,
    kid: family * 1.5,
    elder: elder * (1 + t.ELDER_COUPLE),
    teen: teen * (t.TEEN_GROUP * 2.5 + (1 - t.TEEN_GROUP)),
  };
}

/** Share of all guests of each kind. */
export function guestShares(): Record<GuestKind, number> {
  const mix = guestMix();
  const sum = Object.values(mix).reduce((a, b) => a + b, 0);
  return Object.fromEntries(Object.entries(mix).map(([k, v]) => [k, v / sum])) as Record<GuestKind, number>;
}

/** Share of guests a ride of this intensity suits (not too scary, not too boring: Simulation `suits`). */
export function audience(intensity: number): number {
  const shares = guestShares();
  let total = 0;
  for (const kind of Object.keys(shares) as GuestKind[]) {
    const [a, b] = GUEST_THRILL[kind];
    // Suits when intensity − TOO_SCARY ≤ thrill ≤ intensity + TOO_BORING; thrill is uniform on [a, b].
    const lo = Math.max(a, intensity - TUNING.TOO_SCARY);
    const hi = Math.min(b, intensity + TUNING.TOO_BORING);
    total += shares[kind] * Math.max(0, hi - lo) / (b - a);
  }
  return total;
}

/** Average money a guest brings. */
export function averageMoney(): number {
  const shares = guestShares();
  return (Object.keys(shares) as GuestKind[]).reduce((s, k) => s + shares[k] * (GUEST_MONEY[k][0] + GUEST_MONEY[k][1]) / 2, 0);
}

/** How much of a need builds up per guest per month and over a whole visit (MAX_STAY), in need points. */
export function needPerMonth(need: Need): number {
  return TUNING.NEED_RATE[need] * M;
}

// ---------- buildings ----------

/** A building standing in an empty world `age` months after it was built — for the game's own price formulas. */
function standIn(def: BuildingDef, age: number): { world: World; b: Building } {
  const world = { time: age * M, version: -1 - Math.round(age * 1000), buildings: new Map() } as unknown as World;
  const b = { id: -1 - BUILDINGS.indexOf(def), def, x: 0, y: 0, rot: 0, built: 0 } as unknown as Building;
  return { world, b };
}

export function fair(def: BuildingDef, age: number): number {
  const { world, b } = standIn(def, age);
  return fairPrice(world, b);
}

/** Seconds from one departure of a ride to the next when there is always a line (loading, ride, getting off). */
export function rideCycle(def: BuildingDef): number {
  if (def.stepLoad) {
    // A wheel loads and unloads one cabin at a time at the bottom place.
    const cabins = def.capacity / Math.max(1, def.cabinSeats);
    return def.duration + cabins * (TUNING.STEP_TURN_TIME + STEP_WALK_TIME) * 2;
  }
  // Riders who leave one by one during the run (spiral slide) don't hold up the next loading.
  return def.duration + TUNING.MIN_LOAD + RIDE_WALK_TIME * (def.release ? 1 : 2);
}

/** Fun a ride takes off a guest's "fun" need (Simulation `finishVisit`). */
export function funPerRide(def: BuildingDef): number {
  return Math.min(95, TUNING.RIDE_FUN_BASE + (def.ratings?.excitement ?? 0) * TUNING.RIDE_FUN_PER_EXCITEMENT);
}

/**
 * Breakdowns a month, by formula: between two inspections a ride loses `k × wear` reliability (k sessions); an
 * inspection gives back SERVICE_RESTORE of what was lost. In balance the loss right after an inspection is
 * L = (1 − r) · k · wear / r, and on average over the period L + k · wear / 2 (plus what age takes off the best
 * possible). A session breaks with (lost / 100) × BREAK_FACTOR. Repairs give back reliability too — not counted, so
 * this is a little on the high side.
 */
export function breakdownsPerMonth(def: BuildingDef, o: EconomyOptions): { perMonth: number; reliability: number } {
  const t = MAINTENANCE;
  const sessions = (M / rideCycle(def)) * o.load;
  const wear = (t.WEAR_BASE + (def.ratings?.intensity ?? 0) * t.WEAR_PER_INTENSITY) * (1 + o.age * t.AGE_WEAR);
  const best = o.age <= t.MAX_GRACE_MONTHS ? 100 : Math.max(t.MAX_MIN, 100 - (o.age - t.MAX_GRACE_MONTHS) * t.MAX_LOSS_PER_MONTH);
  const every = INSPECT_INTERVALS[o.inspect] ?? 0;
  let lost: number;
  if (every > 0) {
    const k = sessions * (every / M);
    const r = t.SERVICE_RESTORE;
    lost = ((1 - r) * k * wear) / r + (k * wear) / 2;
  } else lost = 100; // never inspected: worn down to nothing (repairs alone keep it barely going)
  const reliability = Math.max(0, best - lost);
  return { perMonth: ((100 - reliability) / 100) * t.BREAK_FACTOR * sessions, reliability };
}

export interface RideRow {
  id: string;
  cost: number;
  upkeep: number;
  excitement: number;
  intensity: number;
  nausea: number;
  /** Share of guests it suits, 0..1. */
  audience: number;
  capacity: number;
  cycle: number;
  /** Riders a month with a line all the time. */
  ridersMax: number;
  fairNew: number;
  fairAged: number;
  /** Money a month at full use / at the assumed load (fair price, at the assumed age). */
  revenueMax: number;
  revenue: number;
  net: number;
  /** Months to pay back the cost at the assumed load (null: never). */
  payback: number | null;
  fun: number;
  breakdowns: number;
  reliability: number;
  /** Seconds a month a mechanic spends on it (inspections + repairs, without walking). */
  mechanicSec: number;
}

export function rideRows(o: EconomyOptions = DEFAULT_OPTIONS): RideRow[] {
  return BUILDINGS.filter((d) => d.category === 'ride' && !d.hidden).map((d) => {
    const cycle = rideCycle(d);
    const ridersMax = (d.capacity * M) / cycle;
    const fairAged = fair(d, o.age);
    const revenueMax = ridersMax * fairAged;
    const revenue = revenueMax * o.load;
    const net = revenue - d.upkeep;
    const bd = breakdownsPerMonth(d, o);
    const every = INSPECT_INTERVALS[o.inspect] ?? 0;
    return {
      id: d.id,
      cost: d.cost,
      upkeep: d.upkeep,
      excitement: d.ratings?.excitement ?? 0,
      intensity: d.ratings?.intensity ?? 0,
      nausea: d.ratings?.nausea ?? 0,
      audience: audience(d.ratings?.intensity ?? 0),
      capacity: d.capacity,
      cycle: round(cycle, 1),
      ridersMax: Math.round(ridersMax),
      fairNew: fair(d, 0),
      fairAged,
      revenueMax: Math.round(revenueMax),
      revenue: Math.round(revenue),
      net: Math.round(net),
      payback: net > 0 ? round(d.cost / net, 1) : null,
      fun: round(funPerRide(d), 1),
      breakdowns: round(bd.perMonth, 2),
      reliability: Math.round(bd.reliability),
      mechanicSec: Math.round((every > 0 ? (M / every) * INSPECT_TIME : 0) + bd.perMonth * REPAIR_TIME),
    };
  });
}

/** The need a stall or facility mainly serves, and by how much (null: items — balloons, maps, cash…). */
function mainNeed(def: BuildingDef): { need: Need; amount: number } | null {
  let best: { need: Need; amount: number } | null = null;
  for (const n of NEEDS) {
    const a = def.satisfies?.[n] ?? 0;
    if (a > 0 && (!best || a > best.amount)) best = { need: n, amount: a };
  }
  return best;
}

export interface ShopRow {
  id: string;
  cost: number;
  upkeep: number;
  price: number;
  goods: number;
  margin: number;
  capacity: number;
  /** Sales a month with someone always at the counter. */
  salesMax: number;
  need: Need | null;
  amount: number;
  /** Purchases one guest needs a month (from how fast the need grows); null for items. */
  perGuest: number | null;
  /** Guests one stall can keep served. */
  guestsServed: number | null;
  /** Money a month serving `guestsPerStall` guests (or at the assumed load for items). */
  net: number;
  payback: number | null;
}

export function shopRows(o: EconomyOptions = DEFAULT_OPTIONS): ShopRow[] {
  return BUILDINGS.filter((d) => (d.category === 'shop' || d.category === 'facility') && !d.hidden).map((d) => {
    const salesMax = (d.capacity * M) / (d.duration + ENTER_TIME * 2);
    const main = mainNeed(d);
    const perGuest = main ? needPerMonth(main.need) / main.amount : null;
    const sales = perGuest ? Math.min(salesMax, perGuest * o.guestsPerStall) : salesMax * o.load;
    const margin = d.price - (d.goods ?? 0);
    const net = sales * margin - d.upkeep;
    return {
      id: d.id,
      cost: d.cost,
      upkeep: d.upkeep,
      price: d.price,
      goods: d.goods ?? 0,
      margin,
      capacity: d.capacity,
      salesMax: Math.round(salesMax),
      need: main?.need ?? null,
      amount: main?.amount ?? 0,
      perGuest: perGuest !== null ? round(perGuest, 2) : null,
      guestsServed: perGuest ? Math.round(salesMax / perGuest) : null,
      net: Math.round(net),
      payback: net > 0 ? round(d.cost / net, 1) : null,
    };
  });
}

// ---------- the park as a whole ----------

export interface ParkSummary {
  guestCap: number;
  averageMoney: number;
  /** Entrance fee guests accept without staying away (economy.feeTolerance: up to the rides' value for money). */
  feeAccepted: number;
  /** Rides a month all guests want / all rides can give at full use. */
  rideDemand: number;
  rideSupply: number;
  /** Per need: purchases a month all guests want / stalls can serve (one of each). */
  needs: { need: Need; demand: number; supply: number }[];
  /** Mechanics needed for all rides (work time only, walking not counted) and their wages. */
  mechanics: number;
}

/** One of each ride and stall (no decor): what such a park can take and what its guests want. */
export function parkSummary(o: EconomyOptions = DEFAULT_OPTIONS): ParkSummary {
  const rides = rideRows(o);
  const shops = shopRows(o);
  const seats = rides.reduce((s, r) => s + r.capacity, 0);
  const guestCap = Math.round(TUNING.GUESTS_BASE + seats * TUNING.GUESTS_PER_SEAT + shops.length * TUNING.GUESTS_PER_SHOP);
  const avgFun = rides.reduce((s, r) => s + r.fun, 0) / Math.max(1, rides.length);
  const valueForMoney = Math.round((rides.reduce((s, r) => s + r.fairAged, 0) / Math.max(1, rides.length)) * TUNING.VISIT_RIDES);
  const needs: ParkSummary['needs'] = [];
  for (const need of ['hunger', 'thirst', 'bladder'] as Need[]) {
    const serving = shops.filter((s) => s.need === need);
    const avgAmount = serving.reduce((s, r) => s + r.amount, 0) / Math.max(1, serving.length);
    needs.push({
      need,
      demand: Math.round(guestCap * (avgAmount ? needPerMonth(need) / avgAmount : 0)),
      supply: serving.reduce((s, r) => s + r.salesMax, 0),
    });
  }
  const mechanicSec = rides.reduce((s, r) => s + r.mechanicSec, 0);
  return {
    guestCap,
    averageMoney: Math.round(averageMoney()),
    feeAccepted: valueForMoney,
    rideDemand: Math.round(guestCap * (needPerMonth('fun') / avgFun)),
    rideSupply: rides.reduce((s, r) => s + r.ridersMax, 0),
    needs,
    mechanics: round(mechanicSec / M, 2),
  };
}

export { STAFF_WAGE };
