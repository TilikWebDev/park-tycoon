/**
 * Admin map (dev only): a park with one of every building in the game — every ride with its line and exit path,
 * every stall and facility, every decor item, all three path surfaces, bins, lamps and benches, every kind of staff —
 * to check how everything works. Loaded in its own save slot (`?admin`, see main.ts); built again whenever a building
 * the game has is missing from it (a new one was added) or the layout changed, so it always shows everything.
 *
 * Layout (user's request 2026-12-01: "too crowded — every building in its own square ringed by a road, at least
 * 3×3; a big one takes several squares"): a town grid of roads every BLOCK + 1 cells, blocks of BLOCK × BLOCK grass.
 * Every building gets a plot of n × n blocks to itself (no roads inside the plot): the smallest n its footprint —
 * plus, for a ride, its line and exit path — fits in. Plots are laid out from the gate up, rows filled from the
 * middle outwards; the main street runs from the gate to the grid.
 */
import { BUILDINGS, footprint, type BuildingDef, type Rotation } from '../game/buildings';
import { allResearched } from '../game/research';
import { EMPTY, PATH, QUEUE, type PathSurface, type World } from '../game/World';

/** The save slot of the admin map. */
export const ADMIN_SLOT = 'admin';

/** Bumped when the layout changes: an admin map built with another layout is built again. */
const LAYOUT = 2;
const LAYOUT_KEY = 'park-tycoon-admin-layout';

/** Grass inside a block; roads run every BLOCK + 1 cells. */
const BLOCK = 3;
const STEP = BLOCK + 1;
/** The gate is at (50, 100); the grid's lowest road at y = ROAD_Y0, its middle vertical road at x = 50. */
const GATE_X = 50;
const ROAD_Y0 = 98;
/** Blocks across (an odd number, the middle one centred on the main street) and up. */
const COLS = 21;
const ROWS = 22;
const X0 = GATE_X - Math.floor(COLS / 2) * STEP - STEP / 2; // left road of the grid
const SURFACES: PathSurface[] = [0, 1, 2];

/** Every building the admin map shows (all that can be built; hidden old ones aren't). */
function showcaseDefs(): BuildingDef[] {
  return BUILDINGS.filter((d) => !d.hidden);
}

/** Does the map have one of every building, laid out the current way? */
export function showcaseComplete(world: World): boolean {
  if (localStorage.getItem(LAYOUT_KEY) !== String(LAYOUT)) return false;
  const have = new Set([...world.buildings.values()].map((b) => b.def.id));
  return showcaseDefs().every((d) => have.has(d.id));
}

/** Grid road x / y of block column / row (the road on its left / below it). */
const roadX = (col: number) => X0 + col * STEP;
const roadY = (row: number) => ROAD_Y0 - row * STEP;

interface Plot {
  col: number;
  row: number;
  n: number;
}

/** Builds the admin map into a fresh world. Returns the ids it found no room for (should be none). */
export function buildShowcase(world: World): string[] {
  world.research = allResearched();
  world.money = 10_000_000;
  world.loan = 0;
  // Big rides first (they need the room), then everything else, decor last.
  const defs = showcaseDefs().sort((a, b) => rank(a) - rank(b) || b.w * b.h - a.w * a.h);
  const used = new Uint8Array(COLS * ROWS);
  const plots: { def: BuildingDef; plot: Plot }[] = [];
  const missing: string[] = [];
  for (const def of defs) {
    const plot = allocate(used, plotSize(def));
    if (plot) plots.push({ def, plot });
    else missing.push(def.id);
  }
  // Roads: the whole grid over the rows in use, except inside a multi-block plot. Surfaces change row by row.
  const topRow = Math.max(0, ...plots.map((p) => p.plot.row + p.plot.n - 1));
  const inside = (x: number, y: number) => plots.some(({ plot }) => {
    const x1 = roadX(plot.col);
    const x2 = roadX(plot.col + plot.n);
    const y1 = roadY(plot.row + plot.n);
    const y2 = roadY(plot.row);
    return x > x1 && x < x2 && y > y1 && y < y2;
  });
  for (let row = 0; row <= topRow + 1; row++) {
    const y = roadY(row);
    for (let x = roadX(0); x <= roadX(COLS); x++) if (!inside(x, y)) world.placePath(x, y, SURFACES[row % 3]);
  }
  for (let col = 0; col <= COLS; col++) {
    const x = roadX(col);
    for (let y = roadY(topRow + 1); y <= ROAD_Y0; y++) if (!inside(x, y)) world.placePath(x, y, SURFACES[col % 3]);
  }
  // The main street from the gate up to the grid.
  for (let y = 99; y > ROAD_Y0; y--) world.placePath(GATE_X, y);
  // Every building inside its plot.
  for (const { def, plot } of plots) if (!(def.category === 'decor' ? placeDecor(world, def, plot) : place(world, def, plot))) missing.push(def.id);
  // Path items along the main street and the first roads.
  for (let x = roadX(0) + 2; x < roadX(COLS); x += 6) world.placeBin(x, ROAD_Y0);
  for (let x = roadX(0) + 1; x < roadX(COLS); x += 5) world.placeLamp(x, ROAD_Y0);
  for (let x = roadX(0) + 3; x < roadX(COLS); x += 7) world.placeBench(x, ROAD_Y0);
  for (let y = roadY(topRow + 1) + 2; y < ROAD_Y0; y += 5) world.placeLamp(GATE_X, y);
  // Staff of every kind.
  world.hired.janitor = 3;
  world.hired.mechanic = 3;
  world.hired.guard = 1;
  world.hired.entertainer = 2;
  world.money = 1_000_000;
  localStorage.setItem(LAYOUT_KEY, String(LAYOUT));
  return missing;
}

function rank(d: BuildingDef): number {
  return d.category === 'ride' ? 0 : d.category === 'decor' ? 2 : 1;
}

/** Blocks a side of the plot a building needs: its footprint (and a ride's line and exit) inside, a cell to spare. */
function plotSize(def: BuildingDef): number {
  const side = Math.max(def.w, def.h) + (def.category === 'ride' ? 3 : 0);
  for (let n = 1; ; n++) if (n * STEP - 1 >= side) return n;
}

/** The first free n × n blocks: rows from the gate up, in a row from the middle outwards. */
function allocate(used: Uint8Array, n: number): Plot | null {
  const mid = Math.floor(COLS / 2);
  for (let row = 0; row + n <= ROWS; row++) {
    for (let d = 0; d <= COLS; d++) {
      for (const col of d ? [mid - d, mid + d] : [mid]) {
        const c = col - Math.floor((n - 1) / 2);
        if (c < 0 || c + n > COLS || !free(used, c, row, n)) continue;
        for (let r = row; r < row + n; r++) for (let k = c; k < c + n; k++) used[r * COLS + k] = 1;
        return { col: c, row, n };
      }
    }
  }
  return null;
}

function free(used: Uint8Array, col: number, row: number, n: number): boolean {
  for (let r = row; r < row + n; r++) for (let k = col; k < col + n; k++) if (used[r * COLS + k]) return false;
  return true;
}

/** The plot's grass cells (inside its ring of road). */
function plotCells(world: World, plot: Plot): Set<number> {
  const out = new Set<number>();
  for (let y = roadY(plot.row + plot.n) + 1; y < roadY(plot.row); y++) {
    for (let x = roadX(plot.col) + 1; x < roadX(plot.col + plot.n); x++) out.add(world.idx(x, y));
  }
  return out;
}

/**
 * Stalls: the entrance on the plot's road, the stall in the middle of that side. Rides: the footprint inside the
 * plot, a line from the entrance and a path from the exit laid through the plot to its road. The middle of the plot
 * first, so there is grass all round.
 */
function place(world: World, def: BuildingDef, plot: Plot): boolean {
  const ride = def.category === 'ride';
  const cells = plotCells(world, plot);
  const xs = [...cells].map((c) => c % world.size);
  const ys = [...cells].map((c) => Math.floor(c / world.size));
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const tries: [number, number, Rotation][] = [];
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) for (const rot of [0, 1, 2, 3] as Rotation[]) tries.push([x, y, rot]);
  // Closest to the middle of the plot first.
  const f = (rot: Rotation) => footprint(def, rot);
  tries.sort((a, b) => Math.hypot(a[0] + f(a[2]).w / 2 - 0.5 - cx, a[1] + f(a[2]).h / 2 - 0.5 - cy) - Math.hypot(b[0] + f(b[2]).w / 2 - 0.5 - cx, b[1] + f(b[2]).h / 2 - 0.5 - cy));
  for (const minQueue of [3, 2, 1]) {
    for (const [x, y, rot] of tries) {
      const { w, h } = f(rot);
      if (x + w - 1 > maxX || y + h - 1 > maxY) continue;
      if (world.checkBuilding(def, x, y, rot)) continue;
      const e = world.entranceAt(def, x, y, rot);
      if (!e || !world.inBounds(e.x, e.y)) continue;
      const ei = world.idx(e.x, e.y);
      if (!ride) {
        if (world.cells[ei] !== PATH || world.placeBuilding(def, x, y, rot)) continue;
        return true;
      }
      if (!cells.has(ei) || world.cells[ei] !== EMPTY) continue;
      const ex = world.exitAt(def, x, y, rot);
      const xi = ex && world.inBounds(ex.x, ex.y) ? world.idx(ex.x, ex.y) : -1;
      if (ex && xi < 0) continue;
      if (xi >= 0 && world.cells[xi] !== PATH && (!cells.has(xi) || world.cells[xi] !== EMPTY || xi === ei)) continue;
      if (world.placeBuilding(def, x, y, rot)) continue;
      const exitLink = xi < 0 || world.cells[xi] === PATH ? [] : link(world, xi, new Set([ei]), cells);
      const queueLink = exitLink ? link(world, ei, new Set([xi, ...exitLink]), cells, true) : null;
      if (!exitLink || !queueLink || queueLink.length < minQueue) {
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

/** Decor: in the middle of its plot (signposts and the like by the road — the cell next to it if they need one). */
function placeDecor(world: World, def: BuildingDef, plot: Plot): boolean {
  const cells = [...plotCells(world, plot)];
  const cx = cells.reduce((s, c) => s + (c % world.size), 0) / cells.length;
  const cy = cells.reduce((s, c) => s + Math.floor(c / world.size), 0) / cells.length;
  cells.sort((a, b) => Math.hypot((a % world.size) - cx, Math.floor(a / world.size) - cy) - Math.hypot((b % world.size) - cx, Math.floor(b / world.size) - cy));
  for (const c of cells) if (!world.placeBuilding(def, c % world.size, Math.floor(c / world.size), 0)) return true;
  return false;
}

function nearQueue(world: World, c: number): boolean {
  return world.neighbors(c).some((n) => world.cells[n] === QUEUE);
}

/**
 * Free cells of the plot from `start` (included) to a cell next to a road, shortest first, or null; avoids `avoid`.
 * Lines don't run alongside another line (the game couldn't tell whose tile is whose).
 */
function link(world: World, start: number, avoid: Set<number>, cells: Set<number>, queue = false): number[] | null {
  if (world.cells[start] !== EMPTY) return null;
  const prev = new Map<number, number>([[start, -1]]);
  let frontier = [start];
  while (frontier.length) {
    const next: number[] = [];
    for (const c of frontier) {
      if (world.neighbors(c).some((n) => world.cells[n] === PATH && !avoid.has(n))) {
        const out: number[] = [];
        for (let k = c; k >= 0; k = prev.get(k)!) out.push(k);
        return out;
      }
      for (const n of world.neighbors(c)) {
        if (prev.has(n) || avoid.has(n) || !cells.has(n) || world.cells[n] !== EMPTY || (queue && nearQueue(world, n))) continue;
        prev.set(n, c);
        next.push(n);
      }
    }
    frontier = next;
  }
  return null;
}
