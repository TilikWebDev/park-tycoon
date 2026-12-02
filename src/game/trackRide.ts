/**
 * The player's coaster as a building (track.ts gives the track): its own definition, made from the design — where it
 * stands (the box round the track), the entrance and exit beside the station, seats (the train), ride time and
 * ratings (the test run), price, cost and running cost. Everything else in the game (lines, guests, breakdowns,
 * prices, the ride window) works with it like with any ride.
 */

import { BUILDING_BY_ID, type BuildingDef } from './buildings';
import { fairNew } from './ratings';
import { gates, layOut, SEATS_PER_CAR, stationLength, testRun, trackCost, trackRatings, trackShape, trackUpkeep, trainCars, type TrackDesign, type TrackStats } from './track';

export interface TrackRide {
  def: BuildingDef;
  /** Top-left of the box round the track (the building's x / y). */
  x: number;
  y: number;
  stats: TrackStats;
}

/** The definition of a closed design that the train gets round; null if it doesn't. */
export function trackRide(design: TrackDesign): TrackRide | null {
  const stats = testRun(design, trackShape(design));
  if (!stats.ok) return null;
  const base = BUILDING_BY_ID.get('track')!;
  const { laid } = layOut(design);
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (const p of laid) {
    for (const [x, z] of p.tiles) {
      x0 = Math.min(x0, x);
      z0 = Math.min(z0, z);
      x1 = Math.max(x1, x);
      z1 = Math.max(z1, z);
    }
  }
  const g = gates(design);
  const w = x1 - x0 + 1;
  const h = z1 - z0 + 1;
  const ratings = trackRatings(stats);
  const n = stationLength(design);
  // The fair price of a new ride with these ratings.
  const price = Math.max(1, Math.round(fairNew(ratings)));
  const walk = 1 + n / 2;
  const def: BuildingDef = {
    ...base,
    hidden: true,
    w,
    h,
    model: { w, h, scale: 1 },
    entrance: [g.entrance.x - x0, g.entrance.z - z0],
    exit: [g.exit.x - x0, g.exit.z - z0],
    capacity: trainCars(design) * SEATS_PER_CAR,
    cabinSeats: 2,
    duration: Math.round(stats.time * 10) / 10,
    ratings,
    price,
    cost: trackCost(design),
    upkeep: trackUpkeep(design),
    way: [walk, walk],
    track: design,
  };
  return { def, x: x0, y: z0, stats };
}
