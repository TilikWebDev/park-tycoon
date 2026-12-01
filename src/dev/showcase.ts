/**
 * Admin map (dev only): a park with one of every building in the game — every ride with its line and exit path,
 * every stall and facility, every decor item, all three path surfaces, bins, lamps and benches, every kind of staff —
 * to check how everything works. Loaded in its own save slot (`?save=admin`, see main.ts); built again whenever a
 * building the game has is missing from it (a new one was added), so it always shows everything.
 */
import { BUILDINGS, type BuildingDef, type Rotation } from '../game/buildings';
import { allResearched } from '../game/research';
import { EMPTY, PATH, QUEUE, type PathSurface, type World } from '../game/World';

/** The save slot of the admin map. */
export const ADMIN_SLOT = 'admin';

const X = 50;
const SPINE_FROM = 99;
const SPINE_TO = 22;
/** Side streets across the main street, each with its own surface, so every surface is on the map. */
const STREETS: [number, PathSurface][] = [[84, 0], [66, 1], [48, 2], [30, 0]];
const STREET_HALF = 22;

/** Every building the admin map shows (all that can be built; hidden old ones aren't). */
function showcaseDefs(): BuildingDef[] {
  return BUILDINGS.filter((d) => !d.hidden);
}

/** Does the map have one of every building? (No: a building was added to the game since it was built.) */
export function showcaseComplete(world: World): boolean {
  const have = new Set([...world.buildings.values()].map((b) => b.def.id));
  return showcaseDefs().every((d) => have.has(d.id));
}

/** Builds the admin map into a fresh world. Returns the ids it found no room for (should be none). */
export function buildShowcase(world: World): string[] {
  world.research = allResearched();
  world.money = 10_000_000;
  world.loan = 0;
  for (let y = SPINE_FROM; y >= SPINE_TO; y--) world.placePath(X, y);
  for (const [y, surface] of STREETS) for (let x = X - STREET_HALF; x <= X + STREET_HALF; x++) if (x !== X) world.placePath(x, y, surface);
  // Path items along the main street (not on the side streets: room for buildings there).
  for (let y = SPINE_FROM - 2; y >= SPINE_TO; y -= 3) world.placeBin(X, y);
  for (let y = SPINE_FROM - 1; y >= SPINE_TO; y -= 5) world.placeLamp(X, y);
  for (let y = SPINE_FROM - 3; y >= SPINE_TO; y -= 6) world.placeBench(X, y);
  const missing: string[] = [];
  // Big rides first (they need the room), then everything else, decor last.
  const defs = showcaseDefs().sort((a, b) => rank(a) - rank(b) || b.w * b.h - a.w * a.h);
  for (const def of defs) if (!(def.category === 'decor' ? placeDecor(world, def) : place(world, def))) missing.push(def.id);
  // Staff of every kind.
  world.hired.janitor = 3;
  world.hired.mechanic = 3;
  world.hired.guard = 1;
  world.hired.entertainer = 2;
  world.money = 1_000_000;
  return missing;
}

function rank(d: BuildingDef): number {
  return d.category === 'ride' ? 0 : d.category === 'decor' ? 2 : 1;
}

/** Cells near the streets, from the gate up, left and right: where buildings go. */
function* spots(): Generator<[number, number]> {
  for (let y = SPINE_FROM; y >= SPINE_TO - 10; y--) {
    for (let d = 1; d <= STREET_HALF + 2; d++) {
      yield [X - d, y];
      yield [X + d, y];
    }
  }
}

/**
 * Stalls: the entrance on a path. Rides: a short line from the entrance and a short path from the exit, each laid
 * through free cells to the nearest path (from the old balance stand's player).
 */
function place(world: World, def: BuildingDef): boolean {
  const ride = def.category === 'ride';
  for (const [x, y] of spots()) {
    for (const rot of [0, 1, 2, 3] as Rotation[]) {
      if (world.checkBuilding(def, x, y, rot)) continue;
      const e = world.entranceAt(def, x, y, rot);
      if (!e || !world.inBounds(e.x, e.y) || inFootprint(def, x, y, rot, e.x, e.y)) continue;
      const ei = world.idx(e.x, e.y);
      if (!ride) {
        if (world.cells[ei] !== PATH || world.placeBuilding(def, x, y, rot)) continue;
        return true;
      }
      // Lines of different rides must not touch: the game couldn't tell whose tile is whose.
      if (world.cells[ei] !== EMPTY || nearQueue(world, ei)) continue;
      const ex = world.exitAt(def, x, y, rot);
      if (ex && (!world.inBounds(ex.x, ex.y) || inFootprint(def, x, y, rot, ex.x, ex.y))) continue;
      if (world.placeBuilding(def, x, y, rot)) continue;
      const xi = ex ? world.idx(ex.x, ex.y) : -1;
      const exitLink = xi < 0 || world.cells[xi] === PATH ? [] : link(world, xi, new Set([ei]));
      const queueLink = exitLink ? link(world, ei, new Set([xi, ...exitLink]), true) : null;
      if (!exitLink || !queueLink || queueLink.length < MIN_QUEUE) {
        // Doesn't connect here: take it back and look further.
        const b = [...world.buildings.values()].pop()!;
        world.bulldoze(b.x, b.y);
        continue;
      }
      for (const c of queueLink) world.placeQueue(c % world.size, Math.floor(c / world.size));
      for (const c of exitLink) world.placePath(c % world.size, Math.floor(c / world.size));
      return true;
    }
  }
  return false;
}

/** Decor: on free cells right by a path (signposts need one; trees and the fountain look best there too). */
function placeDecor(world: World, def: BuildingDef): boolean {
  for (const [x, y] of spots()) {
    if (world.checkBuilding(def, x, y, 0)) continue;
    const byPath = world.neighbors(world.idx(x, y)).some((n) => world.cells[n] === PATH);
    if (!byPath) continue;
    if (!world.placeBuilding(def, x, y, 0)) return true;
  }
  return false;
}

const LINK = 6;
const MIN_QUEUE = 3;

function nearQueue(world: World, c: number): boolean {
  return world.neighbors(c).some((n) => world.cells[n] === QUEUE);
}

/** Free cells from `start` (included) to the cell next to the nearest path, or null; avoids `avoid`. */
function link(world: World, start: number, avoid: Set<number>, queue = false): number[] | null {
  if (world.cells[start] !== EMPTY) return null;
  const prev = new Map<number, number>([[start, -1]]);
  let frontier = [start];
  for (let step = 0; step < LINK; step++) {
    const next: number[] = [];
    for (const c of frontier) {
      if (world.neighbors(c).some((n) => world.cells[n] === PATH && !avoid.has(n))) {
        const out: number[] = [];
        for (let k = c; k >= 0; k = prev.get(k)!) out.push(k);
        return out;
      }
      for (const n of world.neighbors(c)) {
        if (prev.has(n) || avoid.has(n) || world.cells[n] !== EMPTY || (queue && nearQueue(world, n))) continue;
        prev.set(n, c);
        next.push(n);
      }
    }
    frontier = next;
  }
  return null;
}

function inFootprint(def: BuildingDef, x: number, y: number, rot: Rotation, cx: number, cy: number): boolean {
  const w = rot % 2 ? def.h : def.w;
  const h = rot % 2 ? def.w : def.h;
  return cx >= x && cx < x + w && cy >= y && cy < y + h;
}
