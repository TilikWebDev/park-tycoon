/** Grid is GRID_SIZE x GRID_SIZE cells; a cell is TILE pixels in world space. */
export const GRID_SIZE = 101;
export const TILE = 32;

/** The park gate: bottom-middle cell. Always a path, can't be demolished. Guests spawn and leave here. */
export const ENTRANCE_X = Math.floor(GRID_SIZE / 2);
export const ENTRANCE_Y = GRID_SIZE - 1;

export const START_MONEY = 5_000;
/** Path tile price by surface (World `PathSurface`), cheapest first: the plain cobblestone path, asphalt, bricks. */
export const PATH_COSTS = [10, 12, 15] as const;
/** The plain (cobblestone) path. */
export const PATH_COST = PATH_COSTS[0];
export const QUEUE_COST = 15;
export const BIN_COST = 30;
/** A bench on the side of a path: seats two tired guests. */
export const BENCH_COST = 25;
export const BENCH_SEATS = 2;
/** A lamp on the side of a path: lights the paths around it at night; costs electricity every month. */
export const LAMP_COST = 35;
export const LAMP_UPKEEP = 2;
/** A lamp lights cells up to this many cells away (in a square). */
export const LAMP_REACH = 3;
/** At night a ride is lit up (bulbs, signs) and lights the paths this many cells around it; shops and toilets 1. */
export const RIDE_LIGHT_REACH = 2;
export const SHOP_LIGHT_REACH = 1;
/** Pieces of litter a bin holds before it overflows. */
export const BIN_CAPACITY = 20;
/** Litter pieces per path cell (more are not drawn/counted). */
export const MAX_LITTER = 9;
/** Share of the price returned on demolition. */
export const REFUND_RATE = 0.5;

/**
 * v4: research saves the researched ids, current item and priorities (v3 — a count in fixed order).
 * v5: turns of bins / lamps / benches (`it`); older saves load with nothing turned.
 */
export const SAVE_VERSION = 11;
