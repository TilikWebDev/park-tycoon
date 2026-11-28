import { ENTRANCE_X, GRID_SIZE } from './config';

/**
 * The park gate from outside: guests walk up the road, buy a ticket at one of two booths (left/right of the road),
 * then enter the park's first path cell. Leaving guests walk out down the road. Coordinates are world units
 * (x = column, z = row); the gate stands on the park's bottom edge, the road continues below it.
 */
export const LANE_X = ENTRANCE_X + 0.5;
export const GATE_Z = GRID_SIZE;
/** Booths stand this far from the lane center, at BOOTH_Z. */
export const BOOTH_X = 1.2;
export const BOOTH_Z = GATE_Z + 1.7;
/** Where a guest stands at the booth window. */
export const PAY_X = 0.62;
/** Where guests appear on / disappear down the road. */
export const ROAD_END_Z = GATE_Z + 7.5;

/** Seconds: walk up the road to the booth, pay, walk through the gate into the park. */
export const ARRIVE_WALK = 2.4;
export const PAY_TIME = 1.2;
export const ENTER_WALK = 0.9;
export const ARRIVE_TOTAL = ARRIVE_WALK + PAY_TIME + ENTER_WALK;
/** Seconds to walk out of the gate down the road. */
export const DEPART_TIME = 2.8;

/** Which booth a guest uses: -1 left, 1 right. */
export const boothSide = (guestId: number): 1 | -1 => (guestId % 2 ? 1 : -1);
