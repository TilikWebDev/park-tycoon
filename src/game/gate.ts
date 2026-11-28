import { ENTRANCE_X, GRID_SIZE } from './config';

/**
 * The park is an island. Guests come out of an underground passage on the small square in front of the gate: up
 * the stairs, to the ticket booth beside the lane, then through the gate onto the park's first path cell. Leaving
 * guests walk back down the stairs into the tunnel. Coordinates are world units (x = column, z = row, y = up); the
 * gate stands on the park's bottom edge, the square continues below it.
 */
export const LANE_X = ENTRANCE_X + 0.5;
export const GATE_Z = GRID_SIZE;
/** Booths stand this far from the lane center, at BOOTH_Z. */
export const BOOTH_X = 1.2;
export const BOOTH_Z = GATE_Z + 1.7;
/** Where a guest stands at the booth window. */
export const PAY_X = 0.62;

/** Stairs down to the passage: top edge (towards the gate), bottom edge, depth, half width. */
export const STAIR_TOP_Z = GATE_Z + 2.4;
export const STAIR_BOTTOM_Z = GATE_Z + 3.9;
/** Deeper than a guest is tall (~0.9), so walking into the tunnel nobody's head sticks out of the square. */
export const STAIR_DEPTH = 1.0;
export const STAIR_HALF_W = 0.65;
/** Guests appear / disappear this far into the tunnel (hidden under the square). */
export const TUNNEL_Z = STAIR_BOTTOM_Z + 0.6;
/** The square in front of the gate ends here. */
export const SQUARE_END_Z = TUNNEL_Z + 0.4;

/** Walking speed outside the park, units per second. */
const OUTSIDE_SPEED = 1.2;

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** Arriving: tunnel → foot of the stairs → top → booth window. `lane` = sideways offset on the stairs. */
export function arrivalPath(lane: number): Point3[] {
  return [
    { x: LANE_X + lane, y: -STAIR_DEPTH, z: TUNNEL_Z },
    { x: LANE_X + lane, y: -STAIR_DEPTH, z: STAIR_BOTTOM_Z },
    { x: LANE_X + lane, y: 0, z: STAIR_TOP_Z },
    { x: LANE_X + BOOTH_SIDE * PAY_X, y: 0, z: BOOTH_Z },
  ];
}

/** Leaving: just inside the gate → top of the stairs → foot → tunnel. */
export function departurePath(lane: number): Point3[] {
  return [
    { x: LANE_X + lane, y: 0, z: GATE_Z - 0.5 },
    { x: LANE_X + lane, y: 0, z: STAIR_TOP_Z },
    { x: LANE_X + lane, y: -STAIR_DEPTH, z: STAIR_BOTTOM_Z },
    { x: LANE_X + lane, y: -STAIR_DEPTH, z: TUNNEL_Z },
  ];
}

export function pathLength(points: Point3[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y, points[i].z - points[i - 1].z);
  }
  return len;
}

/** The one ticket booth stands on this side of the lane: 1 = right (+x). */
export const BOOTH_SIDE = 1 as const;
/** Which booth a guest uses: there is one, so always the same side. */
export const boothSide = (_guestId: number): 1 | -1 => BOOTH_SIDE;

/** Seconds: come up from the passage to the booth, pay, walk through the gate into the park. */
export const ARRIVE_WALK = pathLength(arrivalPath(0)) / OUTSIDE_SPEED;
export const PAY_TIME = 1.2;
export const ENTER_WALK = 0.9;
export const ARRIVE_TOTAL = ARRIVE_WALK + PAY_TIME + ENTER_WALK;
/** Seconds to walk out of the gate and down into the passage. */
export const DEPART_TIME = pathLength(departurePath(0)) / OUTSIDE_SPEED;
