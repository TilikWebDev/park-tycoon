import { BUILDING_BY_ID, footprint, rotateCell, type BuildingDef, type Rotation } from './buildings';
import {
  BIN_CAPACITY,
  BIN_COST,
  ENTRANCE_X,
  ENTRANCE_Y,
  GRID_SIZE,
  MAX_LITTER,
  PATH_COST,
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

export const EMPTY = 0;
export const PATH = 1;
export const BUILDING = 2;
/** Queue path: only for guests lining up for the ride whose entrance it leads to. */
export const QUEUE = 3;

/**
 * Ride cycle: guests board, the ride runs, guests get off. A new ride first does an empty test run ('testing'):
 * its ratings are unknown until then. Shops and facilities stay in 'loading'.
 */
export type RidePhase = 'testing' | 'loading' | 'running' | 'unloading';

export interface Building {
  id: number;
  def: BuildingDef;
  /** Top-left cell of the rotated footprint. */
  x: number;
  y: number;
  rot: Rotation;
  /** Ticket / item price set by the player, coins. Starts at def.price. */
  price: number;
  /** Guests who turned around because the price was too high. */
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
}

export type PlaceError = 'outOfBounds' | 'occupied' | 'noMoney';

export interface SaveData {
  v: number;
  money: number;
  paths: number[];
  buildings: { d: string; x: number; y: number; r?: number; n: number; m: number; p?: number; bt?: number }[];
  /** Queue path cells (v3+). */
  q?: number[];
  /** Dirt and bins: [cell, amount] pairs; hired staff counts. */
  litter?: [number, number][];
  vomit?: number[];
  bins?: [number, number][];
  hired?: Partial<Record<StaffKind, number>>;
  /** v3: game time (s), loan, entrance fee, monthly reports. */
  t?: number;
  loan?: number;
  fee?: number;
  reports?: MonthReport[];
}

/** Workers the player hires (walk the park on their own), as opposed to the fixed workers at each building. */
export type StaffKind = 'janitor';
export const STAFF_KINDS: StaffKind[] = ['janitor'];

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
  /** Park entrance fee per guest. */
  entranceFee = 0;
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
  /** Bumped whenever litter, vomit or bins change (the view redraws them). */
  dirtVersion = 0;
  /** Hired staff by kind; each is paid STAFF_WAGE a month. */
  hired: Record<StaffKind, number> = { janitor: 0 };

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
    this.report.expense[kind] += amount;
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
      let upkeep = 0;
      let staff = STAFF_KINDS.reduce((s, k) => s + this.hired[k], 0);
      for (const b of this.buildings.values()) {
        upkeep += b.def.upkeep;
        staff += b.def.staff;
      }
      this.spend('upkeep', Math.round(upkeep / DAYS_PER_MONTH));
      this.spend('wages', Math.round((staff * STAFF_WAGE) / DAYS_PER_MONTH));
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
    for (const c of [i, ...this.neighbors(i)]) if (this.bins[c] && this.binFill[c] < BIN_CAPACITY) return c;
    return -1;
  }

  throwInBin(i: number): void {
    this.binFill[i]++;
    this.dirtVersion++;
  }

  /** Dirt on a cell: litter pieces + vomit (counts as 3) + an overflowing bin (counts as 2). */
  dirtAt(i: number): number {
    return this.litter[i] + this.vomit[i] * 3 + (this.bins[i] && this.binFill[i] >= BIN_CAPACITY ? 2 : 0);
  }

  /** Something for a cleaner here: litter, vomit, or a bin more than half full. */
  needsCleaning(i: number): boolean {
    return this.litter[i] > 0 || this.vomit[i] > 0 || (this.bins[i] > 0 && this.binFill[i] >= BIN_CAPACITY / 2);
  }

  /** Sweeps the cell and empties its bin. */
  clean(i: number): void {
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

  placePath(x: number, y: number): PlaceError | null {
    return this.placeWalkway(x, y, PATH, PATH_COST);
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

  /** Moves/turns a building for free. Guests inside are let out; a running session is paid out. */
  moveBuilding(b: Building, x: number, y: number, rot: Rotation): PlaceError | null {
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
    b.phase = 'loading';
    b.phaseTime = 0;
    this.changed();
    return null;
  }

  private addBuilding(def: BuildingDef, x: number, y: number, rot: Rotation): Building {
    const b: Building = {
      id: this.nextId++,
      def,
      x,
      y,
      rot,
      price: def.price,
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
    };
    this.fill(b, BUILDING, b.id);
    this.buildings.set(b.id, b);
    return b;
  }

  private fill(b: Building, cell: number, owner: number): void {
    const { w, h } = footprint(b.def, b.rot);
    for (let cy = b.y; cy < b.y + h; cy++) {
      for (let cx = b.x; cx < b.x + w; cx++) {
        const i = this.idx(cx, cy);
        this.cells[i] = cell;
        this.owner[i] = owner;
      }
    }
  }

  /** Removes a path or the building on the cell, refunds part of the cost. */
  bulldoze(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    const i = this.idx(x, y);
    if (this.bins[i]) {
      // A bin goes first; the path under it stays.
      this.bins[i] = 0;
      this.binFill[i] = 0;
      this.dirtVersion++;
      this.spend('construction', -Math.floor(BIN_COST * REFUND_RATE));
      return true;
    }
    if (this.cells[i] === PATH || this.cells[i] === QUEUE) {
      if (i === this.entrance) return false;
      this.litter[i] = 0;
      this.vomit[i] = 0;
      this.dirtVersion++;
      const cost = this.cells[i] === QUEUE ? QUEUE_COST : PATH_COST;
      this.cells[i] = EMPTY;
      this.spend('construction', -Math.floor(cost * REFUND_RATE));
      this.changed();
      return true;
    }
    const b = this.buildings.get(this.owner[i]);
    if (!b) return false;
    this.fill(b, EMPTY, -1);
    this.buildings.delete(b.id);
    this.spend('construction', -Math.floor(b.def.cost * REFUND_RATE));
    this.changed();
    return true;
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
        const seen = new Set(chain);
        for (;;) {
          const next = this.neighbors(cur).find((n) => this.cells[n] === QUEUE && !seen.has(n));
          if (next === undefined) break;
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

  /** Path cells where guests join the line: the entrance itself, or paths next to the far end of the queue. */
  private joinCells(b: Building): number[] {
    const chain = this.queueChain(b);
    if (!chain.length) return [];
    if (this.cells[chain[0]] === PATH) return [chain[0]];
    return this.neighbors(chain[chain.length - 1]).filter((n) => this.cells[n] === PATH);
  }

  /** Where guests head to use the building: its join cells, if the ride's exit also works; otherwise nowhere. */
  accessCells(b: Building): number[] {
    return this.hasExit(b) ? this.joinCells(b) : [];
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
      buildings: [...this.buildings.values()].map((b) => ({ d: b.def.id, x: b.x, y: b.y, r: b.rot, n: b.visits, m: b.revenue, p: b.price, bt: b.built })),
      t: this.time,
      litter: this.sparse(this.litter),
      vomit: [...this.vomit.keys()].filter((i) => this.vomit[i]),
      bins: [...this.bins.keys()].filter((i) => this.bins[i]).map((i) => [i, this.binFill[i]] as [number, number]),
      hired: this.hired,
      loan: this.loan,
      fee: this.entranceFee,
      reports: this.reports,
    };
  }

  /** Restores a save; returns false (and keeps the fresh park) if the save is unusable. v1 had no rotation, v1–2 no economy. */
  load(data: SaveData): boolean {
    if (!data || data.v < 1 || data.v > SAVE_VERSION) return false;
    this.money = Math.floor(data.money);
    // Old saves had no loan: don't put an unexpected debt on them.
    this.loan = data.loan ?? 0;
    this.entranceFee = data.fee ?? 0;
    this.time = data.t ?? 0;
    this.reports = data.reports?.length ? data.reports : [emptyReport(this.month)];
    for (const i of data.paths) if (i >= 0 && i < this.cells.length) this.cells[i] = PATH;
    for (const i of data.q ?? []) if (i >= 0 && i < this.cells.length) this.cells[i] = QUEUE;
    const onPath = (i: number) => i >= 0 && i < this.cells.length && this.cells[i] === PATH;
    for (const [i, n] of data.litter ?? []) if (onPath(i)) this.litter[i] = Math.min(MAX_LITTER, n);
    for (const i of data.vomit ?? []) if (onPath(i)) this.vomit[i] = 1;
    for (const [i, n] of data.bins ?? []) if (onPath(i)) [this.bins[i], this.binFill[i]] = [1, Math.min(BIN_CAPACITY, n)];
    for (const k of STAFF_KINDS) this.hired[k] = Math.max(0, Math.floor(data.hired?.[k] ?? 0));
    for (const s of data.buildings) {
      const def = BUILDING_BY_ID.get(s.d);
      if (!def) continue;
      const rot = (data.v === 1 ? 0 : (s.r ?? 0) & 3) as Rotation;
      // Sizes can change between versions: a building that no longer fits is refunded instead of overlapping.
      if (this.checkBuilding(def, s.x, s.y, rot, { id: -2 } as Building)) {
        this.money += def.cost;
        continue;
      }
      const b = this.addBuilding(def, s.x, s.y, rot);
      b.visits = s.n ?? 0;
      // v1 stored revenue as `r` (now the rotation).
      b.revenue = data.v === 1 ? (s.r ?? 0) : (s.m ?? 0);
      if (s.p !== undefined) b.price = s.p;
      // Saved rides were tested already; old saves have no build time.
      b.built = s.bt ?? this.time;
      b.tested = true;
      b.phase = 'loading';
    }
    this.cells[this.entrance] = PATH;
    this.changed();
    return true;
  }
}
