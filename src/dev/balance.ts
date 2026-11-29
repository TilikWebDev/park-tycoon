/**
 * Balance stand (dev only, not part of the game): builds a park the way a sensible player would, in a fresh World
 * that is never saved, runs the game's simulation headlessly month by month and reports the numbers. Run from the
 * terminal: `npm run balance` (see scripts/balance.mjs for options).
 */
import { BUILDING_BY_ID, type BuildingDef, type Rotation } from '../game/buildings';
import { totalExpense, totalIncome, type MonthReport } from '../game/economy';
import { MONTH_SECONDS } from '../game/economy';
import { LOAN_STEP } from '../game/economy';
import { fairPrice } from '../game/ratings';
import { isUnlocked, type Funding } from '../game/research';
import { Simulation } from '../game/Simulation';
import { EMPTY, PATH, World } from '../game/World';

export interface MonthRow {
  month: number;
  money: number;
  loan: number;
  income: number;
  expense: number;
  /** Income and expenses by kind, without construction. */
  report: MonthReport;
  guests: number;
  visitors: number;
  happy: number;
  rating: number;
  /** Rainy game days this month. */
  rainDays: number;
  built: string[];
  /** Average coins a guest leaving this month spent, and how many left broke. */
  avgSpent: number;
}

/** What the "player" builds, in order, as soon as the money allows (keeping a small reserve). */
export const DEFAULT_PLAN = [
  'carousel', 'burger', 'drinks', 'toilet', 'icecream', 'teacups', 'bumper', 'hotdog', 'spiral', 'ferris', 'popcorn', 'ghost', 'coffee', 'drop',
  'foodcourt', 'toilet', 'coaster', 'cottoncandy', 'balloons', 'umbrellas', 'info', 'atm', 'souvenirs',
];

export interface BalanceOptions {
  /** Entrance fee. */
  fee?: number;
  /** Coins the player keeps aside before building. */
  reserve?: number;
  /** Research funding level 0–3; by default the player adjusts it to the money at hand each month. */
  funding?: Funding;
}

/** The most a sensible player owes the bank. */
const LOAN_CAP = 12_000;

const SPINE_FROM = 99;
const SPINE_TO = 40;
const X = 50;

/** Every guest who left during the last run: how long they stayed, what they spent and had left, and why. */
export const exits: { age: number; spent: number; money: number; happy: number; visits: number; kid: boolean; why: string; thoughts: string[] }[] = [];

/** The world and simulation of the last run, to look into afterwards. */
export const last: { world?: World; sim?: Simulation } = {};

export function runBalance(months = 12, plan = DEFAULT_PLAN, opts: BalanceOptions = {}): MonthRow[] {
  const world = new World();
  const sim = new Simulation(world);
  last.world = world;
  last.sim = sim;
  const reserve = opts.reserve ?? 300;
  world.entranceFee = opts.fee ?? 0;
  // A straight main street north from the gate, with side streets every 10 cells, bins every 3 cells.
  for (let y = SPINE_FROM; y >= SPINE_TO; y--) world.placePath(X, y);
  for (let y = SPINE_FROM - 2; y >= SPINE_TO; y -= 3) world.placeBin(X, y);
  for (let y = SPINE_FROM - 1; y >= SPINE_TO; y -= 5) world.placeLamp(X, y);
  for (let y = SPINE_FROM - 3; y >= SPINE_TO; y -= 6) world.placeBench(X, y);
  const rows: MonthRow[] = [];
  const todo = [...plan];
  const rainDays: number[] = [];
  const left: number[] = [];
  exits.length = 0;
  const seen = new Set<number>();
  for (let m = 0; m < months; m++) {
    const built: string[] = [];
    // Ticket prices follow what guests think is fair (rides lose value with age).
    for (const b of world.buildings.values()) if (b.def.category === 'ride' && b.tested) b.price = fairPrice(world, b);
    // Build in plan order what is researched; save up for the next researched item before anything after it.
    // A profitable park borrows for it (up to LOAN_CAP), and pays the loan back when there's money to spare.
    const lastProfit = rows.length ? rows[rows.length - 1].income - rows[rows.length - 1].expense : 0;
    for (let i = 0; i < todo.length; i++) {
      const def = BUILDING_BY_ID.get(todo[i])!;
      if (!isUnlocked(world.research, def.id)) continue;
      while (world.money < def.cost + reserve + 60 && lastProfit > 0 && world.loan + LOAN_STEP <= LOAN_CAP) world.borrow();
      if (world.money < def.cost + reserve + 60) break;
      if (place(world, def)) built.push(def.id);
      todo.splice(i--, 1);
    }
    while (world.loan > 0 && world.money > 4000 + LOAN_STEP) world.repay();
    // Research: more when there's money to spare, less when it's tight.
    world.research.funding = opts.funding ?? (world.money > 3000 ? 3 : world.money > 1200 ? 2 : world.money > 300 ? 1 : 0);
    // Staff like a sensible player: a janitor per ~40 guests, a mechanic per 3 rides.
    const rides = [...world.buildings.values()].filter((b) => b.def.category === 'ride').length;
    world.hired.janitor = Math.max(1, Math.round(sim.guests.length / 40));
    world.hired.mechanic = Math.ceil(rides / 3);
    const visitorsBefore = sim.totalVisitors;
    for (let t = 0; t < MONTH_SECONDS; t += 0.1) {
      const day = Math.floor(world.time / (MONTH_SECONDS / 30));
      sim.update(0.1);
      if (world.raining && Math.floor(world.time / (MONTH_SECONDS / 30)) !== day) rainDays.push(day);
      for (const g of sim.guests) {
        if (g.state === 'departing' && !seen.has(g.id)) {
          seen.add(g.id);
          left.push(g.spent);
          exits.push({ age: Math.round(g.age), spent: g.spent, money: Math.round(g.money), happy: Math.round(g.happiness), visits: g.visited.length, kid: g.kid, why: g.happiness <= 15 ? 'sad' : g.money < 1 ? 'broke' : g.age > 420 ? 'time' : '?', thoughts: g.thoughts.map((t) => t.e) });
        }
      }
    }
    const r = world.reports[world.reports.length - 2] ?? world.report;
    const happy = sim.guests.filter((g) => g.happiness > 50).length;
    const spentThisMonth = left.splice(0);
    rows.push({
      month: m + 1,
      money: world.money,
      loan: world.loan,
      income: totalIncome(r),
      expense: totalExpense(r) - r.expense.construction,
      report: r,
      guests: sim.guests.length,
      visitors: sim.totalVisitors - visitorsBefore,
      happy: sim.guests.length ? Math.round((happy / sim.guests.length) * 100) : 0,
      rating: world.parkRating,
      rainDays: rainDays.splice(0).length,
      built,
      avgSpent: spentThisMonth.length ? Math.round(spentThisMonth.reduce((a, b) => a + b, 0) / spentThisMonth.length) : 0,
    });
  }
  return rows;
}

/**
 * Finds a spot along the main street. Shops: the entrance on a path. Rides: a short queue from the entrance and a
 * short path from the exit, each laid through free cells to the nearest path (at most LINK cells).
 */
export function place(world: World, def: BuildingDef): boolean {
  const ride = def.category === 'ride';
  for (let y = SPINE_FROM; y >= SPINE_TO - 10; y--) {
    for (let d = 1; d <= 14; d++) {
      for (const x of [X - d, X + d]) {
        for (const rot of [0, 1, 2, 3] as Rotation[]) {
          if (world.checkBuilding(def, x, y, rot)) continue;
          const e = world.entranceAt(def, x, y, rot);
          if (!e || !world.inBounds(e.x, e.y) || inFootprint(def, x, y, rot, e.x, e.y)) continue;
          const ei = world.idx(e.x, e.y);
          if (!ride) {
            if (world.cells[ei] !== PATH || world.placeBuilding(def, x, y, rot)) continue;
            return true;
          }
          if (world.cells[ei] !== EMPTY) continue;
          const ex = world.exitAt(def, x, y, rot);
          if (ex && (!world.inBounds(ex.x, ex.y) || inFootprint(def, x, y, rot, ex.x, ex.y))) continue;
          const cost = def.cost;
          if (world.placeBuilding(def, x, y, rot)) continue;
          const block = new Set<number>([ei]);
          const xi = ex ? world.idx(ex.x, ex.y) : -1;
          const exitLink = xi < 0 || world.cells[xi] === PATH ? [] : link(world, xi, new Set([ei]));
          const queueLink = exitLink ? link(world, ei, new Set([xi, ...exitLink])) : null;
          if (!exitLink || !queueLink || queueLink.length < MIN_QUEUE) {
            // Doesn't connect here: take it back (full refund, it's a planning step) and look further.
            const b = [...world.buildings.values()].pop()!;
            world.bulldoze(b.x, b.y);
            world.money += cost - Math.floor(cost * 0.5);
            continue;
          }
          void block;
          for (const c of queueLink) world.placeQueue(c % world.size, Math.floor(c / world.size));
          for (const c of exitLink) world.placePath(c % world.size, Math.floor(c / world.size));
          return true;
        }
      }
    }
  }
  return false;
}

const LINK = 6;
/** A sensible player gives every ride a line of a few tiles (4 guests per tile). */
const MIN_QUEUE = 3;

/** Free cells from `start` (included) to the cell next to the nearest path, or null; avoids `avoid`. */
function link(world: World, start: number, avoid: Set<number>): number[] | null {
  if (world.cells[start] !== EMPTY) return null;
  const prev = new Map<number, number>([[start, -1]]);
  let frontier = [start];
  for (let step = 0; step < LINK; step++) {
    const nextFrontier: number[] = [];
    for (const c of frontier) {
      if (world.neighbors(c).some((n) => world.cells[n] === PATH && !avoid.has(n))) {
        const out: number[] = [];
        for (let k = c; k >= 0; k = prev.get(k)!) out.push(k);
        return out;
      }
      for (const n of world.neighbors(c)) {
        if (prev.has(n) || avoid.has(n) || world.cells[n] !== EMPTY) continue;
        prev.set(n, c);
        nextFrontier.push(n);
      }
    }
    frontier = nextFrontier;
  }
  return null;
}

function inFootprint(def: BuildingDef, x: number, y: number, rot: Rotation, cx: number, cy: number): boolean {
  const w = rot % 2 ? def.h : def.w;
  const h = rot % 2 ? def.w : def.h;
  return cx >= x && cx < x + w && cy >= y && cy < y + h;
}
