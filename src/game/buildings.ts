import type { TrackDesign } from './track';
/** Guest needs, 0..100 (higher = needs it more). `rest` = tiredness: satisfied by sitting on a bench (not a building). */
export type Need = 'fun' | 'hunger' | 'thirst' | 'bladder' | 'rest';
export const NEEDS: Need[] = ['fun', 'hunger', 'thirst', 'bladder', 'rest'];

/** Role in the simulation. */
export type BuildingCategory = 'ride' | 'shop' | 'facility' | 'decor';

/** Build menu: top-level category and its subgroups. */
export const MENU = {
  // Paths, queues and bins are not buildings: the UI fills this menu itself.
  paths: ['paths'],
  rides: ['gentle', 'thrill', 'coaster'],
  food: ['food', 'drinks'],
  facilities: ['facilities', 'items'],
  decor: ['plants', 'ornaments'],
} as const;
export type MenuId = keyof typeof MENU;
export type SubMenuId = (typeof MENU)[MenuId][number];

/** Ride ratings on a 0–10 scale, like in tycoon games. */
export interface Ratings {
  /** How much fun: drives the fair price and how much guests enjoy it. */
  excitement: number;
  /** How thrilling: guests only ride what fits their taste. */
  intensity: number;
  /** How likely to make guests sick. */
  nausea: number;
}

export interface BuildingDef {
  id: string;
  category: BuildingCategory;
  menu: MenuId;
  sub: SubMenuId;
  /** Size in cells, unrotated. */
  w: number;
  h: number;
  /**
   * Entrance: the cell OUTSIDE the unrotated footprint where guests enter, e.g. [0, h] = below the front-left cell.
   * Models are built with their front (doors, counters) facing +z, i.e. towards row h. Null for decor.
   */
  entrance: [number, number] | null;
  /** Rides: separate exit cell, same convention as `entrance`. Riders leave there. Null: leave by the entrance. */
  exit: [number, number] | null;
  /**
   * The model is built for a w×h area and drawn scaled by `scale`, centered in the footprint. Rides are drawn bigger
   * than their original design so they look right next to people; entrance arches and fences stay people-sized.
   * `ox` / `oz` nudge the scaled model inside the footprint (cells), e.g. to line a station up with the entrance cell.
   */
  model: { w: number; h: number; scale: number; ox?: number; oz?: number };
  /** Build cost, coins. */
  cost: number;
  /** Default ticket/item price, coins; also what guests consider a fair price. Each building can change its own. */
  price: number;
  /** Running cost per month (maintenance, electricity), coins. */
  upkeep: number;
  /** Cost of goods per sale (food, drinks), coins. */
  goods: number;
  /** Workers drawn at the building (operators, vendors); no wage of their own: their cost is in `upkeep`. */
  staff: number;
  /** Base ratings of a ride before scenery bonuses. Null for anything that isn't a ride. */
  ratings: Ratings | null;
  /** Guests inside at once (= seats of the model for rides). */
  capacity: number;
  /** Seconds a guest spends inside. */
  duration: number;
  /** How much each need drops after a visit (0..100 scale). */
  satisfies: Partial<Record<Need, number>>;
  /** Happiness gained after a visit. */
  joy: number;
  /** Salty food: how much thirst it adds once eaten (guests then go for a drink, as in tycoon games). */
  salty: number;
  /**
   * What the guest gets instead of a need being met: a balloon (cheers up while held), a park map (the guest no
   * longer gets lost) or cash from an ATM. Null for everything else.
   */
  item: Item | null;
  /**
   * A second thing sold here, with its own price and goods cost (RCT2: the information kiosk sells maps and
   * umbrellas). The guest buys the one they need (Simulation.purchase).
   */
  item2?: { item: Item; price: number; goods: number };
  /**
   * The way (cells) from the path to a guest's place here and from it back out: in, out. Walked at the guest's own
   * pace (RCT). Measured from the models (average over the seats, v0.55.10); the renderer tells the exact way for
   * each seat (Simulation.walkWay) — these serve without a view and in the economy model. Missing: WAY_SHOP.
   */
  way?: [number, number];
  /** First aid: a visit takes the guest's nausea away (queasy guests go there by themselves, see Simulation). */
  heals: boolean;
  color: number;
  icon: string;
  /**
   * Rides whose cabins go round (Ferris wheel): guests get on and off at the cabin at the bottom, the ride turning by
   * one cabin in between (see Simulation `stepLoad`). Seat i is in cabin floor(i / cabinSeats).
   */
  stepLoad: boolean;
  /** Seats per cabin of a step-loading ride (a couple or a parent and child ride together). */
  cabinSeats: number;
  /**
   * Riders finish one by one during the run (spiral slide): the rider in seat i is done at
   * (first + i·gap + time) of the run and goes on their way at once instead of waiting for the end of the session.
   * The model plays the same timeline (shares of the run).
   */
  release?: { first: number; gap: number; time: number };
  /**
   * Not offered in the build menu: its mechanic isn't in the game yet (AGENTS.md: no objects without their function).
   * Already placed ones stay (old saves) and still count as scenery.
   */
  hidden: boolean;
  /**
   * A coaster the player built (track.ts): its design. Each one has its own definition made from it (trackRide.ts) —
   * size, seats, ride time and ratings come from the track.
   */
  track?: TrackDesign;
}

/** Things guests buy or get at a building and keep (see BuildingDef.item). */
export type Item = 'balloon' | 'map' | 'cash' | 'umbrella' | 'souvenir';

type Optional =
  | 'salty'
  | 'item'
  | 'price'
  | 'capacity'
  | 'duration'
  | 'satisfies'
  | 'joy'
  | 'entrance'
  | 'exit'
  | 'model'
  | 'upkeep'
  | 'goods'
  | 'staff'
  | 'ratings'
  | 'stepLoad'
  | 'cabinSeats'
  | 'heals'
  | 'hidden';
type Def = Omit<BuildingDef, Optional> & Partial<Pick<BuildingDef, Optional>>;

const decor = (d: Omit<Def, 'category' | 'menu'>): Def => ({ ...d, category: 'decor', menu: 'decor', entrance: null });

const DEFS: Def[] = [
  { id: 'carousel', way: [3.2, 2.9], exit: [3, 1], ratings: { excitement: 1.8, intensity: 0.9, nausea: 0.4 }, upkeep: 30, staff: 1, entrance: [1, 3], model: { w: 2, h: 2, scale: 1.5 }, category: 'ride', menu: 'rides', sub: 'gentle', w: 3, h: 3, cost: 1600, price: 5, capacity: 12, duration: 8, satisfies: { fun: 45 }, joy: 8, color: 0xe0457b, icon: '🎠' },
  // Ferris wheel: 8 cabins of 2 (v0.51.1: was 8 single seats — boarding and getting off one person at a time made it
  // stand still most of the time; the least visited ride in the balance audit).
  { id: 'ferris', way: [2.1, 3.8], stepLoad: true, cabinSeats: 2, exit: [4, 5], ratings: { excitement: 2.6, intensity: 0.6, nausea: 0.3 }, upkeep: 22, staff: 1, entrance: [2, 5], model: { w: 3, h: 3, scale: 1.6 }, category: 'ride', menu: 'rides', sub: 'gentle', w: 5, h: 5, cost: 1500, price: 6, capacity: 16, duration: 10, satisfies: { fun: 70 }, joy: 14, color: 0xf2c94c, icon: '🎡' },
  { id: 'bumper', way: [3.8, 4], exit: [2, 4], ratings: { excitement: 3.9, intensity: 4.2, nausea: 1.6 }, upkeep: 80, staff: 1, entrance: [2, -1], model: { w: 3, h: 2.6, scale: 1.5 }, category: 'ride', menu: 'rides', sub: 'thrill', w: 5, h: 4, cost: 3000, price: 8, capacity: 10, duration: 9, satisfies: { fun: 55 }, joy: 10, color: 0x3b82d6, icon: '🏎️' },
  // Teacups: big cups on a turning platform, each spinning on its own — gentle and fun for kids, a bit dizzying.
  { id: 'teacups', way: [2.7, 2.7], exit: [3, 1], ratings: { excitement: 2.2, intensity: 1.5, nausea: 1.6 }, upkeep: 20, staff: 1, entrance: [1, 3], model: { w: 2, h: 2, scale: 1.5 }, category: 'ride', menu: 'rides', sub: 'gentle', w: 3, h: 3, cost: 1300, price: 5, capacity: 12, duration: 9, satisfies: { fun: 50 }, joy: 9, color: 0x4fb3c9, icon: '🫖' },
  // Spiral slide: a lift up an open tower, then down a chute round it on a mat. Small and cheap; the way in is at
  // the back (the chute passes high over it), out at the side by the landing mat.
  { id: 'spiral', way: [1.5, 1.5], exit: [2, 1], ratings: { excitement: 2.6, intensity: 1.8, nausea: 0.5 }, upkeep: 30, staff: 1, entrance: [0, -1], model: { w: 2, h: 2, scale: 1 }, category: 'ride', menu: 'rides', sub: 'gentle', w: 2, h: 2, cost: 1200, price: 5, capacity: 6, duration: 14, release: { first: 0.24, gap: 0.115, time: 0.17 }, satisfies: { fun: 45 }, joy: 8, color: 0xe8553f, icon: '🌀' },
  // Drop tower: a ring of seats round a tall mast goes up slowly (one turn on the way), waits at the top, drops and
  // is caught by the brakes low on the mast. Short and intense: teenagers love it, kids don't ride.
  { id: 'drop', way: [2.8, 2.8], exit: [3, 1], ratings: { excitement: 5.4, intensity: 7.4, nausea: 2.2 }, upkeep: 90, staff: 1, entrance: [1, 3], model: { w: 3, h: 3, scale: 1 }, category: 'ride', menu: 'rides', sub: 'thrill', w: 3, h: 3, cost: 3000, price: 10, capacity: 12, duration: 13, satisfies: { fun: 75 }, joy: 14, color: 0x2aa89a, icon: '🗼' },
  { id: 'ghost', way: [0.9, 0.7], exit: [3, 1], ratings: { excitement: 4.6, intensity: 3.3, nausea: 1.1 }, upkeep: 90, staff: 1, entrance: [1, 3], model: { w: 2, h: 2, scale: 1.5 }, category: 'ride', menu: 'rides', sub: 'thrill', w: 3, h: 3, cost: 3200, price: 9, capacity: 12, duration: 13, satisfies: { fun: 60 }, joy: 12, color: 0x5b4a8a, icon: '👻' },
  // The player's own coaster (track.ts, trackRide.ts): built piece by piece, not placed like the others; this is the
  // base its own definition is made from. Not in the build list as a building — the coaster builder opens instead.
  { id: 'track', hidden: true, category: 'ride', menu: 'rides', sub: 'coaster', w: 1, h: 1, cost: 0, price: 10, capacity: 4, duration: 20, ratings: { excitement: 5, intensity: 6, nausea: 3 }, upkeep: 40, staff: 1, entrance: [0, 1], exit: [0, 1], satisfies: { fun: 90 }, joy: 20, color: 0xd63c2f, icon: '🛠️' },
  { id: 'coaster', way: [3.4, 4.8], cabinSeats: 2, exit: [-1, 3], ratings: { excitement: 6.6, intensity: 6.9, nausea: 4.2 }, upkeep: 70, staff: 1, entrance: [-1, 1], model: { w: 5, h: 3, scale: 1.5, oz: -0.22 }, category: 'ride', menu: 'rides', sub: 'coaster', w: 8, h: 5, cost: 5000, price: 13, capacity: 16, duration: 14, satisfies: { fun: 90 }, joy: 20, color: 0xd63c2f, icon: '🎢' },
  // Stalls serve almost at once, like in RCT (where stalls have no line at all): six at the counter, a second each —
  // they never fill up. Toilets take four at a time.
  { id: 'burger', upkeep: 15, goods: 2, staff: 1, entrance: [0, 1], category: 'shop', menu: 'food', sub: 'food', w: 1, h: 1, cost: 300, price: 5, capacity: 6, duration: 1, satisfies: { hunger: 60 }, salty: 15, joy: 3, color: 0xe67e22, icon: '🍔' },
  { id: 'foodcourt', way: [2.2, 2.2], upkeep: 40, goods: 3, staff: 2, entrance: [1, 2], category: 'shop', menu: 'food', sub: 'food', w: 3, h: 2, cost: 1500, price: 7, capacity: 8, duration: 8, satisfies: { hunger: 85, thirst: 60 }, joy: 6, color: 0xf0a04b, icon: '🍽️' },
  { id: 'drinks', upkeep: 10, goods: 1, staff: 1, entrance: [0, 1], category: 'shop', menu: 'food', sub: 'drinks', w: 1, h: 1, cost: 250, price: 3, capacity: 6, duration: 1, satisfies: { thirst: 65 }, joy: 2, color: 0x2fa7d6, icon: '🥤' },
  { id: 'icecream', upkeep: 10, goods: 1, staff: 1, entrance: [0, 1], category: 'shop', menu: 'food', sub: 'drinks', w: 1, h: 1, cost: 350, price: 3, capacity: 6, duration: 1, satisfies: { hunger: 20, thirst: 25 }, joy: 6, color: 0xf28bb8, icon: '🍦' },
  // Coffee also perks tired guests up (rest), so a tired guest without a bench nearby can go for a coffee instead.
  { id: 'coffee', upkeep: 12, goods: 1, staff: 1, entrance: [0, 1], category: 'shop', menu: 'food', sub: 'drinks', w: 1, h: 1, cost: 300, price: 3, capacity: 6, duration: 1, satisfies: { thirst: 45, rest: 40 }, joy: 3, color: 0x8a5a3c, icon: '☕' },
  { id: 'hotdog', upkeep: 5, goods: 1, staff: 1, entrance: [0, 1], category: 'shop', menu: 'food', sub: 'food', w: 1, h: 1, cost: 280, price: 4, capacity: 6, duration: 1, satisfies: { hunger: 50 }, salty: 25, joy: 3, color: 0xd9483b, icon: '🌭' },
  { id: 'popcorn', upkeep: 3, goods: 1, staff: 1, entrance: [0, 1], category: 'shop', menu: 'food', sub: 'food', w: 1, h: 1, cost: 250, price: 3, capacity: 6, duration: 1, satisfies: { hunger: 25 }, salty: 30, joy: 5, color: 0xffc93c, icon: '🍿' },
  { id: 'cottoncandy', upkeep: 4, goods: 1, staff: 1, entrance: [0, 1], category: 'shop', menu: 'food', sub: 'drinks', w: 1, h: 1, cost: 300, price: 3, capacity: 6, duration: 1, satisfies: { hunger: 15 }, joy: 8, color: 0xff8fc8, icon: '🍭' },
  { id: 'toilet', way: [0.6, 0.6], upkeep: 15, entrance: [0, 1], category: 'facility', menu: 'facilities', sub: 'facilities', w: 1, h: 1, cost: 200, price: 0, capacity: 4, duration: 3, satisfies: { bladder: 100 }, joy: 2, color: 0xa9d2f0, icon: '🚻' },
  // First aid (RCT): queasy guests come in to lie down, and leave without nausea (no vomit on the paths). Free.
  { id: 'firstaid', way: [0.6, 0.6], heals: true, upkeep: 25, entrance: [0, 1], category: 'facility', menu: 'facilities', sub: 'facilities', w: 1, h: 1, cost: 450, price: 0, capacity: 2, duration: 8, joy: 4, color: 0xd9534f, icon: '⛑️' },
  // ATM: guests short of cash withdraw more instead of going home (no fee: the park earns from what they spend).
  { id: 'atm', item: 'cash', upkeep: 20, entrance: [0, 1], category: 'facility', menu: 'facilities', sub: 'facilities', w: 1, h: 1, cost: 400, price: 0, capacity: 2, duration: 2, color: 0x3a8f6a, icon: '🏧' },
  // Items: bought on impulse when the stall is in sight; the info kiosk is also where lost guests go for a map.
  { id: 'balloons', item: 'balloon', upkeep: 4, goods: 1, staff: 1, entrance: [0, 1], category: 'shop', menu: 'facilities', sub: 'items', w: 1, h: 1, cost: 250, price: 3, capacity: 6, duration: 1, joy: 6, color: 0xe84a5f, icon: '🎈' },
  // Souvenir stall: a park cap the guest wears; bought mostly on the way home (see Simulation, SOUVENIR_*).
  { id: 'souvenirs', item: 'souvenir', upkeep: 10, goods: 3, staff: 1, entrance: [0, 1], category: 'shop', menu: 'facilities', sub: 'items', w: 1, h: 1, cost: 350, price: 8, capacity: 6, duration: 1, joy: 8, color: 0x8a4fc4, icon: '🧢' },
  { id: 'umbrellas', item: 'umbrella', upkeep: 8, goods: 2, staff: 1, entrance: [0, 1], category: 'shop', menu: 'facilities', sub: 'items', w: 1, h: 1, cost: 250, price: 5, capacity: 6, duration: 1, joy: 2, color: 0x4a7fd6, icon: '☂️' },
  { id: 'info', item: 'map', item2: { item: 'umbrella', price: 5, goods: 2 }, upkeep: 10, goods: 1, staff: 1, entrance: [0, 1], category: 'shop', menu: 'facilities', sub: 'items', w: 1, h: 1, cost: 300, price: 2, capacity: 6, duration: 1, joy: 1, color: 0x2f6fb5, icon: 'ℹ️' },
  decor({ id: 'tree', sub: 'plants', w: 1, h: 1, cost: 20, color: 0x3f8f3a, icon: '🌳' }),
  decor({ id: 'pine', sub: 'plants', w: 1, h: 1, cost: 25, color: 0x2f7040, icon: '🌲' }),
  decor({ id: 'bush', sub: 'plants', w: 1, h: 1, cost: 10, color: 0x4ea844, icon: '🌿' }),
  decor({ id: 'flowers', sub: 'plants', w: 1, h: 1, cost: 15, color: 0xe74c3c, icon: '🌷' }),
  // Lamp: needs day and night (light after dark). Bench: needs guest tiredness (sit down to rest). Until then hidden.
  decor({ id: 'lamp', sub: 'ornaments', w: 1, h: 1, cost: 40, upkeep: 2, color: 0x2d3436, icon: '💡', hidden: true }),
  decor({ id: 'bench', sub: 'ornaments', w: 1, h: 1, cost: 30, color: 0x9c6b3f, icon: '🪑', hidden: true }),
  // Signpost by a path: guests without a map who pass it learn what is around (see Simulation, SIGN_*). Not scenery.
  decor({ id: 'sign', sub: 'ornaments', w: 1, h: 1, cost: 40, color: 0x2f8f6a, icon: '🪧' }),
  decor({ id: 'fountain', sub: 'ornaments', w: 2, h: 2, cost: 400, upkeep: 8, color: 0x5fb8e8, icon: '⛲' }),
];

export const BUILDINGS: BuildingDef[] = DEFS.map((d) => ({
  price: 0,
  upkeep: 0,
  goods: 0,
  staff: 0,
  ratings: null,
  exit: null,
  capacity: 0,
  duration: 0,
  satisfies: {},
  joy: 0,
  salty: 0,
  item: null,
  heals: false,
  hidden: false,
  stepLoad: false,
  cabinSeats: 1,
  entrance: [Math.floor((d.w - 1) / 2), d.h],
  model: { w: d.w, h: d.h, scale: 1 },
  ...d,
}));

/** Quarter turns clockwise (seen from above). */
export type Rotation = 0 | 1 | 2 | 3;

/** Size on the grid after rotation. */
export function footprint(def: BuildingDef, rot: Rotation): { w: number; h: number } {
  return rot % 2 ? { w: def.h, h: def.w } : { w: def.w, h: def.h };
}

/** Maps a cell of the unrotated footprint (may lie just outside it) to the rotated one; both relative to the top-left. */
export function rotateCell(def: BuildingDef, rot: Rotation, lx: number, lz: number): [number, number] {
  const { w, h } = def;
  switch (rot) {
    case 0:
      return [lx, lz];
    case 1:
      return [h - 1 - lz, lx];
    case 2:
      return [w - 1 - lx, h - 1 - lz];
    case 3:
      return [lz, w - 1 - lx];
  }
}

export const BUILDING_BY_ID = new Map(BUILDINGS.map((b) => [b.id, b]));
