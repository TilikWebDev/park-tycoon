/** Grid is GRID_SIZE x GRID_SIZE cells; a cell is TILE pixels in world space. */
export const GRID_SIZE = 101;
export const TILE = 32;

/** The park gate: bottom-middle cell. Always a path, can't be demolished. Guests spawn and leave here. */
export const ENTRANCE_X = Math.floor(GRID_SIZE / 2);
export const ENTRANCE_Y = GRID_SIZE - 1;

export const START_MONEY = 10_000;
export const PATH_COST = 10;
export const QUEUE_COST = 15;
export const BIN_COST = 30;
/** Pieces of litter a bin holds before it overflows. */
export const BIN_CAPACITY = 20;
/** Litter pieces per path cell (more are not drawn/counted). */
export const MAX_LITTER = 9;
/** Share of the price returned on demolition. */
export const REFUND_RATE = 0.5;

export const SAVE_VERSION = 3;
