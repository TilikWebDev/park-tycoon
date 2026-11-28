import { GRID_SIZE } from './config';
import { PATH, type World } from './World';

const N = GRID_SIZE * GRID_SIZE;
const prev = new Int32Array(N);
const seen = new Uint32Array(N);
const queue = new Int32Array(N);
let stamp = 0;

/**
 * Breadth-first search over path cells from `start` to the nearest cell where `isGoal` is true.
 * Returns the steps as a stack: goal first, the first step last (so callers `pop()` the next cell).
 * An empty array means the start already is a goal; null means no goal is reachable.
 */
export function findPath(world: World, start: number, isGoal: (cell: number) => boolean): number[] | null {
  if (world.cells[start] !== PATH) return null;
  if (isGoal(start)) return [];
  stamp++;
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  seen[start] = stamp;
  prev[start] = -1;
  while (head < tail) {
    const c = queue[head++];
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
    queue[tail++] = to;
  }
}
