import { SEASON_RAIN, seasonOf, type Season } from './seasons';
import { advanceWeather, newWeather, type Weather, type WeatherState } from './weather';
import { advance, allResearched, isUnlocked, monthlyCost, newResearch, RESEARCH, restoreResearch, type ResearchState } from './research';
import { BUILDING_BY_ID, footprint, rotateCell, type BuildingDef, type Rotation, type Item } from './buildings';
import { INSPECT_DEFAULT, INSPECT_INTERVALS, NEW_RELIABILITY } from './maintenance';
import {
  RIDE_LIGHT_REACH,
  SHOP_LIGHT_REACH,
  LAMP_COST,
  LAMP_REACH,
  LAMP_UPKEEP,
  BENCH_COST,
  BENCH_SEATS,
  BIN_CAPACITY,
  BIN_COST,
  ENTRANCE_X,
  ENTRANCE_Y,
  GRID_SIZE,
  MAX_LITTER,
  PATH_COSTS,
  QUEUE_COST,
  REFUND_RATE,
  SAVE_VERSION,
  START_MONEY,
} from './config';
import {
  DAY_SECONDS,
  emptyReport,
  INTEREST_RATE,
  LOAN_STEP,
  MAX_LOAN,
  MONTH_SECONDS,
  DAYS_PER_MONTH,
  STAFF_WAGE,
  START_LOAN,
  type ExpenseKind,
  type IncomeKind,
  type MonthReport,
} from './economy';
import { AWARD_KINDS, type Award } from './awards';
import { isClosed, loadTrack, saveTrack, trackCells, type TrackDesign, type TrackSave } from './track';
import { trackRide } from './trackRide';
import { CAMPAIGN_KINDS, CAMPAIGN_WEEK_COST, campaignAllowed, DAYS_PER_WEEK, MAX_WEEKS, type Campaign, type CampaignKind } from './marketing';

export const EMPTY = 0;
export const PATH = 1;
export const BUILDING = 2;
/** Queue path: only for guests lining up for the ride whose entrance it leads to. */
export const QUEUE = 3;

/**
 * Ride cycle: guests board, the ride runs, guests get off. A new ride first does an empty test run ('testing'):
 * its ratings are unknown until then. Shops and facilities stay in 'loading'. A ride that broke down stays 'broken'
 * until a mechanic repairs it.
 */
export type RidePhase = 'testing' | 'loading' | 'running' | 'unloading' | 'broken';

export interface Building {
  id: number;
  def: BuildingDef;
  /** Top-left cell of the rotated footprint. */
  x: number;
  y: number;
  rot: Rotation;
  /** Ticket / item price set by the player, coins. Starts at def.price. */
  price: number;
  /** Price of the second item (def.item2), if the building sells one. */
  price2: number;
  /** Guests who turned around because the price was too high (since the price was last changed). */
  refusals: number;
  /** Game time (s) when it was built: rides lose value with age. */
  built: number;
  /** A ride has finished its test run, so its ratings are known and guests may ride. */
  tested: boolean;
  /** Guests waiting in line, first = next to board. */
  queue: number[];
  /** Guest id per seat/place, 0 = free. Length = def.capacity. */
  slots: number[];
  phase: RidePhase;
  /** Seconds in the current phase. */
  phaseTime: number;
  /** Tickets of the current ride session, credited to the park when the session ends. */
  pending: number;
  visits: number;
  revenue: number;
  /** Rides: 0..100, drops with every session; the lower, the likelier a breakdown (see maintenance.ts). */
  reliability: number;
  /** Game time (s) of the last mechanic inspection or repair. */
  inspected: number;
  breakdowns: number;
  /**
   * Step-loading rides (Ferris wheel): which place is at the bottom, in places (grows as the wheel turns; the bottom
   * place is round(turn) mod capacity), and where it is turning to. Not saved: a loaded ride starts at 0.
   */
  turn: number;
  turnGoal: number;
  /** Rides: share of recent time spent broken, 0..100 (a running average; lowers the park rating). */
  downtime: number;
  /** Rides: index in INSPECT_INTERVALS — how often mechanics inspect it (the player sets it in the ride window). */
  inspectEvery: number;
  /** What broke ('stop': emergency stop mid-session, riders stuck on it; 'worn': at the end of a session). */
  breakdown: Breakdown;
  /** This session stops with an emergency at this share of it; -1 = no stop planned. */
  stopAt: number;
  /** Refurbishing is paid for: done as soon as nobody is on the ride (Simulation `updateRide`). */
  refurbish: boolean;
  /**
   * Rides: when a loaded ride departs (RCT's "wait for … load"): 0 — as soon as someone is on, 1 — half full (the
   * default), 2 — full (but not longer than FULL_LOAD_MAX). See Simulation `updateRide`.
   */
  loadMode: number;
}

export type Breakdown = '' | 'stop' | 'worn';
export type Bubbles = 'important' | 'all' | 'off';
export const BUBBLE_MODES: Bubbles[] = ['important', 'all', 'off'];

export type PlaceError = 'outOfBounds' | 'occupied' | 'noMoney' | 'locked' | 'notClosed' | 'stalls';

/**
 * Things that stand on a path cell (not buildings). Their arrays (`bins`, `lamps`, `benches`) hold 0 = none, or
 * 1 + turn: turn 0..3 is how many quarter turns the thing is rotated around the cell center (which side or corner of
 * the tile it stands at, which way a bench faces). Any non-zero value still means "there is one here".
 */
export type PathItem = 'bin' | 'lamp' | 'bench';
/** Bits of World `broken` per path item kind. */
export const ITEM_BIT: Record<PathItem, number> = { bin: 1, lamp: 2, bench: 4 };
export const PATH_ITEMS: PathItem[] = ['bin', 'lamp', 'bench'];

/** An offset from a cell center turned by `turn` quarter turns (+x towards +z per turn), as the views draw it. */
export function turnOffset(ox: number, oz: number, turn: number): [number, number] {
  for (let k = 0; k < (turn & 3); k++) [ox, oz] = [-oz, ox];
  return [ox, oz];
}

/**
 * Path surfaces, for looks only (as in the classic tycoons, guests walk all of them the same): 0 cobblestones,
 * 1 asphalt, 2 brick. The player picks one per tile; laying another surface over a path repaints it.
 */
export const PATH_SURFACES = ['cobble', 'asphalt', 'bricks'] as const;
export type PathSurface = 0 | 1 | 2;

export interface SaveData {
  v: number;
  money: number;
  paths: number[];
  buildings: { d: string; x: number; y: number; r?: number; n: number; m: number; p?: number; p2?: number; bt?: number; rl?: number; ins?: number; bd?: number; brk?: 1; i?: number; st?: BuildingLive; tk?: TrackSave }[];
  /** Queue path cells (v3+). */
  q?: number[];
  /** Dirt and bins: [cell, amount] pairs; hired staff counts. */
  litter?: [number, number][];
  vomit?: number[];
  bins?: [number, number][];
  /** Path cells with a bench / a lamp. */
  benches?: number[];
  lamps?: number[];
  /** v5: turned bins / lamps / benches: [kind index in PATH_ITEMS, cell, quarter turns 1..3]. */
  it?: [number, number, number][];
  hired?: Partial<Record<StaffKind, number>>;
  /** v3: game time (s), loan, entrance fee, monthly reports. */
  t?: number;
  loan?: number;
  fee?: number;
  /** v12: the park charges for entry (1) or for rides (0, or missing in older saves: decided by `fee`). */
  pe?: 0 | 1;
  /** v12: running marketing campaigns. */
  mk?: Campaign[];
  /** v12: park awards held (missing: none). */
  aw?: Award[];
  reports?: MonthReport[];
  /** Park rating and its history (one value per game day). */
  pr?: number;
  rh?: number[];
  /** v9: park value and its history (one value per game day). */
  pv?: number;
  vh?: number[];
  /**
   * Research: funding level, points into the current item; v4+: researched ids `ids`, current item `c`, checked
   * categories `cat`. v3 had `d` — how many items of RESEARCH were done, in order. No `rs`: everything researched.
   */
  rs?: { f: number; p: number; d?: number; ids?: string[]; c?: string | null; cat?: string[] };
  /** Weather: kind and game days left in the spell. */
  wx?: { k: Weather; d: number };
  /** v11: path items smashed by vandals: [cell, ITEM_BIT mask]. */
  bk?: [number, number][];
  /** v10: work zones [id, color, cells, staff by kind] and the next zone id. */
  zn?: { i: number; c: number; cells: number[]; s: Partial<Record<StaffKind, number>> }[];
  zi?: number;
  /** v8: thought bubbles setting (World `bubbles`). */
  bb?: Bubbles;
  /** v7: path tiles with a surface other than cobblestones: [cell, surface]. */
  ps?: [number, number][];
  /** v6: the people in the park (guests, staff) — see Simulation `serialize` / `load`. Older saves start empty. */
  sim?: unknown;
}

/**
 * v6: what a building is doing right now, so a saved park resumes as it was (guests in line, a ride mid-session):
 * phase, seconds in it, queue and seats (guest ids), tickets of the session, price refusals, wheel turn, downtime.
 */
export interface BuildingLive {
  ph: RidePhase;
  pt: number;
  q: number[];
  s: number[];
  pd: number;
  rf: number;
  tn: number;
  tg: number;
  dt: number;
  ok: boolean;
  /** v8: inspection interval index, breakdown kind, planned emergency stop. */
  iv?: number;
  bk?: Breakdown;
  sa?: number;
  /** v11: refurbishing paid for and waiting. */
  rb?: 1;
  /** v13: when the ride departs (Building `loadMode`). */
  lm?: number;
}
const RIDE_PHASES: RidePhase[] = ['testing', 'loading', 'running', 'unloading', 'broken'];

/** Rides are entered through a queue line, like in tycoon games; shops and toilets straight from a path. */
export function needsQueue(def: BuildingDef): boolean {
  return def.category === 'ride';
}

/** Workers the player hires (walk the park on their own), as opposed to the fixed workers at each building. */
export type StaffKind = 'janitor' | 'mechanic' | 'entertainer' | 'guard';
export const STAFF_KINDS: StaffKind[] = ['janitor', 'mechanic', 'guard', 'entertainer'];

/**
 * Work zone (Planet Coaster style staff zones): an area the player paints on the map, with staff hired into it.
 * Its workers keep to it — janitors clean, mechanics inspect and fix only there. Staff without a zone work
 * anywhere and share the park among themselves. `cells` is replaced on every change, never edited in place.
 */
export interface WorkZone {
  id: number;
  /** Index in ZONE_COLORS. */
  color: number;
  cells: number[];
  staff: Record<StaffKind, number>;
}
export const ZONE_COLORS = [0x4f9fe0, 0xe0884f, 0x7bc46a, 0xc46ab8, 0xe0c64f, 0x4fc4b8];

/** Guests notice decor this many cells away from the path they walk on. */
const SCENERY_REACH = 2;

/** Days of park rating history kept (a game day is a few seconds). */
export const RATING_HISTORY = 90;

/** Keep this many past months in the finance report. */
const REPORT_HISTORY = 12;

/** The park grid: what stands on each cell, and the money. Knows nothing about rendering. */
export class World {
  readonly size = GRID_SIZE;
  /** EMPTY / PATH / BUILDING per cell, index = y * size + x. */
  readonly cells = new Uint8Array(GRID_SIZE * GRID_SIZE);
  /** Building id per cell, -1 if none. */
  readonly owner = new Int32Array(GRID_SIZE * GRID_SIZE).fill(-1);
  readonly buildings = new Map<number, Building>();
  readonly entrance = ENTRANCE_Y * GRID_SIZE + ENTRANCE_X;
  money = START_MONEY;
  /** Bank loan; interest is charged monthly. */
  loan = START_LOAN;
  /**
   * What the park charges for (RCT2: one or the other): false — rides (and stalls), entry is free; true — entry,
   * rides are free (stalls still charge). Use `ticket` for what a guest pays at a building.
   */
  payEntry = false;
  /** Park entrance fee per guest; only charged when `payEntry` (kept at 0 otherwise). */
  entranceFee = 0;
  /** Running marketing campaigns (marketing.ts). */
  campaigns: Campaign[] = [];
  /** Park awards held (awards.ts), judged by the simulation once a month. */
  awards: Award[] = [];
  /** Game time since the park opened, seconds. */
  time = 0;
  /** Monthly reports, oldest first; the last one is the current month. */
  reports: MonthReport[] = [emptyReport(0)];

  /** Litter pieces per path cell (0..MAX_LITTER). */
  readonly litter = new Uint8Array(GRID_SIZE * GRID_SIZE);
  /** 1 = vomit on this path cell. */
  readonly vomit = new Uint8Array(GRID_SIZE * GRID_SIZE);
  /** 1 = a litter bin stands on this path cell. */
  readonly bins = new Uint8Array(GRID_SIZE * GRID_SIZE);
  /** Litter in each bin (0..BIN_CAPACITY). */
  readonly binFill = new Uint8Array(GRID_SIZE * GRID_SIZE);
  /** 1 = a bench stands on this path cell (opposite side from a bin). */
  readonly benches = new Uint8Array(GRID_SIZE * GRID_SIZE);
  /** 1 = a lamp stands on this path cell (at its far corner). */
  readonly lamps = new Uint8Array(GRID_SIZE * GRID_SIZE);
  lampCount = 0;
  /**
   * Path items smashed by vandals, per cell: a bit per kind (ITEM_BIT). A broken bench seats nobody, a broken lamp
   * gives no light, a broken bin takes no rubbish; a janitor repairs them (like sweeping, only longer).
   */
  readonly broken = new Uint8Array(GRID_SIZE * GRID_SIZE);
  /** Surface of each path cell (`PathSurface`; 0 elsewhere). */
  readonly surface = new Uint8Array(GRID_SIZE * GRID_SIZE);
  /** Taken seats per bench as a bit mask (bit k = seat k), not saved: guests stand up on load. */
  readonly benchSeats = new Uint8Array(GRID_SIZE * GRID_SIZE);
  /** Bumped whenever litter, vomit, bins or benches change (the view redraws them). */
  dirtVersion = 0;
  /** Hired staff by kind; each is paid STAFF_WAGE a month. */
  /** Staff working the whole park (no zone), by kind. */
  hired: Record<StaffKind, number> = { janitor: 0, mechanic: 0, entertainer: 0, guard: 0 };
  /** Work zones and the staff hired into each. */
  zones: WorkZone[] = [];
  private nextZoneId = 1;

  /** All staff of a kind: the whole park's plus every zone's. */
  staffCount(kind: StaffKind): number {
    return this.zones.reduce((n, z) => n + z.staff[kind], this.hired[kind]);
  }

  /** A new, empty zone in the next free color. */
  addZone(): WorkZone {
    const used = new Set(this.zones.map((z) => z.color));
    const color = ZONE_COLORS.findIndex((_, i) => !used.has(i));
    const z: WorkZone = { id: this.nextZoneId++, color: color >= 0 ? color : this.zones.length % ZONE_COLORS.length, cells: [], staff: { janitor: 0, mechanic: 0, entertainer: 0, guard: 0 } };
    this.zones.push(z);
    return z;
  }

  /** Removes a zone; its staff stay hired and work the whole park. */
  /** Working areas of zones, per cells array (zones replace the array on change, so the area is rebuilt then). */
  private readonly zoneAreas = new WeakMap<number[], Set<number>>();

  /**
   * Where a zone's staff work: the painted cells and the cells touching them, so a path running along a zone painted
   * around a ride belongs to it (painting the ride and not the path left the staff without anywhere to work).
   */
  zoneArea(z: WorkZone): Set<number> {
    let area = this.zoneAreas.get(z.cells);
    if (!area) {
      area = new Set(z.cells);
      for (const c of z.cells) for (const n of this.neighbors(c)) area.add(n);
      this.zoneAreas.set(z.cells, area);
    }
    return area;
  }

  /** Path cells in a zone's working area (0 — its staff have nowhere to work). */
  zonePaths(z: WorkZone): number {
    let n = 0;
    for (const c of this.zoneArea(z)) if (this.cells[c] === PATH) n++;
    return n;
  }

  removeZone(id: number): void {
    const z = this.zones.find((o) => o.id === id);
    if (!z) return;
    for (const k of STAFF_KINDS) this.hired[k] += z.staff[k];
    this.zones = this.zones.filter((o) => o !== z);
  }
  /**
   * Thought bubbles over guests' heads (a setting): only the important ones (complaints that need the player), all,
   * or none. In RCT1/2 thoughts were only in the guest window; every thought is still kept there either way.
   */
  bubbles: Bubbles = 'important';

  /** What has been researched and how research is funded (research.ts). */
  research: ResearchState = newResearch();
  /** Ids researched since the UI last looked (it shows a toast for each). */
  readonly researched: string[] = [];
  /** Today's weather (weather.ts); changes over the calendar days. */
  weather: WeatherState = newWeather();

  get raining(): boolean {
    return this.weather.kind === 'rain';
  }

  /** Park rating 0..999 (see parkRating.ts), updated by the simulation; one value per game day, oldest first. */
  parkRating = 0;
  ratingHistory: number[] = [];
  /** Park value in coins (see parkValue.ts), updated with the rating; history: one value per game day. */
  parkValue = 0;
  valueHistory: number[] = [];

  /** Bumped on every change of cells or buildings (for caches such as ride ratings). */
  version = 0;

  private nextId = 1;
  private listeners = new Set<() => void>();

  constructor() {
    this.cells[this.entrance] = PATH;
  }

  idx(x: number, y: number): number {
    return y * this.size + x;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.size && y < this.size;
  }

  isPath(x: number, y: number): boolean {
    return this.inBounds(x, y) && this.cells[this.idx(x, y)] === PATH;
  }

  buildingAt(x: number, y: number): Building | undefined {
    if (!this.inBounds(x, y)) return undefined;
    return this.buildings.get(this.owner[this.idx(x, y)]);
  }

  /** Called after any change of cells or buildings. */
  onChange(fn: () => void): void {
    this.listeners.add(fn);
  }

  private changed(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  get month(): number {
    return Math.floor(this.time / MONTH_SECONDS);
  }

  /** Season now (seasons.ts), from the calendar month. */
  get season(): Season {
    return seasonOf(this.month);
  }

  get dayOfMonth(): number {
    return Math.floor((this.time % MONTH_SECONDS) / DAY_SECONDS) + 1;
  }

  get report(): MonthReport {
    return this.reports[this.reports.length - 1];
  }

  income(kind: IncomeKind, amount: number): void {
    this.money += amount;
    this.report.income[kind] += amount;
  }

  /** Pays an expense (a negative amount is a refund, e.g. demolition). Money may go below zero. */
  spend(kind: ExpenseKind, amount: number): void {
    this.money -= amount;
    // Reports from older saves may lack newer kinds (research).
    this.report.expense[kind] = (this.report.expense[kind] ?? 0) + amount;
  }

  /** Does this building sell this item (as its main or its second one)? */
  sells(b: Building, item: Item): boolean {
    return b.def.item === item || b.def.item2?.item === item;
  }

  /** What a guest pays at this building now: rides are free when the park charges for entry. */
  ticket(b: Building): number {
    return this.payEntry && b.def.category === 'ride' ? 0 : b.price;
  }

  /** Switches what the park charges for (RCT2: entry or rides, not both). */
  setPayEntry(on: boolean): void {
    this.payEntry = on;
    if (!on) this.entranceFee = 0;
    // Vouchers that no longer apply stop (their weeks are not refunded, as in RCT when a campaign is cancelled).
    this.campaigns = this.campaigns.filter((c) => campaignAllowed(c.k, on));
  }

  /** Starts a campaign, paying all its weeks up front; false if it can't run now or there's no money. */
  startCampaign(k: CampaignKind, weeks: number, target?: { b?: number; d?: string }): boolean {
    weeks = Math.max(1, Math.min(MAX_WEEKS, Math.round(weeks)));
    if (!campaignAllowed(k, this.payEntry) || this.campaigns.some((c) => c.k === k)) return false;
    const cost = CAMPAIGN_WEEK_COST[k] * weeks;
    if (this.money < cost) return false;
    this.spend('marketing', cost);
    this.campaigns.push({ k, days: weeks * DAYS_PER_WEEK, ...(target?.b !== undefined ? { b: target.b } : {}), ...(target?.d ? { d: target.d } : {}) });
    return true;
  }

  /** Ticket or sale money from a building. */
  earn(amount: number, building: Building): void {
    building.revenue += amount;
    this.income(building.def.category === 'ride' ? 'rides' : 'food', amount);
  }

  /**
   * Moves the calendar on: every game day pays running costs and wages (a month's worth spread over its days),
   * every new month pays loan interest and opens a new report.
   */
  advanceTime(dt: number): void {
    const before = this.time;
    this.time += dt;
    const days = Math.floor(this.time / DAY_SECONDS) - Math.floor(before / DAY_SECONDS);
    for (let d = 0; d < days; d++) {
      if (this.month !== this.report.month) {
        this.reports.push(emptyReport(this.month));
        if (this.reports.length > REPORT_HISTORY + 1) this.reports.shift();
        if (this.loan > 0) this.spend('interest', Math.round(this.loan * INTEREST_RATE));
      }
      // Lamps on paths pay for electricity.
      let upkeep = this.lampCount * LAMP_UPKEEP;
      const staff = STAFF_KINDS.reduce((s, k) => s + this.staffCount(k), 0);
      // Operators and vendors at buildings are part of the building's running cost (its upkeep), as in tycoon
      // games; only hired staff get wages.
      for (const b of this.buildings.values()) upkeep += b.def.upkeep;
      this.spend('upkeep', Math.round(upkeep / DAYS_PER_MONTH));
      this.spend('wages', Math.round((staff * STAFF_WAGE) / DAYS_PER_MONTH));
      // Research is paid for day by day and moves on a day's worth.
      const cost = monthlyCost(this.research);
      if (cost) this.spend('research', Math.round(cost / DAYS_PER_MONTH));
      this.researched.push(...advance(this.research, 1 / DAYS_PER_MONTH));
      advanceWeather(this.weather, SEASON_RAIN[this.season]);
      // Campaigns run out day by day; a ride or stall that is gone ends its campaign.
      for (const c of this.campaigns) c.days--;
      this.campaigns = this.campaigns.filter((c) => c.days > 0 && (c.b === undefined || this.buildings.has(c.b)));
    }
  }

  // ---------- scenery ----------

  /** Decor cells (trees, flowers, fountains…) within SCENERY_REACH cells of each cell; rebuilt when the park changes. */
  private scenery = new Uint8Array(GRID_SIZE * GRID_SIZE);
  private sceneryVersion = -1;

  /** How much scenery a guest standing on this cell sees around them (0 = none). */
  sceneryAt(i: number): number {
    if (this.sceneryVersion !== this.version) this.rebuildScenery();
    return this.scenery[i];
  }

  private rebuildScenery(): void {
    this.sceneryVersion = this.version;
    this.scenery.fill(0);
    const R = SCENERY_REACH;
    for (const b of this.buildings.values()) {
      // Signposts are for finding the way, not for the view.
      if (b.def.category !== 'decor' || b.def.id === 'sign') continue;
      const { w, h } = footprint(b.def, b.rot);
      for (let y = Math.max(0, b.y - R); y < Math.min(this.size, b.y + h + R); y++) {
        for (let x = Math.max(0, b.x - R); x < Math.min(this.size, b.x + w + R); x++) {
          const i = this.idx(x, y);
          this.scenery[i] = Math.min(255, this.scenery[i] + w * h);
        }
      }
    }
  }

  // ---------- dirt and bins ----------

  /** A guest drops a piece of litter on a path cell. */
  dropLitter(i: number): void {
    if (this.cells[i] !== PATH || this.litter[i] >= MAX_LITTER) return;
    this.litter[i]++;
    this.dirtVersion++;
  }

  addVomit(i: number): void {
    if (this.cells[i] !== PATH) return;
    this.vomit[i] = 1;
    this.dirtVersion++;
  }

  /** A bin on this cell or next to it that still has room, or -1. */
  binNear(i: number): number {
    for (const c of [i, ...this.neighbors(i)]) if (this.bins[c] && !this.isBroken('bin', c) && this.binFill[c] < BIN_CAPACITY) return c;
    return -1;
  }

  throwInBin(i: number): void {
    this.binFill[i]++;
    this.dirtVersion++;
  }

  /**
   * Dirt guests see on a cell: litter pieces + vomit (counts as 2). A full bin is not dirt by itself (as in RCT): it
   * just takes no more wrappers, so guests carry them on and drop them on the path if no other bin turns up.
   */
  dirtAt(i: number): number {
    return this.litter[i] + this.vomit[i] * 2;
  }

  /** Something for a cleaner here: litter, vomit, or a bin more than half full. */
  needsCleaning(i: number): boolean {
    return this.litter[i] > 0 || this.vomit[i] > 0 || (this.bins[i] > 0 && this.binFill[i] >= BIN_CAPACITY / 2) || this.hasBroken(i);
  }

  /** Sweeps the cell, empties its bin and repairs what vandals smashed there. */
  clean(i: number): void {
    this.broken[i] = 0;
    this.litter[i] = 0;
    this.vomit[i] = 0;
    this.binFill[i] = 0;
    this.dirtVersion++;
  }

  placeBin(x: number, y: number): PlaceError | null {
    if (!this.inBounds(x, y)) return 'outOfBounds';
    const i = this.idx(x, y);
    if (this.cells[i] !== PATH || this.bins[i] || i === this.entrance) return 'occupied';
    if (this.money < BIN_COST) return 'noMoney';
    this.spend('construction', BIN_COST);
    this.bins[i] = 1;
    this.binFill[i] = 0;
    this.dirtVersion++;
    return null;
  }

  placeBench(x: number, y: number): PlaceError | null {
    if (!this.inBounds(x, y)) return 'outOfBounds';
    const i = this.idx(x, y);
    if (this.cells[i] !== PATH || this.benches[i] || i === this.entrance) return 'occupied';
    if (this.money < BENCH_COST) return 'noMoney';
    this.spend('construction', BENCH_COST);
    this.benches[i] = 1;
    this.benchSeats[i] = 0;
    this.dirtVersion++;
    return null;
  }

  placeLamp(x: number, y: number): PlaceError | null {
    if (!this.inBounds(x, y)) return 'outOfBounds';
    const i = this.idx(x, y);
    if (this.cells[i] !== PATH || this.lamps[i] || i === this.entrance) return 'occupied';
    if (this.money < LAMP_COST) return 'noMoney';
    this.spend('construction', LAMP_COST);
    this.lamps[i] = 1;
    this.lampCount++;
    this.dirtVersion++;
    return null;
  }

  // ---------- moving path tiles and the things on them (free, like moving buildings) ----------

  /** What is on a path cell, in the order a long press picks it up (the same order demolishing takes them). */
  /** Whether the item of this kind on the cell is smashed. */
  isBroken(kind: PathItem, i: number): boolean {
    return (this.broken[i] & ITEM_BIT[kind]) !== 0;
  }

  /** A vandal smashes the item (guests on a smashed bench get up). */
  breakItem(kind: PathItem, i: number): void {
    if (!this.itemArray(kind)[i]) return;
    this.broken[i] |= ITEM_BIT[kind];
    if (kind === 'bench') this.benchSeats[i] = 0;
    this.dirtVersion++;
  }

  /**
   * Refurbishing a ride: as good as demolishing it and building it anew — so it costs the same: the build cost less
   * what demolishing would give back.
   */
  refurbishCost(b: Building): number {
    return b.def.cost - Math.floor(b.def.cost * REFUND_RATE);
  }

  /** Pays for refurbishing; the ride is renewed once nobody is on it. */
  orderRefurbish(b: Building): 'noMoney' | null {
    if (b.refurbish || b.def.category !== 'ride') return null;
    const cost = this.refurbishCost(b);
    if (this.money < cost) return 'noMoney';
    this.spend('construction', cost);
    b.refurbish = true;
    return null;
  }

  /** Smashed items in the park (for the staff window and warnings). */
  brokenCount(): number {
    let n = 0;
    for (let i = 0; i < this.broken.length; i++) {
      for (const kind of PATH_ITEMS) if (this.broken[i] & ITEM_BIT[kind] && this.itemArray(kind)[i]) n++;
    }
    return n;
  }

  /** The cell has a smashed item that is still there (vandals' work for a janitor to repair). */
  hasBroken(i: number): boolean {
    return this.broken[i] !== 0 && PATH_ITEMS.some((k) => this.broken[i] & ITEM_BIT[k] && this.itemArray(k)[i]);
  }

  itemAt(i: number): PathItem | null {
    return this.bins[i] ? 'bin' : this.lamps[i] ? 'lamp' : this.benches[i] ? 'bench' : null;
  }

  private itemArray(kind: PathItem): Uint8Array {
    return kind === 'bin' ? this.bins : kind === 'lamp' ? this.lamps : this.benches;
  }

  /** Whether an item of this kind can go to cell `to` (a path, not the gate tile, no such item there yet). */
  canPutItem(kind: PathItem, to: number): boolean {
    return to >= 0 && to < this.cells.length && this.cells[to] === PATH && to !== this.entrance && !this.itemArray(kind)[to];
  }

  /** Moves a bin / lamp / bench from one path cell to another; a bin keeps its fill, guests on a bench get up. */
  moveItem(kind: PathItem, from: number, to: number): boolean {
    const arr = this.itemArray(kind);
    if (from === to || !arr[from] || !this.canPutItem(kind, to)) return false;
    // Keeps its turn.
    [arr[to], arr[from]] = [arr[from], 0];
    // A smashed item stays smashed where it is carried to.
    const bit = this.broken[from] & ITEM_BIT[kind];
    this.broken[from] &= ~bit;
    this.broken[to] |= bit;
    if (kind === 'bin') [this.binFill[to], this.binFill[from]] = [this.binFill[from], 0];
    if (kind === 'bench') this.benchSeats[from] = this.benchSeats[to] = 0;
    this.dirtVersion++;
    this.changed();
    return true;
  }

  /** How many quarter turns the item on this cell is rotated (0 if none). */
  itemTurn(kind: PathItem, i: number): number {
    const v = this.itemArray(kind)[i];
    return v ? (v - 1) & 3 : 0;
  }

  /** Turns the item on this cell a quarter turn (to the next side / corner of the tile). Free. */
  rotateItem(kind: PathItem, i: number): boolean {
    const arr = this.itemArray(kind);
    if (!arr[i]) return false;
    arr[i] = (arr[i] % 4) + 1;
    this.dirtVersion++;
    this.changed();
    return true;
  }

  /** Demolishes one item on a path cell (half its price back), leaving the path and the other items. */
  removeItem(kind: PathItem, i: number): boolean {
    const arr = this.itemArray(kind);
    if (!arr[i]) return false;
    arr[i] = 0;
    this.broken[i] &= ~ITEM_BIT[kind];
    if (kind === 'bin') this.binFill[i] = 0;
    if (kind === 'bench') this.benchSeats[i] = 0;
    if (kind === 'lamp') this.lampCount--;
    const cost = kind === 'bin' ? BIN_COST : kind === 'lamp' ? LAMP_COST : BENCH_COST;
    this.spend('construction', -Math.floor(cost * REFUND_RATE));
    this.dirtVersion++;
    this.changed();
    return true;
  }

  /** Whether a path / queue tile can be picked up (the gate tile stays). */
  canLiftTile(i: number): boolean {
    return (this.cells[i] === PATH || this.cells[i] === QUEUE) && i !== this.entrance;
  }

  /** Moves a path or queue tile to an empty cell, with the bin / lamp / bench on it; dirt on it is swept away. */
  moveTile(from: number, to: number): boolean {
    if (from === to || !this.canLiftTile(from) || to < 0 || to >= this.cells.length || this.cells[to] !== EMPTY) return false;
    this.cells[to] = this.cells[from];
    this.cells[from] = EMPTY;
    [this.surface[to], this.surface[from]] = [this.surface[from], 0];
    for (const kind of PATH_ITEMS) {
      const arr = this.itemArray(kind);
      [arr[to], arr[from]] = [arr[from], 0];
    }
    [this.binFill[to], this.binFill[from]] = [this.binFill[from], 0];
    [this.broken[to], this.broken[from]] = [this.broken[from], 0];
    this.benchSeats[from] = this.benchSeats[to] = 0;
    this.litter[from] = this.vomit[from] = 0;
    this.dirtVersion++;
    this.changed();
    return true;
  }

  // ---------- light at night ----------

  /** 1 = a lamp lights this cell at night. Rebuilt when lamps or buildings change. */
  private lit = new Uint8Array(GRID_SIZE * GRID_SIZE);
  private litKey = '';

  /** Is the cell lit by a lamp (path lamps, and old lamp decorations)? */
  isLit(i: number): boolean {
    const key = `${this.dirtVersion}:${this.version}`;
    if (key !== this.litKey) this.rebuildLight(key);
    return this.lit[i] === 1;
  }

  private rebuildLight(key: string): void {
    this.litKey = key;
    this.lit.fill(0);
    const R = LAMP_REACH;
    const light = (cx: number, cy: number) => {
      for (let y = Math.max(0, cy - R); y <= Math.min(this.size - 1, cy + R); y++) {
        for (let x = Math.max(0, cx - R); x <= Math.min(this.size - 1, cx + R); x++) this.lit[this.idx(x, y)] = 1;
      }
    };
    // Smashed lamps give no light.
    for (let i = 0; i < this.lamps.length; i++) if (this.lamps[i] && !this.isBroken('lamp', i)) light(i % this.size, Math.floor(i / this.size));
    for (const b of this.buildings.values()) if (b.def.id === 'lamp') light(b.x, b.y);
    // Lit-up rides and shops light the paths around them too.
    for (const b of this.buildings.values()) {
      const reach = b.def.category === 'ride' ? RIDE_LIGHT_REACH : b.def.category === 'shop' || b.def.category === 'facility' ? SHOP_LIGHT_REACH : 0;
      if (!reach) continue;
      const { w, h } = footprint(b.def, b.rot);
      for (let y = Math.max(0, b.y - reach); y < Math.min(this.size, b.y + h + reach); y++) {
        for (let x = Math.max(0, b.x - reach); x < Math.min(this.size, b.x + w + reach); x++) this.lit[this.idx(x, y)] = 1;
      }
    }
  }

  /** A free seat index on the bench of this cell, or -1. */
  freeSeat(i: number): number {
    if (!this.benches[i] || this.isBroken('bench', i)) return -1;
    for (let k = 0; k < BENCH_SEATS; k++) if (!(this.benchSeats[i] & (1 << k))) return k;
    return -1;
  }

  takeSeat(i: number, k: number): void {
    this.benchSeats[i] |= 1 << k;
  }

  leaveSeat(i: number, k: number): void {
    this.benchSeats[i] &= ~(1 << k);
  }

  /** Totals for the staff window and warnings. */
  dirtStats(): { litter: number; vomit: number; fullBins: number; bins: number } {
    let litter = 0;
    let vomit = 0;
    let fullBins = 0;
    let bins = 0;
    for (let i = 0; i < this.cells.length; i++) {
      litter += this.litter[i];
      vomit += this.vomit[i];
      if (this.bins[i]) {
        bins++;
        if (this.binFill[i] >= BIN_CAPACITY) fullBins++;
      }
    }
    return { litter, vomit, fullBins, bins };
  }

  borrow(): boolean {
    if (this.loan + LOAN_STEP > MAX_LOAN) return false;
    this.loan += LOAN_STEP;
    this.money += LOAN_STEP;
    return true;
  }

  repay(): boolean {
    if (this.loan < LOAN_STEP || this.money < LOAN_STEP) return false;
    this.loan -= LOAN_STEP;
    this.money -= LOAN_STEP;
    return true;
  }

  /** Lays a path tile with this surface, or repaints an existing path tile with another surface (same price). */
  placePath(x: number, y: number, surface: PathSurface = 0): PlaceError | null {
    if (!this.inBounds(x, y)) return 'outOfBounds';
    const i = this.idx(x, y);
    if (this.cells[i] === PATH) {
      if (this.surface[i] === surface) return 'occupied';
      // Repainting costs the new surface's price (the old tile is not refunded).
      if (this.money < PATH_COSTS[surface]) return 'noMoney';
      this.spend('construction', PATH_COSTS[surface]);
      this.surface[i] = surface;
      this.changed();
      return null;
    }
    const err = this.placeWalkway(x, y, PATH, PATH_COSTS[surface]);
    if (!err) this.surface[i] = surface;
    return err;
  }

  /** Whether a path tool with this surface would do something on the cell: lay a new tile or repaint one. */
  canLayPath(i: number, surface: PathSurface): boolean {
    return this.cells[i] === EMPTY || (this.cells[i] === PATH && this.surface[i] !== surface);
  }

  placeQueue(x: number, y: number): PlaceError | null {
    return this.placeWalkway(x, y, QUEUE, QUEUE_COST);
  }

  private placeWalkway(x: number, y: number, kind: number, cost: number): PlaceError | null {
    if (!this.inBounds(x, y)) return 'outOfBounds';
    const i = this.idx(x, y);
    if (this.cells[i] !== EMPTY) return 'occupied';
    if (this.money < cost) return 'noMoney';
    this.spend('construction', cost);
    this.cells[i] = kind;
    this.changed();
    return null;
  }

  /**
   * A building fits if all cells of its rotated footprint are free (cells of `moving` count as free).
   * The entrance doesn't have to touch a path: without one the building just gets no guests.
   */
  checkBuilding(def: BuildingDef, x: number, y: number, rot: Rotation, moving?: Building): PlaceError | null {
    const { w, h } = footprint(def, rot);
    for (let cy = y; cy < y + h; cy++) {
      for (let cx = x; cx < x + w; cx++) {
        if (!this.inBounds(cx, cy)) return 'outOfBounds';
        const i = this.idx(cx, cy);
        if (this.cells[i] !== EMPTY && !(moving && this.owner[i] === moving.id)) return 'occupied';
      }
    }
    if (!moving && !isUnlocked(this.research, def.id)) return 'locked';
    if (!moving && this.money < def.cost) return 'noMoney';
    return null;
  }

  placeBuilding(def: BuildingDef, x: number, y: number, rot: Rotation = 0): PlaceError | null {
    const err = this.checkBuilding(def, x, y, rot);
    if (err) return err;
    this.spend('construction', def.cost);
    this.addBuilding(def, x, y, rot);
    this.changed();
    return null;
  }

  /** Every tile of the track is free to build on (and in the park). */
  trackFits(design: TrackDesign): boolean {
    return trackCells(design).every((i) => i >= 0 && i < this.cells.length && this.cells[i] === EMPTY);
  }

  /**
   * Opens a coaster the player built (track.ts): the track must come back round into its station and the train
   * must get round it; its tiles must be free and there must be money for it. Built — like any new ride — it makes
   * a test run first (its ratings then show).
   */
  placeTrack(design: TrackDesign): PlaceError | null {
    if (!isClosed(design)) return 'notClosed';
    const ride = trackRide(design);
    if (!ride) return 'stalls';
    if (!this.trackFits(design)) return 'occupied';
    if (this.money < ride.def.cost) return 'noMoney';
    this.spend('construction', ride.def.cost);
    this.addBuilding(ride.def, ride.x, ride.y, 0);
    this.changed();
    return null;
  }

  /** Moves/turns a building for free. Guests inside are let out; a running session is paid out. */
  moveBuilding(b: Building, x: number, y: number, rot: Rotation): PlaceError | null {
    // A built track stays where it was built (RCT: a coaster is rebuilt, not moved).
    if (b.def.track) return 'occupied';
    const err = this.checkBuilding(b.def, x, y, rot, b);
    if (err) return err;
    this.fill(b, EMPTY, -1);
    b.x = x;
    b.y = y;
    b.rot = rot;
    this.fill(b, BUILDING, b.id);
    if (b.pending) this.earn(b.pending, b);
    b.pending = 0;
    b.slots.fill(0);
    b.queue.length = 0;
    // Moving doesn't repair a broken ride.
    if (b.phase !== 'broken') b.phase = 'loading';
    b.phaseTime = 0;
    this.changed();
    return null;
  }

  /** `id`: keep a saved building's id (guests in the save refer to it), if it is free. */
  private addBuilding(def: BuildingDef, x: number, y: number, rot: Rotation, id?: number): Building {
    const keep = id !== undefined && id > 0 && !this.buildings.has(id);
    if (keep) this.nextId = Math.max(this.nextId, id + 1);
    const b: Building = {
      id: keep ? id : this.nextId++,
      def,
      x,
      y,
      rot,
      price: def.price,
      price2: def.item2?.price ?? 0,
      queue: [],
      refusals: 0,
      slots: new Array<number>(def.capacity).fill(0),
      phase: def.category === 'ride' ? 'testing' : 'loading',
      phaseTime: 0,
      built: this.time,
      tested: def.category !== 'ride',
      pending: 0,
      visits: 0,
      revenue: 0,
      reliability: NEW_RELIABILITY,
      inspected: this.time,
      breakdowns: 0,
      downtime: 0,
      turn: 0,
      turnGoal: 0,
      inspectEvery: INSPECT_DEFAULT,
      breakdown: '',
      stopAt: -1,
      refurbish: false,
      loadMode: 1,
    };
    this.fill(b, BUILDING, b.id);
    this.buildings.set(b.id, b);
    return b;
  }

  private fill(b: Building, cell: number, owner: number): void {
    // A coaster the player built takes its track's tiles, not the whole box round it.
    if (b.def.track) {
      for (const i of trackCells(b.def.track)) {
        this.cells[i] = cell;
        this.owner[i] = owner;
      }
      return;
    }
    const { w, h } = footprint(b.def, b.rot);
    for (let cy = b.y; cy < b.y + h; cy++) {
      for (let cx = b.x; cx < b.x + w; cx++) {
        const i = this.idx(cx, cy);
        this.cells[i] = cell;
        this.owner[i] = owner;
      }
    }
  }

  /** Removes a path (full refund) or the item / building on the cell (part of the cost back). */
  bulldoze(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    const i = this.idx(x, y);
    if (this.bins[i]) {
      // A bin goes first; the path under it stays.
      this.bins[i] = 0;
      this.binFill[i] = 0;
      this.broken[i] &= ~ITEM_BIT.bin;
      this.dirtVersion++;
      this.spend('construction', -Math.floor(BIN_COST * REFUND_RATE));
      return true;
    }
    if (this.lamps[i]) {
      // Then a lamp.
      this.lamps[i] = 0;
      this.lampCount--;
      this.broken[i] &= ~ITEM_BIT.lamp;
      this.dirtVersion++;
      this.spend('construction', -Math.floor(LAMP_COST * REFUND_RATE));
      return true;
    }
    if (this.benches[i]) {
      // Then a bench; guests sitting on it get up (Simulation sees the bench gone).
      this.benches[i] = 0;
      this.benchSeats[i] = 0;
      this.broken[i] &= ~ITEM_BIT.bench;
      this.dirtVersion++;
      this.spend('construction', -Math.floor(BENCH_COST * REFUND_RATE));
      return true;
    }
    if (this.cells[i] === PATH || this.cells[i] === QUEUE) {
      if (i === this.entrance) return false;
      this.litter[i] = 0;
      this.vomit[i] = 0;
      this.dirtVersion++;
      const cost = this.cells[i] === QUEUE ? QUEUE_COST : (PATH_COSTS[this.surface[i] as PathSurface] ?? PATH_COSTS[0]);
      this.cells[i] = EMPTY;
      this.surface[i] = 0;
      // Paths and queues come back at full price (only buildings and path items lose part of it).
      this.spend('construction', -cost);
      this.changed();
      return true;
    }
    const b =this.buildings.get(this.owner[i]);
    if (!b) return false;
    this.fill(b, EMPTY, -1);
    this.buildings.delete(b.id);
    this.spend('construction', -Math.floor(b.def.cost * REFUND_RATE));
    this.changed();
    return true;
  }

  /** The entrance cell works: a queue tile for rides, a path or queue tile for anything else. */
  entranceWorks(def: BuildingDef, x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    const c = this.cells[this.idx(x, y)];
    return c === QUEUE || (c === PATH && !needsQueue(def));
  }

  /** Grid position of the entrance cell for a building placed at x/y/rot, or null (decor has none). */
  entranceAt(def: BuildingDef, x: number, y: number, rot: Rotation): { x: number; y: number } | null {
    if (!def.entrance) return null;
    const [ox, oy] = rotateCell(def, rot, def.entrance[0], def.entrance[1]);
    return { x: x + ox, y: y + oy };
  }

  /** Grid position of a ride's exit cell for a building placed at x/y/rot, or null (no separate exit). */
  exitAt(def: BuildingDef, x: number, y: number, rot: Rotation): { x: number; y: number } | null {
    if (!def.exit) return null;
    const [ox, oy] = rotateCell(def, rot, def.exit[0], def.exit[1]);
    return { x: x + ox, y: y + oy };
  }

  /** The exit leads onto a path (or the building has no separate exit). */
  hasExit(b: Building): boolean {
    const e = this.exitAt(b.def, b.x, b.y, b.rot);
    return !b.def.exit || (!!e && this.isPath(e.x, e.y));
  }

  /** Guests can reach the entrance: it is a path, or a queue line that starts at a path. */
  hasEntrance(b: Building): boolean {
    return this.joinCells(b).length > 0;
  }

  /**
   * Cells of the queue line from the entrance outwards: [entrance, …, last queue tile]. A path entrance is a
   * one-cell "line". Empty if the entrance is neither path nor queue.
   */
  queueChain(b: Building): number[] {
    const hit = this.chainCache.get(b.id);
    if (hit && hit.version === this.version) return hit.chain;
    const chain: number[] = [];
    const e = this.entranceAt(b.def, b.x, b.y, b.rot);
    if (e && this.inBounds(e.x, e.y)) {
      let cur = this.idx(e.x, e.y);
      if (this.cells[cur] === PATH) chain.push(cur);
      else if (this.cells[cur] === QUEUE) {
        chain.push(cur);
        // Another ride's line touching this one must not take it over: its entrance tile is never stepped on, and
        // the line goes straight on where it can (two lines side by side stay two lines).
        const seen = new Set(chain);
        for (const o of this.buildings.values()) {
          const oe = o !== b ? this.entranceAt(o.def, o.x, o.y, o.rot) : null;
          if (oe && this.inBounds(oe.x, oe.y)) seen.add(this.idx(oe.x, oe.y));
        }
        let dir = 0;
        for (;;) {
          const options = this.neighbors(cur).filter((n) => this.cells[n] === QUEUE && !seen.has(n));
          if (!options.length) break;
          const next = options.find((n) => n - cur === dir) ?? options[0];
          dir = next - cur;
          chain.push(next);
          seen.add(next);
          cur = next;
        }
      }
    }
    this.chainCache.set(b.id, { version: this.version, chain });
    return chain;
  }

  private readonly chainCache = new Map<number, { version: number; chain: number[] }>();

  /**
   * Path cells where guests join the line: the one path cell at the far end of the queue (see queueJoin); shops and
   * facilities may also be entered straight from a path. A ride needs a queue line (at least one tile) at its entrance.
   */
  private reach = new Uint8Array(GRID_SIZE * GRID_SIZE);
  private reachVersion = -1;

  /** Path cells guests can walk to from the park gate (1 = reachable); rebuilt when the park changes. */
  private gateReach(): Uint8Array {
    if (this.reachVersion === this.version) return this.reach;
    this.reachVersion = this.version;
    this.reach.fill(0);
    const stack = [this.entrance];
    this.reach[this.entrance] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      for (const n of this.neighbors(c)) {
        if (this.reach[n] || this.cells[n] !== PATH) continue;
        this.reach[n] = 1;
        stack.push(n);
      }
    }
    return this.reach;
  }

  /**
   * Guests can get to the building from the gate and back: its entrance (queue) joins a path that leads to the gate,
   * and a ride's exit opens onto such a path. Decor has no entrance and counts as connected.
   */
  connected(b: Building): boolean {
    if (!b.def.entrance) return true;
    const reach = this.gateReach();
    if (!this.joinCells(b).some((c) => reach[c])) return false;
    const e = this.exitAt(b.def, b.x, b.y, b.rot);
    return !e || (this.inBounds(e.x, e.y) && reach[this.idx(e.x, e.y)] === 1);
  }

  private joinCells(b: Building): number[] {
    const chain = this.queueChain(b);
    if (!chain.length) return [];
    if (this.cells[chain[0]] === PATH) return needsQueue(b.def) ? [] : [chain[0]];
    const join = this.queueJoin(b);
    return join >= 0 ? [join] : [];
  }

  /**
   * The single path cell where the line starts: straight ahead from the last queue tile if that is a path, otherwise
   * the first path next to it. The queue is open only there (and between its tiles, and at the ride entrance) —
   * railings everywhere else. -1 if the line doesn't reach a path.
   */
  queueJoin(b: Building): number {
    const chain = this.queueChain(b);
    if (!chain.length || this.cells[chain[0]] !== QUEUE) return -1;
    const last = chain[chain.length - 1];
    // Direction the line runs at its end: from the tile before (or from the ride, for a one-tile line).
    const prev = chain.length > 1 ? chain[chain.length - 2] : (this.neighbors(last).find((n) => this.owner[n] === b.id) ?? -1);
    const paths = this.neighbors(last).filter((n) => this.cells[n] === PATH);
    if (prev >= 0) {
      const ahead = last + (last - prev);
      // Same row for a horizontal step (no wrapping around the grid edge).
      const sameLine = Math.abs(last - prev) !== 1 || Math.floor(ahead / this.size) === Math.floor(last / this.size);
      if (sameLine && paths.includes(ahead)) return ahead;
    }
    return paths[0] ?? -1;
  }

  /** Where guests head to use the building: its join cells, if the ride works and its exit too; otherwise nowhere. */
  accessCells(b: Building): number[] {
    return b.phase !== 'broken' && this.hasExit(b) ? this.joinCells(b) : [];
  }

  /** Path cells next to the building's footprint: where a mechanic stands to work on it. */
  serviceCells(b: Building): number[] {
    const { w, h } = footprint(b.def, b.rot);
    const out: number[] = [];
    const add = (x: number, y: number) => {
      if (this.isPath(x, y)) out.push(this.idx(x, y));
    };
    for (let x = b.x; x < b.x + w; x++) {
      add(x, b.y - 1);
      add(x, b.y + h);
    }
    for (let y = b.y; y < b.y + h; y++) {
      add(b.x - 1, y);
      add(b.x + w, y);
    }
    return out;
  }

  neighbors(i: number): number[] {
    const x = i % this.size;
    const out: number[] = [];
    if (x > 0) out.push(i - 1);
    if (x < this.size - 1) out.push(i + 1);
    if (i >= this.size) out.push(i - this.size);
    if (i < this.cells.length - this.size) out.push(i + this.size);
    return out;
  }

  private sparse(a: Uint8Array): [number, number][] {
    const out: [number, number][] = [];
    for (let i = 0; i < a.length; i++) if (a[i]) out.push([i, a[i]]);
    return out;
  }

  serialize(): SaveData {
    const paths: number[] = [];
    const q: number[] = [];
    for (let i = 0; i < this.cells.length; i++) {
      if (this.cells[i] === PATH) paths.push(i);
      else if (this.cells[i] === QUEUE) q.push(i);
    }
    return {
      v: SAVE_VERSION,
      money: this.money,
      paths,
      q,
      buildings: [...this.buildings.values()].map((b) => ({ d: b.def.id, x: b.x, y: b.y, r: b.rot, n: b.visits, m: b.revenue, p: b.price, ...(b.def.item2 ? { p2: b.price2 } : {}), ...(b.def.track ? { tk: saveTrack(b.def.track) } : {}), bt: b.built,
        ...(b.def.category === 'ride' ? { rl: Math.round(b.reliability * 10) / 10, ins: b.inspected, bd: b.breakdowns, ...(b.phase === 'broken' ? { brk: 1 as const } : {}) } : {}),
        i: b.id,
        st: { ph: b.phase, pt: b.phaseTime, q: b.queue, s: b.slots, pd: b.pending, rf: b.refusals, tn: b.turn, tg: b.turnGoal, dt: b.downtime, ok: b.tested, iv: b.inspectEvery, bk: b.breakdown, sa: b.stopAt, ...(b.refurbish ? { rb: 1 as const } : {}), lm: b.loadMode },
      })),
      t: this.time,
      litter: this.sparse(this.litter),
      vomit: [...this.vomit.keys()].filter((i) => this.vomit[i]),
      bins: [...this.bins.keys()].filter((i) => this.bins[i]).map((i) => [i, this.binFill[i]] as [number, number]),
      benches: [...this.benches.keys()].filter((i) => this.benches[i]),
      lamps: [...this.lamps.keys()].filter((i) => this.lamps[i]),
      // Turned bins / lamps / benches only: [kind (index in PATH_ITEMS), cell, quarter turns].
      it: PATH_ITEMS.flatMap((kind, k) => {
        const arr = this.itemArray(kind);
        return [...arr.keys()].filter((i) => arr[i] > 1).map((i) => [k, i, arr[i] - 1] as [number, number, number]);
      }),
      ps: this.sparse(this.surface),
      bb: this.bubbles,
      hired: this.hired,
      loan: this.loan,
      fee: this.entranceFee,
      pe: this.payEntry ? 1 : 0,
      mk: this.campaigns,
      aw: this.awards,
      reports: this.reports,
      pr: this.parkRating,
      rh: this.ratingHistory,
      pv: this.parkValue,
      vh: this.valueHistory,
      rs: {
        f: this.research.funding,
        p: Math.round(this.research.points * 1000) / 1000,
        ids: [...this.research.done],
        c: this.research.current,
        cat: [...this.research.categories],
      },
      wx: { k: this.weather.kind, d: this.weather.days },
      zn: this.zones.map((z) => ({ i: z.id, c: z.color, cells: z.cells, s: z.staff })),
      bk: [...this.broken.keys()].filter((i) => this.broken[i]).map((i) => [i, this.broken[i]] as [number, number]),
      zi: this.nextZoneId,
    };
  }

  /**
   * Restores a save; returns false (and keeps the fresh park) if the save is unusable. v1 had no rotation, v1–2 no
   * economy, v1–5 no ids and live state of buildings (they start empty, rides tested and loading).
   */
  load(data: SaveData): boolean {
    if (!data || data.v < 1 || data.v > SAVE_VERSION) return false;
    this.money = Math.floor(data.money);
    // Old saves had no loan: don't put an unexpected debt on them.
    this.loan = data.loan ?? 0;
    this.entranceFee = data.fee ?? 0;
    // v1–11 charged for both: a park that had an entrance fee becomes a pay-for-entry park (its rides turn free).
    this.payEntry = data.pe !== undefined ? data.pe === 1 : this.entranceFee > 0;
    if (!this.payEntry) this.entranceFee = 0;
    this.campaigns = (data.mk ?? []).filter((c) => CAMPAIGN_KINDS.includes(c.k) && c.days > 0 && campaignAllowed(c.k, this.payEntry));
    this.awards = (data.aw ?? []).filter((a) => AWARD_KINDS.includes(a.k) && a.months > 0);
    this.time = data.t ?? 0;
    this.reports = data.reports?.length ? data.reports : [emptyReport(this.month)];
    this.parkRating = data.pr ?? 0;
    this.ratingHistory = (data.rh ?? []).slice(-RATING_HISTORY);
    // v1–8 had no park value: the simulation computes it within seconds, the graph starts empty.
    this.parkValue = data.pv ?? 0;
    this.valueHistory = (data.vh ?? []).slice(-RATING_HISTORY);
    // Parks saved before research existed keep everything they could build.
    // v3 saves researched in a fixed order: the first `d` items are done, the next one is in progress.
    const rs = data.rs;
    this.research = !rs
      ? allResearched()
      : restoreResearch(rs.f, rs.p, rs.ids ?? RESEARCH.slice(0, Math.max(0, rs.d ?? 0)).map((x) => x.id), rs.c, rs.cat);
    if (data.wx && ['sunny', 'cloudy', 'rain'].includes(data.wx.k)) this.weather = { kind: data.wx.k, days: Math.max(1, data.wx.d | 0) };
    for (const i of data.paths) if (i >= 0 && i < this.cells.length) this.cells[i] = PATH;
    for (const i of data.q ?? []) if (i >= 0 && i < this.cells.length) this.cells[i] = QUEUE;
    const onPath = (i: number) => i >= 0 && i < this.cells.length && this.cells[i] === PATH;
    for (const [i, n] of data.litter ?? []) if (onPath(i)) this.litter[i] = Math.min(MAX_LITTER, n);
    for (const i of data.vomit ?? []) if (onPath(i)) this.vomit[i] = 1;
    if (data.bb && BUBBLE_MODES.includes(data.bb)) this.bubbles = data.bb;
    // v7: surfaces (older saves: all cobblestones).
    for (const [i, s] of data.ps ?? []) if (onPath(i) && s > 0 && s < PATH_SURFACES.length) this.surface[i] = s;
    for (const [i, n] of data.bins ?? []) if (onPath(i)) [this.bins[i], this.binFill[i]] = [1, Math.min(BIN_CAPACITY, n)];
    for (const i of data.benches ?? []) if (onPath(i)) this.benches[i] = 1;
    for (const i of data.lamps ?? []) if (onPath(i) && !this.lamps[i]) [this.lamps[i], this.lampCount] = [1, this.lampCount + 1];
    // v5: turned items (older saves: everything unturned).
    for (const [k, i, turn] of data.it ?? []) {
      const kind = PATH_ITEMS[k];
      if (kind && i >= 0 && i < this.cells.length && this.itemArray(kind)[i]) this.itemArray(kind)[i] = 1 + (turn & 3);
    }
    for (const k of STAFF_KINDS) this.hired[k] = Math.max(0, Math.floor(data.hired?.[k] ?? 0));
    // v11: smashed items (only where the item still is).
    for (const [i, mask] of data.bk ?? []) {
      if (i >= 0 && i < this.cells.length) for (const k of PATH_ITEMS) if (mask & ITEM_BIT[k] && this.itemArray(k)[i]) this.broken[i] |= ITEM_BIT[k];
    }
    // v10: work zones (older saves: none, everyone works the whole park).
    this.zones = (data.zn ?? []).map((z) => ({
      id: z.i,
      color: Math.abs(z.c | 0) % ZONE_COLORS.length,
      cells: (z.cells ?? []).filter((c) => c >= 0 && c < this.cells.length),
      staff: { janitor: Math.max(0, z.s?.janitor ?? 0), mechanic: Math.max(0, z.s?.mechanic ?? 0), entertainer: Math.max(0, z.s?.entertainer ?? 0), guard: Math.max(0, z.s?.guard ?? 0) },
    }));
    this.nextZoneId = Math.max(data.zi ?? 1, ...this.zones.map((z) => z.id + 1));
    for (const s of data.buildings) {
      // The player's own coaster: its definition is made again from the saved track (v14).
      const design = s.d === 'track' && s.tk ? loadTrack(s.tk) : null;
      const ride = design ? trackRide(design) : null;
      const def = ride ? ride.def : BUILDING_BY_ID.get(s.d);
      if (!def || (s.d === 'track' && !ride)) continue;
      const rot = (data.v === 1 ? 0 : (s.r ?? 0) & 3) as Rotation;
      // Sizes can change between versions: a building that no longer fits is refunded instead of overlapping.
      if (design ? !this.trackFits(design) : this.checkBuilding(def, s.x, s.y, rot, { id: -2 } as Building)) {
        this.money += def.cost;
        continue;
      }
      // Saves before v6 had no ids: the moved-up ids of the old order are fine, nothing referred to them.
      const b = this.addBuilding(def, s.x, s.y, rot, s.i);
      b.visits = s.n ?? 0;
      // v1 stored revenue as `r` (now the rotation).
      b.revenue = data.v === 1 ? (s.r ?? 0) : (s.m ?? 0);
      if (s.p !== undefined) b.price = s.p;
      if (s.p2 !== undefined && b.def.item2) b.price2 = s.p2;
      // Saved rides were tested already; old saves have no build time.
      b.built = s.bt ?? this.time;
      b.tested = true;
      b.phase = s.brk ? 'broken' : 'loading';
      b.reliability = Math.min(NEW_RELIABILITY, Math.max(0, s.rl ?? NEW_RELIABILITY));
      b.inspected = s.ins ?? this.time;
      b.breakdowns = s.bd ?? 0;
      // v6: resume what the building was doing (the Simulation drops guests that didn't make it into the save).
      const st = s.st;
      if (st) {
        if (RIDE_PHASES.includes(st.ph) && (def.category === 'ride' || st.ph === 'loading')) b.phase = st.ph;
        b.tested = !!st.ok || def.category !== 'ride';
        if (b.phase === 'testing') b.tested = false;
        b.phaseTime = Math.max(0, +st.pt || 0);
        b.queue = Array.isArray(st.q) ? st.q.filter((n) => typeof n === 'number') : [];
        if (Array.isArray(st.s)) for (let k = 0; k < b.slots.length; k++) b.slots[k] = typeof st.s[k] === 'number' ? st.s[k] : 0;
        b.pending = Math.max(0, Math.floor(+st.pd || 0));
        b.refusals = Math.max(0, +st.rf || 0);
        b.turn = +st.tn || 0;
        b.turnGoal = +st.tg || 0;
        b.downtime = Math.max(0, +st.dt || 0);
        if (typeof st.iv === 'number' && st.iv >= 0 && st.iv < INSPECT_INTERVALS.length) b.inspectEvery = st.iv | 0;
        if (b.phase === 'broken' && (st.bk === 'stop' || st.bk === 'worn')) b.breakdown = st.bk;
        else if (b.phase === 'broken') b.breakdown = 'worn';
        if (typeof st.sa === 'number' && b.phase === 'running') b.stopAt = st.sa;
        b.refurbish = st.rb === 1;
        if (typeof st.lm === 'number' && st.lm >= 0 && st.lm <= 2) b.loadMode = st.lm | 0;
      } else if (b.phase === 'broken') b.breakdown = 'worn';
    }
    this.cells[this.entrance] = PATH;
    this.changed();
    return true;
  }
}
