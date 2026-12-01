import { GRID_SIZE } from './config';
import { BUILDING, PATH, type World } from './World';

const N = GRID_SIZE * GRID_SIZE;
const prev = new Int32Array(N);
const seen = new Uint32Array(N);
const queue = new Int32Array(N);
const dist = new Int32Array(N);
let stamp = 0;

/**
 * Breadth-first search over path cells from `start` to the nearest cell where `isGoal` is true.
 * Returns the steps as a stack: goal first, the first step last (so callers `pop()` the next cell).
 * An empty array means the start already is a goal; null means no goal is reachable (within `maxLen` steps, if
 * given: what a guest without a map can see the way to).
 */
export function findPath(world: World, start: number, isGoal: (cell: number) => boolean, maxLen = Infinity): number[] | null {
  if (world.cells[start] !== PATH) return null;
  if (isGoal(start)) return [];
  stamp++;
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  seen[start] = stamp;
  prev[start] = -1;
  dist[start] = 0;
  while (head < tail) {
    const c = queue[head++];
    if (dist[c] > maxLen) break;
    if (isGoal(c)) {
      const stack: number[] = [];
      for (let p = c; p !== start; p = prev[p]) stack.push(p);
      return stack;
    }
    const x = c % GRID_SIZE;
    if (x > 0) visit(world, c, c - 1);
    if (x < GRID_SIZE - 1) visit(world, c, c + 1);
    if (c >= GRID_SIZE) visit(world, c, c - GRID_SIZE);
    if (c < N - GRID_SIZE) visit(world, c, c + GRID_SIZE);
  }
  return null;

  function visit(w: World, from: number, to: number) {
    if (seen[to] === stamp || w.cells[to] !== PATH) return;
    seen[to] = stamp;
    prev[to] = from;
    dist[to] = dist[from] + 1;
    queue[tail++] = to;
  }
}

const linked = new Uint32Array(N);
let linkStamp = 0;

/**
 * Someone whose ground was taken away (a path tile or a building lifted from under them, as in RCT where they drop
 * onto the grass): the way across the grass to the nearest path cell from which the park gate can be reached.
 * Steps may go over grass, paths and queues, never through a building. Same stack form as `findPath`; null — no
 * such path in the park.
 */
export function strandRoute(world: World, start: number): number[] | null {
  const cells = world.cells;
  // Path cells joined to the gate.
  linkStamp++;
  const gate = world.entrance;
  if (gate < 0 || cells[gate] !== PATH) return null;
  let head = 0;
  let tail = 0;
  queue[tail++] = gate;
  linked[gate] = linkStamp;
  while (head < tail) {
    const c = queue[head++];
    const x = c % GRID_SIZE;
    for (const n of [x > 0 ? c - 1 : -1, x < GRID_SIZE - 1 ? c + 1 : -1, c - GRID_SIZE, c + GRID_SIZE]) {
      if (n < 0 || n >= N || linked[n] === linkStamp || cells[n] !== PATH) continue;
      linked[n] = linkStamp;
      queue[tail++] = n;
    }
  }
  // From where they stand, over anything but buildings, to the nearest of those.
  stamp++;
  head = 0;
  tail = 0;
  queue[tail++] = start;
  seen[start] = stamp;
  prev[start] = -1;
  while (head < tail) {
    const c = queue[head++];
    if (c !== start && linked[c] === linkStamp) {
      const stack: number[] = [];
      for (let p = c; p !== start; p = prev[p]) stack.push(p);
      return stack;
    }
    const x = c % GRID_SIZE;
    for (const n of [x > 0 ? c - 1 : -1, x < GRID_SIZE - 1 ? c + 1 : -1, c - GRID_SIZE, c + GRID_SIZE]) {
      if (n < 0 || n >= N || seen[n] === stamp || cells[n] === BUILDING) continue;
      seen[n] = stamp;
      prev[n] = c;
      queue[tail++] = n;
    }
  }
  return null;
}
