/**
 * Bodies, as in RollerCoaster Tycoon (OpenRCT2 `Peep`): every person — guest or worker — has one real position in the
 * world, kept by the simulation, and everything uses it: the logic, the drawing, the camera. States only decide where
 * the body goes next (the next tile of a path, the place in a line, the bench, the road outside the gate); a person
 * on a ride is carried by it (the ride's seat gives the position, `Simulation.attach`).
 *
 * And one rule for everyone not carried by a ride, every tick (`Simulation.footing`): what is under their feet. A path
 * or a queue tile — fine. Anything else (the tile was lifted, a ride was put or moved over them, the line was taken
 * away, a ride let go of them high up) — they drop what they were doing, fall to the ground if they are in the air
 * (RCT `PeepState::falling`) and walk over the grass to the nearest path. Nothing else is special-cased.
 */

import type { Point3 } from './gate';

export interface Body {
  /** Position in cell units (x = column, z = row, as on the grid; a cell's middle is +0.5). */
  px?: number;
  pz?: number;
  /** Height above the path level (0 on the ground). */
  py?: number;
  /** Heading: atan2(dx, dz) of where the person faces. */
  yaw?: number;
  /** Falling speed (cells per second, + = down) while `airborne`. */
  vy?: number;
  /** In the air (let go by a ride up high, or thrown): falls under GRAVITY until the ground. */
  airborne?: boolean;
  /** Moved during the last tick (the walking animation plays). */
  moving?: boolean;
  /**
   * The tile the person last stood still on: a walk starting from there goes straight from where they stood (no curve
   * from the direction they came by — that started off the tile's middle, a jump).
   */
  rest?: number;
  /** What the body was last placed for (a state): a change of it eases over instead of jumping (`ex`, `ez`). */
  placedFor?: string;
  /** Easing left over from a change of state: the old spot, relative to the new one, fading out. */
  ex?: number;
  ez?: number;
}

/**
 * A change of state (walking → in line, off the bench, through the gate…) can put the body a fraction of a cell
 * away at once; instead the old spot fades into the new one (EASE_KEEP of it left each tick, ~0.25 s). Moves of
 * EASE_MAX cells and more are real jumps and are not eased.
 */
export const EASE_KEEP = 0.72;
export const EASE_MAX = 1.2;
/** …but never faster than a stroll: at most this much (cells) of the gap closes per tick (sitting down on a bench). */
export const EASE_STEP = 0.03;

/** Cells per second² (a person is about half a cell tall; a fall from a seat 2 cells up takes about half a second). */
export const GRAVITY = 16;
/** Higher than this above the ground counts as in the air. */
export const IN_AIR = 0.04;

/** The point at share t (0..1) of the way along a polyline; also the direction of the segment it is on. */
export function along(pts: Point3[], t: number, out: { x: number; y: number; z: number; dx: number; dz: number }): void {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
  let d = Math.min(1, Math.max(0, t)) * total;
  let i = 1;
  for (; i < pts.length - 1; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
    if (d <= seg) break;
    d -= seg;
  }
  const a = pts[i - 1];
  const b = pts[i];
  const seg = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) || 1;
  const k = Math.min(1, d / seg);
  out.x = a.x + (b.x - a.x) * k;
  out.y = a.y + (b.y - a.y) * k;
  out.z = a.z + (b.z - a.z) * k;
  out.dx = b.x - a.x;
  out.dz = b.z - a.z;
}
