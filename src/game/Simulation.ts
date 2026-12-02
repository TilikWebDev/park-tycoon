import { footprint, NEEDS, type BuildingDef, type Item, type Need } from './buildings';
import { DAY_SECONDS, feeTolerance, willPay } from './economy';
import { awardVisitors, monthlyAwards, type AwardKind, type ParkStats } from './awards';
import { campaignRate, campaignVoucher, type Voucher } from './marketing';
import { fairPrice, rideRatings } from './ratings';
import { GRID_SIZE } from './config';
import { arrivalPath, BOOTH_X, BOOTH_Z, boothSide, departurePath, GATE_Z, LANE_X, pathLength, PAY_TIME, PAY_X } from './gate';
import { along, EASE_KEEP, EASE_MAX, EASE_STEP, GRAVITY, IN_AIR, type Body } from './bodies';
import { INSPECT_TIME, needsInspection, NEW_RELIABILITY, planStop, REPAIR_TIME, service, wearAndBreak } from './maintenance';
import { computeParkValue, type ParkValueParts } from './parkValue';
import { computeParkRating, visitChance, type ParkRatingParts } from './parkRating';
import { DARK, darkness } from './daynight';
import { findPath, strandRoute } from './pathfinding';
import { RAIN_VISITORS } from './weather';
import { SEASON_THIRST, SEASON_VISITORS } from './seasons';
import { BUILDING, EMPTY, PATH, PATH_ITEMS, QUEUE, RATING_HISTORY, STAFF_KINDS, turnOffset, type Building, type PathItem, type StaffKind, type World } from './World';

/**
 * arriving (road → ticket booth → gate) → idle → walking → queuing → entering → inside → exiting → idle;
 * tired guests: idle → walking (to a bench) → sitting → idle;
 * leaving (walks to the gate) → departing (down the road) → gone.
 * While entering/inside/exiting the guest logically stays on the access cell (`cell`) and holds `slot` in the building.
 */
export type GuestState =
  | 'arriving'
  | 'idle'
  | 'walking'
  | 'queuing'
  /** Gave up at a line (too expensive, waited too long, the ride broke): walks back along it to where they joined. */
  | 'unqueuing'
  | 'entering'
  | 'inside'
  | 'exiting'
  | 'sitting'
  | 'dancing'
  /** An angry guest smashing a bench / lamp / bin on their cell (Guest `vandalCell`, `vandalKind`). */
  | 'vandalizing'
  /** Stopped by a security guard, who talks them down (Guest `calmBy`). */
  | 'listening'
  | 'leaving'
  | 'departing'
  | 'gone';

/** Lost the ground on a ride that still stands there (moved by a cell): how far (cells) to look for free ground. */
const LAND_SEARCH = 6;

export interface Guest extends Body {
  id: number;
  /** Off the paths (the ground was lifted from under them): walking over the grass to a path (`strandStep`). */
  strand?: boolean;
  /** Walking back out of a line: where along it they started, their side offset there, the easing length. */
  qOut?: { q: number; side: number; blend: number } | null;
  /** Cell the guest stands on or is leaving. */
  cell: number;
  /** Cell the guest walks to; equals `cell` while standing. */
  next: number;
  /** 0..1 between `cell` and `next`. */
  progress: number;
  prevCell: number;
  /** Stack of cells to walk: pop() gives the next one. */
  route: number[];
  state: GuestState;
  /** Building the guest walks to, queues at or is in. */
  target: number | null;
  /** Seat/place index in the target building while entering/inside/exiting. */
  slot: number;
  timer: number;
  needs: Record<Need, number>;
  happiness: number;
  money: number;
  /** Cells per second. */
  speed: number;
  /** Children are smaller, slower, carry less money and don't go on roller coasters (height limit). */
  kid: boolean;
  /** Teenagers: a little smaller than adults, love thrill rides, come mostly at night, often with friends. */
  teen: boolean;
  /**
   * Elderly guests (RCT3 seniors): come by day, often as a couple; walk slowly, like gentle rides, tire sooner (benches
   * matter), bring more money and go home in the evening.
   */
  elder: boolean;
  /** Group the guest came with (a family, friends): the leader's id; 0 = alone. The leader's own id = leader. */
  group: number;
  /** Look: colors of shirt, pants, skin, hair, shoes. */
  shirt: number;
  pants: number;
  skin: number;
  hair: number;
  shoes: number;
  /** 0 short hair, 1 long hair, 2 bald, 3 cap. */
  hairStyle: number;
  /** Cap color (hairStyle 3). */
  cap: number;
  /** Balloon color, 0 = no balloon. */
  balloon: number;
  /** The entry ticket is paid (at the booth while arriving). */
  paid: boolean;
  /** Favourite intensity (0–10): rides much more intense are too scary, much less intense too boring. */
  thrill: number;
  /** 0..1: how well the guest stands motion sickness. */
  stomach: number;
  /** 0..100: current sickness from rides; at 85 the guest is sick. */
  nausea: number;
  /** In a queue: distance (cells) from the entrance along the line; the guest walks it down to their place. */
  qDist: number;
  /**
   * Seconds until the guest finishes the food/drink and has trash in hand; then they look for a bin for a while
   * (negative timer) and drop it on the path if none is near. NaN = no trash.
   */
  trash: number;
  /** Offset inside the cell so guests don't overlap, in cells. */
  offX: number;
  offY: number;
  /** Seconds before the guest looks for a building again after a failed search. */
  cooldown: number;
  age: number;
  lastVisited: number | null;
  /** Simulation time of the last emote (bubbles are rate-limited per guest). */
  emoteAt: number;
  /** Bench cell the guest walks to or sits on, -1 if none; `seat` = which seat on it while sitting. */
  bench: number;
  seat: number;
  /** Entertainer (worker id) the guest dances with while `dancing`, -1 if none. */
  danceWith: number;
  /** Has a park map (from an info kiosk): never gets lost. */
  map: boolean;
  /** Umbrella color (from an umbrella stall), 0 = none: keeps the guest dry in the rain. */
  umbrella: number;
  /** Bought a souvenir cap (wears it: `hairStyle` 3 in the stall's color). */
  souvenir: boolean;
  /** Already thought about a souvenir on the way home (asks once). */
  souvenirAsked: boolean;
  /** A marketing voucher (free / half-price entry, a free ride or snack), used once; missing in older saves. */
  voucher?: Voucher | null;
  /** Ride a marketing campaign sent the guest to: they head there first (RCT2 `guestHeadingToRideId`). */
  headTo?: number | null;
  /** Came because of a marketing campaign (counted on top of the park's usual crowd). */
  ad?: boolean;
  /**
   * Walking in to the seat / out of the ride: how long the way is (cells, the ride's model tells — `walkWay`), so it
   * is walked at the guest's own pace (RCT), not in a fixed time. Null until told (then the building's `way`).
   */
  wayLen?: number | null;
  /** What the guest paid for at the counter, given when served (a kiosk sells two things). */
  buy?: Item | null;
  /**
   * Finding the way by eye: the step after `next`, picked one step early so the walk can round the corner there
   * (walkPose); taken at `next` if it still fits. -1 / missing: none yet.
   */
  ahead?: number;
  /** Seconds left wandering lost (without a map, a far-away goal can't be found); 0 = not lost. */
  lost: number;
  /** Times the guest took cash from an ATM (at most ATM_VISITS). */
  withdrawals: number;
  /** Recent thoughts, newest last (the guest window lists them); `b` = building it is about, -1 if none. */
  thoughts: Thought[];
  /** Buildings visited (rides ridden, shops used), newest last; coins spent in the park (entry, tickets, food). */
  visited: number[];
  spent: number;
  /**
   * Buildings the guest knows of (ids): seen on the way (within SIGHT) or visited. Without a map a guest only goes
   * for what they know, like in RCT; with a map they know the whole park.
   */
  known: number[];
  /** The last cells walked (newest last): when exploring, the guest prefers ways not taken yet. */
  trail: number[];
  /** Finding the way by eye to a known but far building (no map): steps left before giving up lost; -1 = not. */
  steer: number;
  /** Vandalism: the cell and the item being smashed. */
  vandalCell: number;
  vandalKind: PathItem;
  /** Security guard (worker id) talking to the guest, -1 if none; when a guard last calmed them down. */
  calmBy: number;
  calmedAt: number;
}

export interface Thought {
  e: Emote;
  b: number;
  /** Simulation time it was (last) thought. */
  t: number;
}

/**
 * Vandalism (RCT): a guest in a bad mood (happiness under VANDAL_MOOD) stepping onto a path cell with a bench, a lamp
 * or a bin may smash it (VANDAL_CHANCE per such cell) — unless a security guard is within GUARD_RADIUS cells. Kids
 * and parents with kids don't. Smashing takes VANDAL_TIME seconds and lets off some steam (VANDAL_RELIEF).
 */
// v0.52 balance audit: 30 / 0.3 / 0.25 made a park without guards a wreck (sad guests 33 → 40 %).
export const VANDAL_MOOD = 22;
const VANDAL_CHANCE = 0.12;
export const VANDAL_TIME = 1.8;
const VANDAL_RELIEF = 6;
export const GUARD_RADIUS = 6;
/** Smashed things around a guest (within a cell) spoil the mood, a little a second. */
const VANDALISM_ANNOYANCE = 0.12;
/**
 * Security guard: walks the paths (their zone); seeing an angry guest (happiness under ANGRY_MOOD) within GUARD_SEE
 * cells, goes up to them and talks them down for TALK_TIME seconds: +CALM_JOY happiness, and no vandalism from them
 * for CALM_IMMUNITY seconds.
 */
const ANGRY_MOOD = 38;
const GUARD_SEE = 7;
export const TALK_TIME = 3;
const CALM_JOY = 18;
const CALM_IMMUNITY = 60;
/**
 * Mechanics' experience (RCT3: experienced staff work faster): an inspection gives XP_INSPECT, a repair XP_REPAIR;
 * reaching LEVEL_XP[k] makes the level k + 1 (1..5). Each level above the first is LEVEL_SPEEDUP faster.
 */
export const LEVEL_XP = [0, 6, 18, 40, 80];
const XP_INSPECT = 1;
const XP_REPAIR = 2;
const LEVEL_SPEEDUP = 0.15;

/** Level 1..5 for this much experience. */
export function staffLevel(xp: number): number {
  let level = 1;
  for (let k = 1; k < LEVEL_XP.length; k++) if (xp >= LEVEL_XP[k]) level = k + 1;
  return level;
}

/** How many times faster than a newcomer a mechanic with this experience works. */
export function mechanicSpeed(xp: number): number {
  return 1 + LEVEL_SPEEDUP * (staffLevel(xp) - 1);
}

/** A janitor repairs a smashed item in this many seconds (sweeping takes SWEEP_TIME). */
export const FIX_TIME = 3.5;

/** Every emote, for bit masks in thoughtCounts. */
const EMOTE_BITS: Emote[] = [
  'thrilled', 'happy', 'bored', 'scared', 'queasy', 'sick', 'yum', 'relief', 'expensive', 'waitTooLong', 'lineFull',
  'broken', 'dirty', 'hungry', 'thirsty', 'toilet', 'nothingToDo', 'leaving', 'scenery', 'tired', 'dark', 'picky',
  'lost', 'noCash', 'balloonGone', 'wet', 'angry', 'vandalism', 'calmed',
];

/** How many thoughts and visits a guest remembers for the guest window. */
const THOUGHTS_KEPT = 6;
const VISITS_KEPT = 8;

/**
 * A guest's reaction, shown as a short bubble over their head: how a ride or shop was, or what is wrong.
 * thrilled/happy/bored/scared/queasy — after a ride; yum/relief — after food / a toilet; the rest — problems.
 */
export type Emote =
  | 'thrilled' | 'happy' | 'bored' | 'scared' | 'queasy' | 'sick' | 'yum' | 'relief'
  | 'expensive' | 'waitTooLong' | 'lineFull' | 'broken' | 'dirty' | 'hungry' | 'thirsty' | 'toilet' | 'nothingToDo'
  | 'leaving' | 'scenery' | 'tired' | 'dark' | 'picky' | 'lost' | 'noCash' | 'balloonGone' | 'wet'
  /** Vandalism: smashing something; seeing smashed things; talked down by a security guard. */
  | 'angry' | 'vandalism' | 'calmed';

/** A balloon a guest let go of: floats up and away (the view draws it); x, y in cells, `age` in seconds. */
export interface LooseBalloon {
  x: number;
  y: number;
  color: number;
  age: number;
}
export const LOOSE_BALLOON_LIFE = 10;

/** Money earned somewhere in the park, for the "+N" popup. */
export interface IncomeEvent {
  x: number;
  y: number;
  amount: number;
}

/** The way to a stall's counter and back (cells) when the building has no `way` of its own. */
export const WAY_SHOP = 0.45;

/** The way (cells) in to a place in this building (`out`: back out of it). */
export function wayOf(def: BuildingDef, out: boolean): number {
  return def.way?.[out ? 1 : 0] ?? WAY_SHOP;
}


/** Need growth per second (0..100 scale). */
/**
 * Need growth per second (0..100 scale). Fun grows slower than it used to (1.2): guests also stroll, eat and sit,
 * like in tycoon games, instead of rushing to the next ride every half minute.
 */
// Slowed down with the walking pace (×0.75 when guests started to stroll instead of run, 2026-11-29).
// v0.54: hunger, thirst and the toilet ×0.6 — they came back every ~2.5 minutes, so a guest spent the visit in stall
// and toilet lines (38 % of the time queuing) and rode 1.1 times; RCT guests eat and drink a couple of times a visit.
// v0.54.8: ×0.85 with the slower walk (ways take longer; without it sad leavers went 13 % → 20 %).
const NEED_RATE: Record<Need, number> = { fun: 0.357, hunger: 0.17, thirst: 0.196, bladder: 0.196, rest: 0.289 };
/** Happiness lost per second for each need at 90 or more. */
const NEED_URGENT_ANNOYANCE = 0.7;
/** From this value a guest goes looking for a building that satisfies the need. */
const NEED_THRESHOLD: Record<Need, number> = { fun: 25, hunger: 55, thirst: 55, bladder: 65, rest: 60 };
/** Where a bench stands in its path cell (x offset from the cell center) and its seat top height; for drawing. */
export const BENCH_OFFSET = -0.36;
export const BENCH_SEAT_Y = 0.19;
/**
 * How much a need counts when it competes with others. Fun is wanted almost all the time (low threshold), so a
 * tired guest would never sit down: tiredness weighs more, like in tycoon games where tired guests look for a bench.
 */
const NEED_PRIORITY: Record<Need, number> = { fun: 1, hunger: 1, thirst: 1, bladder: 1, rest: 3 };
/** Bench: seconds a guest sits, tiredness and happiness change per second while sitting. */
const SIT_TIME = 10;
/** A group member standing by a sitting leader rests at this share of the sitting rate. */
const STANDING_REST = 0.5;
/** A group member walks at most this many cells to a free seat near the sitting leader. */
const GROUP_BENCH_REACH = 3;
const REST_PER_SECOND = 9;
const SIT_JOY = 0.25;
/** Tired guests (above this) walk slower. */
const TIRED_SLOW = 75;
const TIRED_SPEED = 0.7;
/** Seconds a guest stays before heading home. */
const MAX_STAY = 500;
/** Guest cap (see Simulation.guestCap) and how often a new one arrives: SPAWN_PER_RIDE / rides seconds, at least SPAWN_MIN. */
const GUESTS_BASE = 35;
// 2.5 (was 3): with 3 more guests came than the rides could take, lines were full and boredom turned guests sad
// (balance audit: "line full" was the most common complaint of the sad leavers).
// v0.54: 2.5 → 1.8 — rides got bigger (carousel 12, coaster 16…), the park would draw far more guests on that alone.
const GUESTS_PER_SEAT = 1.8;
const GUESTS_PER_SHOP = 4;
const SPAWN_PER_RIDE = 4;
const SPAWN_MIN = 0.4;
/** Seconds in a line before the wait starts to spoil the mood (rides, shops). */
const QUEUE_PATIENCE_RIDE = 25;
const QUEUE_PATIENCE_SHOP = 8;
/** Happiness after a ride: base + per point of excitement (a carousel ≈ +9, a coaster ≈ +24). */
const RIDE_JOY_BASE = 4;
const RIDE_JOY_PER_EXCITEMENT = 3;
/** Seconds a guest waits in a queue before giving up. */
const MAX_WAIT_SHOP = 25;
const MAX_WAIT_RIDE = 60;
/** Seconds between park rating updates; how fast ride downtime follows the broken state (per update). */
const RATING_PERIOD = 3;
const DOWNTIME_SMOOTHING = 0.08;
/** Minimum seconds between two minor emotes of one guest. */
const EMOTE_GAP = 12;
/** Happiness lost per second by a rider stuck on a ride stopped by an emergency. */
const STUCK_ANNOYANCE = 1.5;
/** Nausea (0..100; sick at 85) at which a guest goes to a first aid room they know of. */
const QUEASY_SEEK = 50;
/**
 * Nausea a ride adds per point of its nausea rating (× 1.2 − stomach), and how much wears off a second. v0.48: 16 and
 * 0.4 (was 12 and 1.2): before, nausea was gone in half a minute and nobody was ever sick — first aid had nothing to do.
 */
const NAUSEA_PER_RATING = 16;
const NAUSEA_FADE = 0.4;
/** From this nausea on a guest out on the paths may be sick: SICK_RATE a second at full nausea, less below. */
const SICK_FROM = 60;
const SICK_RATE = 0.1;
const NEED_EMOTE: Record<Need, Emote> = { fun: 'nothingToDo', hunger: 'hungry', thirst: 'thirsty', bladder: 'toilet', rest: 'tired' };
/** Seconds a guest with trash keeps looking for a bin before dropping it. */
const BIN_SEARCH = 10;
/** Scenery around a path: from SCENERY_MIN decor cells a guest gains happiness, the full SCENERY_JOY/s at SCENERY_FULL. */
const SCENERY_MIN = 2;
const SCENERY_FULL = 8;
const SCENERY_JOY = 0.25;
/**
 * Items. A balloon cheers its owner up a little all the time, until they let go of it (on average after
 * BALLOON_KEEP seconds). Guests notice an item stall within ITEM_SIGHT cells and sometimes buy on impulse
 * (chance per look-around; kids want balloons more).
 */
const BALLOON_JOY = 0.12;
const BALLOON_KEEP = 150;
const BALLOON_COLORS = [0xe84a5f, 0xffc93c, 0x4aa8e8, 0x6cc860, 0xa77bd6, 0xff8fc8];
const ITEM_SIGHT = 6;
const IMPULSE: Record<'balloon' | 'map' | 'souvenir', number> = { balloon: 0.05, map: 0.03, souvenir: 0.02 };
const KID_BALLOON = 3;
/**
 * Getting lost: a guest without a map heading for a goal more than LOST_FROM path cells away may lose the way
 * (chance grows with the distance, up to LOST_MAX), wanders for LOST_TIME seconds and loses happiness meanwhile.
 * A lost guest who sees an info kiosk within LOST_KIOSK_SIGHT cells goes and buys a map.
 */
/**
 * What a guest without a map knows (RCT): buildings within SIGHT cells are seen and remembered; the exact way is
 * taken only to a goal within SEE_WAY path cells, further away the guest finds the way by eye — giving up lost after
 * STEER_SLACK × the real distance + STEER_EXTRA steps, taking a random way at a junction with STEER_RANDOM.
 * Exploring, they prefer the last TRAIL_LEN cells not walked; with nothing known for a need they look again every
 * SEARCH_RECHECK seconds.
 */
const SIGHT = 9;
/** A signpost within SIGN_READ cells tells a passing guest about every ride and shop within SIGN_REACH of it. */
const SIGN_READ = 2.5;
const SIGN_REACH = 25;
const SEE_WAY = 14;
const STEER_SLACK = 2.5;
const STEER_EXTRA = 12;
const STEER_RANDOM = 0.15;
const TRAIL_LEN = 24;
const SEARCH_RECHECK = 2;
const LOST_TIME: [number, number] = [10, 18];
const LOST_ANNOYANCE = 0.4;
const LOST_KIOSK_SIGHT = 15;
/**
 * Maps, as in RCT (a kiosk by the gate is the classic advice): a guest who just came in (younger than MAP_NEW_AGE s)
 * and sees an info kiosk within MAP_NEW_SIGHT cells goes for a map with MAP_NEW_CHANCE per look-around; later on,
 * MAP_LATER_CHANCE when one is within ITEM_SIGHT. Walking right past a kiosk's door: MAP_PASS_CHANCE.
 */
const MAP_NEW_AGE = 90;
const MAP_NEW_SIGHT = 10;
const MAP_NEW_CHANCE = 0.5;
const MAP_LATER_CHANCE = 0.05;
const MAP_PASS_CHANCE = 0.35;
/**
 * Buying on the way (RCT): walking right past a shop's door, a guest buys if the need it serves is within PASS_EARLY
 * of the level that would send them looking for it (a hungry guest doesn't walk past a burger stall).
 */
const PASS_EARLY = 20;
/** How much a ride satisfies "fun": RIDE_FUN_BASE + RIDE_FUN_PER_EXCITEMENT × excitement (carousel ≈ 17, coaster ≈ 36). */
const RIDE_FUN_BASE = 8;
const RIDE_FUN_PER_EXCITEMENT = 3;
/**
 * Walking past a ride's line (RCT): a guest who would like it (to their taste, not just ridden, can pay, fun at
 * least RIDE_PASS_FUN) joins with RIDE_PASS_CHANCE if the line isn't more than RIDE_PASS_LINE full.
 */
const RIDE_PASS_FUN = 8;
const RIDE_PASS_CHANCE = 0.55;
const RIDE_PASS_LINE = 0.7;
/** Choosing a ride: the most exciting first; if no way there, the next ones (at most this many tries). */
const RIDE_TRIES = 3;
/** Campaign visitors still come while the park has fewer guests than its usual limit times this. */
const CAMPAIGN_CROWD = 1.25;
/** Awards look at what guests thought in the last this many seconds (RCT2: their fresh thoughts). */
const AWARD_THOUGHTS = 60;
/** Rides a visit is worth: guests ride ~5 times (scripts/visit.mjs 4.6; ride money ≈ 34 a visitor at ~7 a ride). */
const VISIT_RIDES = 5.5;
/**
 * Rain: guests out on the paths without an umbrella lose RAIN_ANNOYANCE happiness a second. They buy an umbrella at
 * a stall they can see within UMBRELLA_SIGHT cells (UMBRELLA_WANT chance per look-around in the rain, a little on
 * cloudy days just in case).
 */
/**
 * Souvenirs (as in the tycoons, mostly bought at the end of the day): a guest whose visit is over and who had a good
 * time (happiness ≥ SOUVENIR_MOOD) goes to a souvenir stall first with SOUVENIR_HOME chance, if one can be reached
 * — given SOUVENIR_GRACE more seconds for it. Passing a stall, a cheerful guest (≥ SOUVENIR_IMPULSE_MOOD) sometimes
 * buys one on impulse. The cap is worn, so happy visitors show in the crowd.
 */
const SOUVENIR_MOOD = 60;
const SOUVENIR_HOME = 0.6;
const SOUVENIR_GRACE = 60;
const SOUVENIR_IMPULSE_MOOD = 50;
const RAIN_ANNOYANCE = 0.2;
const UMBRELLA_SIGHT = 14;
const UMBRELLA_WANT = 0.6;
/** A wet guest walking somewhere thinks of an umbrella stall about every RAIN_RETHINK seconds. */
const RAIN_RETHINK = 3;
/** Chance that a wet guest who sees no umbrella stall says so, per RAIN_RETHINK look-around. */
const WET_SAY = 0.25;
/** A guest with less cash than this doesn't think of buying an umbrella (and doesn't complain about it). */
const UMBRELLA_MIN_CASH = 6;
const UMBRELLA_CLOUDY = 0.02;
const UMBRELLA_COLORS = [0x4a7fd6, 0xe84a5f, 0xffc93c, 0x6cc860, 0xa77bd6, 0x2b2b2b];
/** ATM: guests with less cash than LOW_CASH go to withdraw (at most ATM_VISITS times a visit), getting CASH coins. */
const LOW_CASH = 6;
const ATM_VISITS = 2;
const CASH: [number, number] = [20, 45];
/** Happiness lost per second on an unlit path at night. */
const DARK_ANNOYANCE = 0.2;
/** Happiness lost per second per point of dirt around a guest (litter, vomit). */
const DIRT_ANNOYANCE = 0.12;
/**
 * Dirt around a guest (own cell + half of the neighbours', World.dirtAt) from which they mind it. v0.54.2: was 2 and a
 * full bin counted as 2 — a guest passing any full bin complained "dirty" with bins all around (full bins were 2/3 of
 * what guests saw as dirt). RCT: 3 pieces of litter or vomit over the last tiles walked.
 */
const DIRT_MIN = 3;

/** A worker the player hired; walks the paths on their own. */
/** The people in the park as saved (inside SaveData `sim`). */
export interface SimSave {
  v: 1;
  t: number;
  n: number;
  wn: number;
  tv: number;
  sp: number;
  g: Guest[];
  w: Worker[];
  lb: LooseBalloon[];
}

export interface Worker extends Body {
  /** Off the paths, walking over the grass to one (as guests do, `strandStep`). */
  strand?: boolean;
  id: number;
  kind: StaffKind;
  cell: number;
  next: number;
  progress: number;
  prevCell: number;
  route: number[];
  /** Cell to work at (janitor: the cell to clean; mechanic: next to the ride) / headed to, or -1. */
  task: number;
  /** Mechanic: id of the ride to repair or inspect, or -1. */
  job: number;
  /** Seconds of work left (sweeping, repairing); > 0 while working. */
  work: number;
  /** Seconds until the next search for work (searching the whole park every frame would be wasteful). */
  think: number;
  /** Entertainer: id of the guest dancing face to face with the mascot during the show, -1 if none. */
  partner: number;
  speed: number;
  offX: number;
  offY: number;
  /** Work zone the worker was hired into (World `zones` id); 0 — the whole park. */
  zoneId: number;
  /** Work done, for the worker window: cells cleaned / rides inspected / shows given; a mechanic's repairs. */
  jobs: number;
  repairs: number;
  /** Mechanic's experience (an inspection +1, a repair +2): the level (staffLevel) makes them work faster. */
  xp: number;
}

/**
 * Janitors of the same zone (or all without one) share it out: its paths are split into one area per janitor
 * (clusters of path cells, recomputed every SHARE_REFRESH s or when the paths / the team change). Each cleans their
 * own area first (dirt nearer to their area's middle than to the others', give or take SHARE_SLACK cells) unless
 * other dirt is much closer. With nothing to do they stroll about as before: walking them back to the middle of
 * their area left fresh dirt unseen longer (balance audit: "dirty" complaints 43 % → 52 % of sad guests).
 */
const SHARE_SLACK = 2;
const SHARE_REFRESH = 30;
/** A worker whose zone has no path they can reach waits this long (s) before looking for a way in again. */
const ZONE_RETRY = 2;
/** A janitor takes dirt in their own area if it is at most this many cells further than the nearest dirt at all. */
const SHARE_DETOUR = 6;


/** Seconds a janitor sweeps one cell. */
export const SWEEP_TIME = 2;
/**
 * Entertainers (mascots): walk the paths, now and then stop and dance for a while. Guests within ENTERTAIN_RADIUS
 * cells cheer up (happiness per second), and guests waiting in a line nearby get less impatient.
 */
export const ENTERTAIN_RADIUS = 3;
const ENTERTAIN_JOY = 1.6;
const ENTERTAIN_PATIENCE = 0.6;
const SHOW_TIME: [number, number] = [6, 10];
const STROLL_TIME: [number, number] = [5, 9];
/**
 * During a show the mascot invites guests strolling past to dance: the nearest one becomes the partner and steps up
 * face to face, up to DANCERS_MAX more dance around within DANCE_RADIUS cells. Dancers cheer up faster than onlookers.
 */
export const DANCE_RADIUS = 1.8;
const DANCERS_MAX = 3;
const DANCE_JOY = 3;
const PARTNER_JOY = 4.5;
/** How far from the mascot the partner and the other dancers stand, cells; how fast they step there, cells/s. */
const PARTNER_GAP = 0.42;
const CIRCLE_GAP = 0.85;
const DANCE_STEP = 0.8;
/** Offsets inside the cell larger than this slowly come back (after dancing). */
const OFFSET_MAX = 0.22;
/** Walking back out of a line: on this side of it (cells), easing over within OUT_BLEND cells of where they started. */
const OUT_SIDE = 0.26;
const OUT_BLEND = 0.6;

/** Distance between guests standing in a line, cells; how many fit per queue tile. */
export const QUEUE_SPACING = 0.28;
const PER_TILE = 4;
/** Places in a line without queue tiles (guests wait at the entrance). */
const NO_QUEUE_PLACES = 8;
/** Seconds a step-loading wheel takes to turn by one place. */
const STEP_TURN_TIME = 0.5;
/** Getting out of a wheel's cabin: this far (cells) from it the rider is off, and the wheel may turn on. */
export const STEP_OFF = 0.6;
/** A slowish walking pace (cells/s) a wheel allows for each cabin when it sets its longest loading time. */
const WHEEL_PACE = 0.5;
/** A ride starts once at least half the seats are taken and MIN_LOAD passed, or MAX_LOAD after the first rider, or when full. */
const MIN_LOAD = 4;
const MAX_LOAD = 12;
/** "Wait for a full load" (Building `loadMode` 2): departs anyway after this many seconds with whoever is on. */
const FULL_LOAD_MAX = 30;
/** Before a ride has done two sessions, a cycle is guessed: the ride time plus this (loading, getting off). */
const CYCLE_GUESS_EXTRA = 12;

const SHIRTS = [0xe74c3c, 0x3498db, 0xf1c40f, 0x9b59b6, 0x1abc9c, 0xe67e22, 0xff6fa8, 0x2ecc71, 0xffffff, 0x34495e];
const PANTS = [0x2c3e50, 0x34495e, 0x1f4e79, 0x5d4037, 0x6d6d6d, 0x1b1b1b, 0x8d6e63];
const SKIN = [0xf5d0b0, 0xe8b48f, 0xc68c63, 0x9a6440, 0x6b4428];
const HAIR = [0x2b1d14, 0x5a3825, 0xc89b52, 0x1b1b1b, 0xa0522d, 0xd8d0c0];
const SHOES = [0x1b1b1b, 0x5d4037, 0xffffff, 0xc0392b, 0x2c3e50];
/** Share of guests that are children. */
/** Who arrives: share of families by day (one or two parents with one or two kids), teenagers by day / at night. */
export type GuestKind = 'adult' | 'kid' | 'teen' | 'elder';
const FAMILY_SHARE = 0.4;
const SECOND_PARENT = 0.45;
const TEEN_SHARE_DAY = 0.12;
const TEEN_SHARE_NIGHT = 0.6;
/** By day, this share of the other arrivals are elderly; they come as a couple this often. */
const ELDER_SHARE_DAY = 0.15;
const ELDER_COUPLE = 0.6;
/** Elderly guests get tired this many times faster than others. */
const ELDER_TIRING = 1.6;
const ELDER_HAIR = [0xd8d4cc, 0xbdbab4, 0xeeeae2, 0x9e9a94];
/** A park with no ride at least this intense draws only this share of the teenagers. */
const THRILL_RIDE = 3;
const TEEN_NO_THRILL = 0.2;
/** Teenagers come with a friend or two this often. */
const TEEN_GROUP = 0.5;
/** At night a family heads home on average after this many seconds (kids' bedtime). */
const FAMILY_BEDTIME = 40;
/** A group member stays within this many cells of the leader; they rejoin when further. */
const GROUP_GAP = 1.6;
/**
 * Walking pace, cells per second: an unhurried stroll (it used to be 1.2–1.8, guests looked like they were running).
 * Staff walk a little faster than guests.
 */
// A cell is about 3 m (a guest is ~0.57 of it tall): 0.6–0.8 cells/s ≈ 2 m/s, an easy walk. v0.54.8: it was
// 0.8–1.15 (≈ 3 m/s, a jog) — the user: "people walk far too fast". A slower stroll (0.45–0.6) was tried on the
// balance stand: every way takes longer, mood drains per second pile up — sad leavers 13 % → 23 %, profit −35 %.
const ADULT_SPEED: [number, number] = [0.6, 0.8];
const KID_SPEED: [number, number] = [0.52, 0.7];
const ELDER_SPEED: [number, number] = [0.4, 0.52];
const STAFF_SPEED: [number, number] = [0.65, 0.8];

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <T>(a: T[]) => a[(Math.random() * a.length) | 0];

/** Guests and ride cycles: spawning at the gate, needs, walking, queues, sessions, leaving. */
/** A ride more intense than a guest's taste + TOO_SCARY scares them off; one TOO_BORING below it bores them. */
const TOO_SCARY = 2.2;
const TOO_BORING = 6;

/** Money a guest brings and their favourite intensity (0–10), by kind: [min, max], uniform. */
/** Walking pace of each kind, cells a second (the economy model averages it). */
export const GUEST_SPEED: Record<GuestKind, [number, number]> = { kid: KID_SPEED, teen: ADULT_SPEED, elder: ELDER_SPEED, adult: ADULT_SPEED };
export const GUEST_MONEY: Record<GuestKind, [number, number]> = { kid: [20, 60], teen: [25, 70], elder: [60, 140], adult: [40, 120] };
// Kids like gentle rides; adults range from calm to thrill seekers.
export const GUEST_THRILL: Record<GuestKind, [number, number]> = { kid: [0.8, 3.2], teen: [4.5, 9.5], elder: [0.3, 2.8], adult: [1.5, 8.5] };

/**
 * The tuning numbers the economy model reads (src/dev/economy.ts, `npm run economy`), so its tables always match the
 * game. Read-only use: changing them here doesn't change the game.
 */
export const TUNING = {
  NEED_RATE, NEED_THRESHOLD, MAX_STAY, RIDE_FUN_BASE, RIDE_FUN_PER_EXCITEMENT, RIDE_JOY_BASE, RIDE_JOY_PER_EXCITEMENT,
  GUESTS_BASE, GUESTS_PER_SEAT, GUESTS_PER_SHOP, MIN_LOAD, MAX_LOAD, PER_TILE, NO_QUEUE_PLACES, STEP_TURN_TIME,
  MAX_WAIT_RIDE, MAX_WAIT_SHOP, FAMILY_SHARE, SECOND_PARENT, ELDER_SHARE_DAY, ELDER_COUPLE, TEEN_SHARE_DAY, TEEN_GROUP,
  VISIT_RIDES, TOO_SCARY, TOO_BORING,
} as const;

export class Simulation {
  readonly guests: Guest[] = [];
  readonly workers: Worker[] = [];
  totalVisitors = 0;
  /** Simulation time, seconds. */
  time = 0;
  /** Last time a guest couldn't find a building for the need. */
  readonly lastComplaint: Record<Need, number> = { fun: -1e9, hunger: -1e9, thirst: -1e9, bladder: -1e9, rest: -1e9 };
  /** Last time a guest refused to pay a price (ride, shop) or stayed away because of the entrance fee. */
  lastTooExpensive = -1e9;
  /** The building where a guest last refused the price (the notice names it). */
  lastExpensive: Building | null = null;
  /** Last time no ride matched a guest's taste (intensity), and sickness stats. */
  lastNoRideForMe = -1e9;
  lastSick = -1e9;
  lastQueueFull = -1e9;
  /** Visitors brought by marketing campaigns (for the balance audit). */
  campaignVisitors = 0;
  /** Month the awards were last judged in (-1: not yet — the first month change only starts counting). */
  private awardMonth = -1;
  /** Awards the park just got; the UI drains them to announce. */
  readonly awardEvents: AwardKind[] = [];
  /**
   * RCT's "queue full" flag: rides a guest walked up to and found the line full. Guests choosing a ride skip them until
   * someone gets into the line again, or the line has room for a tile's worth again (`updateRide`). Not saved.
   * v0.54.8: only joining cleared it — a ride off the main paths, which nobody passed by, stayed "full" with an empty
   * line for good, and nobody went there (the user's spiral slide and haunted house).
   */
  private readonly queueFull = new Set<number>();
  /** Guests turned away by a full ride line lately: [time, ride id], oldest first (the player's notice counts them). */
  private readonly turnedAway: [number, number][] = [];
  /** Last time a guest was put off by a dirty path / by an unlit path at night. */
  lastDirty = -1e9;
  lastDark = -1e9;
  sickCount = 0;
  lastFeeTooHigh = -1e9;
  /** Last time a would-be visitor stayed away because of the park rating. */
  lastLowRating = -1e9;
  /** Breakdown of the park rating at the last update (the park window shows it). */
  ratingParts: ParkRatingParts | null = null;
  valueParts: ParkValueParts | null = null;
  private ratingTimer = 0;
  private ratingDay = -1;
  /** Last ride that broke down, and how many breakdowns so far (the UI shows a toast for each new one). */
  lastBreakdown: Building | null = null;
  breakdownCount = 0;
  /** Last time a queuing guest gave up because the ride broke down. */
  lastBrokenQueue = -1e9;
  /** Last time a guest got wet in the rain (notices). */
  lastWet = -1e9;
  /** Last time a guest got lost / left for lack of cash (notices). */
  lastLost = -1e9;
  lastNoCash = -1e9;
  /** Balloons let go of, floating away. */
  readonly looseBalloons: LooseBalloon[] = [];
  /** Income since the last read; the view drains it to show popups. */
  readonly income: IncomeEvent[] = [];
  /** Smashed items and repairs since the view last looked (debris and sparkles), then cleared by the view. */
  readonly vandalEvents: { cell: number; kind: PathItem }[] = [];
  readonly repairEvents: { cell: number }[] = [];
  /** Mechanics who just reached a new level: the view shows a star over them, the UI a toast (each clears its own). */
  readonly levelUps: { worker: number; level: number }[] = [];
  readonly levelUpToasts: { worker: number; level: number }[] = [];
  /** Rides just refurbished (the view shows a puff and sparkles). */
  readonly refurbished: number[] = [];
  /** Last time something was smashed, and last time a guest was upset by smashed things (warnings). */
  lastVandalism = -1e9;
  lastVandalized = -1e9;
  vandalCount = 0;
  /** Guest reactions since the last read; the view drains them to show bubbles. */
  readonly emotes: { guest: number; emote: Emote }[] = [];

  private readonly byId = new Map<number, Guest>();
  private nextId = 1;
  private spawnTimer = 2;

  constructor(private readonly world: World) {}

  // ---------- saving: the people in the park, so a loaded park goes on as it stopped ----------

  /** Guests, staff and the clocks (goes into the save's `sim`; buildings keep their own live state). */
  serialize(): SimSave {
    return {
      v: 1,
      t: this.time,
      n: this.nextId,
      wn: this.nextWorkerId,
      tv: this.totalVisitors,
      sp: this.spawnTimer,
      // NaN (no trash) doesn't survive JSON: it is written as null and read back as NaN.
      g: this.guests.filter((g) => g.state !== 'gone'),
      w: this.workers,
      lb: this.looseBalloons,
    };
  }

  /**
   * Brings back the people from a save (call right after `world.load`). Anything that no longer fits the park — a
   * guest bound for a building that is gone, a seat or a place in line nobody holds — is set straight, so nobody
   * gets stuck. Unknown data is ignored: the park then simply starts empty, as before v6.
   */
  load(raw: unknown): void {
    const d = raw as Partial<SimSave> | null;
    if (!d || d.v !== 1 || !Array.isArray(d.g)) return;
    const world = this.world;
    const cells = world.cells.length;
    // Fresh guest as a template: a field missing in the save gets a sane value.
    const ids = this.nextId;
    const template = this.newGuest('adult');
    this.nextId = ids;
    for (const sg of d.g) {
      if (!sg || typeof sg.id !== 'number' || this.byId.has(sg.id)) continue;
      const g: Guest = { ...template, ...sg, needs: { ...template.needs, ...sg.needs } };
      if (g.trash === null || typeof g.trash !== 'number') g.trash = NaN;
      if (!Array.isArray(g.route)) g.route = [];
      // Saved before v0.54.8 (guests jogged at up to 1.15 cells/s): down to the walking pace of now.
      if (g.speed > ADULT_SPEED[1]) g.speed *= 0.7;
      if (!Array.isArray(g.thoughts)) g.thoughts = [];
      if (!Array.isArray(g.visited)) g.visited = [];
      if (!(g.cell >= 0 && g.cell < cells)) g.cell = world.entrance;
      if (!(g.next >= 0 && g.next < cells)) g.next = g.cell;
      this.guests.push(g);
      this.byId.set(g.id, g);
    }
    for (const sw of Array.isArray(d.w) ? d.w : []) {
      if (!sw || typeof sw.id !== 'number' || !STAFF_KINDS.includes(sw.kind)) continue;
      // Saves before patrol zones (v0.50): the whole park.
      if (sw.speed > STAFF_SPEED[1]) sw.speed *= 0.73; // saved before v0.54.8: faster staff
      const w: Worker = { ...sw, route: Array.isArray(sw.route) ? sw.route : [], zoneId: world.zones.some((z) => z.id === sw.zoneId) ? sw.zoneId : 0, jobs: +sw.jobs || 0, repairs: +sw.repairs || 0, xp: typeof sw.xp === 'number' ? sw.xp : (+sw.jobs || 0) + 2 * (+sw.repairs || 0) };
      if (!(w.cell >= 0 && w.cell < cells)) w.cell = w.next = w.prevCell = world.entrance;
      this.workers.push(w);
    }
    for (const lb of Array.isArray(d.lb) ? d.lb : []) if (lb && typeof lb.x === 'number') this.looseBalloons.push(lb);
    this.time = +d.t! || 0;
    this.nextId = Math.max(+d.n! || 1, ...this.guests.map((g) => g.id + 1), 1);
    this.nextWorkerId = Math.max(+d.wn! || 1, ...this.workers.map((w) => w.id + 1), 1);
    this.totalVisitors = Math.max(0, +d.tv! || 0);
    this.spawnTimer = +d.sp! || 2;

    // Set straight what doesn't match: buildings hold only guests that are theirs, guests only buildings that exist.
    const busy: GuestState[] = ['queuing', 'entering', 'inside', 'exiting'];
    for (const b of world.buildings.values()) {
      b.queue = b.queue.filter((id) => this.byId.get(id)?.target === b.id && this.byId.get(id)?.state === 'queuing');
      b.slots = b.slots.map((id, k) => {
        const g = this.byId.get(id);
        return g && g.target === b.id && g.slot === k && busy.includes(g.state) ? id : 0;
      });
    }
    for (const g of this.guests) {
      const b = g.target !== null ? world.buildings.get(g.target) : undefined;
      if (g.target !== null && !b) {
        g.target = null;
        if (g.state !== 'arriving' && g.state !== 'leaving' && g.state !== 'departing') {
          g.state = 'idle';
          g.route = [];
          g.next = g.cell;
          g.progress = 0;
        }
      } else if (b && (g.state === 'entering' || g.state === 'inside') && b.slots[g.slot] !== g.id) {
        this.toIdle(g);
      } else if (b && g.state === 'queuing' && !b.queue.includes(g.id)) {
        this.toIdle(g);
      }
      // Benches remember who sits on them only while the game runs: take the seats again.
      if (g.state === 'sitting' && g.bench >= 0 && g.seat >= 0 && world.benches[g.bench]) world.takeSeat(g.bench, g.seat);
      else if (g.state === 'sitting') {
        g.bench = g.seat = -1;
        this.toIdle(g);
      } else if (g.seat >= 0) g.seat = -1;
      // A guest standing off the paths (a path was removed): finds the way over the grass again (`strandStep`).
      const c = world.cells[g.cell];
      if (g.state !== 'arriving' && g.state !== 'departing' && !busy.includes(g.state) && c !== PATH && c !== QUEUE) {
        g.next = g.prevCell = g.cell;
        g.route = [];
        g.progress = 0;
        g.strand = false;
        g.state = 'idle';
      }
    }
    // Groups whose leader is gone go on alone.
    for (const g of this.guests) if (g.group && !this.byId.has(g.group)) g.group = 0;
  }

  update(dt: number): void {
    dt = Math.min(dt, 0.1);
    this.time += dt;
    this.world.advanceTime(dt);
    // A new month: the park's awards are judged (RCT2: once a month).
    if (this.world.month !== this.awardMonth) {
      if (this.awardMonth >= 0) this.judgeAwards();
      this.awardMonth = this.world.month;
    }
    this.spawn(dt);
    // Riders walking out of a ride (their seat already free), by ride.
    this.walkingOut.clear();
    for (const g of this.guests) {
      if (g.state !== 'exiting' || g.target === null) continue;
      const list = this.walkingOut.get(g.target);
      if (list) list.push(g);
      else this.walkingOut.set(g.target, [g]);
    }
    for (const b of this.world.buildings.values()) if (b.def.category === 'ride') this.updateRide(b, dt);
    for (const g of this.guests) {
      this.updateGuest(g, dt);
      this.locateGuest(g);
    }
    this.syncWorkers();
    for (const w of this.workers) {
      this.updateWorker(w, dt);
      this.locateWorker(w);
    }
    this.updateRating(dt);
    for (const lb of this.looseBalloons) lb.age += dt;
    while (this.looseBalloons.length && this.looseBalloons[0].age > LOOSE_BALLOON_LIFE) this.looseBalloons.shift();
    let j = 0;
    for (const g of this.guests) {
      if (g.state !== 'gone') this.guests[j++] = g;
      else this.byId.delete(g.id);
    }
    this.guests.length = j;
  }

  /**
   * Every RATING_PERIOD seconds: ride downtime averages and the park rating; once a game day the rating goes into
   * the history for the graph.
   */
  private updateRating(dt: number): void {
    this.ratingTimer -= dt;
    if (this.ratingTimer > 0) return;
    this.ratingTimer = RATING_PERIOD;
    const w = this.world;
    for (const b of w.buildings.values()) {
      if (b.def.category === 'ride') b.downtime += ((b.phase === 'broken' ? 100 : 0) - b.downtime) * DOWNTIME_SMOOTHING;
    }
    let count = 0;
    let happy = 0;
    for (const g of this.guests) {
      // Guests inside the park (not in the passage or at the booth).
      if (g.state === 'arriving' || g.state === 'departing' || g.state === 'gone') continue;
      count++;
      if (g.happiness > 50) happy++;
    }
    const { total, parts } = computeParkRating(w, { count, happy });
    w.parkRating = total;
    this.ratingParts = parts;
    this.valueParts = computeParkValue(w, count);
    w.parkValue = this.valueParts.total;
    const day = Math.floor(w.time / DAY_SECONDS);
    if (day !== this.ratingDay) {
      this.ratingDay = day;
      w.ratingHistory.push(total);
      if (w.ratingHistory.length > RATING_HISTORY) w.ratingHistory.shift();
      w.valueHistory.push(w.parkValue);
      if (w.valueHistory.length > RATING_HISTORY) w.valueHistory.shift();
    }
  }

  /** Share of would-be visitors that actually come, from the park rating (0..1). */
  visitChance(): number {
    return visitChance(this.world.parkRating);
  }

  /**
   * How many guests in the park had each thought in the last `seconds` (each guest counted once per thought), and
   * how many guests there are. Notices use it the tycoon way: a problem is reported when a noticeable share of
   * guests think it, not when one guest does.
   */
  thoughtCounts(seconds = 30): { counts: Map<Emote, number>; guests: number } {
    const counts = new Map<Emote, number>();
    let guests = 0;
    for (const g of this.guests) {
      if (g.state === 'arriving' || g.state === 'departing' || g.state === 'gone') continue;
      guests++;
      let seen = 0;
      for (const th of g.thoughts) {
        if (this.time - th.t > seconds) continue;
        const bit = 1 << EMOTE_BITS.indexOf(th.e);
        if (seen & bit) continue;
        seen |= bit;
        counts.set(th.e, (counts.get(th.e) ?? 0) + 1);
      }
    }
    return { counts, guests };
  }

  guest(id: number): Guest | undefined {
    return this.byId.get(id);
  }

  averageHappiness(): number {
    if (!this.guests.length) return 0;
    let sum = 0;
    for (const g of this.guests) sum += g.happiness;
    return sum / this.guests.length;
  }

  /** 0..1 progress of the running session, or null if the ride doesn't run now. */
  rideProgress(b: Building): number | null {
    // An emergency stop freezes the ride where it is (the session goes on after the repair).
    const frozen = b.phase === 'broken' && b.breakdown === 'stop';
    return b.phase === 'running' || b.phase === 'testing' || frozen ? Math.min(1, b.phaseTime / b.def.duration) : null;
  }

  /** Guest position on the path in cell units (x, y = grid column, row; fractional). */
  position(g: Guest, out: { x: number; y: number }): { x: number; y: number } {
    if (g.px !== undefined) {
      out.x = g.px;
      out.y = g.pz!;
      return out;
    }
    return this.cellPos(g, out);
  }

  /** Where the guest's tile-and-step puts them (cell centres, the step, their own offset). */
  private cellPos(g: Guest | Worker, out: { x: number; y: number }): { x: number; y: number } {
    const ax = g.cell % GRID_SIZE;
    const ay = (g.cell / GRID_SIZE) | 0;
    const bx = g.next % GRID_SIZE;
    const by = (g.next / GRID_SIZE) | 0;
    out.x = ax + (bx - ax) * g.progress + 0.5 + g.offX;
    out.y = ay + (by - ay) * g.progress + 0.5 + g.offY;
    return out;
  }

  /**
   * Where a walker is drawn and which way they face, rounding the corners (RCT guests cut the corner of a turn instead
   * of walking to the middle of the tile and turning on the spot). Around each tile the walker follows a curve from
   * the middle of the edge they came in by, past the tile's centre, to the middle of the edge they leave by
   * (quadratic Bézier; on a straight it is the plain line at the same speed). The second half of a step is the start
   * of the next tile's curve, so the two meet without a jump. Logic keeps using `position` (tile centres).
   * `after` = the tile after `next` (the route's next step), or -1 if unknown — then the way goes straight on.
   */
  walkPose(prev: number, cell: number, next: number, after: number, t: number, out: { x: number; y: number; dx: number; dy: number }): void {
    const xy = (c: number) => [c % GRID_SIZE, (c / GRID_SIZE) | 0];
    const [cx, cy] = xy(cell);
    const [nx, ny] = xy(next);
    // The tile before / after when there is no real neighbour (start of a walk, end of a route, a jump): straight on.
    const adj = (a: number, b: number) => a >= 0 && Math.abs((a % GRID_SIZE) - (b % GRID_SIZE)) + Math.abs(((a / GRID_SIZE) | 0) - ((b / GRID_SIZE) | 0)) === 1;
    const [px, py] = adj(prev, cell) && prev !== next ? xy(prev) : [2 * cx - nx, 2 * cy - ny];
    const [ax, ay] = adj(after, next) && after !== cell ? xy(after) : [2 * nx - cx, 2 * ny - cy];
    // Curve around `cell` (first half of the step) or around `next` (second half).
    let p0x: number, p0y: number, p1x: number, p1y: number, p2x: number, p2y: number, u: number;
    if (t < 0.5) {
      [p0x, p0y, p1x, p1y, p2x, p2y, u] = [(px + cx) / 2, (py + cy) / 2, cx, cy, (cx + nx) / 2, (cy + ny) / 2, t + 0.5];
    } else {
      [p0x, p0y, p1x, p1y, p2x, p2y, u] = [(cx + nx) / 2, (cy + ny) / 2, nx, ny, (nx + ax) / 2, (ny + ay) / 2, t - 0.5];
    }
    const a = (1 - u) * (1 - u);
    const b = 2 * (1 - u) * u;
    const c = u * u;
    out.x = a * p0x + b * p1x + c * p2x + 0.5;
    out.y = a * p0y + b * p1y + c * p2y + 0.5;
    out.dx = 2 * (1 - u) * (p1x - p0x) + 2 * u * (p2x - p1x);
    out.dy = 2 * (1 - u) * (p1y - p0y) + 2 * u * (p2y - p1y);
  }

  private center(b: Building): { x: number; y: number } {
    const f = footprint(b.def, b.rot);
    return { x: b.x + f.w / 2, y: b.y + f.h / 2 };
  }

  /**
   * How many guests the park draws at most: every ride brings GUESTS_PER_SEAT per seat (what its line can carry),
   * every shop or facility a few more (tycoon style: the park rating decides how many of them actually come).
   */
  guestCap(seats: number, others: number): number {
    return GUESTS_BASE + seats * GUESTS_PER_SEAT + others * GUESTS_PER_SHOP;
  }

  /** What the park's rides are worth to visitors (sum of their default tickets): sets the entrance fee they accept. */
  /**
   * What the park's rides are worth to a visitor, after RCT2 `calculateTotalRideValueForMoney`: each working ride's
   * fair price (its "value"), less its ticket when rides are paid for. RCT adds them all up (× 2) — its guests ride
   * a dozen and more rides a visit; here a visit is about VISIT_RIDES rides, so the worth is that many rides at the
   * average value. An entrance fee above it keeps visitors away (economy.feeTolerance).
   * v0.54.4: with RCT's plain sum (~94 for the audit park) a fee of 50 lost nobody and earned +78 % over paid rides;
   * capped by that sum, a young park (one ride: worth 10) could only ask a third of what its guests paid for rides.
   */
  valueForMoney(): number {
    let sum = 0;
    let n = 0;
    for (const b of this.world.buildings.values()) {
      if (b.def.category !== 'ride' || !b.tested) continue;
      // A broken-down ride is worth nothing until it's fixed (RCT2), but still counts among the rides: one breakdown
      // takes its share off, it doesn't swing the average.
      n++;
      if (b.phase === 'broken') continue;
      const value = fairPrice(this.world, b) - this.world.ticket(b);
      if (value > 0) sum += value;
    }
    return n ? Math.round((sum / n) * VISIT_RIDES) : 0;
  }

  private spawn(dt: number): void {
    let rides = 0;
    let seats = 0;
    let others = 0;
    for (const b of this.world.buildings.values()) {
      if (b.def.category === 'ride') {
        rides++;
        seats += b.def.capacity;
      } else if (b.def.category !== 'decor') others++;
    }
    if (!rides) return;
    this.spawnCampaigns(dt, Math.round(this.guestCap(seats, others) * CAMPAIGN_CROWD));
    this.spawnTimer -= dt;
    if (this.spawnTimer > 0) return;
    this.spawnTimer = Math.max(SPAWN_MIN, SPAWN_PER_RIDE / rides) * rand(0.6, 1.4);
    // Campaign visitors come on top of the usual crowd (RCT2): they don't take its places.
    const usual = this.guests.length - this.adGuests();
    if (usual >= this.guestCap(seats, others)) return;
    // A poor park rating keeps visitors away (tycoon style); the first ratings come a moment after opening.
    if (Math.random() > this.visitChance() * awardVisitors(this.world.awards)) {
      this.lastLowRating = this.time;
      return;
    }
    // Rain keeps part of the visitors at home.
    if (this.world.raining && Math.random() > RAIN_VISITORS) return;
    // An entrance fee above what the park's rides are worth to visitors keeps most of them away (RCT2).
    const fee = this.world.payEntry ? this.world.entranceFee : 0;
    if (fee > 0 && Math.random() > feeTolerance(fee, this.valueForMoney())) {
      this.lastFeeTooHigh = this.time;
      return;
    }
    // Fewer visitors out of season (most in summer, fewest in winter).
    if (Math.random() > SEASON_VISITORS[this.world.season]) return;
    // Who comes: by day families with children, at night mostly teenagers (often a few friends together) — if the
    // park has a thrill ride for them; a park of gentle rides draws few teenagers.
    const thrill = [...this.world.buildings.values()].some((b) => b.tested && (b.def.ratings?.intensity ?? 0) >= THRILL_RIDE);
    const night = darkness(this.world.time) >= DARK;
    let kinds: GuestKind[];
    if (!night && Math.random() < FAMILY_SHARE) {
      kinds = ['adult'];
      if (Math.random() < SECOND_PARENT) kinds.push('adult');
      for (let k = Math.random() < 0.5 ? 1 : 2; k > 0; k--) kinds.push('kid');
    } else if (!night && Math.random() < ELDER_SHARE_DAY) {
      kinds = Math.random() < ELDER_COUPLE ? ['elder', 'elder'] : ['elder'];
    } else if (Math.random() < (night ? TEEN_SHARE_NIGHT : TEEN_SHARE_DAY) * (thrill ? 1 : TEEN_NO_THRILL)) {
      kinds = Math.random() < TEEN_GROUP ? Array<GuestKind>(Math.random() < 0.5 ? 2 : 3).fill('teen') : ['teen'];
    } else kinds = ['adult'];
    if (usual + kinds.length > this.guestCap(seats, others)) return;
    const group = kinds.map((k) => this.newGuest(k));
    // Everyone pays the entry; a group that can't all afford it doesn't come.
    // Grown-ups pay the children's entry: the group comes if its money covers everyone's fee with some to spare.
    if (group.reduce((s, g) => s + g.money, 0) <= fee * group.length * 1.5 || group.some((g) => !g.kid && g.money <= fee)) return;
    if (group.length > 1) for (const g of group) g.group = group[0].id;
    for (const g of group) {
      this.guests.push(g);
      this.byId.set(g.id, g);
      this.totalVisitors++;
    }
  }

  /**
   * Marketing (RCT2 `generateGuestFromCampaign`): each running campaign brings its own visitors on top of the usual
   * flow, whatever the rating or the season — one at a time, with the campaign's voucher; ride campaigns send them to
   * the ride. Only up to `cap` guests in the park (the usual limit with some room on top).
   */
  private spawnCampaigns(dt: number, cap: number): void {
    const w = this.world;
    for (const c of w.campaigns) {
      const ride = c.b !== undefined ? w.buildings.get(c.b) : undefined;
      if (Math.random() >= campaignRate(c, w.payEntry ? w.entranceFee : 0, ride, ride ? w.ticket(ride) : 0) * dt) continue;
      if (this.guests.length >= cap) return;
      const g = this.newGuest('adult');
      const fee = w.payEntry ? w.entranceFee : 0;
      g.voucher = campaignVoucher(c);
      if (g.money <= (g.voucher?.k === 'entry' ? 0 : g.voucher?.k === 'half' ? fee / 2 : fee)) continue;
      if (ride) g.headTo = ride.id;
      this.guests.push(g);
      this.byId.set(g.id, g);
      this.totalVisitors++;
      this.campaignVisitors++;
      g.ad = true;
    }
  }

  /** What the park looks like this month for the awards (awards.ts), then the monthly award draw. */
  private judgeAwards(): void {
    const w = this.world;
    const { counts, guests } = this.thoughtCounts(AWARD_THOUGHTS);
    const food = [...w.buildings.values()].filter((b) => b.def.category === 'shop' && (b.def.satisfies.hunger || b.def.satisfies.thirst));
    const rides = [...w.buildings.values()].filter((b) => b.def.category === 'ride' && b.tested);
    const d = w.dirtStats();
    const stats: ParkStats = {
      guests,
      thoughts: (e) => counts.get(e as Emote) ?? 0,
      dirt: d.litter + d.vomit,
      payEntry: w.payEntry,
      fee: w.payEntry ? w.entranceFee : 0,
      worth: this.valueForMoney(),
      staff: { janitor: w.staffCount('janitor'), mechanic: w.staffCount('mechanic'), guard: w.staffCount('guard'), entertainer: w.staffCount('entertainer') },
      foodShops: food.length,
      foodKinds: new Set(food.map((b) => b.def.id)).size,
      toilets: [...w.buildings.values()].filter((b) => b.def.satisfies.bladder).length,
      rating: w.parkRating,
      rides: rides.length,
      coasters: rides.filter((b) => b.def.sub === 'coaster').length,
      gentle: rides.filter((b) => b.def.sub === 'gentle').length,
      broken: rides.filter((b) => b.phase === 'broken').length,
      empty: rides.filter((b) => !b.queue.length && !b.slots.some(Boolean)).length,
    };
    const k = monthlyAwards(w.awards, stats);
    if (k) {
      this.awardEvents.push(k);
      if (this.awardEvents.length > 8) this.awardEvents.shift();
    }
  }

  private adGuests(): number {
    let n = 0;
    for (const g of this.guests) if (g.ad) n++;
    return n;
  }

  private newGuest(kind: GuestKind): Guest {
    const e = this.world.entrance;
    const kid = kind === 'kid';
    const teen = kind === 'teen';
    const elder = kind === 'elder';
    const g: Guest = {
      id: this.nextId++,
      cell: e,
      next: e,
      progress: 0,
      prevCell: e,
      route: [],
      state: 'arriving',
      target: null,
      slot: -1,
      timer: 0,
      needs: { fun: rand(15, 40), hunger: rand(0, 40), thirst: rand(0, 40), bladder: rand(0, 30), rest: rand(0, 20) },
      happiness: 75,
      money: Math.round(rand(...GUEST_MONEY[kind])),
      speed: kid ? rand(...KID_SPEED) : elder ? rand(...ELDER_SPEED) : rand(...ADULT_SPEED),
      kid,
      teen,
      elder,
      group: 0,
      shirt: pick(SHIRTS),
      pants: pick(PANTS),
      skin: pick(SKIN),
      hair: elder ? pick(ELDER_HAIR) : pick(HAIR),
      shoes: pick(SHOES),
      hairStyle: kid || teen ? pick([0, 1, 3]) : elder ? pick([0, 0, 1, 2, 2]) : pick([0, 0, 1, 1, 2, 3]),
      cap: pick(SHIRTS),
      // Balloons are bought at a balloon stall; nobody brings one.
      balloon: 0,
      paid: false,
      // Kids like gentle rides; adults range from calm to thrill seekers.
      // The elderly like calm rides and have weaker stomachs.
      thrill: rand(...GUEST_THRILL[kind]),
      stomach: elder ? rand(0, 0.6) : rand(0, 1),
      nausea: 0,
      qDist: 0,
      trash: NaN,
      offX: rand(-0.22, 0.22),
      offY: rand(-0.22, 0.22),
      cooldown: 0,
      age: 0,
      lastVisited: null,
      emoteAt: -1e9,
      bench: -1,
      seat: -1,
      danceWith: -1,
      map: false,
      umbrella: 0,
      souvenir: false,
      souvenirAsked: false,
      lost: 0,
      withdrawals: 0,
      thoughts: [],
      visited: [],
      spent: 0,
      known: [],
      trail: [],
      steer: -1,
      vandalCell: -1,
      vandalKind: 'bench',
      calmBy: -1,
      calmedAt: -1e9,
    };
    return g;
  }

  // ---------- rides ----------

  // ---------- step loading (Ferris wheel): one place at the bottom at a time ----------

  /** Cabins of a step-loading ride. */
  private places(b: Building): number {
    return Math.round(b.def.capacity / b.def.cabinSeats);
  }

  /** The cabin a seat is in. */
  private placeOf(b: Building, slot: number): number {
    return Math.floor(slot / b.def.cabinSeats);
  }

  /** Seats of a cabin. */
  private seatsOf(b: Building, place: number): number[] {
    return Array.from({ length: b.def.cabinSeats }, (_, i) => place * b.def.cabinSeats + i);
  }

  /** Cabin at the bottom right now, or -1 while the wheel is turning. */
  bottomSlot(b: Building): number {
    if (Math.abs(b.turn - b.turnGoal) > 1e-3) return -1;
    const n = this.places(b);
    return ((Math.round(b.turn) % n) + n) % n;
  }

  /** Turns the wheel forward to the nearest cabin (after the bottom one) that matches `want`; false if none. */
  private turnTo(b: Building, want: (place: number) => boolean): boolean {
    const n = this.places(b);
    const now = Math.round(b.turn);
    for (let k = 1; k < n; k++) {
      if (want((((now + k) % n) + n) % n)) {
        b.turnGoal = now + k;
        return true;
      }
    }
    return false;
  }

  /**
   * Loading: when the guest at the bottom has sat down, bring the next empty place down. Unloading: when the bottom
   * place is empty, bring the next occupied one down.
   */
  private stepLoad(b: Building, riders: Guest[], dt: number): void {
    if (b.turn !== b.turnGoal) {
      b.turn = b.turnGoal > b.turn ? Math.min(b.turnGoal, b.turn + dt / STEP_TURN_TIME) : b.turnGoal;
      return;
    }
    const bottom = this.bottomSlot(b);
    // In the bottom cabin: riders getting in or sitting, and those getting out who haven't stepped off yet (RCT: the
    // car moves on once they are out on the platform — they walk to the exit on their own).
    const here = riders.filter((g) => this.placeOf(b, g.slot) === bottom && !this.steppedOff(g, b));
    const free = (p: number) => this.seatsOf(b, p).some((s) => b.slots[s] === 0);
    const taken = (p: number) => this.seatsOf(b, p).some((s) => b.slots[s] !== 0);
    // Riders still waiting up there to get off (the wheel broke at the end of a ride and was repaired meanwhile)
    // come down first, whatever the phase — otherwise they would block the wheel for good.
    // (Riders already sitting in the bottom cabin just ride round with it.)
    const waiting = riders.filter((g) => g.state === 'exiting' && b.slots[g.slot] === g.id && this.placeOf(b, g.slot) !== bottom);
    const busyHere = here.some((g) => g.state === 'entering' || g.state === 'exiting');
    if (waiting.length) {
      if (!busyHere) this.turnTo(b, (p) => waiting.some((g) => this.placeOf(b, g.slot) === p));
      return;
    }
    if (b.phase === 'loading') {
      // Everyone in the bottom cabin has sat down: on to the next cabin with a free seat once this one is full, or
      // nobody else is about to get in (the first in line isn't at the front yet).
      const front = b.queue.length ? this.byId.get(b.queue[0]) : undefined;
      const coming = !!front && front.qDist <= QUEUE_SPACING;
      if (b.phaseTime >= this.maxLoad(b)) return; // boarding is over: no more turning, the ride starts
      if (here.length && here.every((g) => g.state === 'inside') && (!free(bottom) || !coming)) this.turnTo(b, free);
    } else if ((b.phase === 'unloading' || b.phase === 'broken') && !here.length) this.turnTo(b, taken);
  }

  /** A rider walking out has stepped off the cabin onto the platform (STEP_OFF cells along their way out). */
  steppedOff(g: Guest, b: Building): boolean {
    return g.state === 'exiting' && b.slots[g.slot] !== g.id && (this.walkTimeOf(g, b) - g.timer) * g.speed >= STEP_OFF;
  }

  /** Seconds a loading ride waits at most before it departs with whoever is on (longer when it waits for a full load). */
  private maxLoad(b: Building): number {
    const base = b.loadMode === 2 ? FULL_LOAD_MAX : MAX_LOAD;
    if (!b.def.stepLoad) return base;
    // A wheel: long enough to bring every cabin down and let its riders walk in.
    const cabins = b.def.capacity / Math.max(1, b.def.cabinSeats);
    return Math.max(base, cabins * (STEP_TURN_TIME + wayOf(b.def, false) / WHEEL_PACE));
  }

  /** Guests walking out of each ride this tick (see updateRide `riders`). */
  private readonly walkingOut = new Map<number, Guest[]>();

  /** Per ride: when it last departed and a running average of the time from one departure to the next. */
  private readonly departures = new Map<number, { at: number; cycle: number }>();

  /**
   * Rides: about how many seconds the last guest in line waits (RCT shows the queue time in the ride window): the
   * loads ahead of them times a cycle — measured, or guessed until the ride has gone round twice. Null for others.
   */
  waitTime(b: Building): number | null {
    if (b.def.category !== 'ride') return null;
    const cycle = this.departures.get(b.id)?.cycle || b.def.duration + CYCLE_GUESS_EXTRA;
    return Math.round((b.queue.length / Math.max(1, b.def.capacity)) * cycle);
  }

  private updateRide(b: Building, dt: number): void {
    if (this.queueFull.has(b.id) && b.queue.length <= this.queuePlaces(b) - PER_TILE) this.queueFull.delete(b.id);
    // Stopped with riders on it: the session clock stands still until the repair.
    if (!(b.phase === 'broken' && b.breakdown === 'stop')) b.phaseTime += dt;
    // A place held by nobody (a guest who is gone, or who is somewhere else now) is free again: otherwise it stays
    // "taken" for good — a wheel cabin nobody can get into, a ride that never fills up.
    for (let k = 0; k < b.slots.length; k++) {
      const id = b.slots[k];
      if (!id) continue;
      const g = this.byId.get(id);
      if (!g || g.target !== b.id || g.slot !== k || !(g.state === 'entering' || g.state === 'inside' || g.state === 'exiting')) b.slots[k] = 0;
    }
    // Riders: in their seats, and those walking out (their seat is free already — RCT stations let the next riders in
    // while the last ones leave; the ride still waits for them before it goes again).
    const riders = b.slots.map((id) => this.byId.get(id)).filter((g): g is Guest => !!g && g.target === b.id);
    for (const g of this.walkingOut.get(b.id) ?? []) if (!riders.includes(g)) riders.push(g);
    // Refurbishing paid for: as soon as the last rider is off, the ride is like new — full reliability, no age (so
    // its fair price is back too), and a test run as after building.
    if (b.refurbish && !riders.length && b.phase !== 'running') {
      b.refurbish = false;
      b.reliability = NEW_RELIABILITY;
      b.built = this.world.time;
      b.inspected = this.world.time;
      b.downtime = 0;
      b.breakdown = '';
      b.stopAt = -1;
      b.phase = 'testing';
      b.phaseTime = 0;
      b.tested = false;
      this.unreachable.delete(b.id);
      this.refurbished.push(b.id);
      return;
    }
    // A wheel that broke down at the end of a ride still brings its riders down to get off (it would hold them at
    // the top until the repair otherwise).
    const lettingOff = b.phase === 'broken' && b.breakdown === 'worn' && riders.length > 0;
    if (b.def.stepLoad && (b.phase === 'loading' || b.phase === 'unloading' || lettingOff)) this.stepLoad(b, riders, dt);
    switch (b.phase) {
      case 'testing':
        // Empty test run of a new ride: afterwards its ratings are known and guests may board.
        if (b.phaseTime >= b.def.duration) {
          b.tested = true;
          b.phase = 'loading';
          b.phaseTime = 0;
        }
        break;
      case 'loading': {
        const seated = riders.filter((g) => g.state === 'inside').length;
        const boarding = riders.length - seated;
        // The load timer starts with the first new rider (not the last ones still walking out).
        if (!riders.some((g) => g.state !== 'exiting')) b.phaseTime = 0;
        const full = seated === b.def.capacity;
        // The player's setting (RCT "wait for … load"): go with anyone / half full / full only.
        const want = b.loadMode === 0 ? 1 : b.loadMode === 2 ? b.def.capacity : Math.ceil(b.def.capacity / 2);
        // A wheel boards cabin by cabin: while people are still waiting in line it goes on filling up (all the
        // others board at once, half a load for them is a matter of seconds).
        const enough = seated >= want && b.phaseTime >= MIN_LOAD && !(b.def.stepLoad && b.queue.length > 0);
        // A step-loading wheel doesn't start while it is still turning to the next place.
        const still = !b.def.stepLoad || b.turn === b.turnGoal;
        if (seated > 0 && boarding === 0 && still && (full || enough || b.phaseTime >= this.maxLoad(b))) {
          // How long a whole cycle takes (departure to departure), for the wait shown in the ride window.
          const last = this.departures.get(b.id);
          if (last) {
            const cycle = this.time - last.at;
            last.cycle = last.cycle ? last.cycle * 0.6 + cycle * 0.4 : cycle;
            last.at = this.time;
          } else this.departures.set(b.id, { at: this.time, cycle: 0 });
          b.phase = 'running';
          b.phaseTime = 0;
          // A worn ride may stop with an emergency somewhere in this session.
          b.stopAt = planStop(b, Math.random(), Math.random());
        }
        break;
      }
      case 'running': {
        if (b.stopAt >= 0 && b.phaseTime >= b.stopAt * b.def.duration) {
          // Emergency stop: everything freezes with the riders on it; a mechanic is called.
          b.stopAt = -1;
          this.breakDown(b, 'stop');
          for (const g of riders) if (g.state === 'inside') this.emote(g, 'broken', true, b);
          break;
        }
        // Rides that let riders off one by one (spiral slide): whoever is done goes on their way right away.
        const rel = b.def.release;
        if (rel) {
          const p = b.phaseTime / b.def.duration;
          for (const g of riders) if (g.state === 'inside' && p >= rel.first + g.slot * rel.gap + rel.time) this.finishVisit(g, b);
        }
        if (b.phaseTime >= b.def.duration) {
          // RCT station: the riders get off and the next ones get on at the same time (a wheel: cabin by cabin) —
          // straight on to loading; the ride leaves again once the last of the old riders is off (v0.55.11: all got
          // off first, then the next load walked in — with riders walking at their own pace that halved the rides).
          b.phase = 'loading';
          b.phaseTime = 0;
          for (const g of riders) if (g.state === 'inside') this.finishVisit(g, b);
          if (b.pending) {
            this.world.earn(b.pending, b);
            this.income.push({ ...this.center(b), amount: b.pending });
            b.pending = 0;
          }
          // Riders get off as usual; a broken ride then stands until a mechanic repairs it.
          if (wearAndBreak(this.world, b, Math.random())) this.breakDown(b, 'worn');
        }
        break;
      }
      case 'broken':
        break;
      case 'unloading':
        if (riders.length === 0) {
          b.phase = 'loading';
          b.phaseTime = 0;
        }
        break;
    }
  }

  // ---------- guests ----------

  private updateGuest(g: Guest, dt: number): void {
    if (g.state === 'arriving') return this.arriving(g, dt);
    if (g.state === 'departing') {
      g.timer += dt;
      if (g.timer >= this.outsideWays(g).depart) g.state = 'gone';
      return;
    }
    // What is under their feet (or let go by the ride): the one rule for everyone (bodies.ts).
    if (this.footing(g, dt)) return;
    g.age += dt;
    g.cooldown -= dt;
    const busy = g.state === 'entering' || g.state === 'inside' || g.state === 'exiting';
    if (!busy) {
      for (const n of NEEDS) {
        // Sitting on a bench is the one time a guest doesn't get more tired; waiting for a ride, they look forward
        // to it rather than get bored.
        if (n === 'rest' && (g.state === 'sitting' || this.restingWithGroup(g))) {
          // Standing by the group's leader on a bench (no free seat nearby): resting too, only slower.
          if (g.state !== 'sitting') g.needs.rest = Math.max(0, g.needs.rest - REST_PER_SECOND * STANDING_REST * dt);
          continue;
        }
        if (n === 'fun' && g.state === 'queuing' && this.queuingForRide(g)) continue;
        const rate = (n === 'thirst' ? NEED_RATE[n] * SEASON_THIRST[this.world.season] : NEED_RATE[n]) * (n === 'rest' && g.elder ? ELDER_TIRING : 1);
        g.needs[n] = Math.min(100, g.needs[n] + rate * dt);
        if (g.needs[n] >= 90) g.happiness -= NEED_URGENT_ANNOYANCE * dt;
      }
    }
    // Sickness wears off. A queasy guest may be sick any moment out on the paths (the queasier, the likelier), and
    // past the limit is sick for sure: vomit for the cleaners. A first aid room cures them before that.
    g.nausea = Math.max(0, g.nausea - NAUSEA_FADE * dt);
    const unwell = !busy && g.nausea >= SICK_FROM && Math.random() < SICK_RATE * ((g.nausea - SICK_FROM) / (100 - SICK_FROM)) * dt;
    if (g.nausea >= 85 || unwell) {
      g.nausea = 40;
      g.happiness -= 12;
      this.world.addVomit(g.cell);
      this.emote(g, 'sick', true);
      this.lastSick = this.time;
      this.sickCount++;
    }
    g.happiness = Math.max(0, Math.min(100, g.happiness));

    if (busy) {
      // (A ride that is gone or let go of them was dealt with by `footing`.)
      const b = this.world.buildings.get(g.target!)!;
      if (g.state === 'entering') this.entering(g, b, dt);
      else if (g.state === 'inside') this.inside(g, b, dt);
      else this.exiting(g, b, dt);
      return;
    }

    // Off the paths (`footing` put them on the grass): walk over it to the nearest path joined to the gate (RCT).
    // With no such path at all, they leave the park.
    if (g.strand) {
      const on = this.strandStep(g, g.speed, dt);
      if (on === null) g.state = 'gone';
      else if (on) {
        g.state = 'walking';
        this.relaxOffset(g, dt);
        return;
      } else {
        g.state = 'idle';
        g.route.length = 0;
      }
    }
    this.trashAndDirt(g, dt);
    this.carry(g, dt);
    const broke = g.money < 1 && !this.headingFor(g, 'cash');
    // Time to go home (a little later for a guest on the way to buy a souvenir).
    const homeTime = g.age > MAX_STAY + (this.headingFor(g, 'souvenir') ? SOUVENIR_GRACE : 0);
    // Families (the kids' bedtime) and the elderly go home in the evening; a group goes when its leader does.
    const homeAtNight = g.group === g.id ? this.hasKids(g) || g.elder : !g.group && g.elder;
    const bedtime = homeAtNight && darkness(this.world.time) >= DARK && Math.random() < dt / FAMILY_BEDTIME;
    const goHome = g.happiness <= 15 || broke || homeTime || bedtime;
    // Standing in a line: walk out of it first (leaving straight from the line made the guest pop up at its end, as
    // if they vanished); one walking out of a line finishes that, then goes.
    if (goHome && g.state === 'queuing') {
      const line = g.target !== null ? this.world.buildings.get(g.target) : undefined;
      if (line) return this.stepOutOfLine(g, line);
    }
    if (g.state !== 'leaving' && g.state !== 'unqueuing' && goHome) {
      // One of a group wants to go: the whole group goes (the others follow the leader out).
      if (g.group && g.group !== g.id) {
        const leader = this.byId.get(g.group);
        if (leader && (leader.state === 'idle' || leader.state === 'walking' || leader.state === 'sitting' || leader.state === 'dancing')) this.leave(leader);
      }
      // Out of cash: an ATM first, if there is one.
      if (g.happiness > 15 && !homeTime && this.goToAtm(g)) return;
      // A good day is over: a souvenir on the way out, if there is a stall.
      if (homeTime && !broke && this.goForSouvenir(g)) return;
      if (g.happiness <= 15) this.emote(g, 'leaving', true);
      else if (broke) {
        this.emote(g, 'noCash', true);
        this.lastNoCash = this.time;
      }
      this.leave(g);
      return;
    }

    switch (g.state) {
      case 'idle':
        this.decide(g);
        break;
      case 'walking':
      case 'leaving': {
        const from = g.cell;
        if (g.steer >= 0 && g.next === g.cell && !g.route.length) this.steerStep(g);
        if (g.state !== 'walking' && g.state !== 'leaving') break;
        const r = this.move(g, dt);
        if (g.cell !== from) this.stepped(g);
        // By eye: pick the step after the next one now, so the turn there is drawn as a curve.
        if (g.steer >= 0 && !g.route.length && g.next !== g.cell && (g.ahead ?? -1) < 0) g.ahead = this.steerChoice(g, g.next, g.cell);
        // Stepped onto a new cell: maybe a shop door is right here (buying on the way).
        if (g.state === 'walking' && g.cell !== from && this.tryVandalism(g)) break;
        if (g.state === 'walking' && g.cell !== from && g.bench < 0 && this.passBy(g)) break;
        if (r === 'blocked') {
          if (g.state === 'leaving') this.leave(g);
          else this.toIdle(g);
        } else if (r === 'arrived' && g.steer < 0) this.arrive(g); // finding the way by eye: one step done, not there yet
        break;
      }
      case 'queuing':
        this.queue(g, dt);
        break;
      case 'unqueuing':
        this.unqueue(g, dt);
        break;
      case 'sitting':
        this.sitting(g, dt);
        break;
      case 'dancing':
        this.dancing(g, dt);
        break;
      case 'vandalizing':
        this.vandalize(g, dt);
        break;
      case 'listening':
        // The guard ends it; if the guard is gone (fired), the guest walks on.
        g.timer -= dt;
        if (g.timer < -1 || !this.workers.some((w) => w.id === g.calmBy)) {
          g.calmBy = -1;
          this.toIdle(g);
        }
        break;
    }
    if (g.state !== 'dancing') this.relaxOffset(g, dt);
  }

  /** Dancing with a mascot: mood goes up; the partner steps up face to face; ends with the show. */
  private dancing(g: Guest, dt: number): void {
    const w = this.workers.find((o) => o.id === g.danceWith);
    if (!w || w.work <= 0) {
      this.emote(g, 'happy');
      this.rebase(g);
      return this.toIdle(g);
    }
    const partner = w.partner === g.id;
    g.happiness = Math.min(100, g.happiness + (partner ? PARTNER_JOY : DANCE_JOY) * dt);
    // Step into a circle round the mascot (the partner right in front), keeping the side the guest came from.
    const gap = partner ? PARTNER_GAP : CIRCLE_GAP;
    this.workerPosition(w, this.wpos);
    this.position(g, this.gpos);
    const dx = this.gpos.x - this.wpos.x;
    const dy = this.gpos.y - this.wpos.y;
    const d = Math.hypot(dx, dy) || 1;
    const tx = this.wpos.x + (dx / d) * gap;
    const ty = this.wpos.y + (dy / d) * gap;
    const ex = tx - this.gpos.x;
    const ey = ty - this.gpos.y;
    const e = Math.hypot(ex, ey);
    const k = e > 1e-4 ? Math.min(1, (DANCE_STEP * dt) / e) : 0;
    g.offX += ex * k;
    g.offY += ey * k;
  }

  /** After dancing: the guest belongs to the path cell they now stand on (offsets measured from its center). */
  private rebase(g: Guest): void {
    this.position(g, this.gpos);
    const c = Math.floor(this.gpos.y) * GRID_SIZE + Math.floor(this.gpos.x);
    if (c === g.cell || this.world.cells[c] !== PATH) return;
    g.cell = g.next = g.prevCell = c;
    g.offX = this.gpos.x - ((c % GRID_SIZE) + 0.5);
    g.offY = this.gpos.y - (((c / GRID_SIZE) | 0) + 0.5);
  }

  /** Offsets pushed past OFFSET_MAX (a guest stopped mid-step to dance) slowly come back. */
  // ---------- vandalism and security guards ----------

  /** A security guard (any, they deter wherever they are) within `radius` cells of the cell. */
  private guardNear(cell: number, radius: number): boolean {
    const x = cell % GRID_SIZE;
    const y = Math.floor(cell / GRID_SIZE);
    for (const w of this.workers) {
      if (w.kind !== 'guard') continue;
      this.workerPosition(w, this.wpos);
      if (Math.hypot(this.wpos.x - 0.5 - x, this.wpos.y - 0.5 - y) <= radius) return true;
    }
    return false;
  }

  /** Stepping onto a cell with a bench / lamp / bin: an angry guest may smash one (RCT vandalism). */
  private tryVandalism(g: Guest): boolean {
    if (g.kid || g.happiness >= VANDAL_MOOD || this.time - g.calmedAt < CALM_IMMUNITY) return false;
    // Parents with their kids don't.
    if (g.group && this.guests.some((o) => o.group === g.group && o.kid)) return false;
    const w = this.world;
    const c = g.cell;
    const items = PATH_ITEMS.filter((k) => (k === 'bin' ? w.bins : k === 'lamp' ? w.lamps : w.benches)[c] && !w.isBroken(k, c));
    if (!items.length || Math.random() >= VANDAL_CHANCE || this.guardNear(c, GUARD_RADIUS)) return false;
    this.toIdle(g);
    g.route = [];
    g.state = 'vandalizing';
    g.timer = VANDAL_TIME;
    g.vandalCell = c;
    g.vandalKind = pick(items);
    this.emote(g, 'angry', true);
    return true;
  }

  private vandalize(g: Guest, dt: number): void {
    const w = this.world;
    const arr = g.vandalKind === 'bin' ? w.bins : g.vandalKind === 'lamp' ? w.lamps : w.benches;
    // Taken away meanwhile, or a guard came up: nothing to smash after all.
    if (!arr[g.vandalCell] || w.isBroken(g.vandalKind, g.vandalCell) || this.guardNear(g.vandalCell, 2)) return this.toIdle(g);
    g.timer -= dt;
    if (g.timer > 0) return;
    w.breakItem(g.vandalKind, g.vandalCell);
    this.vandalEvents.push({ cell: g.vandalCell, kind: g.vandalKind });
    this.lastVandalism = this.time;
    this.vandalCount++;
    g.happiness = Math.min(100, g.happiness + VANDAL_RELIEF);
    this.toIdle(g);
    g.cooldown = 2;
  }

  /** A guest a guard would talk to: angry, out on the paths, not just calmed down. */
  private angry(g: Guest): boolean {
    return !g.kid && g.happiness < ANGRY_MOOD && (g.state === 'walking' || g.state === 'idle' || g.state === 'vandalizing') && this.time - g.calmedAt >= CALM_IMMUNITY;
  }

  /**
   * Security guard: patrols (their zone); sees an angry guest close by, walks up and talks them down (the guest
   * stops and listens); vandals don't smash anything near a guard.
   */
  private updateGuard(w: Worker, dt: number): void {
    const world = this.world;
    if (this.workerStranded(w, dt)) return;
    const target = w.job >= 0 ? this.byId.get(w.job) : undefined;
    // Talking someone down.
    if (w.work > 0) {
      w.work -= dt;
      if (!target || target.state !== 'listening' || target.calmBy !== w.id) {
        w.work = 0;
        w.job = -1;
        return;
      }
      if (w.work <= 0) {
        target.happiness = Math.min(100, target.happiness + CALM_JOY);
        target.calmedAt = this.time;
        target.calmBy = -1;
        this.toIdle(target);
        target.cooldown = 1;
        this.emote(target, 'calmed', true);
        w.jobs++;
        w.job = -1;
        w.think = 2;
      }
      return;
    }
    // Walking: a cell at a time along the route.
    const moving = w.next !== w.cell || w.route.length > 0;
    if (moving) {
      w.progress += w.speed * dt;
      if (w.next === w.cell) {
        const n = w.route.pop()!;
        if (world.cells[n] !== PATH) w.route = [];
        else {
          w.next = n;
          w.progress = 0;
        }
      } else if (w.progress >= 1) {
        w.prevCell = w.cell;
        w.cell = w.next;
        w.progress = 0;
      }
    }
    if (target) {
      if (!this.angry(target) && target.state !== 'listening') {
        w.job = -1;
        return;
      }
      this.workerPosition(w, this.wpos);
      this.position(target, this.gpos);
      const d = Math.hypot(this.wpos.x - this.gpos.x, this.wpos.y - this.gpos.y);
      if (d <= 1.3) {
        // Close enough: stop and talk (the guest stops too, facing the guard).
        w.route = [];
        if (w.next !== w.cell) return;
        this.toIdle(target);
        target.route = [];
        target.state = 'listening';
        target.calmBy = w.id;
        target.timer = TALK_TIME;
        w.work = TALK_TIME;
        return;
      }
      w.think -= dt;
      if (!moving || w.think <= 0) {
        // Chasing: the way to where the guest is going, re-planned now and then.
        w.think = 0.8;
        const goal = target.next;
        const route = findPath(world, w.next, (c) => c === goal);
        if (route) w.route = route;
        else w.job = -1;
      }
      return;
    }
    if (moving) return;
    // On patrol: look around for someone angry now and then.
    w.think -= dt;
    if (w.think <= 0) {
      w.think = 1;
      const taken = new Set(this.workers.filter((o) => o !== w && o.kind === 'guard').map((o) => o.job));
      let best: Guest | null = null;
      let bestD = GUARD_SEE;
      this.workerPosition(w, this.wpos);
      for (const g of this.guests) {
        if (!this.angry(g) || taken.has(g.id) || !this.inPatrol(w, g.cell)) continue;
        this.position(g, this.gpos);
        const d = Math.hypot(this.wpos.x - this.gpos.x, this.wpos.y - this.gpos.y);
        if (d < bestD) [bestD, best] = [d, g];
      }
      if (best) {
        w.job = best.id;
        return;
      }
    }
    if (this.time < (this.waitUntil.get(w.id) ?? 0)) return;
    const back = this.toPatrol(w);
    if (back?.length) {
      w.route = back;
      return;
    }
    if (this.zoneOf(w) && !this.inPatrol(w, w.cell)) {
      this.waitUntil.set(w.id, this.time + ZONE_RETRY);
      return;
    }
    const step = this.strollStep(w);
    if (step !== null) w.route = [step];
  }

  private relaxOffset(g: Guest, dt: number): void {
    const step = 0.25 * dt;
    if (Math.abs(g.offX) > OFFSET_MAX) g.offX -= Math.sign(g.offX) * Math.min(step, Math.abs(g.offX) - OFFSET_MAX);
    if (Math.abs(g.offY) > OFFSET_MAX) g.offY -= Math.sign(g.offY) * Math.min(step, Math.abs(g.offY) - OFFSET_MAX);
  }

  /** Guests the mascot can invite: strolling on the path (not in a line, on a bench, leaving or busy). */
  private canDance(g: Guest): boolean {
    return (g.state === 'idle' || g.state === 'walking') && this.world.cells[g.cell] === PATH &&
      (g.next === g.cell || this.world.cells[g.next] === PATH);
  }

  /** Stops the guest where they are (mid-step: on the nearer cell, without a visible jump) and starts the dance. */
  private startDance(g: Guest, w: Worker): void {
    this.position(g, this.gpos);
    this.toIdle(g);
    const c = g.next !== g.cell && g.progress >= 0.5 ? g.next : g.cell;
    g.cell = g.next = g.prevCell = c;
    g.progress = 0;
    g.route = [];
    g.offX = this.gpos.x - ((c % GRID_SIZE) + 0.5);
    g.offY = this.gpos.y - (((c / GRID_SIZE) | 0) + 0.5);
    g.state = 'dancing';
    g.danceWith = w.id;
    this.emote(g, 'happy');
  }

  /** Invites guests within DANCE_RADIUS: the nearest becomes the partner if there's none, others join up to the limit. */
  private inviteDancers(w: Worker): void {
    this.workerPosition(w, this.wpos);
    let dancers = 0;
    let partnerOk = false;
    for (const g of this.guests) {
      if (g.state !== 'dancing' || g.danceWith !== w.id) continue;
      dancers++;
      if (g.id === w.partner) partnerOk = true;
    }
    if (!partnerOk) w.partner = -1;
    if (dancers >= DANCERS_MAX + 1) return;
    const r2 = DANCE_RADIUS * DANCE_RADIUS;
    let best: Guest | null = null;
    let bestD = Infinity;
    for (const g of this.guests) {
      if (!this.canDance(g)) continue;
      this.position(g, this.gpos);
      const d = (this.gpos.x - this.wpos.x) ** 2 + (this.gpos.y - this.wpos.y) ** 2;
      if (d <= r2 && d < bestD) {
        best = g;
        bestD = d;
      }
    }
    if (!best) return;
    this.startDance(best, w);
    if (w.partner < 0) w.partner = best.id;
  }

  private queuingForRide(g: Guest): boolean {
    return g.target !== null && this.world.buildings.get(g.target)?.def.category === 'ride';
  }

  /**
   * Resting on a bench: tiredness goes away, mood goes up a little; gets up when rested or the bench is gone. A
   * group's leader sat down for the whole group (the tiredest member counts), so they stay until the group is rested
   * — otherwise a rested leader would get up at once and sit down again and again.
   */
  private sitting(g: Guest, dt: number): void {
    if (!this.world.benches[g.bench] || this.world.isBroken('bench', g.bench)) return this.toIdle(g);
    g.needs.rest = Math.max(0, g.needs.rest - REST_PER_SECOND * dt);
    g.happiness = Math.min(100, g.happiness + SIT_JOY * dt);
    g.timer -= dt;
    if (g.timer <= 0 || this.groupRest(g) <= 0) {
      this.emote(g, 'relief');
      this.toIdle(g);
    }
  }

  /** Things the guest carries: a balloon cheers up and may slip away; being lost spoils the mood. */
  private carry(g: Guest, dt: number): void {
    // Inside a ride or a shop the guest is under a roof (and busy having fun); on a bench they don't mind.
    if (this.world.raining && !g.umbrella && g.state !== 'sitting' && g.state !== 'inside') {
      g.happiness -= RAIN_ANNOYANCE * dt;
      this.lastWet = this.time;
      // On the way somewhere when it starts to rain: turn off to an umbrella stall in sight (now and then, not every
      // tick — finding a way costs). Without this only guests who happened to be choosing what to do looked for one.
      const stall = g.target === null ? undefined : this.world.buildings.get(g.target);
      const free = g.state === 'walking' || g.state === 'idle';
      const toUmbrellas = !!stall && this.world.sells(stall, 'umbrella');
      if (free && !toUmbrellas && Math.random() < dt / RAIN_RETHINK && !this.goForUmbrella(g)) {
        // "I'm soaking wet!" only from a guest out on the path who wants an umbrella and can't get one: no stall in
        // sight, or every one in sight has a full line. v0.54.2: every wet guest said it — in lines, on rides, on the
        // way to a stall — so the notice stayed up through the whole rain however many stalls the park had.
        if (g.money >= UMBRELLA_MIN_CASH && Math.random() < WET_SAY) this.emote(g, 'wet');
      }
    }
    if (g.lost > 0) {
      g.lost = Math.max(0, g.lost - dt);
      g.happiness -= LOST_ANNOYANCE * dt;
    }
    if (!g.balloon) return;
    g.happiness = Math.min(100, g.happiness + BALLOON_JOY * dt);
    if (Math.random() < dt / BALLOON_KEEP) {
      this.position(g, this.gpos);
      this.looseBalloons.push({ x: this.gpos.x, y: this.gpos.y, color: g.balloon, age: 0 });
      g.balloon = 0;
      g.happiness -= 4;
      this.emote(g, 'balloonGone', true);
    }
  }

  /** Is the guest on the way to (or in line at) a building giving this item? */
  private headingFor(g: Guest, item: Item): boolean {
    return g.target !== null && this.world.buildings.get(g.target)?.def.item === item;
  }

  private buildingsWith(item: Item): Building[] {
    return [...this.world.buildings.values()].filter((b) => b.def.item === item);
  }

  /**
   * Leaving happy: to a souvenir stall first (thought about once per visit; false — go home now). Only a guest free
   * on the path: one on a ride, in a line or on a bench is taken off it by `leave`, which a plain walk to the stall
   * would skip (a ride would wait for a passenger who walked away — the Ferris wheel jammed that way).
   */
  private goForSouvenir(g: Guest): boolean {
    if (g.state !== 'idle' && g.state !== 'walking') return false;
    if (g.souvenir || g.souvenirAsked || g.happiness < SOUVENIR_MOOD) return false;
    g.souvenirAsked = true;
    if (Math.random() >= SOUVENIR_HOME) return false;
    const stalls = this.buildingsWith('souvenir').filter((b) => g.money >= this.world.ticket(b) && this.knows(g, b));
    if (!stalls.length) return false;
    // Drop whatever the guest was heading for (as `leave` does), then off to the stall.
    this.toIdle(g);
    return this.goToAny(g, stalls);
  }

  /** Short of cash: to the nearest reachable ATM (a couple of times a visit at most). */
  private goToAtm(g: Guest): boolean {
    // Only from the path: a guest on a ride or in a line is taken off it by `leave` (see goForSouvenir).
    if (g.withdrawals >= ATM_VISITS || (g.state !== 'idle' && g.state !== 'walking')) return false;
    const atms = this.buildingsWith('cash').filter((b) => this.knows(g, b));
    if (!atms.length) return false;
    this.toIdle(g);
    return this.goToAny(g, atms, true);
  }

  /**
   * Impulse buy: an item stall in sight (ITEM_SIGHT cells) tempts the guest — a balloon if they have none, a map if
   * they have none. Lost guests go for a map at any info kiosk they can see from further away.
   */
  private shopForItem(g: Guest): boolean {
    this.position(g, this.gpos);
    for (const b of this.world.buildings.values()) {
      const item = b.def.item;
      if (item !== 'balloon' && item !== 'map' && item !== 'umbrella' && item !== 'souvenir') continue;
      if (item === 'balloon' ? g.balloon !== 0 : item === 'map' ? g.map : item === 'umbrella' ? g.umbrella !== 0 : g.souvenir) continue;
      if (item === 'souvenir' && g.happiness < SOUVENIR_IMPULSE_MOOD) continue;
      if (b.id === g.lastVisited || g.money < this.world.ticket(b) + 2) continue;
      const lostForMap = item === 'map' && g.lost > 0;
      const sight = lostForMap ? LOST_KIOSK_SIGHT : item === 'umbrella' ? UMBRELLA_SIGHT : ITEM_SIGHT;
      const c = this.center(b);
      if ((c.x - this.gpos.x) ** 2 + (c.y - this.gpos.y) ** 2 > sight * sight) continue;
      const weather = this.world.weather.kind;
      const chance = lostForMap
        ? 1
        : item === 'umbrella'
          ? weather === 'rain' ? UMBRELLA_WANT : weather === 'cloudy' ? UMBRELLA_CLOUDY : 0
          : IMPULSE[item] * (item === 'balloon' && g.kid ? KID_BALLOON : 1);
      if (Math.random() >= chance) continue;
      if (this.goToAny(g, [b])) {
        g.lost = 0;
        return true;
      }
    }
    return false;
  }

  /**
   * Wet in the rain: the nearest umbrella stall the guest can see (within UMBRELLA_SIGHT; with a map, any), even
   * with something else in mind — the rain spoils everything else (v0.54.1: the stall was looked for only when the
   * guest wanted nothing else, and with rides wanted all the time 87 % of guests stayed wet).
   */
  private goForUmbrella(g: Guest): boolean {
    const stalls = this.umbrellaStallsInSight(g).filter((b) => g.money >= this.umbrellaPrice(b) + 1 && b.queue.length < this.queuePlaces(b));
    return stalls.length > 0 && this.goToAny(g, stalls, true);
  }

  /** What an umbrella costs here (an umbrella stall, or a kiosk's second item). */
  private umbrellaPrice(b: Building): number {
    return b.def.item2?.item === 'umbrella' ? b.price2 : this.world.ticket(b);
  }

  /**
   * What the guest buys at this counter: the second item if it's the one they need now (RCT2: the information kiosk
   * sells maps and umbrellas — an umbrella in the rain, a map otherwise), else the main one. Price, goods cost and the
   * price the guest thinks fair.
   */
  private purchase(g: Guest, b: Building): { item: Item | null; price: number; goods: number; fair: number } {
    const two = b.def.item2;
    const wantsTwo = !!two && (two.item === 'umbrella' ? this.world.raining && !g.umbrella : two.item === 'map' && !g.map);
    if (two && wantsTwo) return { item: two.item, price: b.price2, goods: two.goods, fair: two.price };
    return { item: b.def.item, price: this.world.ticket(b), goods: b.def.goods, fair: fairPrice(this.world, b) };
  }

  /** Umbrella stalls and kiosks the guest can see (within UMBRELLA_SIGHT; with a map, all of them). */
  private umbrellaStallsInSight(g: Guest): Building[] {
    this.position(g, this.gpos);
    return [...this.world.buildings.values()].filter((b) => {
      if (!this.world.sells(b, 'umbrella')) return false;
      if (g.map) return true;
      const c = this.center(b);
      return (c.x - this.gpos.x) ** 2 + (c.y - this.gpos.y) ** 2 <= UMBRELLA_SIGHT * UMBRELLA_SIGHT;
    });
  }


  /** A guest without a map sees an info kiosk and goes to buy one (see MAP_NEW_AGE …); false if not now. */
  private wantMap(g: Guest): boolean {
    const fresh = g.age < MAP_NEW_AGE;
    const sight = fresh ? MAP_NEW_SIGHT : ITEM_SIGHT;
    if (Math.random() >= (fresh ? MAP_NEW_CHANCE : MAP_LATER_CHANCE)) return false;
    this.position(g, this.gpos);
    const kiosks = [...this.world.buildings.values()].filter((b) => {
      if (b.def.item !== 'map' || g.money < this.world.ticket(b) + 2) return false;
      const c = this.center(b);
      return (c.x - this.gpos.x) ** 2 + (c.y - this.gpos.y) ** 2 <= sight * sight;
    });
    return kiosks.length > 0 && this.goToAny(g, kiosks);
  }

  /** Path cell → shops and rides whose way in is on it (for buying / riding on the way); rebuilt when the park changes. */
  private readonly doors = new Map<number, Building[]>();
  private doorsVersion = -1;

  private shopsAt(cell: number): Building[] | undefined {
    if (this.doorsVersion !== this.world.version) {
      this.doorsVersion = this.world.version;
      this.doors.clear();
      for (const b of this.world.buildings.values()) {
        if (b.def.category === 'decor') continue;
        for (const c of this.world.accessCells(b)) {
          const list = this.doors.get(c);
          if (list) list.push(b);
          else this.doors.set(c, [b]);
        }
      }
    }
    return this.doors.get(cell);
  }

  /**
   * Walking right past a shop's door (RCT style): a guest who is getting hungry / thirsty / needs the toilet stops
   * by on the way, and one without a map picks one up at a kiosk. Group members follow their leader instead.
   */
  private passBy(g: Guest): boolean {
    if (g.group && g.group !== g.id) return false;
    const shops = this.shopsAt(g.cell);
    if (!shops) return false;
    for (const b of shops) {
      if (b.id === g.target || b.id === g.lastVisited || g.money < this.world.ticket(b) + 1) continue;
      if (b.queue.length >= this.queuePlaces(b)) continue;
      if (b.def.category === 'ride') {
        // A ride on the way: in if it suits the guest (and the kids in their group) and the line isn't long.
        const kids = g.group === g.id ? this.guests.filter((o) => o.group === g.id && o.kid) : [];
        const suits = this.suits(g, b) && kids.every((k) => this.suits(k, b));
        // Not when something else is pressing (the toilet, food): that comes first.
        const need = this.urgentNeed(g);
        if (!suits || (need && need !== 'fun') || g.needs.fun < RIDE_PASS_FUN || b.queue.length > this.queuePlaces(b) * RIDE_PASS_LINE || Math.random() >= RIDE_PASS_CHANCE) continue;
        this.toIdle(g);
        if (this.goToAny(g, [b])) return true;
        continue;
      }
      const wants =
        (b.def.item === 'map' && !g.map && Math.random() < MAP_PASS_CHANCE) ||
        // Passing an umbrella stall in the rain without one: always.
        (this.world.sells(b, 'umbrella') && !g.umbrella && this.world.raining) ||
        NEEDS.some((n) => (b.def.satisfies[n] ?? 0) > 0 && g.needs[n] >= NEED_THRESHOLD[n] - PASS_EARLY);
      if (!wants) continue;
      this.toIdle(g);
      if (this.goToAny(g, [b])) return true;
    }
    return false;
  }

  /** Sends a tired guest to the nearest bench with a free seat; false if there is none. */
  private goToBench(g: Guest): boolean {
    const w = this.world;
    // A bench they can see the way to (with a map: any).
    const route = findPath(w, g.next, (c) => w.freeSeat(c) >= 0, g.map ? Infinity : SEE_WAY);
    if (!route) return false;
    g.bench = route.length ? route[0] : g.next;
    g.target = null;
    g.route = route;
    g.state = 'walking';
    return true;
  }

  /** Trash in hand goes into a nearby bin or onto the path; dirt around the guest spoils the mood. */
  private trashAndDirt(g: Guest, dt: number): void {
    const w = this.world;
    if (!Number.isNaN(g.trash)) {
      // Eaten on the way (walking or standing). The wrapper is then carried to a bin for up to BIN_SEARCH seconds —
      // except in a line, where there is no bin: it is held until the guest is out (v0.54.1: the clock used to run
      // only while standing, i.e. mostly in lines, and the wrappers ended up there — "dirty" with bins all around).
      const inLine = g.state === 'queuing' || g.state === 'unqueuing';
      g.trash = inLine ? Math.max(0, g.trash - dt) : g.trash - dt;
      if (g.trash <= 0 && !inLine) {
        const bin = w.binNear(g.next === g.cell ? g.cell : g.progress < 0.5 ? g.cell : g.next);
        if (bin >= 0) {
          w.throwInBin(bin);
          g.trash = NaN;
        } else if (g.trash <= -BIN_SEARCH) {
          w.dropLitter(g.cell);
          g.trash = NaN;
        }
      }
    }
    // At night an unlit path is unsettling (lamps light the paths around them).
    if (darkness(w.time) >= DARK && !w.isLit(g.cell)) {
      g.happiness -= DARK_ANNOYANCE * dt;
      this.lastDark = this.time;
      if (Math.random() < 0.05 * dt) this.emote(g, 'dark');
    }
    // Smashed benches, lamps and bins around: the park looks run-down.
    if (w.hasBroken(g.cell) || w.neighbors(g.cell).some((n) => w.hasBroken(n))) {
      g.happiness -= VANDALISM_ANNOYANCE * dt;
      this.lastVandalized = this.time;
      if (Math.random() < 0.05 * dt) this.emote(g, 'vandalism');
    }
    // RCT: a guest is put off by 3+ pieces of litter (or vomit) on the last few tiles walked, not by one wrapper.
    let dirt = w.dirtAt(g.cell);
    for (const n of w.neighbors(g.cell)) dirt += w.dirtAt(n) / 2;
    if (dirt >= DIRT_MIN) {
      g.happiness -= DIRT_ANNOYANCE * dirt * dt;
      this.lastDirty = this.time;
      if (Math.random() < 0.08 * dt) this.emote(g, 'dirty');
    } else {
      // Pretty surroundings (trees, flowers, fountains near the path) cheer guests up, as in tycoon games.
      const scenery = w.sceneryAt(g.cell);
      if (scenery >= SCENERY_MIN) {
        g.happiness = Math.min(100, g.happiness + SCENERY_JOY * Math.min(1, scenery / SCENERY_FULL) * dt);
        if (Math.random() < 0.04 * dt) this.emote(g, 'scenery');
      }
    }
  }

  // ---------- hired staff ----------

  private nextWorkerId = 1;

  /**
   * Hired staff appear at the park gate and walk off (to their zone); fired ones leave. The counts per zone (and for
   * the whole park) are what the player set; a zone that is gone hands its workers to the whole park.
   */
  private syncWorkers(): void {
    const world = this.world;
    for (const w of this.workers) if (w.zoneId && !world.zones.some((z) => z.id === w.zoneId)) w.zoneId = 0;
    const targets: [number, Record<StaffKind, number>][] = [[0, world.hired], ...world.zones.map((z): [number, Record<StaffKind, number>] => [z.id, z.staff])];
    for (const [zoneId, counts] of targets) {
      for (const kind of STAFF_KINDS) {
        const mine = this.workers.filter((w) => w.kind === kind && w.zoneId === zoneId);
        for (let n = mine.length; n < counts[kind]; n++) {
          const e = world.entrance;
          this.workers.push({
            id: this.nextWorkerId++, kind, cell: e, next: e, progress: 0, prevCell: e, route: [], task: -1, job: -1, work: 0, think: 0, partner: -1,
            speed: rand(...STAFF_SPEED), offX: rand(-0.15, 0.15), offY: rand(-0.15, 0.15), zoneId, jobs: 0, repairs: 0, xp: 0,
          });
        }
        for (let n = mine.length; n > counts[kind]; n--) this.workers.splice(this.workers.indexOf(mine[n - 1]), 1);
      }
    }
  }

  /**
   * Janitor: walks to the nearest dirty cell or full bin nobody else is heading to, sweeps it, repeats.
   * Mechanic: walks to the nearest broken ride (or else one due for inspection) nobody else is heading to, works on it.
   * Both wander the paths when there is nothing to do.
   */
  private updateWorker(w: Worker, dt: number): void {
    const world = this.world;
    if (w.kind === 'entertainer') return this.updateEntertainer(w, dt);
    if (w.kind === 'guard') return this.updateGuard(w, dt);
    if (this.workerStranded(w, dt)) return;
    if (w.work > 0) {
      w.work -= dt;
      if (w.work <= 0) this.finishWork(w);
      return;
    }
    if (w.next !== w.cell || w.route.length) {
      w.progress += w.speed * dt;
      if (w.next === w.cell) {
        const n = w.route.pop()!;
        if (world.cells[n] !== PATH) {
          w.route = [];
          w.task = -1;
          w.job = -1;
          return;
        }
        w.next = n;
        w.progress = 0;
      } else if (w.progress >= 1) {
        w.prevCell = w.cell;
        w.cell = w.next;
        w.progress = 0;
      }
      if (w.next === w.cell && !w.route.length && w.task === w.cell) this.startWork(w);
      return;
    }
    // Standing: pick the next job.
    if (w.task === w.cell && this.startWork(w)) return;
    w.think -= dt;
    if (w.think <= 0) {
      const route = w.kind === 'mechanic' ? this.findRideJob(w) : this.findDirt(w);
      if (route) {
        w.task = route.length ? route[0] : w.cell;
        w.route = route;
        if (!route.length) this.startWork(w);
        return;
      }
      w.think = 1.5;
    }
    w.task = -1;
    w.job = -1;
    // Nothing to do: back into the zone if outside it, otherwise stroll about. A zone with no path to it: wait at
    // the nearest path instead of wandering the whole park (looking for a way in again every few seconds).
    if (this.time < (this.waitUntil.get(w.id) ?? 0)) return;
    const back = this.toPatrol(w);
    if (back?.length) {
      w.route = back;
      return;
    }
    if (this.zoneOf(w) && !this.inPatrol(w, w.cell)) {
      this.waitUntil.set(w.id, this.time + ZONE_RETRY);
      return;
    }
    const step = this.strollStep(w);
    if (step !== null) w.route = [step];
  }

  /**
   * Entertainer: strolls along the paths for a few seconds, then stops and performs (`work` > 0) if there are guests
   * around; while performing, cheers up everyone within ENTERTAIN_RADIUS and calms the waiting in lines nearby.
   */
  private updateEntertainer(w: Worker, dt: number): void {
    if (this.workerStranded(w, dt)) return;
    if (w.work > 0) {
      w.work -= dt;
      // Invite passers-by now and then (not all at once: one by one, as they come up).
      if (Math.random() < dt * 1.5) this.inviteDancers(w);
      this.workerPosition(w, this.wpos);
      const r2 = ENTERTAIN_RADIUS * ENTERTAIN_RADIUS;
      for (const g of this.guests) {
        if (g.state === 'arriving' || g.state === 'departing' || g.state === 'inside') continue;
        this.position(g, this.gpos);
        const dx = this.gpos.x - this.wpos.x;
        const dy = this.gpos.y - this.wpos.y;
        if (dx * dx + dy * dy > r2) continue;
        g.happiness = Math.min(100, g.happiness + ENTERTAIN_JOY * dt);
        if (g.state === 'queuing') g.timer = Math.max(0, g.timer - ENTERTAIN_PATIENCE * dt);
        if (Math.random() < dt * 0.08) this.emote(g, 'happy');
      }
      if (w.work <= 0) {
        w.think = rand(...STROLL_TIME);
        w.partner = -1;
      }
      return;
    }
    // Walking one cell at a time, like a guest strolling.
    if (w.next !== w.cell) {
      w.progress += w.speed * 0.8 * dt;
      if (w.progress >= 1) {
        w.prevCell = w.cell;
        w.cell = w.next;
        w.progress = 0;
      }
      return;
    }
    w.think -= dt;
    if (w.think <= 0 && this.guestsNear(w) > 0) {
      w.work = rand(...SHOW_TIME);
      w.jobs++;
      w.partner = -1;
      this.inviteDancers(w);
      return;
    }
    // Outside the zone: one step along the way back into it; inside: strolling about in it.
    if (this.time < (this.waitUntil.get(w.id) ?? 0)) return;
    const back = this.toPatrol(w);
    const stuck = !back?.length && !!this.zoneOf(w) && !this.inPatrol(w, w.cell);
    if (stuck) this.waitUntil.set(w.id, this.time + ZONE_RETRY);
    const step = back?.length ? back[back.length - 1] : stuck ? null : this.strollStep(w);
    if (step !== null) {
      w.next = step;
      w.progress = 0;
    }
  }

  private readonly wpos = { x: 0, y: 0 };
  private readonly gpos = { x: 0, y: 0 };

  private guestsNear(w: Worker): number {
    this.workerPosition(w, this.wpos);
    const r2 = ENTERTAIN_RADIUS * ENTERTAIN_RADIUS;
    let n = 0;
    for (const g of this.guests) {
      if (g.state === 'arriving' || g.state === 'departing' || g.state === 'inside') continue;
      this.position(g, this.gpos);
      if ((this.gpos.x - this.wpos.x) ** 2 + (this.gpos.y - this.wpos.y) ** 2 <= r2) n++;
    }
    return n;
  }

  /** Workers waiting by a zone they can't get into: when to look for a way in again (simulation time). */
  private readonly waitUntil = new Map<number, number>();

  /** The worker's zone working area (World `zoneArea`); null — no zone (the whole park), or an empty one. */
  private zoneOf(w: Worker): Set<number> | null {
    if (!w.zoneId) return null;
    const z = this.world.zones.find((o) => o.id === w.zoneId);
    return z && z.cells.length ? this.world.zoneArea(z) : null;
  }

  /** Whether the cell is in the worker's zone (everything is, without one). */
  inPatrol(w: Worker, cell: number): boolean {
    const set = this.zoneOf(w);
    return !set || set.has(cell);
  }

  /** Whether any of the ride's service cells (where a mechanic works on it) is in the worker's zone. */
  private rideInPatrol(w: Worker, b: Building): boolean {
    return !this.zoneOf(w) || this.world.serviceCells(b).some((c) => this.inPatrol(w, c));
  }

  private staffOf(zoneId: number): Record<StaffKind, number> | undefined {
    return zoneId ? this.world.zones.find((z) => z.id === zoneId)?.staff : this.world.hired;
  }

  /** Fires this one worker (from their window): they leave, and one fewer of their kind works in their zone. */
  fireWorker(id: number): void {
    const i = this.workers.findIndex((o) => o.id === id);
    if (i < 0) return;
    const w = this.workers[i];
    this.workers.splice(i, 1);
    const staff = this.staffOf(w.zoneId);
    if (staff) staff[w.kind] = Math.max(0, staff[w.kind] - 1);
  }

  /** Moves a worker to another zone (0 — the whole park); the counts per zone follow. */
  moveWorker(id: number, zoneId: number): void {
    const w = this.workers.find((o) => o.id === id);
    const to = this.staffOf(zoneId);
    if (!w || !to || w.zoneId === zoneId) return;
    const from = this.staffOf(w.zoneId);
    if (from) from[w.kind] = Math.max(0, from[w.kind] - 1);
    to[w.kind]++;
    w.zoneId = zoneId;
    // Off to work in the new zone: whatever they were heading to may be outside it now — except a repair: a
    // mechanic called to a broken ride goes on with it.
    const repair = w.kind === 'mechanic' && w.job >= 0 && this.world.buildings.get(w.job)?.phase === 'broken';
    if (w.work <= 0 && !repair) {
      w.route = [];
      w.task = -1;
      w.job = -1;
      w.think = 0;
    }
  }

  /**
   * A worker standing outside their zone (just hired at the gate, or the zone was moved): the way to the nearest
   * path cell of the zone; null if they are in it or it has no path they can reach (then they work anywhere).
   */
  private toPatrol(w: Worker): number[] | null {
    const area = this.zoneOf(w);
    if (!area || area.has(w.cell)) return null;
    const world = this.world;
    const into = findPath(world, w.cell, (c) => area.has(c));
    if (into) return into;
    // No path into the zone: the path cell closest to it, to wait there.
    let best = -1;
    let bestD = Infinity;
    for (const c of area) {
      const x = c % GRID_SIZE;
      const y = Math.floor(c / GRID_SIZE);
      for (let i = 0; i < world.cells.length; i++) {
        if (world.cells[i] !== PATH) continue;
        const d = Math.abs((i % GRID_SIZE) - x) + Math.abs(Math.floor(i / GRID_SIZE) - y);
        if (d < bestD) [bestD, best] = [d, i];
      }
      break; // one cell of the zone is enough to aim at
    }
    return best < 0 || best === w.cell ? null : findPath(world, w.cell, (c) => c === best);
  }

  /** Next cell to stroll to: a path cell next to the worker, inside their zone when it can be, not straight back. */
  private strollStep(w: Worker): number | null {
    const world = this.world;
    const opts = world.neighbors(w.cell).filter((n) => world.cells[n] === PATH);
    const inZone = opts.filter((n) => this.inPatrol(w, n));
    // In their zone, a worker never strolls out of it (a one-cell zone: they stay put).
    if (this.zoneOf(w) && this.inPatrol(w, w.cell) && !inZone.length) return null;
    const ok = inZone.length ? inZone : opts;
    const forward = ok.filter((o) => o !== w.prevCell);
    const pool = forward.length ? forward : ok;
    return pool.length ? pick(pool) : null;
  }

  /**
   * Route to the nearest cell to clean (in the janitor's zone) that no other janitor is heading to. Janitors of the
   * same zone (or all without one) split the work: first the dirt nearer to this one than to the others, then any.
   */
  private findDirt(w: Worker): number[] | null {
    const world = this.world;
    const taken = new Set(this.workers.filter((o) => o !== w && o.kind === 'janitor' && o.task >= 0).map((o) => o.task));
    const ok = (c: number) => world.needsCleaning(c) && !taken.has(c) && this.inPatrol(w, c);
    // Sharing the zone with other janitors: own area first.
    const area = this.shareArea(w);
    if (area) {
      const [cx, cy] = area.centers[area.mine];
      const mine = (c: number) => {
        const x = c % GRID_SIZE;
        const y = Math.floor(c / GRID_SIZE);
        const d = Math.hypot(x - cx, y - cy) - SHARE_SLACK;
        return area.centers.every(([ox, oy], i) => i === area.mine || Math.hypot(x - ox, y - oy) >= d);
      };
      const own = findPath(world, w.cell, (c) => ok(c) && mine(c));
      const any = findPath(world, w.cell, ok);
      // Own area — unless dirt elsewhere is much closer (a long walk there leaves the mess to the guests longer).
      return own && (!any || own.length <= any.length + SHARE_DETOUR) ? own : any;
    }
    return findPath(world, w.cell, ok);
  }

  /** Per team (zone id): the middles of the janitors' areas, in the order of their ids, and when / for what computed. */
  private readonly shares = new Map<number, { key: string; at: number; centers: [number, number][] }>();

  /**
   * The janitor's share of their zone (or of the park): the middles of every team member's area and which one is
   * theirs; null if they work alone. Areas: k-means over the zone's path cells, one cluster per janitor.
   */
  private shareArea(w: Worker): { centers: [number, number][]; mine: number } | null {
    const team = this.workers.filter((o) => o.kind === 'janitor' && o.zoneId === w.zoneId).sort((a, b) => a.id - b.id);
    if (team.length < 2) return null;
    const key = `${team.map((o) => o.id).join('.')}:${this.world.version}`;
    let s = this.shares.get(w.zoneId);
    if (!s || s.key !== key || this.time - s.at > SHARE_REFRESH) {
      s = { key, at: this.time, centers: this.splitPaths(w, team.length) };
      this.shares.set(w.zoneId, s);
    }
    return s.centers.length === team.length ? { centers: s.centers, mine: team.indexOf(w) } : null;
  }

  /** k-means of the path cells a worker may work on into k areas; their middles, spread from one end to the other. */
  private splitPaths(w: Worker, k: number): [number, number][] {
    const world = this.world;
    const pts: [number, number][] = [];
    for (let c = 0; c < world.cells.length; c++) if (world.cells[c] === PATH && this.inPatrol(w, c)) pts.push([c % GRID_SIZE, Math.floor(c / GRID_SIZE)]);
    if (pts.length < k) return [];
    // Start from cells spread along the longer side of the area, so the areas come out in a stable order.
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const alongX = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
    const sorted = [...pts].sort((a, b) => (alongX ? a[0] - b[0] || a[1] - b[1] : a[1] - b[1] || a[0] - b[0]));
    const centers = Array.from({ length: k }, (_, i): [number, number] => [...sorted[Math.floor(((i + 0.5) / k) * sorted.length)]]);
    for (let it = 0; it < 8; it++) {
      const sum = centers.map(() => [0, 0, 0]);
      for (const [x, y] of pts) {
        let best = 0;
        let bd = Infinity;
        centers.forEach(([cx, cy], i) => {
          const d = (x - cx) ** 2 + (y - cy) ** 2;
          if (d < bd) [bd, best] = [d, i];
        });
        sum[best][0] += x;
        sum[best][1] += y;
        sum[best][2]++;
      }
      sum.forEach(([sx, sy, n], i) => {
        if (n) centers[i] = [sx / n, sy / n];
      });
    }
    return centers;
  }


  /** The ride breaks down: closed, counted, and the nearest free mechanic is called to it by radio. */
  private breakDown(b: Building, kind: 'stop' | 'worn'): void {
    b.phase = 'broken';
    b.breakdown = kind;
    b.breakdowns++;
    this.lastBreakdown = b;
    this.breakdownCount++;
    this.callMechanic(b);
  }

  /** Rides no mechanic can walk to (no path to their exit side); the ride window says so. */
  private readonly unreachable = new Set<number>();

  /**
   * Radio call (RCT): the nearest mechanic that isn't already on a repair drops what they're doing (walking about or
   * on the way to an inspection — not a job in hand) and heads to the broken ride.
   */
  private callMechanic(b: Building): void {
    const world = this.world;
    const goals = new Set(world.serviceCells(b));
    let best: Worker | null = null;
    let bestRoute: number[] | null = null;
    // Mechanics whose zone has the ride (or who have none) first; if none of them can come, the nearest of the rest
    // (a ride outside every zone shouldn't stand broken for good).
    for (const own of [true, false]) {
      for (const w of this.workers) {
        if (w.kind !== 'mechanic' || w.work > 0 || this.rideInPatrol(w, b) !== own) continue;
        const job = w.job >= 0 ? world.buildings.get(w.job) : undefined;
        if (job && job !== b && job.phase === 'broken') continue;
        // From the cell they are stepping onto (no jump back mid-step).
        const route = findPath(world, w.next, (c) => goals.has(c));
        if (route && (!bestRoute || route.length < bestRoute.length)) [best, bestRoute] = [w, route];
      }
      if (best) break;
    }
    if (!best || !bestRoute) {
      if (this.workers.some((w) => w.kind === 'mechanic')) this.unreachable.add(b.id);
      return;
    }
    this.unreachable.delete(b.id);
    best.job = b.id;
    best.route = bestRoute;
    best.task = bestRoute.length ? bestRoute[0] : best.next;
  }

  /**
   * Who is dealing with a broken ride, for the ride window: a mechanic repairing it / on the way, none hired, none
   * can get there, or waiting for a mechanic to be free.
   */
  repairStatus(b: Building): 'fixing' | 'onWay' | 'noMechanic' | 'unreachable' | 'waiting' {
    const w = this.workers.find((o) => o.kind === 'mechanic' && o.job === b.id);
    if (w) return w.work > 0 ? 'fixing' : 'onWay';
    if (!this.workers.some((o) => o.kind === 'mechanic')) return 'noMechanic';
    return this.unreachable.has(b.id) ? 'unreachable' : 'waiting';
  }

  /** Route next to the nearest broken ride, or else one due for inspection, that no other mechanic has taken. */
  private findRideJob(w: Worker): number[] | null {
    const world = this.world;
    const taken = new Set(this.workers.filter((o) => o !== w && o.job >= 0).map((o) => o.job));
    const rides = [...world.buildings.values()].filter((b) => b.def.category === 'ride' && !taken.has(b.id));
    const mechanics = this.workers.filter((o) => o.kind === 'mechanic');
    // Repairs in the zone, and broken rides that are in no mechanic's zone at all; inspections only in the zone.
    const broken = rides.filter((b) => b.phase === 'broken' && (this.rideInPatrol(w, b) || !mechanics.some((o) => this.rideInPatrol(o, b))));
    const due = rides.filter((b) => b.phase !== 'broken' && needsInspection(world, b) && this.rideInPatrol(w, b));
    for (const candidates of [broken, due]) {
      const goals = new Map<number, number>();
      for (const b of candidates) for (const c of world.serviceCells(b)) if (!goals.has(c)) goals.set(c, b.id);
      if (!goals.size) continue;
      const route = findPath(world, w.cell, (c) => goals.has(c));
      if (!route) continue;
      w.job = goals.get(route.length ? route[0] : w.cell)!;
      this.unreachable.delete(w.job);
      return route;
    }
    return null;
  }

  /** At the task cell: starts sweeping / repairing / inspecting; false if the job is gone. */
  private startWork(w: Worker): boolean {
    const world = this.world;
    if (w.kind === 'janitor') {
      if (!world.needsCleaning(w.cell)) return false;
      // Smashed things take longer: hammering them back together.
      w.work = world.hasBroken(w.cell) ? FIX_TIME : SWEEP_TIME;
      return true;
    }
    const b = world.buildings.get(w.job);
    if (!b || !world.serviceCells(b).includes(w.cell) || (b.phase !== 'broken' && !needsInspection(world, b))) {
      w.job = -1;
      return false;
    }
    // Experienced mechanics are quicker (RCT3): LEVEL_SPEEDUP per level above the first.
    w.work = (b.phase === 'broken' ? REPAIR_TIME : INSPECT_TIME) / mechanicSpeed(w.xp);
    return true;
  }

  private finishWork(w: Worker): void {
    if (w.kind === 'janitor') {
      if (this.world.hasBroken(w.task)) {
        this.repairEvents.push({ cell: w.task });
        w.repairs++;
      } else w.jobs++;
      this.world.clean(w.task);
    } else {
      const b = this.world.buildings.get(w.job);
      if (b) {
        const level = staffLevel(w.xp);
        if (b.phase === 'broken') w.repairs++;
        else w.jobs++;
        w.xp += b.phase === 'broken' ? XP_REPAIR : XP_INSPECT;
        if (staffLevel(w.xp) > level) {
          this.levelUps.push({ worker: w.id, level: staffLevel(w.xp) });
          this.levelUpToasts.push({ worker: w.id, level: staffLevel(w.xp) });
        }
        service(this.world, b);
      }
    }
    w.task = -1;
    w.job = -1;
  }

  /** Worker position in cell units, like `position` for guests. */
  workerPosition(w: Worker, out: { x: number; y: number }): { x: number; y: number } {
    if (w.px !== undefined) {
      out.x = w.px;
      out.y = w.pz!;
      return out;
    }
    return this.cellPos(w, out);
  }

  // ---------- bodies (bodies.ts) ----------

  private readonly bodyTmp = { x: 0, y: 0, dx: 0, dy: 0 };
  private readonly alongTmp = { x: 0, y: 0, z: 0, dx: 0, dz: 0 };

  /**
   * Moves the body to (x, z), y above the ground; faces `yaw`, or where it moved (staying put: as it was). A change of
   * state eases the body over from where it was (bodies.ts) — one mechanism for every switch.
   */
  private setBody(p: Guest | Worker, x: number, z: number, yaw?: number, y = 0): void {
    const placedFor = 'needs' in p ? p.state : 'worker';
    if (p.px !== undefined && p.placedFor !== undefined && p.placedFor !== placedFor) {
      const dx = p.px - x;
      const dz = p.pz! - z;
      if (Math.hypot(dx, dz) < EASE_MAX) {
        p.ex = dx;
        p.ez = dz;
      }
    }
    p.placedFor = placedFor;
    if (p.ex || p.ez) {
      const gap = Math.hypot(p.ex ?? 0, p.ez ?? 0);
      const keep = Math.max(EASE_KEEP, 1 - EASE_STEP / gap);
      p.ex = (p.ex ?? 0) * keep;
      p.ez = (p.ez ?? 0) * keep;
      if (Math.abs(p.ex) + Math.abs(p.ez) < 1e-3) p.ex = p.ez = 0;
      x += p.ex;
      z += p.ez;
    }
    const moved = p.px === undefined ? 0 : Math.hypot(x - p.px, z - p.pz!);
    p.moving = moved > 1e-4;
    if (yaw !== undefined) p.yaw = yaw;
    else if (p.moving) p.yaw = Math.atan2(x - p.px!, z - p.pz!);
    p.px = x;
    p.pz = z;
    p.py = y;
  }

  /**
   * A ride carrying a guest (entering, on it, leaving it) says where its seat / walkway puts them — the renderer,
   * which has the ride's model, each frame. Without it (no view) the body stays where the guest stepped in.
   */
  attach(g: Guest, x: number, y: number, z: number, yaw: number): void {
    if (g.state !== 'entering' && g.state !== 'inside' && g.state !== 'exiting') return;
    g.px = x;
    g.py = Math.max(0, y);
    g.pz = z;
    g.yaw = yaw;
  }

  /**
   * The ride's model tells how long the way in to the seat (or out of the ride) is: from then on it takes as long as
   * the guest needs at their own walking pace (RCT guests walk to their seat at their normal speed; a fixed 2.5 s
   * made them run along a long platform). The share already walked is kept. A Ferris wheel waits for it: it turns to
   * the next cabin only once everyone in the bottom one has sat down / got out (v0.55.11: it had a fixed 1.2 s step
   * and riders ran to their cabin).
   */
  walkWay(g: Guest, b: Building, len: number): void {
    if (g.wayLen != null || len <= 0) return;
    // A wheel rider waiting up there to get off: the way counts from the bottom (their cabin isn't there yet).
    if (b.def.stepLoad && g.state === 'exiting' && this.bottomSlot(b) !== this.placeOf(b, g.slot)) return;
    const before = this.walkTimeOf(g, b);
    g.wayLen = len;
    g.timer *= this.walkTimeOf(g, b) / before;
  }

  /** Seconds this guest takes to walk in to their place here (or back out, while exiting), at their own pace. */
  walkTimeOf(g: Guest, b: Building): number {
    return Math.max(0.3, (g.wayLen ?? wayOf(b.def, g.state === 'exiting')) / g.speed);
  }

  /** Can a person stand at (x, z)? On a path — anyone; on a queue tile — only someone in its line. */
  private standable(x: number, z: number, inLine = false): boolean {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (cx < 0 || cz < 0 || cx >= GRID_SIZE || cz >= GRID_SIZE) return false;
    const c = this.world.cells[cz * GRID_SIZE + cx];
    return c === PATH || (inLine && c === QUEUE);
  }

  /** The tile under the body becomes the guest's tile (the offset keeps the body where it is). */
  private settleAtBody(g: Guest): void {
    const cx = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(g.px!)));
    const cz = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(g.pz!)));
    const c = cz * GRID_SIZE + cx;
    g.cell = g.next = g.prevCell = c;
    g.progress = 0;
    g.route.length = 0;
    g.offX = g.px! - cx - 0.5;
    g.offY = g.pz! - cz - 0.5;
    g.rest = c;
  }

  /**
   * The footing rule (bodies.ts), every tick, for a guest not carried by a ride: nothing to stand on — they drop what
   * they were doing, fall if in the air, and walk over the grass to a path. A ride that is gone or let go of them
   * (moved: all seats freed) drops them right where its seat had them. True while falling (nothing else this tick).
   */
  private footing(g: Guest, dt: number): boolean {
    if (g.px === undefined) return false; // no body yet (the first tick after loading)
    if (g.airborne) {
      this.fall(g, dt);
      return true;
    }
    if (g.state === 'entering' || g.state === 'inside' || g.state === 'exiting') {
      const b = g.target !== null ? this.world.buildings.get(g.target) : undefined;
      // (Walking out, the seat is already the next rider's: the ride itself is what they need.)
      if (b && (b.slots[g.slot] === g.id || g.state === 'exiting')) return false;
      this.letGo(g);
      return Boolean((g as Body).airborne);
    }
    const inLine = g.state === 'queuing' || g.state === 'unqueuing';
    if (g.strand || this.standable(g.px, g.pz!, inLine)) return false;
    // A line at a bare entrance (no queue tiles) grows out over the grass: standing there is fine.
    if (inLine && g.target !== null) {
      const b = this.world.buildings.get(g.target);
      const cx = Math.floor(g.px);
      const cz = Math.floor(g.pz!);
      const under = cx >= 0 && cz >= 0 && cx < GRID_SIZE && cz < GRID_SIZE ? this.world.cells[cz * GRID_SIZE + cx] : EMPTY;
      if (b && under === EMPTY && !this.world.queueChain(b).length) return false;
    }
    this.letGo(g);
    return Boolean((g as Body).airborne);
  }

  /** Drops whatever the guest was doing (line, seat, bench, walk) where their body is: falling, or on the grass. */
  private letGo(g: Guest): void {
    this.toIdle(g);
    g.ex = g.ez = 0;
    g.route.length = 0;
    g.qOut = null;
    if ((g.py ?? 0) > IN_AIR) {
      g.airborne = true;
      g.vy = 0;
      g.moving = false;
      return;
    }
    g.py = 0;
    if (!this.landOn(g)) g.state = 'gone';
  }

  /** One tick of a fall: straight down, faster and faster; on the ground, the walk to a path starts. */
  private fall(p: Guest | Worker, dt: number): void {
    p.vy = (p.vy ?? 0) + GRAVITY * dt;
    p.py = Math.max(0, (p.py ?? 0) - p.vy * dt);
    p.moving = false;
    if (p.py > 0) return;
    p.airborne = false;
    p.vy = 0;
    const ok = this.landOn(p);
    if (!ok && 'needs' in p) p.state = 'gone';
  }

  /**
   * On the ground somewhere not a path: the tile under the body becomes their tile (on a building — the nearest free
   * one: they step off its edge), their offset keeps the body where it is, and the walk over the grass to the nearest
   * path starts (`strandStep`). False if no path joins the gate (a guest then leaves).
   */
  private landOn(p: Guest | Worker): boolean {
    const x = p.px!;
    const z = p.pz!;
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    let c = -1;
    let best = Infinity;
    for (let r = 0; r <= LAND_SEARCH && c < 0; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const nx = cx + dx;
          const nz = cz + dz;
          if (nx < 0 || nz < 0 || nx >= GRID_SIZE || nz >= GRID_SIZE) continue;
          const n = nz * GRID_SIZE + nx;
          if (this.world.cells[n] === BUILDING) continue;
          const d = Math.hypot(nx + 0.5 - x, nz + 0.5 - z);
          if (d < best) {
            best = d;
            c = n;
          }
        }
      }
    }
    if (c < 0) return false;
    p.cell = p.next = p.prevCell = c;
    p.progress = 0;
    p.route = [];
    p.offX = x - (c % GRID_SIZE) - 0.5;
    p.offY = z - ((c / GRID_SIZE) | 0) - 0.5;
    p.strand = false;
    p.rest = c;
    if (this.world.cells[c] === PATH) return true;
    const on = this.strandStep(p, p.speed, 0);
    if (on === null) return false;
    if ('needs' in p) p.state = 'walking';
    return true;
  }

  /** Where the guest's state puts the body this tick (a falling body moves itself; one on a ride is carried). */
  private locateGuest(g: Guest): void {
    if (g.airborne || g.state === 'gone') return;
    if (g.state === 'entering' || g.state === 'inside' || g.state === 'exiting') {
      // Carried: a body is needed in case the ride lets go before the renderer reports one.
      if (g.px === undefined) this.locateOnPath(g);
      return;
    }
    if (g.state === 'arriving' || g.state === 'departing') return this.locateOutside(g);
    if (g.state === 'sitting' && g.bench >= 0) {
      // On the bench, one of its two seats, facing the middle of the path.
      const turn = this.world.itemTurn('bench', g.bench);
      const [ox, oz] = turnOffset(BENCH_OFFSET + 0.02, g.seat ? 0.13 : -0.13, turn);
      const [fx, fz] = turnOffset(1, 0, turn);
      return this.setBody(g, (g.bench % GRID_SIZE) + 0.5 + ox, Math.floor(g.bench / GRID_SIZE) + 0.5 + oz, Math.atan2(fx, fz));
    }
    if (g.state === 'queuing' || g.state === 'unqueuing') {
      const b = g.target !== null ? this.world.buildings.get(g.target) : undefined;
      if (b) return this.locateInLine(g, b);
    }
    if (g.state !== 'unqueuing') g.qOut = null;
    this.locateOnPath(g);
  }

  /** On the paths: along the curve through the corners (walkPose), or standing on the tile (own offset). */
  private locateOnPath(g: Guest): void {
    const after = g.route.length ? g.route[g.route.length - 1] : (g.ahead ?? -1);
    const walking = g.state === 'walking' || g.state === 'leaving';
    this.locateWalker(g, after, walking);
  }

  /**
   * A walker on the paths (guest or worker): mid-step along the curve through the corners; between two steps (one
   * tick: arrived, the next tile not taken yet) on the curve towards the tile they are about to take; standing — on
   * the tile, own offset. A walk from standing starts straight from where they stood (`rest`).
   */
  private locateWalker(p: Guest | Worker, after: number, walking: boolean): void {
    const w = this.bodyTmp;
    // Left the tile they stood on: from now on corners are rounded as usual.
    if (p.rest !== undefined && p.rest !== p.cell) p.rest = -1;
    const prev = p.rest === p.cell ? -1 : p.prevCell;
    if (p.next !== p.cell) {
      this.walkPose(prev, p.cell, p.next, after, p.progress, w);
      return this.setBody(p, w.x + p.offX, w.y + p.offY, Math.atan2(w.dx, w.dy));
    }
    if (walking && after >= 0 && after !== p.cell) {
      this.walkPose(prev, p.cell, after, -1, 0, w);
      return this.setBody(p, w.x + p.offX, w.y + p.offY, Math.atan2(w.dx, w.dy));
    }
    p.rest = p.cell;
    this.cellPos(p, this.gpos);
    this.setBody(p, this.gpos.x, this.gpos.y);
  }

  /**
   * In a line: the line runs from the entrance cell along the queue tiles to the cell the guest joined from; `qDist`
   * is how far along it they are. Waiting: a little to the side by their own offset, facing the entrance. Walking back
   * out: on one side, past the others, facing away, easing into their spot on the path at the end.
   */
  private locateInLine(g: Guest, b: Building): void {
    const chain = this.world.queueChain(b);
    const pts: { x: number; z: number }[] = chain.map((c) => ({ x: (c % GRID_SIZE) + 0.5, z: Math.floor(c / GRID_SIZE) + 0.5 }));
    if (!chain.length || chain[chain.length - 1] !== g.cell) pts.push({ x: (g.cell % GRID_SIZE) + 0.5, z: Math.floor(g.cell / GRID_SIZE) + 0.5 });
    if (pts.length === 1) {
      // A bare entrance: the line grows straight out from the building.
      const f = footprint(b.def, b.rot);
      const dx = pts[0].x - (b.x + f.w / 2);
      const dz = pts[0].z - (b.y + f.h / 2);
      const horizontal = Math.abs(dx) > Math.abs(dz);
      pts.push({ x: pts[0].x + (horizontal ? Math.sign(dx) : 0), z: pts[0].z + (horizontal ? 0 : Math.sign(dz)) });
    }
    let d = g.qDist;
    let i = 0;
    for (; i < pts.length - 2; i++) {
      const seg = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
      if (d <= seg) break;
      d -= seg;
    }
    const a = pts[i];
    const c = pts[i + 1];
    const seg = Math.hypot(c.x - a.x, c.z - a.z) || 1;
    const t = d / seg;
    const ux = (c.x - a.x) / seg;
    const uz = (c.z - a.z) / seg;
    const out = g.state === 'unqueuing';
    let side = g.offX * 0.35;
    let len = 0;
    if (out) {
      for (let j = 0; j < pts.length - 1; j++) len += Math.hypot(pts[j + 1].x - pts[j].x, pts[j + 1].z - pts[j].z);
      // Who stepped out near the end of the line has less room to ease over: the whole way left.
      if (!g.qOut) g.qOut = { q: g.qDist, side, blend: Math.max(0.05, Math.min(OUT_BLEND, (len - g.qDist) / 2)) };
      const k = Math.min(1, Math.max(0, (g.qDist - g.qOut.q) / g.qOut.blend));
      side = g.qOut.side + (OUT_SIDE - g.qOut.side) * k;
    } else g.qOut = null;
    let x = a.x + (c.x - a.x) * t - uz * side;
    let z = a.z + (c.z - a.z) * t + ux * side;
    if (out && g.qOut) {
      const left = len - g.qDist;
      if (left < g.qOut.blend) {
        const f = 1 - Math.max(0, left) / g.qOut.blend;
        const end = pts[pts.length - 1];
        x += (end.x + g.offX - x) * f;
        z += (end.z + g.offY - z) * f;
      }
    }
    this.setBody(g, x, z, out ? Math.atan2(ux, uz) : Math.atan2(-ux, -uz));
  }

  /**
   * Outside the gate, at the guest's own walking pace like everywhere (v0.55.10: a fixed 1.2 cells/s there, and the
   * last bit through the gate in 0.9 s — guests ran in and out of the park): seconds to come up to the booth, the
   * whole arrival (booth, paying, through the gate), and the way out down into the passage.
   */
  outsideWays(g: Guest): { walk: number; total: number; depart: number } {
    const lane = 0.12 + Math.abs(g.offX) * 0.6;
    const bx = LANE_X + boothSide(g.id) * PAY_X;
    const enter = Math.hypot(LANE_X + g.offX * 0.5 - bx, GATE_Z - 0.5 - BOOTH_Z);
    const walk = pathLength(arrivalPath(lane)) / g.speed;
    return { walk, total: walk + PAY_TIME + enter / g.speed, depart: pathLength(departurePath(-lane)) / g.speed };
  }

  /** At the booth window, handing over the entry money (for drawing). */
  paying(g: Guest): boolean {
    if (g.state !== 'arriving') return false;
    const w = this.outsideWays(g).walk;
    return g.timer >= w && g.timer < w + PAY_TIME;
  }

  /** Outside the gate: up from the passage to the booth, paying, through the gate; leaving, down into the passage. */
  private locateOutside(g: Guest): void {
    const lane = 0.12 + Math.abs(g.offX) * 0.6;
    const a = this.alongTmp;
    const ways = this.outsideWays(g);
    if (g.state === 'departing') {
      along(departurePath(-lane), g.timer / ways.depart, a);
      return this.setBody(g, a.x, a.z, Math.atan2(a.dx, a.dz), a.y);
    }
    if (g.timer < ways.walk) {
      along(arrivalPath(lane), g.timer / ways.walk, a);
      return this.setBody(g, a.x, a.z, Math.atan2(a.dx, a.dz), a.y);
    }
    const side = boothSide(g.id);
    const bx = LANE_X + side * PAY_X;
    if (g.timer < ways.walk + PAY_TIME) return this.setBody(g, bx, BOOTH_Z, side > 0 ? Math.PI / 2 : -Math.PI / 2);
    const ix = LANE_X + g.offX * 0.5;
    const iz = GATE_Z - 0.5;
    const t = Math.min(1, Math.max(0, (g.timer - ways.walk - PAY_TIME) / (ways.total - ways.walk - PAY_TIME)));
    this.setBody(g, bx + (ix - bx) * t, BOOTH_Z + (iz - BOOTH_Z) * t, Math.atan2(ix - bx, iz - BOOTH_Z));
  }

  /** A worker's body: on the paths like a guest's (a falling one moves itself). */
  private locateWorker(w: Worker): void {
    if (w.airborne) return;
    this.locateWalker(w, w.route.length ? w.route[w.route.length - 1] : -1, true);
  }

  /** Road → ticket booth (pays the entrance fee there) → through the gate onto the first path cell. */
  private arriving(g: Guest, dt: number): void {
    g.timer += dt;
    const ways = this.outsideWays(g);
    if (!g.paid && g.timer >= ways.walk) {
      g.paid = true;
      let fee = this.world.payEntry ? this.world.entranceFee : 0;
      // Entry vouchers (marketing): free or half price.
      if (g.voucher?.k === 'entry' || g.voucher?.k === 'half') {
        if (g.voucher.k === 'entry') fee = 0;
        else fee = Math.floor(fee / 2);
        g.voucher = null;
      }
      if (fee > 0) {
        // A child's entry is paid by the grown-up leading the family (if they can).
        const leader = g.kid && g.group ? this.byId.get(g.group) : undefined;
        const payer = leader && leader.money >= fee ? leader : g;
        payer.money -= fee;
        payer.spent += fee;
        this.world.income('entry', fee);
        this.income.push({ x: LANE_X + boothSide(g.id) * BOOTH_X, y: BOOTH_Z, amount: fee });
      }
    }
    if (g.timer >= ways.total) {
      g.state = 'idle';
      g.timer = 0;
    }
  }

  private move(g: Guest, dt: number): 'moving' | 'arrived' | 'blocked' {
    if (g.next === g.cell) {
      const n = g.route.pop();
      if (n === undefined) return 'arrived';
      if (this.world.cells[n] !== PATH) {
        g.route.length = 0;
        return 'blocked';
      }
      g.next = n;
      g.progress = 0;
    }
    g.progress += g.speed * (g.needs.rest > TIRED_SLOW ? TIRED_SPEED : 1) * dt;
    if (g.progress >= 1) {
      g.prevCell = g.cell;
      g.cell = g.next;
      g.progress = 0;
      if (!g.route.length) return 'arrived';
    }
    return 'moving';
  }

  private arrive(g: Guest): void {
    if (g.state === 'leaving') {
      if (g.cell === this.world.entrance) {
        g.state = 'departing';
        g.timer = 0;
      } else this.leave(g);
      return;
    }
    if (g.bench >= 0 && g.cell === g.bench) {
      // At the bench: sit down if a seat is still free (someone may have been quicker).
      const seat = this.world.freeSeat(g.bench);
      if (seat >= 0) {
        this.world.takeSeat(g.bench, seat);
        g.seat = seat;
        g.state = 'sitting';
        g.timer = SIT_TIME;
        return;
      }
      g.cooldown = 2;
      return this.toIdle(g);
    }
    if (g.target !== null) {
      const b = this.world.buildings.get(g.target);
      if (b && this.world.accessCells(b).includes(g.cell)) {
        // Join the end of the line if there is room; a full line sends the guest elsewhere. As in RCT
        // (GuestTriedToEnterFullQueue) that is no thought and no lost mood — the guest just picks something else, and
        // the ride is marked full so others don't head there. v0.54.3: the guest thought "the line is full", and it was
        // the top complaint of sad guests (56 %) though it cost no mood; most of it came from the info kiosk.
        if (b.queue.length >= this.queuePlaces(b)) {
          this.queueFull.add(b.id);
          if (b.def.category === 'ride') {
            this.lastQueueFull = this.time;
            this.turnedAway.push([this.time, b.id]);
            if (this.turnedAway.length > 500) this.turnedAway.shift();
          }
          g.cooldown = 4;
          g.lastVisited = b.id;
          return this.toIdle(g);
        }
        this.queueFull.delete(b.id);
        b.queue.push(g.id);
        g.state = 'queuing';
        g.timer = 0;
        g.qDist = this.queueLength(b, g.cell);
        return;
      }
    }
    this.toIdle(g);
  }

  /**
   * Gives up the place in the line at once (others move up), but walks back along it to the path cell the guest
   * joined from instead of popping up there (from the front of a long line that looked like vanishing).
   */
  private stepOutOfLine(g: Guest, b: Building): void {
    const q = b.queue.indexOf(g.id);
    if (q >= 0) b.queue.splice(q, 1);
    if (g.slot >= 0 && b.slots[g.slot] === g.id) b.slots[g.slot] = 0;
    g.slot = -1;
    g.state = 'unqueuing';
  }

  /** Walking back out of a line; at its end (the join cell) the guest is free again. */
  private unqueue(g: Guest, dt: number): void {
    const b = g.target !== null ? this.world.buildings.get(g.target) : undefined;
    if (!b) return this.toIdle(g);
    g.qDist += g.speed * dt;
    if (g.qDist >= this.queueLength(b, g.cell)) this.toIdle(g);
  }

  /** How many guests fit in the line: 4 per queue tile, a few at a bare entrance. */
  queuePlaces(b: Building): number {
    const chain = this.world.queueChain(b);
    return chain.length && this.world.cells[chain[0]] === QUEUE ? chain.length * PER_TILE : NO_QUEUE_PLACES;
  }

  /** Length of the line from the entrance to the guest's join cell, in cells. */
  queueLength(b: Building, joinCell: number): number {
    const chain = this.world.queueChain(b);
    if (!chain.length) return 0;
    return chain.length - 1 + (chain[chain.length - 1] === joinCell ? 0 : 1);
  }

  private queue(g: Guest, dt: number): void {
    const b = g.target !== null ? this.world.buildings.get(g.target) : undefined;
    if (b?.phase === 'broken') {
      g.happiness -= 5;
      g.cooldown = 3;
      g.lastVisited = b.id;
      this.lastBrokenQueue = this.time;
      this.emote(g, 'broken', true, b);
      return this.stepOutOfLine(g, b);
    }
    // Demolished, moved away, or its queue/entrance/exit broken.
    if (!b || !this.world.accessCells(b).includes(g.cell)) return this.toIdle(g);
    const place = b.queue.indexOf(g.id);
    if (place < 0) return this.toIdle(g);
    const isRide = b.def.category === 'ride';
    // Walk down the line to one's place.
    const want = place * QUEUE_SPACING;
    if (g.qDist > want) g.qDist = Math.max(want, g.qDist - g.speed * 0.8 * dt);
    // A Ferris wheel takes guests only into the empty place at the bottom; other rides into any free place.
    const bottom = b.def.stepLoad ? this.bottomSlot(b) : -1;
    // A wheel loading for MAX_LOAD already takes nobody more: it goes with whoever is on (the line waits for the next).
    const closed = b.def.stepLoad && b.phaseTime >= this.maxLoad(b);
    const slot = b.def.stepLoad ? (bottom >= 0 && !closed ? (this.seatsOf(b, bottom).find((s) => b.slots[s] === 0) ?? -1) : -1) : b.slots.indexOf(0);
    // A ride waiting to be refurbished takes nobody more on (the line waits).
    if (place === 0 && g.qDist <= 0.01 && slot >= 0 && (!isRide || (b.phase === 'loading' && !b.refurbish))) {
      // A voucher for this ride or this kind of stall makes it free once (marketing).
      const v = g.voucher;
      const free = !!v && ((v.k === 'ride' && v.b === b.id) || (v.k === 'food' && v.d === b.def.id));
      if (free) g.voucher = null;
      const buy = this.purchase(g, b);
      g.buy = buy.item;
      const price = free ? 0 : buy.price;
      const fair = buy.fair;
      if (g.money < price || !willPay(price, fair, Math.random())) {
        if (g.money >= price) {
          b.refusals++;
          this.lastTooExpensive = this.time;
          this.lastExpensive = b;
          this.emote(g, 'expensive', true, b);
        }
        g.happiness -= 6;
        g.cooldown = 5;
        g.lastVisited = b.id; // look for something else
        return this.stepOutOfLine(g, b);
      }
      g.money -= price;
      g.spent += price;
      // Rides collect tickets for the session and pay out when it ends; shops are paid at the counter.
      if (isRide) b.pending += price;
      else {
        if (price) {
          this.world.earn(price, b);
          this.income.push({ ...this.center(b), amount: price });
        }
        if (buy.goods) this.world.spend('goods', buy.goods);
      }
      b.queue.shift();
      b.slots[slot] = g.id;
      g.slot = slot;
      g.state = 'entering';
      g.wayLen = null;
      g.timer = this.walkTimeOf(g, b);
      return;
    }
    g.timer += dt;
    // A short wait is fine; a long one spoils the mood.
    if (g.timer > (isRide ? QUEUE_PATIENCE_RIDE : QUEUE_PATIENCE_SHOP)) g.happiness -= (isRide ? 0.25 : 0.6) * dt;
    if (g.timer > (isRide ? MAX_WAIT_RIDE : MAX_WAIT_SHOP)) {
      this.emote(g, 'waitTooLong', true, b);
      g.happiness -= 8;
      g.cooldown = 4;
      this.stepOutOfLine(g, b);
    }
  }

  private entering(g: Guest, b: Building, dt: number): void {
    g.timer -= dt;
    if (g.timer > 0) return;
    g.state = 'inside';
    // Rides keep the guest until the session ends (updateRide); shops serve for a fixed time.
    g.timer = b.def.category === 'ride' ? 0 : b.def.duration;
  }

  private inside(g: Guest, b: Building, dt: number): void {
    if (b.def.category === 'ride') {
      // Stuck on a ride stopped by an emergency: the longer the wait, the worse the mood.
      if (b.phase === 'broken' && b.breakdown === 'stop') g.happiness -= STUCK_ANNOYANCE * dt;
      return;
    }
    g.timer -= dt;
    if (g.timer <= 0) this.finishVisit(g, b);
  }

  /** The visit is done: needs and happiness change, the guest starts getting out. */
  private finishVisit(g: Guest, b: Building): void {
    b.visits++;
    const r = rideRatings(this.world, b);
    if (r) {
      // The more exciting the ride, the more fun; intense rides above taste scare, nausea builds up.
      // A ride is fun for a while, not for the whole visit: guests go on another soon (RCT guests spend their visit
      // riding). v0.54: was 25 + 10 × excitement — a guest rode 1.1 times a visit and the rides stood half empty.
      g.needs.fun = Math.max(0, g.needs.fun - Math.min(95, RIDE_FUN_BASE + r.excitement * RIDE_FUN_PER_EXCITEMENT));
      let joy = RIDE_JOY_BASE + r.excitement * RIDE_JOY_PER_EXCITEMENT;
      if (r.intensity > g.thrill + 1) joy -= 6;
      g.happiness = Math.min(100, g.happiness + joy);
      g.nausea = Math.min(100, g.nausea + r.nausea * NAUSEA_PER_RATING * (1.2 - g.stomach));
      this.emote(
        g,
        r.intensity > g.thrill + 1 ? 'scared' : g.nausea > 60 ? 'queasy' : r.intensity < g.thrill - 3 ? 'bored' : r.excitement >= 4 ? 'thrilled' : 'happy',
        true,
        b,
      );
    } else {
      for (const [n, amount] of Object.entries(b.def.satisfies) as [Need, number][]) {
        g.needs[n] = Math.max(0, g.needs[n] - amount);
      }
      // Salty food makes guests thirsty.
      if (b.def.salty) g.needs.thirst = Math.min(100, g.needs.thirst + b.def.salty);
      if (b.def.heals) g.nausea = 0;
      g.happiness = Math.min(100, g.happiness + b.def.joy);
      // What was bought at the counter (a kiosk sells maps or umbrellas); the main item if nothing was noted.
      const item = g.buy ?? b.def.item;
      g.buy = null;
      if (item === 'balloon') g.balloon = pick(BALLOON_COLORS);
      else if (item === 'map') {
        g.map = true;
        g.lost = 0;
      } else if (item === 'umbrella') g.umbrella = pick(UMBRELLA_COLORS);
      else if (item === 'souvenir') {
        // Puts the park cap on right away (in the stall's color).
        g.souvenir = true;
        g.hairStyle = 3;
        g.cap = b.def.color;
      }
      else if (item === 'cash') {
        g.money += Math.round(rand(...CASH));
        g.withdrawals++;
      }
      // Food and drinks leave a wrapper or a cup once finished.
      if (b.def.goods && !item) g.trash = rand(6, 18);
      this.emote(g, b.def.satisfies.bladder || b.def.heals || item === 'cash' ? 'relief' : item ? 'happy' : 'yum', true, b);
    }
    g.visited.push(b.id);
    if (g.visited.length > VISITS_KEPT) g.visited.shift();
    g.lastVisited = b.id;
    g.cooldown = 0;
    g.state = 'exiting';
    g.wayLen = null;
    g.timer = this.walkTimeOf(g, b);
  }

  /** Walking out; rides let guests out at their exit, onto the path there. */
  private exiting(g: Guest, b: Building, dt: number): void {
    // On a Ferris wheel a rider gets off only when their place is at the bottom.
    if (b.def.stepLoad && g.timer >= this.walkTimeOf(g, b) - 1e-6 && this.bottomSlot(b) !== this.placeOf(b, g.slot)) return;
    // Walking out: the seat is free for the next rider already (they walk in while this one walks out).
    if (b.slots[g.slot] === g.id) b.slots[g.slot] = 0;
    g.timer -= dt;
    if (g.timer > 0) return;
    const ex = this.world.exitAt(b.def, b.x, b.y, b.rot);
    if (ex && this.world.isPath(ex.x, ex.y)) {
      const i = this.world.idx(ex.x, ex.y);
      g.cell = g.next = g.prevCell = i;
      g.progress = 0;
    }
    this.toIdle(g);
  }

  /**
   * Queues a bubble over the guest. Minor ones (complaints, dirt) at most every EMOTE_GAP seconds per guest;
   * `important` ones (the outcome of a visit, a refusal) always show.
   */
  private emote(g: Guest, emote: Emote, important = false, about?: Building): void {
    // The guest remembers it (repeats of the same thought just refresh its time) — even when no bubble shows.
    const b = about?.id ?? -1;
    const last = g.thoughts[g.thoughts.length - 1];
    if (last && last.e === emote && last.b === b) last.t = this.time;
    else {
      g.thoughts.push({ e: emote, b, t: this.time });
      if (g.thoughts.length > THOUGHTS_KEPT) g.thoughts.shift();
    }
    if (!important && this.time - g.emoteAt < EMOTE_GAP) return;
    g.emoteAt = this.time;
    this.emotes.push({ guest: g.id, emote });
    if (this.emotes.length > 200) this.emotes.shift(); // nobody drains them (no view): keep it bounded
  }

  private toIdle(g: Guest): void {
    g.ahead = -1;
    // Out of a line (it was cut, the ride is gone, they gave up): they are where their body is along it, not back at
    // the cell they joined from — no jump. A queue tile isn't a path: the footing rule walks them off it.
    if ((g.state === 'queuing' || g.state === 'unqueuing') && g.px !== undefined) this.settleAtBody(g);
    const b = g.target !== null ? this.world.buildings.get(g.target) : undefined;
    if (b) {
      if (g.slot >= 0 && b.slots[g.slot] === g.id) b.slots[g.slot] = 0;
      const q = b.queue.indexOf(g.id);
      if (q >= 0) b.queue.splice(q, 1);
    }
    if (g.seat >= 0) this.world.leaveSeat(g.bench, g.seat);
    g.bench = -1;
    g.seat = -1;
    g.danceWith = -1;
    g.state = 'idle';
    g.target = null;
    g.slot = -1;
    g.steer = -1;
  }

  // ---------- what a guest knows of the park (RCT: without a map only what they have seen) ----------

  /** Does the guest know of this building (seen it, been there, or has a map)? */
  /**
   * Share (0..1) of the guests in the park who know of this building (have seen it or carry a map) — the ride window
   * shows it: a ride few guests know of stands empty however good it is. Null with nobody in the park.
   */
  awareness(b: Building): number | null {
    let all = 0;
    let know = 0;
    for (const g of this.guests) {
      if (g.state === 'arriving' || g.state === 'departing' || g.state === 'gone') continue;
      all++;
      if (this.knows(g, b)) know++;
    }
    return all ? know / all : null;
  }

  private knows(g: Guest, b: Building): boolean {
    return g.map || g.known.includes(b.id);
  }

  /** Looks around: buildings within SIGHT (to their nearest edge, roughly) become known. */
  private look(g: Guest): void {
    if (g.map) return;
    this.position(g, this.gpos);
    const gx = this.gpos.x;
    const gy = this.gpos.y;
    // Signposts close by: their reach counts as seen too.
    const signs: { x: number; y: number }[] = [];
    for (const b of this.world.buildings.values()) {
      if (b.def.id !== 'sign') continue;
      const c = this.center(b);
      if ((c.x - gx) ** 2 + (c.y - gy) ** 2 <= SIGN_READ * SIGN_READ) signs.push({ x: c.x, y: c.y });
    }
    for (const b of this.world.buildings.values()) {
      if (b.def.category === 'decor' || g.known.includes(b.id)) continue;
      const c = this.center(b);
      const reach = SIGHT + Math.max(b.def.w, b.def.h) / 2;
      const seen = (c.x - gx) ** 2 + (c.y - gy) ** 2 <= reach * reach;
      if (seen || signs.some((s) => (c.x - s.x) ** 2 + (c.y - s.y) ** 2 <= SIGN_REACH * SIGN_REACH)) g.known.push(b.id);
    }
    // Forget buildings that are gone (ids may be reused).
    if (g.known.length > 8 && g.known.some((id) => !this.world.buildings.has(id))) g.known = g.known.filter((id) => this.world.buildings.has(id));
  }

  /** A step onto a new cell: remember it (for exploring), look around. */
  private stepped(g: Guest): void {
    g.trail.push(g.cell);
    if (g.trail.length > TRAIL_LEN) g.trail.shift();
    this.look(g);
  }

  /**
   * Finding the way by eye (no map) to a known building further than the guest can see the way: at each junction
   * the way that heads towards it (sometimes another one). Once the way is in sight, the exact path; after too many
   * steps the guest is lost.
   */
  private steerStep(g: Guest): void {
    const world = this.world;
    const b = g.target !== null ? world.buildings.get(g.target) : undefined;
    if (!b) return this.toIdle(g);
    const goals = world.accessCells(b);
    if (!goals.length) return this.toIdle(g);
    if (goals.includes(g.cell)) {
      g.steer = -1; // there: `move` reports arrival
      return;
    }
    const near = findPath(world, g.cell, (c) => goals.includes(c), SEE_WAY);
    if (near) {
      g.route = near;
      g.steer = -1;
      return;
    }
    if (--g.steer <= 0) {
      g.lost = rand(...LOST_TIME);
      this.lastLost = this.time;
      this.emote(g, 'lost', true);
      this.toIdle(g);
      return this.wander(g);
    }
    // The step picked a step early (if it's still a path next to here), else a fresh pick.
    const ahead = g.ahead ?? -1;
    g.ahead = -1;
    const ok = ahead >= 0 && world.cells[ahead] === PATH && world.neighbors(g.cell).includes(ahead);
    const step = ok ? ahead : this.steerChoice(g, g.cell, g.prevCell);
    if (step < 0) return this.toIdle(g);
    g.route = [step];
  }

  /**
   * The way by eye from `from` (having come from `prev`): mostly the neighbour that points at the target, now and
   * then another one; a way just walked counts as worse. -1 if there is no path on.
   */
  private steerChoice(g: Guest, from: number, prev: number): number {
    const world = this.world;
    const b = g.target !== null ? world.buildings.get(g.target) : undefined;
    if (!b) return -1;
    const opts = world.neighbors(from).filter((n) => world.cells[n] === PATH);
    if (!opts.length) return -1;
    const forward = opts.filter((o) => o !== prev);
    const pool = forward.length ? forward : opts;
    const c = this.center(b);
    const d = (n: number) => ((n % GRID_SIZE) + 0.5 - c.x) ** 2 + (Math.floor(n / GRID_SIZE) + 0.5 - c.y) ** 2;
    const score = (n: number) => d(n) * (g.trail.includes(n) ? 1.6 : 1);
    return Math.random() < STEER_RANDOM ? pick(pool) : pool.reduce((a, n) => (score(n) < score(a) ? n : a));
  }

  private decide(g: Guest): void {
    this.look(g);
    if (this.followLeader(g)) return;
    // Lost: wander about, unless an info kiosk is in sight.
    if (g.lost > 0) {
      if (!g.map && this.shopForItem(g)) return;
      return this.wander(g);
    }
    if (g.cooldown <= 0) {
      // Came because of a ride's advertising / a free-ride voucher: to that ride first (RCT2 guestHeadingToRideId).
      if (g.headTo != null) {
        const ad = this.world.buildings.get(g.headTo);
        g.headTo = null;
        if (ad && this.goToAny(g, [ad])) return;
      }
      if (g.money < LOW_CASH && this.goToAtm(g)) return;
      // Wet in the rain: an umbrella before anything else, if there is a stall they can see (or know of, with a map).
      if (this.world.raining && !g.umbrella && this.goForUmbrella(g)) return;
      // A map first (RCT: guests pick one up at a kiosk by the gate), before heading off anywhere.
      if (!g.map && this.wantMap(g)) return;
      // Feeling sick: to first aid before anything else (if the guest knows one).
      if (g.nausea >= QUEASY_SEEK && this.goToFirstAid(g)) return;
      const need = this.urgentNeed(g);
      if (need) {
        // Tired: a bench first, otherwise a coffee (shops that ease `rest`).
        const found = need === 'rest' ? (this.goToBench(g) ? 'ok' : this.goTo(g, 'rest')) : this.goTo(g, need);
        if (found === 'ok') return;
        this.lastComplaint[need] = this.time;
        // "No ride suits me" was just thought (goTo); don't also think "nothing to do".
        if (!(need === 'fun' && this.lastNoRideForMe === this.time)) this.emote(g, NEED_EMOTE[need]);
        if (found === 'unknown') {
          // There is one somewhere, but the guest hasn't seen it: walk on and look (RCT), check again soon.
          g.happiness -= 0.5;
          g.cooldown = SEARCH_RECHECK;
        } else {
          g.happiness -= 4;
          g.cooldown = 6;
        }
      } else if (this.shopForItem(g)) return;
    }
    this.wander(g);
  }

  /**
   * A group member goes where the leader goes: to the same ride or shop if they can (a kid skips the coaster and
   * waits by it), otherwise they walk back to the leader and wait next to them. Only a pressing need of their own
   * (the toilet) takes them away for a moment. Returns false when the guest decides for themselves.
   */
  private followLeader(g: Guest): boolean {
    if (!g.group || g.group === g.id) return false;
    const leader = this.byId.get(g.group);
    if (!leader || leader.state === 'leaving' || leader.state === 'departing' || leader.state === 'gone') {
      this.leave(g);
      return true;
    }
    if (g.needs.bladder >= 85 || (g.nausea >= QUEASY_SEEK && this.hasFirstAid())) return false;
    if (g.cooldown > 0) return true;
    // The leader sat down to rest: sit too if a seat is free close by (otherwise wait by them, resting standing).
    if (leader.state === 'sitting' && this.sitNearLeader(g)) return true;
    const busy = leader.state === 'walking' || leader.state === 'queuing' || leader.state === 'entering' || leader.state === 'inside';
    const b = busy && leader.target !== null && leader.bench < 0 ? this.world.buildings.get(leader.target) : undefined;
    if (b && b.id !== g.lastVisited && g.money >= this.world.ticket(b) && (b.def.category !== 'ride' || this.suits(g, b)) && this.goToAny(g, [b])) return true;
    this.position(leader, this.gpos);
    const lx = this.gpos.x;
    const ly = this.gpos.y;
    this.position(g, this.gpos);
    if ((lx - this.gpos.x) ** 2 + (ly - this.gpos.y) ** 2 > GROUP_GAP * GROUP_GAP) {
      const goal = leader.next;
      const route = findPath(this.world, g.next, (c) => c === goal);
      if (route && route.length) {
        g.route = route;
        g.target = null;
        g.state = 'walking';
        g.cooldown = 1;
        return true;
      }
    }
    // Close enough: wait by the leader.
    g.cooldown = 1;
    return true;
  }

  /** Tiredness that decides when a guest gets up: a leader's is the tiredest of their group, anyone else's their own. */
  private groupRest(g: Guest): number {
    let rest = g.needs.rest;
    if (g.group === g.id) for (const o of this.guests) if (o.group === g.id) rest = Math.max(rest, o.needs.rest);
    return rest;
  }

  /** A group member standing by their leader who sits on a bench. */
  private restingWithGroup(g: Guest): boolean {
    if (!g.group || g.group === g.id || g.state !== 'idle') return false;
    return this.byId.get(g.group)?.state === 'sitting';
  }

  /** A tired group member takes a free seat on a bench close to the sitting leader; false if there is none nearby. */
  private sitNearLeader(g: Guest): boolean {
    if (g.needs.rest < 1) return false;
    const w = this.world;
    const route = findPath(w, g.next, (c) => w.freeSeat(c) >= 0);
    if (!route || route.length > GROUP_BENCH_REACH) return false;
    g.bench = route.length ? route[0] : g.next;
    g.target = null;
    g.route = route;
    g.state = 'walking';
    return true;
  }

  private hasFirstAid(): boolean {
    for (const b of this.world.buildings.values()) if (b.def.heals) return true;
    return false;
  }

  /** A queasy guest heads for the nearest first aid room they know of; false if there is none they can reach. */
  private goToFirstAid(g: Guest): boolean {
    const aids = [...this.world.buildings.values()].filter((b) => b.def.heals && this.knows(g, b));
    return aids.length > 0 && this.goToAny(g, aids, true);
  }

  private hasKids(leader: Guest): boolean {
    return this.guests.some((o) => o.group === leader.id && o.kid);
  }

  private urgentNeed(g: Guest): Need | null {
    // A group's leader decides for everyone: the most pressing hunger, thirst or tiredness in the group counts.
    let needs = g.needs;
    if (g.group === g.id) {
      needs = { ...g.needs };
      for (const o of this.guests) {
        if (o.group !== g.id || o === g) continue;
        for (const n of ['fun', 'hunger', 'thirst', 'rest'] as const) needs[n] = Math.max(needs[n], o.needs[n]);
      }
    }
    let best: Need | null = null;
    let score = 0;
    for (const n of NEEDS) {
      const t = NEED_THRESHOLD[n];
      if (needs[n] < t) continue;
      const s = ((needs[n] - t) / (100 - t) + 0.01) * NEED_PRIORITY[n];
      if (s > score) {
        score = s;
        best = n;
      }
    }
    return best;
  }

  /**
   * Sends the guest to a building that satisfies the need: 'ok'; 'unknown' — there are some, but the guest knows of
   * none (no map): they walk on and look; 'none' — nothing in the park (or nothing reachable / to their taste).
   */
  private goTo(g: Guest, need: Need): 'ok' | 'unknown' | 'none' {
    const kind = [...this.world.buildings.values()].filter((b) => (b.def.satisfies[need] ?? 0) > 0);
    let all = kind.filter((b) => this.knows(g, b));
    if (kind.length && !all.length) return 'unknown';
    if (need === 'fun') {
      const rides = all;
      // A parent picks rides the kids like (and rides along, even if it's a bit tame for them).
      const kids = g.group === g.id ? this.guests.filter((o) => o.group === g.id && o.kid) : [];
      const forKids = kids.length ? all.filter((b) => kids.every((k) => this.suits(k, b))) : [];
      all = forKids.length ? forKids : all.filter((b) => this.suits(g, b));
      if (rides.length && !all.length) {
        this.lastNoRideForMe = this.time;
        this.emote(g, 'picky');
      }
    }
    if (!all.length) return 'none';
    // Guests see how long a line is: a full one (or one marked full, RCT flag) only if every other choice is full too.
    const roomy = all.filter((b) => b.queue.length < this.queuePlaces(b) && !this.queueFull.has(b.id));
    if (roomy.length) all = roomy;
    const attempts = [all];
    if (need === 'fun') {
      // RCT (GuestFindBestRideToGoOn): "pick the most exciting ride" the guest would go on and hasn't been on yet
      // (here: not just now, and not in the last few visits if there is any other). v0.54.3: was a random pick
      // weighted by excitement — the coaster got 1.7 % of the rides and took 19 months to pay back.
      const fresh = all.filter((b) => b.id !== g.lastVisited);
      const unridden = fresh.filter((b) => !g.visited.includes(b.id));
      const byThrill = (unridden.length ? unridden : fresh).sort((a, b) => this.excitement(b) - this.excitement(a));
      attempts.unshift(...byThrill.slice(0, RIDE_TRIES).map((b) => [b]));
    }
    for (const candidates of attempts) if (this.goToAny(g, candidates, true)) return 'ok';
    return 'none';
  }

  /**
   * Sends the guest to the nearest reachable building of these; false if none can be reached. `byEye`: a guest
   * without a map takes the exact way only if it is short (SEE_WAY cells) — further away they find the way by eye
   * (`steerStep`), and in a tangled park may get lost.
   */
  private goToAny(g: Guest, candidates: Building[], byEye = false): boolean {
    const goals = new Map<number, number>();
    for (const b of candidates) for (const c of this.world.accessCells(b)) goals.set(c, b.id);
    const route = findPath(this.world, g.next, (c) => goals.has(c));
    if (!route) return false;
    g.target = goals.get(route.length ? route[0] : g.next)!;
    g.ahead = -1;
    g.state = 'walking';
    if (byEye && !g.map && route.length > SEE_WAY) {
      g.route = [];
      g.steer = Math.round(route.length * STEER_SLACK + STEER_EXTRA);
      return true;
    }
    g.route = route;
    g.steer = -1;
    return true;
  }

  /** Does the guest want to ride this? Tested, intensity within taste, not too sickening when already queasy. */
  private suits(g: Guest, b: Building): boolean {
    const r = rideRatings(this.world, b);
    if (!r) return true;
    if (!b.tested) return false;
    // Too scary above taste + 2.2 (was + 1.5: most adults never rode the coaster, the park's top ride stood half
    // empty and took 2+ years to pay back — balance audit).
    if (r.intensity > g.thrill + TOO_SCARY) return false; // too scary
    // Too boring only for real thrill seekers (was −4.5: half the adults never went on a Ferris wheel or a carousel,
    // and the wheel stood almost empty — balance audit).
    if (r.intensity < g.thrill - TOO_BORING) return false; // too boring
    if (g.nausea > 50 && r.nausea > 1.5) return false;
    return true;
  }

  private excitement(b: Building): number {
    return rideRatings(this.world, b)?.excitement ?? 0;
  }

  /** Guests turned away by full ride lines in the last `seconds`, and the ride that turned away the most. */
  turnedAwayCount(seconds: number): { count: number; ride: Building | undefined } {
    const by = new Map<number, number>();
    let count = 0;
    for (const [t, id] of this.turnedAway) {
      if (this.time - t > seconds) continue;
      count++;
      by.set(id, (by.get(id) ?? 0) + 1);
    }
    const top = [...by].sort((a, b) => b[1] - a[1])[0];
    return { count, ride: top ? this.world.buildings.get(top[0]) : undefined };
  }

  private wander(g: Guest): void {
    const c = g.next;
    const x = c % GRID_SIZE;
    const opts: number[] = [];
    const add = (n: number) => {
      if (n >= 0 && n < this.world.cells.length && this.world.cells[n] === PATH) opts.push(n);
    };
    if (x > 0) add(c - 1);
    if (x < GRID_SIZE - 1) add(c + 1);
    add(c - GRID_SIZE);
    add(c + GRID_SIZE);
    if (!opts.length) return;
    const forward = opts.filter((o) => o !== g.prevCell);
    const pool = forward.length ? forward : opts;
    // Exploring: ways not walked lately first (RCT guests without a map wander until they see what they want).
    const fresh = pool.filter((o) => !g.trail.includes(o));
    g.route = [pick(fresh.length ? fresh : pool)];
    g.state = 'walking';
    g.target = null;
    g.steer = -1;
  }

  /**
   * Someone off the paths (RCT: a path or ride lifted from under them drops them on the grass): one step of the walk
   * over the grass to the nearest path joined to the gate. True while still on the way, false once on that path,
   * null when there is no such path in the park.
   */
  private strandStep(p: Guest | Worker, speed: number, dt: number): boolean | null {
    const cells = this.world.cells;
    if (!p.strand) {
      // Caught between two cells: they stay on the nearer one (snapping back to where the step began looked like a
      // jump).
      if (p.next !== p.cell && p.progress > 0.5) {
        p.prevCell = p.cell;
        p.cell = p.next;
      }
      const route = strandRoute(this.world, p.cell);
      if (!route) return null;
      p.strand = true;
      p.route = route;
      p.next = p.cell;
      p.progress = 0;
    }
    if (p.next === p.cell) {
      const n = p.route.pop();
      if (n === undefined) {
        p.strand = false;
        return cells[p.cell] === PATH ? false : this.strandStep(p, speed, dt);
      }
      // Something was built in the way: find another way.
      if (cells[n] === BUILDING) {
        p.strand = false;
        return this.strandStep(p, speed, dt);
      }
      p.next = n;
      p.progress = 0;
    }
    p.progress += speed * dt;
    if (p.progress >= 1) {
      p.prevCell = p.cell;
      p.cell = p.next;
      p.progress = 0;
      if (!p.route.length && cells[p.cell] === PATH) {
        // On a path: the walk over the grass ends here, and the next walk starts from standing (bodies.ts `rest`).
        p.strand = false;
        p.rest = p.cell;
        return false;
      }
    }
    return true;
  }

  /** A worker off the paths walks to one first (true while on the way); with no path left, back to the gate. */
  private workerStranded(w: Worker, dt: number): boolean {
    // In the air: falling (bodies.ts). On the ground: the footing rule — off the paths, they stop working and walk
    // over the grass to one.
    if (w.airborne) {
      this.fall(w, dt);
      return true;
    }
    if (!w.strand && (w.px === undefined || this.standable(w.px, w.pz!))) return false;
    if (!w.strand) {
      w.route = [];
      w.work = 0;
      w.job = -1;
      w.task = -1;
      if (!this.landOn(w)) return false;
    }
    const on = this.strandStep(w, w.speed, dt);
    if (on === null) {
      w.strand = false;
      w.cell = w.next = w.prevCell = this.world.entrance;
      w.progress = 0;
      w.route = [];
      return false;
    }
    if (!on) w.route = [];
    return on;
  }

  private leave(g: Guest): void {
    // Give up the place in a line (a guest may leave the park straight from a queue).
    this.toIdle(g);
    const route = findPath(this.world, g.next, (c) => c === this.world.entrance);
    if (!route) {
      g.state = 'gone';
      return;
    }
    g.route = route;
    g.state = 'leaving';
  }
}
