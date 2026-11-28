import { footprint, NEEDS, type Need } from './buildings';
import { FEE_PRICE_EXPECTATION, willPay } from './economy';
import { fairPrice, rideRatings } from './ratings';
import { GRID_SIZE } from './config';
import { ARRIVE_TOTAL, ARRIVE_WALK, BOOTH_X, BOOTH_Z, boothSide, DEPART_TIME, LANE_X } from './gate';
import { findPath } from './pathfinding';
import { PATH, QUEUE, STAFF_KINDS, type Building, type StaffKind, type World } from './World';

/**
 * arriving (road → ticket booth → gate) → idle → walking → queuing → entering → inside → exiting → idle;
 * leaving (walks to the gate) → departing (down the road) → gone.
 * While entering/inside/exiting the guest logically stays on the access cell (`cell`) and holds `slot` in the building.
 */
export type GuestState =
  | 'arriving'
  | 'idle'
  | 'walking'
  | 'queuing'
  | 'entering'
  | 'inside'
  | 'exiting'
  | 'leaving'
  | 'departing'
  | 'gone';

export interface Guest {
  id: number;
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
}

/** Money earned somewhere in the park, for the "+N" popup. */
export interface IncomeEvent {
  x: number;
  y: number;
  amount: number;
}

/** Seconds to walk from the path into a seat / to the counter, and back. */
export const ENTER_TIME = 1.5;
export const EXIT_TIME = 1.5;

/** Need growth per second (0..100 scale). */
const NEED_RATE: Record<Need, number> = { fun: 1.2, hunger: 0.6, thirst: 0.8, bladder: 0.5 };
/** From this value a guest goes looking for a building that satisfies the need. */
const NEED_THRESHOLD: Record<Need, number> = { fun: 35, hunger: 55, thirst: 55, bladder: 65 };
/** Seconds a guest stays before heading home. */
const MAX_STAY = 420;
/** Seconds a guest waits in a queue before giving up. */
const MAX_WAIT_SHOP = 25;
const MAX_WAIT_RIDE = 60;
/** Seconds a guest with trash keeps looking for a bin before dropping it. */
const BIN_SEARCH = 10;
/** Happiness lost per second per point of dirt around a guest (litter, vomit). */
const DIRT_ANNOYANCE = 0.12;

/** A worker the player hired; walks the paths on their own. */
export interface Worker {
  id: number;
  kind: StaffKind;
  cell: number;
  next: number;
  progress: number;
  prevCell: number;
  route: number[];
  /** Cell being cleaned / headed to, or -1. */
  task: number;
  /** Seconds left sweeping; > 0 while sweeping. */
  sweep: number;
  /** Seconds until the next search for work (searching the whole park every frame would be wasteful). */
  think: number;
  speed: number;
  offX: number;
  offY: number;
}

/** Seconds a janitor sweeps one cell. */
export const SWEEP_TIME = 2;

/** Distance between guests standing in a line, cells; how many fit per queue tile. */
export const QUEUE_SPACING = 0.28;
const PER_TILE = 4;
/** Places in a line without queue tiles (guests wait at the entrance). */
const NO_QUEUE_PLACES = 3;
/** A ride starts once at least half the seats are taken and MIN_LOAD passed, or MAX_LOAD after the first rider, or when full. */
const MIN_LOAD = 4;
const MAX_LOAD = 12;

const SHIRTS = [0xe74c3c, 0x3498db, 0xf1c40f, 0x9b59b6, 0x1abc9c, 0xe67e22, 0xff6fa8, 0x2ecc71, 0xffffff, 0x34495e];
const PANTS = [0x2c3e50, 0x34495e, 0x1f4e79, 0x5d4037, 0x6d6d6d, 0x1b1b1b, 0x8d6e63];
const SKIN = [0xf5d0b0, 0xe8b48f, 0xc68c63, 0x9a6440, 0x6b4428];
const HAIR = [0x2b1d14, 0x5a3825, 0xc89b52, 0x1b1b1b, 0xa0522d, 0xd8d0c0];
const SHOES = [0x1b1b1b, 0x5d4037, 0xffffff, 0xc0392b, 0x2c3e50];
const BALLOONS = [0xff4d6d, 0xffd60a, 0x4cc9f0, 0x80ed99, 0xc77dff, 0xff9f1c];
/** Share of guests that are children. */
const KID_SHARE = 0.3;

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <T>(a: T[]) => a[(Math.random() * a.length) | 0];

/** Guests and ride cycles: spawning at the gate, needs, walking, queues, sessions, leaving. */
export class Simulation {
  readonly guests: Guest[] = [];
  readonly workers: Worker[] = [];
  totalVisitors = 0;
  /** Simulation time, seconds. */
  time = 0;
  /** Last time a guest couldn't find a building for the need. */
  readonly lastComplaint: Record<Need, number> = { fun: -1e9, hunger: -1e9, thirst: -1e9, bladder: -1e9 };
  /** Last time a guest refused to pay a price (ride, shop) or stayed away because of the entrance fee. */
  lastTooExpensive = -1e9;
  /** Last time no ride matched a guest's taste (intensity), and sickness stats. */
  lastNoRideForMe = -1e9;
  lastSick = -1e9;
  lastQueueFull = -1e9;
  /** Last time a guest was put off by a dirty path. */
  lastDirty = -1e9;
  sickCount = 0;
  lastFeeTooHigh = -1e9;
  /** Income since the last read; the view drains it to show popups. */
  readonly income: IncomeEvent[] = [];

  private readonly byId = new Map<number, Guest>();
  private nextId = 1;
  private spawnTimer = 2;

  constructor(private readonly world: World) {}

  update(dt: number): void {
    dt = Math.min(dt, 0.1);
    this.time += dt;
    this.world.advanceTime(dt);
    this.spawn(dt);
    for (const b of this.world.buildings.values()) if (b.def.category === 'ride') this.updateRide(b, dt);
    for (const g of this.guests) this.updateGuest(g, dt);
    this.syncWorkers();
    for (const w of this.workers) this.updateWorker(w, dt);
    let j = 0;
    for (const g of this.guests) {
      if (g.state !== 'gone') this.guests[j++] = g;
      else this.byId.delete(g.id);
    }
    this.guests.length = j;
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
    return b.phase === 'running' || b.phase === 'testing' ? Math.min(1, b.phaseTime / b.def.duration) : null;
  }

  /** Guest position on the path in cell units (x, y = grid column, row; fractional). */
  position(g: Guest, out: { x: number; y: number }): { x: number; y: number } {
    const ax = g.cell % GRID_SIZE;
    const ay = (g.cell / GRID_SIZE) | 0;
    const bx = g.next % GRID_SIZE;
    const by = (g.next / GRID_SIZE) | 0;
    out.x = ax + (bx - ax) * g.progress + 0.5 + g.offX;
    out.y = ay + (by - ay) * g.progress + 0.5 + g.offY;
    return out;
  }

  private center(b: Building): { x: number; y: number } {
    const f = footprint(b.def, b.rot);
    return { x: b.x + f.w / 2, y: b.y + f.h / 2 };
  }

  private spawn(dt: number): void {
    let rides = 0;
    let others = 0;
    let rideValue = 0;
    for (const b of this.world.buildings.values()) {
      if (b.def.category === 'ride') {
        rides++;
        rideValue += b.def.price;
      } else if (b.def.category !== 'decor') others++;
    }
    if (!rides) return;
    this.spawnTimer -= dt;
    if (this.spawnTimer > 0) return;
    this.spawnTimer = Math.max(0.5, 5 / rides) * rand(0.6, 1.4);
    if (this.guests.length >= 10 + rides * 12 + others * 3) return;
    // An entrance fee above what the park is worth (its rides) scares visitors away.
    const fee = this.world.entranceFee;
    if (fee > 0 && Math.random() > Math.min(1, 1.4 - fee / (5 + rideValue * 0.6))) {
      this.lastFeeTooHigh = this.time;
      return;
    }
    const e = this.world.entrance;
    const kid = Math.random() < KID_SHARE;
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
      needs: { fun: rand(30, 60), hunger: rand(0, 40), thirst: rand(0, 40), bladder: rand(0, 30) },
      happiness: 75,
      money: Math.round(kid ? rand(20, 60) : rand(40, 120)),
      speed: kid ? rand(1.0, 1.4) : rand(1.2, 1.8),
      kid,
      shirt: pick(SHIRTS),
      pants: pick(PANTS),
      skin: pick(SKIN),
      hair: pick(HAIR),
      shoes: pick(SHOES),
      hairStyle: kid ? pick([0, 1, 3]) : pick([0, 0, 1, 1, 2, 3]),
      cap: pick(SHIRTS),
      balloon: Math.random() < (kid ? 0.45 : 0.08) ? pick(BALLOONS) : 0,
      paid: false,
      // Kids like gentle rides; adults range from calm to thrill seekers.
      thrill: kid ? rand(0.8, 3.2) : rand(1.5, 8.5),
      stomach: rand(0, 1),
      nausea: 0,
      qDist: 0,
      trash: NaN,
      offX: rand(-0.22, 0.22),
      offY: rand(-0.22, 0.22),
      cooldown: 0,
      age: 0,
      lastVisited: null,
    };
    if (g.money <= fee) return; // can't afford the entry
    this.guests.push(g);
    this.byId.set(g.id, g);
    this.totalVisitors++;
  }

  // ---------- rides ----------

  private updateRide(b: Building, dt: number): void {
    b.phaseTime += dt;
    const riders = b.slots.map((id) => this.byId.get(id)).filter((g): g is Guest => !!g && g.target === b.id);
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
        if (riders.length === 0) b.phaseTime = 0; // the load timer starts with the first rider
        const full = seated === b.def.capacity;
        const enough = seated >= Math.ceil(b.def.capacity / 2) && b.phaseTime >= MIN_LOAD;
        if (seated > 0 && boarding === 0 && (full || enough || b.phaseTime >= MAX_LOAD)) {
          b.phase = 'running';
          b.phaseTime = 0;
        }
        break;
      }
      case 'running':
        if (b.phaseTime >= b.def.duration) {
          b.phase = 'unloading';
          b.phaseTime = 0;
          for (const g of riders) this.finishVisit(g, b);
          if (b.pending) {
            this.world.earn(b.pending, b);
            this.income.push({ ...this.center(b), amount: b.pending });
            b.pending = 0;
          }
        }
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
      if (g.timer >= DEPART_TIME) g.state = 'gone';
      return;
    }
    g.age += dt;
    g.cooldown -= dt;
    const busy = g.state === 'entering' || g.state === 'inside' || g.state === 'exiting';
    if (!busy) {
      for (const n of NEEDS) {
        g.needs[n] = Math.min(100, g.needs[n] + NEED_RATE[n] * dt);
        if (g.needs[n] >= 90) g.happiness -= 1.5 * dt;
      }
    }
    // Sickness wears off; past the limit the guest is sick (later: vomit on the path for cleaners).
    g.nausea = Math.max(0, g.nausea - 1.2 * dt);
    if (g.nausea >= 85) {
      g.nausea = 40;
      g.happiness -= 12;
      this.world.addVomit(g.cell);
      this.lastSick = this.time;
      this.sickCount++;
    }
    g.happiness = Math.max(0, Math.min(100, g.happiness));

    if (busy) {
      const b = g.target !== null ? this.world.buildings.get(g.target) : undefined;
      // The building was demolished or moved (moving frees all seats): the guest is back on the path.
      if (!b || b.slots[g.slot] !== g.id) return this.toIdle(g);
      if (g.state === 'entering') this.entering(g, b, dt);
      else if (g.state === 'inside') this.inside(g, b, dt);
      else this.exiting(g, b, dt);
      return;
    }

    // The path under the guest was demolished: they leave the park.
    if (this.world.cells[g.cell] !== PATH) {
      g.state = 'gone';
      return;
    }
    this.trashAndDirt(g, dt);
    if (g.state !== 'leaving' && (g.happiness <= 15 || g.money < 1 || g.age > MAX_STAY)) {
      this.leave(g);
      return;
    }

    switch (g.state) {
      case 'idle':
        this.decide(g);
        break;
      case 'walking':
      case 'leaving': {
        const r = this.move(g, dt);
        if (r === 'blocked') {
          if (g.state === 'leaving') this.leave(g);
          else this.toIdle(g);
        } else if (r === 'arrived') this.arrive(g);
        break;
      }
      case 'queuing':
        this.queue(g, dt);
        break;
    }
  }

  /** Trash in hand goes into a nearby bin or onto the path; dirt around the guest spoils the mood. */
  private trashAndDirt(g: Guest, dt: number): void {
    const w = this.world;
    if (!Number.isNaN(g.trash) && g.next === g.cell) {
      g.trash -= dt;
      if (g.trash <= 0) {
        const bin = w.binNear(g.cell);
        if (bin >= 0) {
          w.throwInBin(bin);
          g.trash = NaN;
        } else if (g.trash <= -BIN_SEARCH) {
          w.dropLitter(g.cell);
          g.trash = NaN;
        }
      }
    }
    let dirt = w.dirtAt(g.cell);
    for (const n of w.neighbors(g.cell)) dirt += w.dirtAt(n) / 2;
    if (dirt >= 2) {
      g.happiness -= DIRT_ANNOYANCE * dirt * dt;
      this.lastDirty = this.time;
    }
  }

  // ---------- hired staff ----------

  private nextWorkerId = 1;

  /** Hired staff appear at the park gate and walk off; fired ones leave. */
  private syncWorkers(): void {
    for (const kind of STAFF_KINDS) {
      const mine = this.workers.filter((w) => w.kind === kind);
      for (let n = mine.length; n < this.world.hired[kind]; n++) {
        const e = this.world.entrance;
        this.workers.push({
          id: this.nextWorkerId++, kind, cell: e, next: e, progress: 0, prevCell: e, route: [], task: -1, sweep: 0, think: 0,
          speed: rand(1.3, 1.6), offX: rand(-0.15, 0.15), offY: rand(-0.15, 0.15),
        });
      }
      for (let n = mine.length; n > this.world.hired[kind]; n--) {
        const w = mine[n - 1];
        this.workers.splice(this.workers.indexOf(w), 1);
      }
    }
  }

  /** Janitor: walks to the nearest dirty cell or full bin nobody else is heading to, sweeps it, repeats; wanders otherwise. */
  private updateWorker(w: Worker, dt: number): void {
    const world = this.world;
    if (world.cells[w.cell] !== PATH) {
      // The path was removed under them: back to the gate.
      w.cell = w.next = w.prevCell = world.entrance;
      w.route = [];
      w.task = -1;
    }
    if (w.sweep > 0) {
      w.sweep -= dt;
      if (w.sweep <= 0) {
        world.clean(w.task);
        w.task = -1;
      }
      return;
    }
    if (w.next !== w.cell || w.route.length) {
      w.progress += w.speed * dt;
      if (w.next === w.cell) {
        const n = w.route.pop()!;
        if (world.cells[n] !== PATH) {
          w.route = [];
          w.task = -1;
          return;
        }
        w.next = n;
        w.progress = 0;
      } else if (w.progress >= 1) {
        w.prevCell = w.cell;
        w.cell = w.next;
        w.progress = 0;
      }
      if (w.next === w.cell && !w.route.length && w.task === w.cell) w.sweep = SWEEP_TIME;
      return;
    }
    // Standing: pick the next job.
    if (w.task === w.cell && world.needsCleaning(w.cell)) {
      w.sweep = SWEEP_TIME;
      return;
    }
    w.think -= dt;
    if (w.think <= 0) {
      const taken = new Set(this.workers.filter((o) => o !== w && o.task >= 0).map((o) => o.task));
      const route = findPath(world, w.cell, (c) => world.needsCleaning(c) && !taken.has(c));
      if (route) {
        w.task = route.length ? route[0] : w.cell;
        w.route = route;
        if (!route.length) w.sweep = SWEEP_TIME;
        return;
      }
      w.think = 1.5;
    }
    w.task = -1;
    const opts = world.neighbors(w.cell).filter((n) => world.cells[n] === PATH);
    const forward = opts.filter((o) => o !== w.prevCell);
    const pool = forward.length ? forward : opts;
    if (pool.length) w.route = [pick(pool)];
  }

  /** Worker position in cell units, like `position` for guests. */
  workerPosition(w: Worker, out: { x: number; y: number }): { x: number; y: number } {
    const ax = w.cell % GRID_SIZE;
    const ay = (w.cell / GRID_SIZE) | 0;
    const bx = w.next % GRID_SIZE;
    const by = (w.next / GRID_SIZE) | 0;
    out.x = ax + (bx - ax) * w.progress + 0.5 + w.offX;
    out.y = ay + (by - ay) * w.progress + 0.5 + w.offY;
    return out;
  }

  /** Road → ticket booth (pays the entrance fee there) → through the gate onto the first path cell. */
  private arriving(g: Guest, dt: number): void {
    g.timer += dt;
    if (!g.paid && g.timer >= ARRIVE_WALK) {
      g.paid = true;
      const fee = this.world.entranceFee;
      if (fee > 0) {
        g.money -= fee;
        this.world.income('entry', fee);
        this.income.push({ x: LANE_X + boothSide(g.id) * BOOTH_X, y: BOOTH_Z, amount: fee });
      }
    }
    if (g.timer >= ARRIVE_TOTAL) {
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
    g.progress += g.speed * dt;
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
    if (g.target !== null) {
      const b = this.world.buildings.get(g.target);
      if (b && this.world.accessCells(b).includes(g.cell)) {
        // Join the end of the line if there is room; a full line sends the guest elsewhere.
        if (b.queue.length >= this.queuePlaces(b)) {
          this.lastQueueFull = this.time;
          g.cooldown = 4;
          g.lastVisited = b.id;
          return this.toIdle(g);
        }
        b.queue.push(g.id);
        g.state = 'queuing';
        g.timer = 0;
        g.qDist = this.queueLength(b, g.cell);
        return;
      }
    }
    this.toIdle(g);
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
    // Demolished, moved away, or its queue/entrance/exit broken.
    if (!b || !this.world.accessCells(b).includes(g.cell)) return this.toIdle(g);
    const place = b.queue.indexOf(g.id);
    if (place < 0) return this.toIdle(g);
    const isRide = b.def.category === 'ride';
    // Walk down the line to one's place.
    const want = place * QUEUE_SPACING;
    if (g.qDist > want) g.qDist = Math.max(want, g.qDist - g.speed * 0.8 * dt);
    const slot = b.slots.indexOf(0);
    if (place === 0 && g.qDist <= 0.01 && slot >= 0 && (!isRide || b.phase === 'loading')) {
      const price = b.price;
      // Guests who paid to enter the park expect cheaper rides and food.
      const fair = fairPrice(this.world, b) * (this.world.entranceFee > 0 ? FEE_PRICE_EXPECTATION : 1);
      if (g.money < price || !willPay(price, fair, Math.random())) {
        if (g.money >= price) {
          b.refusals++;
          this.lastTooExpensive = this.time;
        }
        g.happiness -= 6;
        g.cooldown = 5;
        g.lastVisited = b.id; // look for something else
        return this.toIdle(g);
      }
      g.money -= price;
      // Rides collect tickets for the session and pay out when it ends; shops are paid at the counter.
      if (isRide) b.pending += price;
      else {
        if (price) {
          this.world.earn(price, b);
          this.income.push({ ...this.center(b), amount: price });
        }
        if (b.def.goods) this.world.spend('goods', b.def.goods);
      }
      b.queue.shift();
      b.slots[slot] = g.id;
      g.slot = slot;
      g.state = 'entering';
      g.timer = ENTER_TIME;
      return;
    }
    g.timer += dt;
    g.happiness -= (isRide ? 0.3 : 0.8) * dt;
    if (g.timer > (isRide ? MAX_WAIT_RIDE : MAX_WAIT_SHOP)) {
      g.happiness -= 8;
      g.cooldown = 4;
      this.toIdle(g);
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
    if (b.def.category === 'ride') return;
    g.timer -= dt;
    if (g.timer <= 0) this.finishVisit(g, b);
  }

  /** The visit is done: needs and happiness change, the guest starts getting out. */
  private finishVisit(g: Guest, b: Building): void {
    b.visits++;
    const r = rideRatings(this.world, b);
    if (r) {
      // The more exciting the ride, the more fun; intense rides above taste scare, nausea builds up.
      g.needs.fun = Math.max(0, g.needs.fun - Math.min(95, 25 + r.excitement * 10));
      let joy = 2 + r.excitement * 2.2;
      if (r.intensity > g.thrill + 1) joy -= 6;
      g.happiness = Math.min(100, g.happiness + joy);
      g.nausea = Math.min(100, g.nausea + r.nausea * 12 * (1.2 - g.stomach));
    } else {
      for (const [n, amount] of Object.entries(b.def.satisfies) as [Need, number][]) {
        g.needs[n] = Math.max(0, g.needs[n] - amount);
      }
      g.happiness = Math.min(100, g.happiness + b.def.joy);
      // Food and drinks leave a wrapper or a cup once finished.
      if (b.def.goods) g.trash = rand(6, 18);
    }
    g.lastVisited = b.id;
    g.cooldown = 0;
    g.state = 'exiting';
    g.timer = EXIT_TIME;
  }

  /** Walking out; rides let guests out at their exit, onto the path there. */
  private exiting(g: Guest, b: Building, dt: number): void {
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

  private toIdle(g: Guest): void {
    const b = g.target !== null ? this.world.buildings.get(g.target) : undefined;
    if (b) {
      if (g.slot >= 0 && b.slots[g.slot] === g.id) b.slots[g.slot] = 0;
      const q = b.queue.indexOf(g.id);
      if (q >= 0) b.queue.splice(q, 1);
    }
    g.state = 'idle';
    g.target = null;
    g.slot = -1;
  }

  private decide(g: Guest): void {
    if (g.cooldown <= 0) {
      const need = this.urgentNeed(g);
      if (need) {
        if (this.goTo(g, need)) return;
        this.lastComplaint[need] = this.time;
        g.happiness -= 4;
        g.cooldown = 6;
      }
    }
    this.wander(g);
  }

  private urgentNeed(g: Guest): Need | null {
    let best: Need | null = null;
    let score = 0;
    for (const n of NEEDS) {
      const t = NEED_THRESHOLD[n];
      if (g.needs[n] < t) continue;
      const s = (g.needs[n] - t) / (100 - t) + 0.01;
      if (s > score) {
        score = s;
        best = n;
      }
    }
    return best;
  }

  /** Sends the guest to a reachable building that satisfies the need; false if there is none. */
  private goTo(g: Guest, need: Need): boolean {
    let all = [...this.world.buildings.values()].filter((b) => (b.def.satisfies[need] ?? 0) > 0);
    if (need === 'fun') {
      const rides = all;
      all = all.filter((b) => this.suits(g, b));
      if (rides.length && !all.length) this.lastNoRideForMe = this.time;
    }
    if (!all.length) return false;
    const attempts = [all];
    // For fun, guests pick a ride they haven't just been on, more exciting ones more often.
    if (need === 'fun') {
      const fresh = all.filter((b) => b.id !== g.lastVisited);
      if (fresh.length) attempts.unshift([this.pickByExcitement(fresh)]);
    }
    for (const candidates of attempts) {
      const goals = new Map<number, number>();
      for (const b of candidates) for (const c of this.world.accessCells(b)) goals.set(c, b.id);
      const route = findPath(this.world, g.next, (c) => goals.has(c));
      if (!route) continue;
      g.target = goals.get(route.length ? route[0] : g.next)!;
      g.route = route;
      g.state = 'walking';
      return true;
    }
    return false;
  }

  /** Does the guest want to ride this? Tested, intensity within taste, not too sickening when already queasy. */
  private suits(g: Guest, b: Building): boolean {
    const r = rideRatings(this.world, b);
    if (!r) return true;
    if (!b.tested) return false;
    if (r.intensity > g.thrill + 1.5) return false; // too scary
    if (r.intensity < g.thrill - 4.5) return false; // too boring
    if (g.nausea > 50 && r.nausea > 1.5) return false;
    return true;
  }

  private pickByExcitement(rides: Building[]): Building {
    const weights = rides.map((b) => 1 + (rideRatings(this.world, b)?.excitement ?? 0));
    let roll = Math.random() * weights.reduce((a, w) => a + w, 0);
    for (let i = 0; i < rides.length; i++) if ((roll -= weights[i]) <= 0) return rides[i];
    return rides[rides.length - 1];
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
    g.route = [pick(forward.length ? forward : opts)];
    g.state = 'walking';
    g.target = null;
  }

  private leave(g: Guest): void {
    g.target = null;
    const route = findPath(this.world, g.next, (c) => c === this.world.entrance);
    if (!route) {
      g.state = 'gone';
      return;
    }
    g.route = route;
    g.state = 'leaving';
  }
}
