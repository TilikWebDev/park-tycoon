/**
 * Custom roller coasters, as in RollerCoaster Tycoon: the player lays the track piece by piece from a station —
 * straights, quarter turns left and right, slopes up and down, a chain lift — until it comes back round into the
 * station. The train then runs it for real (gravity speeds it up downhill and slows it uphill, the chain pulls it up,
 * the station drives and brakes it); a test run measures speed, drops, g-forces, air time and turns, and the
 * excitement / intensity / nausea ratings follow from them (RCT rates a ride from its test run the same way). A track
 * the train can't get round (it stalls in a valley) can't be opened.
 *
 * Pure logic: grid tiles, heights in levels, the shape as sampled points (the renderer draws rails and moves the train
 * along them; the simulation only needs the ride time and the ratings).
 */

import { GRID_SIZE } from './config';
import type { Ratings } from './buildings';

export type PieceKind = 'station' | 'straight' | 'left' | 'right' | 'up' | 'down' | 'lift';
/** One letter per piece in saves. */
const CODE: Record<PieceKind, string> = { station: 'S', straight: 'F', left: 'L', right: 'R', up: 'U', down: 'D', lift: 'C' };
const KIND_BY_CODE = Object.fromEntries(Object.entries(CODE).map(([k, c]) => [c, k])) as Record<string, PieceKind>;

/** Directions: 0 = +x (east), 1 = +z (south), 2 = −x, 3 = −z. Left of a heading is (dir + 3) % 4. */
export type Dir = 0 | 1 | 2 | 3;
export const DX = [1, 0, -1, 0];
export const DZ = [0, 1, 0, -1];

/** A design: where the station starts and its heading, the pieces in order (the first ones are the station). */
export interface TrackDesign {
  x: number;
  z: number;
  dir: Dir;
  pieces: PieceKind[];
  /** The entrance and exit stand on this side of the station: 0 — left of its heading, 1 — right. */
  side: 0 | 1;
}

/** Height of one level (cells) and of the track at level 0 above the ground. */
export const LEVEL = 0.5;
export const TRACK_BASE = 0.32;
export const MAX_LEVEL = 10;
/** Pieces crossing over each other on one tile need this many levels between them. */
const CLEARANCE = 3;
export const MIN_STATION = 2;
export const MAX_STATION = 6;

/** Price of each piece (coins), plus SUPPORT_COST for each level it stands above the ground. */
export const PIECE_COST: Record<PieceKind, number> = { station: 120, straight: 50, left: 70, right: 70, up: 80, down: 80, lift: 130 };
export const SUPPORT_COST = 8;

/** Where the next piece goes: tile, heading, level. */
export interface Cursor {
  x: number;
  z: number;
  dir: Dir;
  lvl: number;
}

/** A piece as laid: its tile, the heading it comes in / goes out with, and the levels at both ends. */
export interface Laid {
  kind: PieceKind;
  x: number;
  z: number;
  dirIn: Dir;
  dirOut: Dir;
  lvlIn: number;
  lvlOut: number;
  /** Tiles it takes (a turn: a 2 × 2 block, the others: its own tile). */
  tiles: [number, number][];
}

export function stationLength(d: TrackDesign): number {
  let n = 0;
  while (d.pieces[n] === 'station') n++;
  return n;
}

/**
 * Where a piece of this kind sends the cursor. A turn is a quarter circle of radius 1.5 cells over a 2 × 2 block
 * (RCT's coaster turns are wide: a one-tile turn at speed would push the riders sideways at 15 g); the rest take
 * their own tile and go straight on, a level up or down.
 */
function step(c: Cursor, kind: PieceKind): { laid: Laid; next: Cursor } {
  const turn = kind === 'left' || kind === 'right';
  const dirOut = (kind === 'left' ? (c.dir + 3) % 4 : kind === 'right' ? (c.dir + 1) % 4 : c.dir) as Dir;
  const lvlOut = c.lvl + (kind === 'up' || kind === 'lift' ? 1 : kind === 'down' ? -1 : 0);
  if (turn) {
    const f = c.dir;
    const sd = dirOut;
    const tiles: [number, number][] = [
      [c.x, c.z],
      [c.x + DX[f], c.z + DZ[f]],
      [c.x + DX[sd], c.z + DZ[sd]],
      [c.x + DX[f] + DX[sd], c.z + DZ[f] + DZ[sd]],
    ];
    const ex = c.x + DX[f] + DX[sd];
    const ez = c.z + DZ[f] + DZ[sd];
    return {
      laid: { kind, x: c.x, z: c.z, dirIn: c.dir, dirOut, lvlIn: c.lvl, lvlOut, tiles },
      next: { x: ex + DX[sd], z: ez + DZ[sd], dir: dirOut, lvl: lvlOut },
    };
  }
  return {
    laid: { kind, x: c.x, z: c.z, dirIn: c.dir, dirOut, lvlIn: c.lvl, lvlOut, tiles: [[c.x, c.z]] },
    next: { x: c.x + DX[dirOut], z: c.z + DZ[dirOut], dir: dirOut, lvl: lvlOut },
  };
}

/** All pieces laid out, and where the next one would go. */
export function layOut(d: TrackDesign): { laid: Laid[]; end: Cursor } {
  let c: Cursor = { x: d.x, z: d.z, dir: d.dir, lvl: 0 };
  const laid: Laid[] = [];
  for (const k of d.pieces) {
    const s = step(c, k);
    laid.push(s.laid);
    c = s.next;
  }
  return { laid, end: c };
}

/** The track has come back round into the start of the station, level and heading as it left. */
export function isClosed(d: TrackDesign): boolean {
  if (d.pieces.length <= stationLength(d) + 3) return false;
  const { end } = layOut(d);
  return end.x === d.x && end.z === d.z && end.dir === d.dir && end.lvl === 0;
}

/** Tiles the entrance and exit take, beside the first and the last station piece. */
export function gates(d: TrackDesign): { entrance: { x: number; z: number }; exit: { x: number; z: number } } {
  const n = Math.max(1, stationLength(d));
  const side = d.side ? (d.dir + 1) % 4 : (d.dir + 3) % 4;
  const first = { x: d.x, z: d.z };
  const last = { x: d.x + DX[d.dir] * (n - 1), z: d.z + DZ[d.dir] * (n - 1) };
  return {
    entrance: { x: first.x + DX[side], z: first.z + DZ[side] },
    exit: { x: last.x + DX[side], z: last.z + DZ[side] },
  };
}

/** Why a piece can't go on (null: it can). `free(i)`: the world cell is free to build on. */
export type TrackError = 'outOfBounds' | 'occupied' | 'tooHigh' | 'tooLow' | 'stationLevel' | 'cross';

export function canAdd(d: TrackDesign, kind: PieceKind, free: (i: number) => boolean): TrackError | null {
  if (isClosed(d)) return 'cross'; // complete: nothing more goes on
  const { laid, end } = layOut(d);
  if (kind === 'station' && (laid.some((p) => p.kind !== 'station') || laid.length >= MAX_STATION)) return 'stationLevel';
  const s = step(end, kind);
  if (s.laid.lvlOut > MAX_LEVEL) return 'tooHigh';
  if (s.laid.lvlOut < 0) return 'tooLow';
  const n = stationLength(d);
  const lo = Math.min(s.laid.lvlIn, s.laid.lvlOut);
  const hi = Math.max(s.laid.lvlIn, s.laid.lvlOut);
  const g = n > 0 ? gates(d) : null;
  for (const [x, z] of s.laid.tiles) {
    if (x < 0 || z < 0 || x >= GRID_SIZE || z >= GRID_SIZE) return 'outOfBounds';
    let own = false;
    for (const p of laid) {
      if (!p.tiles.some(([tx, tz]) => tx === x && tz === z)) continue;
      own = true;
      // Over or under another piece of this track: only with room between them, never across the station.
      if (p.kind === 'station' || kind === 'station') return 'cross';
      const plo = Math.min(p.lvlIn, p.lvlOut);
      const phi = Math.max(p.lvlIn, p.lvlOut);
      if (!(lo - phi >= CLEARANCE || plo - hi >= CLEARANCE)) return 'cross';
    }
    if (!own && !free(z * GRID_SIZE + x)) return 'occupied';
    // The entrance and exit tiles stay free for the guests.
    if (g && ((g.entrance.x === x && g.entrance.z === z) || (g.exit.x === x && g.exit.z === z))) return 'occupied';
  }
  return null;
}

/** Cells the track stands on (one per tile, crossings counted once). */
export function trackCells(d: TrackDesign): number[] {
  const out = new Set<number>();
  for (const p of layOut(d).laid) for (const [x, z] of p.tiles) out.add(z * GRID_SIZE + x);
  return [...out];
}

/** Price of the whole track: pieces and their supports. */
export function trackCost(d: TrackDesign): number {
  return layOut(d).laid.reduce((s, p) => s + PIECE_COST[p.kind] + Math.max(p.lvlIn, p.lvlOut) * SUPPORT_COST, 0);
}

/** Running cost a month: a base and a little per piece. */
export function trackUpkeep(d: TrackDesign): number {
  return Math.round(25 + d.pieces.length * 1.2);
}

/** Cars of the train (one per station piece but the last, 1–4) and riders per car. */
export const SEATS_PER_CAR = 4;
export function trainCars(d: TrackDesign): number {
  return Math.max(1, Math.min(4, stationLength(d) - 1));
}

// ---------- shape ----------

/** The track as points along it (world units: x, z in cells, y = height), every ~SAMPLE cells, closing the loop. */
export interface TrackShape {
  x: number[];
  y: number[];
  z: number[];
  /** Distance from the start of the station to each point. */
  s: number[];
  length: number;
  /** Piece index of each point; and whether that piece pulls (chain) or drives (station). */
  piece: number[];
}

const SAMPLES_PER_PIECE = 10;

/** Points of a piece from its entry edge to its exit edge (not including the exit). */
function piecePoints(p: Laid, out: TrackShape, index: number): void {
  const ax = p.x + 0.5 - DX[p.dirIn] * 0.5;
  const az = p.z + 0.5 - DZ[p.dirIn] * 0.5;
  const turn = p.kind === 'left' || p.kind === 'right';
  // A turn: an arc of radius 1.5 round a centre 1.5 cells to the side of the entry point; three times the points.
  const count = turn ? SAMPLES_PER_PIECE * 3 : SAMPLES_PER_PIECE;
  const ox = ax + DX[p.dirOut] * 1.5;
  const oz = az + DZ[p.dirOut] * 1.5;
  for (let i = 0; i < count; i++) {
    const t = i / count;
    if (turn) {
      // From pointing back at the entry (−side) to pointing ahead (+forward), a quarter of the way round.
      const a0 = Math.atan2(-DZ[p.dirOut], -DX[p.dirOut]);
      const a1 = Math.atan2(DZ[p.dirIn], DX[p.dirIn]);
      let da = a1 - a0;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      const a = a0 + da * t;
      out.x.push(ox + Math.cos(a) * 1.5);
      out.z.push(oz + Math.sin(a) * 1.5);
    } else {
      out.x.push(ax + DX[p.dirIn] * t);
      out.z.push(az + DZ[p.dirIn] * t);
    }
    out.y.push(TRACK_BASE + (p.lvlIn + (p.lvlOut - p.lvlIn) * t) * LEVEL);
    out.piece.push(index);
  }
}

/** Points along the pieces laid so far, as built (no easing), with the end of the last one: for the builder's preview. */
export function previewPoints(d: TrackDesign): { x: number; y: number; z: number }[] {
  const sh: TrackShape = { x: [], y: [], z: [], s: [], length: 0, piece: [] };
  const { laid, end } = layOut(d);
  laid.forEach((p, i) => piecePoints(p, sh, i));
  const out = sh.x.map((x, i) => ({ x, y: sh.y[i], z: sh.z[i] }));
  if (laid.length) {
    const last = laid[laid.length - 1];
    out.push({ x: end.x + 0.5 - DX[end.dir] * 0.5, y: TRACK_BASE + last.lvlOut * LEVEL, z: end.z + 0.5 - DZ[end.dir] * 0.5 });
  }
  return out;
}

/** The shape of a closed design (heights eased at the slope changes, so the train doesn't jolt). */
export function trackShape(d: TrackDesign): TrackShape {
  const { laid } = layOut(d);
  const sh: TrackShape = { x: [], y: [], z: [], s: [], length: 0, piece: [] };
  laid.forEach((p, i) => piecePoints(p, sh, i));
  // Ease the heights: a running average over ±EASE points round the loop (slopes start and end gently).
  const n = sh.y.length;
  const EASE = 9;
  const raw = sh.y.slice();
  for (let i = 0; i < n; i++) {
    if (laid[sh.piece[i]].kind === 'station') continue;
    let sum = 0;
    for (let k = -EASE; k <= EASE; k++) sum += raw[(i + k + n) % n];
    sh.y[i] = sum / (2 * EASE + 1);
  }
  let acc = 0;
  for (let i = 0; i < n; i++) {
    if (i) acc += Math.hypot(sh.x[i] - sh.x[i - 1], sh.y[i] - sh.y[i - 1], sh.z[i] - sh.z[i - 1]);
    sh.s.push(acc);
  }
  sh.length = acc + Math.hypot(sh.x[0] - sh.x[n - 1], sh.y[0] - sh.y[n - 1], sh.z[0] - sh.z[n - 1]);
  return sh;
}

/** Point of the shape at distance `s` along it (wraps round): position and the direction of travel. */
export function pointAt(sh: TrackShape, s: number, out: { x: number; y: number; z: number; dx: number; dy: number; dz: number }): void {
  const n = sh.s.length;
  let d = ((s % sh.length) + sh.length) % sh.length;
  // Binary search for the segment.
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (sh.s[mid] <= d) lo = mid;
    else hi = mid - 1;
  }
  const i = lo;
  const j = (i + 1) % n;
  const segLen = (j ? sh.s[j] : sh.length) - sh.s[i] || 1e-6;
  const t = Math.min(1, (d - sh.s[i]) / segLen);
  out.dx = sh.x[j] - sh.x[i];
  out.dy = sh.y[j] - sh.y[i];
  out.dz = sh.z[j] - sh.z[i];
  out.x = sh.x[i] + out.dx * t;
  out.y = sh.y[i] + out.dy * t;
  out.z = sh.z[i] + out.dz * t;
  d = Math.hypot(out.dx, out.dy, out.dz) || 1;
  out.dx /= d;
  out.dy /= d;
  out.dz /= d;
}

// ---------- the test run ----------

/** Gravity in cells / s² (a cell is about 3 m), rolling friction (share of g) and air drag. */
const G = 3.3;
const FRICTION = 0.015;
const DRAG = 0.008;
/** The chain pulls the train up at this speed; the station drives / brakes it to STATION_V. */
const CHAIN_V = 1.1;
const STATION_V = 1.0;
const DT = 0.02;

export interface TrackStats {
  /** The train gets all the way round. */
  ok: boolean;
  /** Where it stalled (distance along), if not. */
  stallAt: number;
  /** Seconds for one lap from the station back to it. */
  time: number;
  length: number;
  maxSpeed: number;
  /** Drops (going down a level or more in one go), the biggest one (levels), air time (s), turns. */
  drops: number;
  maxDrop: number;
  airTime: number;
  turns: number;
  /** Peak vertical and lateral g. */
  maxVertG: number;
  maxLatG: number;
  /** Distance along the track at times 0, TIME_STEP, 2·TIME_STEP… of a lap (the renderer moves the train with it). */
  at: number[];
}

/** Seconds between the entries of `TrackStats.at`. */
export const TIME_STEP = 0.1;

export function testRun(d: TrackDesign, sh: TrackShape = trackShape(d)): TrackStats {
  const { laid } = layOut(d);
  const p = { x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0 };
  const q = { x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0 };
  let s = 0;
  let v = STATION_V;
  let t = 0;
  let maxSpeed = 0;
  let maxVertG = 1;
  let maxLatG = 0;
  let airTime = 0;
  const at: number[] = [0];
  let nextMark = TIME_STEP;
  const pieceOf = (dist: number) => sh.piece[Math.min(sh.s.length - 1, Math.max(0, upper(sh.s, dist)))];
  while (s < sh.length) {
    pointAt(sh, s, p);
    const k = laid[pieceOf(s)].kind;
    // Slope: the climb per unit of distance along the track.
    const slope = p.dy;
    let a = -G * slope - G * FRICTION * Math.sign(v) - DRAG * v * v;
    v += a * DT;
    if (k === 'lift' && v < CHAIN_V) v = CHAIN_V;
    if (k === 'station') v = STATION_V;
    if (v <= 0.02) return { ok: false, stallAt: s, time: t, length: sh.length, maxSpeed, drops: 0, maxDrop: 0, airTime, turns: 0, maxVertG, maxLatG, at };
    // g-forces from the bend of the track ahead: vertical (with gravity) and sideways.
    const h = 0.25;
    pointAt(sh, s + h, q);
    const dvy = (q.dy - p.dy) / h;
    const horiz = Math.hypot(p.dx, p.dz) || 1;
    const turn = Math.abs(p.dx * q.dz - p.dz * q.dx) / (h * horiz * horiz);
    const vertG = 1 + (v * v * dvy) / G;
    const latG = (v * v * turn) / G;
    maxVertG = Math.max(maxVertG, vertG);
    maxLatG = Math.max(maxLatG, latG);
    if (vertG < 0.3) airTime += DT;
    maxSpeed = Math.max(maxSpeed, v);
    s += v * DT;
    t += DT;
    while (t >= nextMark) {
      at.push(Math.min(s, sh.length));
      nextMark += TIME_STEP;
    }
    if (t > 400) return { ok: false, stallAt: s, time: t, length: sh.length, maxSpeed, drops: 0, maxDrop: 0, airTime, turns: 0, maxVertG, maxLatG, at };
  }
  at.push(sh.length);
  // Drops: runs of going down, measured in levels.
  let drops = 0;
  let maxDrop = 0;
  let run = 0;
  for (const piece of laid) {
    const dl = piece.lvlIn - piece.lvlOut;
    if (dl > 0) run += dl;
    else {
      if (run >= 1) {
        drops++;
        maxDrop = Math.max(maxDrop, run);
      }
      run = 0;
    }
  }
  if (run >= 1) {
    drops++;
    maxDrop = Math.max(maxDrop, run);
  }
  const turns = laid.filter((x) => x.kind === 'left' || x.kind === 'right').length;
  return { ok: true, stallAt: -1, time: t, length: sh.length, maxSpeed, drops, maxDrop, airTime, turns, maxVertG, maxLatG, at };
}

/** Index of the last sample at or before `s`. */
function upper(arr: number[], s: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid] <= s) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Ratings from the test run (after RCT: excitement from speed, drops, length, air time and turns; intensity from
 * speed and g-forces; nausea from sideways forces, turns and air time). Tuned so a coaster like the ready-made one
 * rates about the same (excitement ~6.5, intensity ~7, nausea ~4).
 */
export function trackRatings(st: TrackStats): Ratings {
  const lat = Math.min(st.maxLatG, 6);
  const vert = Math.min(Math.max(0, st.maxVertG - 1), 5);
  const excitement = 0.8 + Math.min(2.2, st.length / 25) + st.maxSpeed * 0.45 + Math.min(2, st.drops * 0.4) + st.maxDrop * 0.12 +
    Math.min(1.2, st.airTime * 1.5) + Math.min(0.8, st.turns * 0.05) - Math.max(0, lat - 3.5) * 0.8;
  const intensity = st.maxSpeed * 0.6 + vert * 0.7 + lat * 0.75 + st.maxDrop * 0.12;
  const nausea = lat * 0.55 + Math.min(1.5, st.turns * 0.06) + vert * 0.3 + Math.min(1, st.airTime);
  const r = (v: number) => Math.round(Math.max(0, v) * 10) / 10;
  return { excitement: r(excitement), intensity: r(intensity), nausea: r(nausea) };
}

// ---------- saving ----------

export interface TrackSave {
  x: number;
  z: number;
  d: number;
  p: string;
  s: number;
}

export function saveTrack(d: TrackDesign): TrackSave {
  return { x: d.x, z: d.z, d: d.dir, p: d.pieces.map((k) => CODE[k]).join(''), s: d.side };
}

export function loadTrack(t: TrackSave): TrackDesign | null {
  if (!t || typeof t.p !== 'string') return null;
  const pieces = [...t.p].map((c) => KIND_BY_CODE[c]);
  if (pieces.some((k) => !k)) return null;
  return { x: t.x | 0, z: t.z | 0, dir: ((t.d | 0) & 3) as Dir, pieces, side: t.s ? 1 : 0 };
}
