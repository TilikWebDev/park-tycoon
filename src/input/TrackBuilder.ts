import { EMPTY, type PlaceError, type World } from '../game/World';
import {
  canAdd,
  isClosed,
  layOut,
  MAX_STATION,
  MIN_STATION,
  stationLength,
  testRun,
  trackCost,
  trackRatings,
  trackShape,
  type Cursor,
  type Dir,
  type PieceKind,
  type TrackDesign,
  type TrackError,
  type TrackStats,
} from '../game/track';
import type { Ratings } from '../game/buildings';
import type { ParkView } from '../render/ParkView';

/** The pieces on the builder's panel, in order. */
export const PIECES: PieceKind[] = ['left', 'straight', 'right', 'up', 'down', 'lift'];
/** Station length a new coaster starts with. */
const START_STATION = 3;

export interface BuilderStatus {
  cost: number;
  closed: boolean;
  /** Test run of a closed track (null: not closed yet). */
  stats: TrackStats | null;
  ratings: Ratings | null;
  /** Why each piece can't go on next (null: it can). */
  blocked: Record<PieceKind, TrackError | null>;
  onlyStation: boolean;
  stationLength: number;
}

/**
 * The coaster builder (RCT style): the player puts down a station, then adds pieces one by one to the end of the
 * track until it comes back into the station, and opens it. Nothing is built or paid for until then; the track
 * being built shows on the map (ParkView.setTrackPreview). Logic in game/track.ts, the building in World.placeTrack.
 */
export class TrackBuilder {
  design: TrackDesign | null = null;
  private readonly listeners: (() => void)[] = [];

  constructor(
    private readonly world: World,
    private readonly view: ParkView,
  ) {}

  onChange(f: () => void): void {
    this.listeners.push(f);
  }

  private readonly free = (i: number) => this.world.cells[i] === EMPTY;

  private changed(): void {
    this.view.setTrackPreview(this.design, this.design && !isClosed(this.design) ? this.end() : null);
    for (const f of this.listeners) f();
  }

  /** Where the next piece goes. */
  end(): Cursor | null {
    return this.design ? layOut(this.design).end : null;
  }

  /** A station of `n` pieces starting at x, z heading `dir`, if it fits (only station pieces kept). */
  private station(x: number, z: number, dir: Dir, n: number, side: 0 | 1): TrackDesign | null {
    const d: TrackDesign = { x, z, dir, pieces: [], side };
    for (let i = 0; i < n; i++) {
      if (canAdd(d, 'station', this.free)) return null;
      d.pieces.push('station');
    }
    return d;
  }

  /** Puts the station down at a tile (trying each heading until one fits). */
  start(x: number, z: number): boolean {
    for (let k = 0; k < 4; k++) {
      const d = this.station(x, z, k as Dir, START_STATION, 0) ?? this.station(x, z, k as Dir, START_STATION, 1);
      if (d) {
        this.design = d;
        this.changed();
        return true;
      }
    }
    return false;
  }

  add(kind: PieceKind): TrackError | null {
    if (!this.design) return 'outOfBounds';
    const err = canAdd(this.design, kind, this.free);
    if (err) return err;
    this.design.pieces.push(kind);
    this.changed();
    return null;
  }

  /** Takes the last piece away; the station goes last (then the builder is back to "put a station down"). */
  undo(): void {
    if (!this.design) return;
    if (this.design.pieces.length > stationLength(this.design)) this.design.pieces.pop();
    else this.design = null;
    this.changed();
  }

  /** Longer / shorter station (and so a longer / shorter train) — while it is all there is. */
  resizeStation(delta: number): void {
    const d = this.design;
    if (!d || d.pieces.length !== stationLength(d)) return;
    const n = Math.max(MIN_STATION, Math.min(MAX_STATION, d.pieces.length + delta));
    const next = this.station(d.x, d.z, d.dir, n, d.side);
    if (next) this.design = next;
    this.changed();
  }

  /** Turns the station a quarter round (while it is all there is). */
  rotate(): void {
    const d = this.design;
    if (!d || d.pieces.length !== stationLength(d)) return;
    for (let k = 1; k <= 4; k++) {
      const next = this.station(d.x, d.z, ((d.dir + k) % 4) as Dir, d.pieces.length, d.side);
      if (next) {
        this.design = next;
        break;
      }
    }
    this.changed();
  }

  /** The entrance and exit to the other side of the station (if the tiles there are free). */
  flipSide(): void {
    const d = this.design;
    if (!d) return;
    const flipped: TrackDesign = { ...d, side: d.side ? 0 : 1, pieces: [] };
    for (const k of d.pieces) {
      if (canAdd(flipped, k, this.free)) return;
      flipped.pieces.push(k);
    }
    this.design = flipped;
    this.changed();
  }

  status(): BuilderStatus | null {
    const d = this.design;
    if (!d) return null;
    const closed = isClosed(d);
    const stats = closed ? testRun(d, trackShape(d)) : null;
    const blocked = {} as Record<PieceKind, TrackError | null>;
    for (const k of PIECES) blocked[k] = canAdd(d, k, this.free);
    return {
      cost: trackCost(d),
      closed,
      stats,
      ratings: stats?.ok ? trackRatings(stats) : null,
      blocked,
      onlyStation: d.pieces.length === stationLength(d),
      stationLength: stationLength(d),
    };
  }

  /** Builds and opens it (pays for it): null when done. */
  open(): PlaceError | null {
    if (!this.design) return 'notClosed';
    const err = this.world.placeTrack(this.design);
    if (!err) {
      this.design = null;
      this.changed();
    }
    return err;
  }

  cancel(): void {
    if (!this.design) return;
    this.design = null;
    this.changed();
  }
}
