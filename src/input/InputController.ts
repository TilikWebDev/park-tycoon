import * as THREE from 'three';
import { BUILDING_BY_ID, footprint, type BuildingDef, type Rotation } from '../game/buildings';
import { BENCH_COST, BIN_COST, LAMP_COST, PATH_COSTS, QUEUE_COST, REFUND_RATE } from '../game/config';
import { BUILDING, EMPTY, PATH, QUEUE, type Building, type PathItem, type World } from '../game/World';
import { t } from '../i18n';
import type { Ghost, ParkView } from '../render/ParkView';
import { COASTER_TOOL, PATH_TOOLS, type Ui } from '../ui/Ui';
import { TrackBuilder } from './TrackBuilder';

/** A second press on the same building within this long (ms) demolishes it (the first one asks). */
const DEMOLISH_CONFIRM_MS = 3000;

/** Over a building, a tap opens a guest only if one is this close to the finger (px); elsewhere the usual slack. */
const GUEST_OVER_BUILDING = 9;

type Mode = 'none' | 'pan' | 'paint' | 'line' | 'tap' | 'pinch' | 'drag' | 'cellDrag' | 'look' | 'placeDrag';

/** A lifted path tile, or a bin / lamp / bench lifted off one: where it came from and where it is drawn now. */
interface CellMoving {
  kind: PathItem | 'tile';
  from: number;
  x: number;
  y: number;
}

/** Movement in px after which a tap turns into a camera drag. */
const DRAG_THRESHOLD = 8;
/** Holding a building this long (ms) picks it up for moving (Hay Day style); the ring shows after RING_DELAY. */
const LONG_PRESS = 550;
const RING_DELAY = 120;
/** Two fingers down and up within this (ms), without moving, is a "two-finger tap": cancel. */
const TWO_TAP_MS = 350;

/**
 * A selected (lifted) building. x/y/rot is where it is drawn now; origin is its last valid placement,
 * where it returns if the player lets go on a blocked spot or deselects it while it doesn't fit.
 */
interface Moving {
  b: Building;
  x: number;
  y: number;
  rot: Rotation;
  origin: { x: number; y: number; rot: Rotation };
  /** Where inside the footprint the pointer grabbed it, in cells. */
  grabX: number;
  grabY: number;
}

/**
 * Mouse, touch and keyboard.
 * - View tool: drag pans, tap on a building opens its menu, hold on a building (ring fills) picks it up.
 * - Picked up (Hay Day style): drag it; letting go on a free spot places it at once, on a blocked spot it flies back.
 *   It stays selected with a ⟳ button; tap anywhere else to finish (a rotation that doesn't fit is undone).
 * - Path / queue / demolish: drag paints. Building tool: tap places (R or ⟳ turns it).
 * - Right/middle mouse = pan, wheel = zoom, two fingers = pan + pinch zoom.
 * - Keys: WASD/arrows pan, Q/E rotate the view, R turns the building, Enter/Esc finish moving.
 */
export class InputController {
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private mode: Mode = 'none';
  /**
   * The building being bought, drawn where it would stand (top-left cell, rotation) — shown as soon as it is picked
   * in the menu. A mouse moves it by hovering and builds with a click; a finger drags it or taps a spot to move it
   * there, and builds by tapping it (or the ✓ button).
   */
  private placing: { x: number; y: number; rot: Rotation; grabX: number; grabY: number; moved: boolean } | null = null;
  /** Whether the last press came from a mouse. */
  private downMouse = true;
  private downAt = { x: 0, y: 0 };
  private readonly grab = new THREE.Vector3();
  private hasGrab = false;
  private lastPaint: { x: number; y: number } | null = null;
  /** Straight path/queue line being drawn: from the cell pressed to the current one (same row or column). */
  private lineStart: { x: number; y: number } | null = null;
  private lineEnd: { x: number; y: number } | null = null;
  private noMoneyShown = false;
  private pinch = { dist: 0, midX: 0, midY: 0 };
  /** Pressed with the right mouse button (a click without dragging cancels building). */
  private rightDown = false;
  /** Two fingers down: when, where, and whether they moved (a quick still tap cancels building). */
  private twoTap: { at: number; start: { dist: number; midX: number; midY: number }; moved: boolean } | null = null;
  private readonly keys = new Set<string>();
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private longPress = 0;
  private ringTimer = 0;
  private moving: Moving | null = null;
  private cellMoving: CellMoving | null = null;
  /** The bin / lamp / bench the current press started on (holding it lifts it; a quick tap is ignored). */
  private downItem: { kind: PathItem; cell: number } | null = null;
  /** Screen offset from the lifted tile / item's cell center to where the finger holds it. */
  private cellGrab = { x: 0, y: 0 };

  /** The coaster builder (its panel is in Ui). */
  readonly builder: TrackBuilder;

  constructor(
    private readonly view: ParkView,
    private readonly world: World,
    private readonly ui: Ui,
  ) {
    this.builder = new TrackBuilder(world, view);
    ui.trackBuilder = this.builder;
    const el = view.canvas;
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('pointerleave', () => !this.moving && this.view.setGhost(null));
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    ui.onToolChange((tool) => {
      if (tool !== 'pan') {
        this.endMove();
        this.endCellMove();
      }
      this.placing = null;
      this.view.setPlaceModel(null);
      this.view.setGhost(null);
      this.view.setBuildMode(tool !== 'pan' || !!this.moving);
      // A building picked in the menu appears at once in the middle of the screen.
      const def = BUILDING_BY_ID.get(tool);
      if (def) {
        const r = this.view.canvas.getBoundingClientRect();
        const cell = this.view.pickCell(r.left + r.width / 2, r.top + r.height / 2);
        if (cell) this.placeAround(def, cell);
      }
    });
    ui.onCommand((cmd) => {
      if (cmd === 'rotateMove') this.rotateMove();
      else if (cmd === 'finishMove') {
        this.endMove();
        this.endCellMove();
      }
      else if (cmd === 'deleteMove') this.deleteMoving();
      else if (cmd === 'rotatePlacement') this.refreshGhost();
      else if (cmd === 'placeHere') this.buildPlacing();
    });
  }

  /** Per-frame: smooth keyboard panning, menus follow the camera. */
  update(dt: number): void {
    const rig = this.view.rig;
    if (this.keys.size) {
      const speed = rig.viewSize * 1.2 * dt;
      let right = 0;
      let forward = 0;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) right -= speed;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) right += speed;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += speed;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= speed;
      if (right || forward) {
        rig.panLocal(right, forward);
        // Moving the camera by hand ends following a guest.
        this.ui.stopFollowing();
      }
    }
    const m = this.moving;
    const c = this.cellMoving;
    this.ui.frame(
      m
        ? this.view.buildingAnchor({ id: m.b.id, x: m.x, y: m.y, rot: m.rot, def: m.b.def })
        : c
          ? this.view.project(c.x + 0.5, 0.9, c.y + 0.5)
          : null,
    );
  }

  // ---------- pointer ----------

  private onDown = (e: PointerEvent) => {
    try {
      this.view.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Not capturable (synthetic or already released pointer): events still arrive on the canvas.
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.cancelHold();
    // From a guest's eyes: dragging looks around; taps and pinches do nothing (the map isn't on screen).
    if (this.view.inFirstPerson) {
      this.mode = 'look';
      this.downAt = { x: e.clientX, y: e.clientY };
      return;
    }
    if (this.pointers.size === 2) {
      // A second finger turns a path line being drawn into a pinch: nothing gets built.
      if (this.mode === 'line') this.view.setGhost(null);
      this.mode = 'pinch';
      this.pinch = this.pinchState();
      this.twoTap = { at: performance.now(), start: this.pinch, moved: false };
      return;
    }
    if (this.pointers.size > 2) return;
    this.downAt = { x: e.clientX, y: e.clientY };
    this.rightDown = e.button === 2;
    this.downMouse = e.pointerType === 'mouse';
    if (e.button === 1 || e.button === 2) return this.startPan(e.clientX, e.clientY);

    const cell = this.view.pickCell(e.clientX, e.clientY);
    if (this.cellMoving) {
      // A lifted tile / item is dragged right away when pressed where it is drawn; elsewhere a tap puts it down.
      const c = this.cellMoving;
      const onIt = (cell && cell.x === c.x && cell.y === c.y) || this.view.pickCarry(e.clientX, e.clientY);
      this.mode = onIt ? 'cellDrag' : 'tap';
      if (this.mode === 'cellDrag') {
        this.grabCell(e.clientX, e.clientY);
        this.view.setLifted(true);
      }
      return;
    }
    if (this.moving) {
      // A selected building is dragged right away, no need to hold again.
      const m = this.moving;
      const f = footprint(m.b.def, m.rot);
      if (cell && cell.x >= m.x && cell.y >= m.y && cell.x < m.x + f.w && cell.y < m.y + f.h) {
        this.mode = 'drag';
        m.grabX = cell.x - m.x;
        m.grabY = cell.y - m.y;
        this.view.setLifted(true);
      } else this.mode = 'tap';
      return;
    }
    if ((this.ui.tool in PATH_TOOLS || this.ui.tool === 'queue') && cell) {
      // Paths and queues go in straight lines: press, drag along a row or column, let go to build.
      this.mode = 'line';
      this.lineStart = cell;
      this.lineEnd = cell;
      this.previewLine();
      return;
    }
    // Zone brush: a press on a building is a tap (adds the building with its queue); elsewhere a stroke begins.
    if (this.ui.tool === 'zone') {
      if (this.view.pickBuilding(e.clientX, e.clientY) ?? (cell && this.world.buildingAt(cell.x, cell.y))) {
        this.mode = 'tap';
        return;
      }
      this.ui.startZoneStroke();
    }
    if (['bin', 'seat', 'light', 'bulldoze', 'zone'].includes(this.ui.tool)) {
      this.mode = 'paint';
      this.lastPaint = null;
      this.noMoneyShown = false;
      this.paintAt(e.clientX, e.clientY);
      return;
    }
    // A finger on the building being bought drags it (a tap on it builds it).
    const p = this.placing;
    const pdef = BUILDING_BY_ID.get(this.ui.tool);
    if (p && pdef && !this.downMouse && cell) {
      const f = footprint(pdef, p.rot);
      if (cell.x >= p.x && cell.y >= p.y && cell.x < p.x + f.w && cell.y < p.y + f.h) {
        this.mode = 'placeDrag';
        p.grabX = cell.x - p.x;
        p.grabY = cell.y - p.y;
        p.moved = false;
        return;
      }
    }
    this.mode = 'tap';
    // A bin / lamp / bench under the finger, hit by its shape (a lamp's head is far from its cell on screen).
    const item = this.ui.tool === 'pan' ? this.view.pickItem(e.clientX, e.clientY) : null;
    this.downItem = item;
    if (item) {
      const at = { x: item.cell % this.world.size, y: Math.floor(item.cell / this.world.size) };
      const { clientX: x, clientY: y } = e;
      this.ringTimer = window.setTimeout(() => this.ui.showHoldRing(x, y, LONG_PRESS - RING_DELAY), RING_DELAY);
      this.longPress = window.setTimeout(() => {
        this.ui.hideHoldRing();
        if (this.mode !== 'tap') return;
        this.downItem = null;
        this.startCellMove(item.kind, at);
        this.mode = 'cellDrag';
        this.grabCell(x, y);
        this.view.setLifted(true);
        navigator.vibrate?.(15);
      }, LONG_PRESS);
      return;
    }
    // Hold on a building to lift it — on its model (roof, sign) as well as on its cells.
    const b = cell && this.ui.tool === 'pan' ? (this.view.pickBuilding(e.clientX, e.clientY) ?? this.world.buildingAt(cell.x, cell.y)) : undefined;
    if (b && cell) {
      const { clientX: x, clientY: y } = e;
      this.ringTimer = window.setTimeout(() => this.ui.showHoldRing(x, y, LONG_PRESS - RING_DELAY), RING_DELAY);
      this.longPress = window.setTimeout(() => {
        this.ui.hideHoldRing();
        if (this.mode !== 'tap') return;
        this.startMove(b);
        const m = this.moving!;
        m.grabX = cell.x - m.x;
        m.grabY = cell.y - m.y;
        this.mode = 'drag';
        this.view.setLifted(true);
        navigator.vibrate?.(15);
      }, LONG_PRESS);
      return;
    }
    // Holding a path tile picks up what stands on it (bin, lamp, bench), or the tile itself.
    const i = cell && this.ui.tool === 'pan' && this.world.inBounds(cell.x, cell.y) ? this.world.idx(cell.x, cell.y) : -1;
    const kind = i < 0 ? null : (this.world.itemAt(i) ?? (this.world.canLiftTile(i) ? 'tile' : null));
    if (kind && cell) {
      const { clientX: x, clientY: y } = e;
      this.ringTimer = window.setTimeout(() => this.ui.showHoldRing(x, y, LONG_PRESS - RING_DELAY), RING_DELAY);
      this.longPress = window.setTimeout(() => {
        this.ui.hideHoldRing();
        if (this.mode !== 'tap') return;
        this.startCellMove(kind, cell);
        this.mode = 'cellDrag';
        this.grabCell(x, y);
        this.view.setLifted(true);
        navigator.vibrate?.(15);
      }, LONG_PRESS);
    }
  };

  private onMove = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    if (e.pointerType === 'mouse' && !p) this.updateHover(e.clientX, e.clientY);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    switch (this.mode) {
      case 'look':
        this.view.lookAround(e.clientX - this.downAt.x, e.clientY - this.downAt.y, true);
        this.downAt = { x: e.clientX, y: e.clientY };
        break;
      case 'pinch':
        this.updatePinch();
        break;
      case 'tap':
        if (Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > DRAG_THRESHOLD) {
          this.cancelHold();
          this.startPan(this.downAt.x, this.downAt.y);
          this.panTo(e.clientX, e.clientY);
        }
        break;
      case 'pan':
        this.panTo(e.clientX, e.clientY);
        break;
      case 'paint':
        this.paintAt(e.clientX, e.clientY);
        break;
      case 'line': {
        const cell = this.view.pickCell(e.clientX, e.clientY);
        if (cell && this.lineStart) {
          // Snap to the row or the column of the start, whichever the finger went further along.
          const s = this.lineStart;
          const end = Math.abs(cell.x - s.x) >= Math.abs(cell.y - s.y) ? { x: cell.x, y: s.y } : { x: s.x, y: cell.y };
          if (end.x !== this.lineEnd?.x || end.y !== this.lineEnd?.y) {
            this.lineEnd = end;
            this.previewLine();
          }
        }
        break;
      }
      case 'drag': {
        const m = this.moving;
        const cell = this.view.pickCell(e.clientX, e.clientY);
        if (m && cell) this.moveTo(cell.x - m.grabX, cell.y - m.grabY);
        break;
      }
      case 'placeDrag': {
        const pl = this.placing;
        const def = BUILDING_BY_ID.get(this.ui.tool);
        const cell = this.view.pickCell(e.clientX, e.clientY);
        if (pl && def && cell && (cell.x - pl.grabX !== pl.x || cell.y - pl.grabY !== pl.y)) {
          pl.moved = true;
          this.showPlacing(def, cell.x - pl.grabX, cell.y - pl.grabY, pl.rot);
        }
        break;
      }
      case 'cellDrag': {
        const c = this.cellMoving;
        // Keep the spot where it was grabbed under the finger (a lamp grabbed by its head moves its foot along).
        const cell = this.view.pickCell(e.clientX - this.cellGrab.x, e.clientY - this.cellGrab.y);
        if (c && cell && (cell.x !== c.x || cell.y !== c.y)) {
          c.x = cell.x;
          c.y = cell.y;
          this.updateCellPreview();
        }
        break;
      }
    }
  };

  private onUp = (e: PointerEvent) => {
    this.cancelHold();
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    if (this.mode === 'look') {
      // Let go: the head turns back to where the guest is going.
      if (!this.pointers.size) {
        this.view.lookAround(0, 0, false);
        this.mode = 'none';
      }
      return;
    }
    // Right click without dragging (desktop) or a quick two-finger tap (phones): leave building / moving.
    const rightClick = this.mode === 'pan' && this.rightDown && Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) <= DRAG_THRESHOLD;
    const tt = this.twoTap;
    const twoFingerTap = this.mode === 'pinch' && !!tt && !tt.moved && performance.now() - tt.at < TWO_TAP_MS;
    this.twoTap = null;
    if (rightClick || twoFingerTap) this.cancelAction();
    if (this.mode === 'tap') this.tap(e.clientX, e.clientY);
    else if (this.mode === 'drag') this.drop();
    else if (this.mode === 'cellDrag') this.dropCell();
    else if (this.mode === 'placeDrag' && !this.placing?.moved) this.buildPlacing();
    else if (this.mode === 'line') this.buildLine(e.clientX, e.clientY, e.pointerType === 'mouse');
    // After a pinch the remaining finger does nothing until all fingers are lifted.
    this.mode = 'none';
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    // No zooming the hidden top-down camera while looking through a guest's eyes.
    if (this.view.inFirstPerson) return;
    const before = this.view.groundPoint(e.clientX, e.clientY, this.v1);
    this.view.rig.zoomBy(Math.exp(THREE.MathUtils.clamp(e.deltaY, -100, 100) * 0.0025));
    this.view.rig.update();
    const after = this.view.groundPoint(e.clientX, e.clientY, this.v2);
    if (before && after) this.shiftTarget(before.x - after.x, before.z - after.z);
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    this.keys.add(e.code);
    const rig = this.view.rig;
    if (e.code === 'KeyQ') rig.rotateStep(-1);
    else if (e.code === 'KeyE') rig.rotateStep(1);
    else if (e.code === 'Equal' || e.code === 'NumpadAdd') rig.zoomBy(0.85);
    else if (e.code === 'Minus' || e.code === 'NumpadSubtract') rig.zoomBy(1 / 0.85);
    else if (e.code === 'KeyR') {
      if (this.moving || this.cellMoving) this.rotateMove();
      else if (BUILDING_BY_ID.has(this.ui.tool)) {
        this.ui.rotatePlacement();
        this.refreshGhost();
      }
    } else if (e.code === 'Enter' && (this.moving || this.cellMoving)) {
      this.endMove();
      this.endCellMove();
    } else if (e.code === 'Escape') {
      // Out of a guest's eyes first.
      if (this.view.inFirstPerson) this.ui.stopFollowing();
      else if (this.moving || this.cellMoving) {
        this.endMove();
        this.endCellMove();
      } else this.ui.setTool('pan');
    }
  };

  // ---------- camera ----------

  private startPan(x: number, y: number) {
    this.mode = 'pan';
    this.hasGrab = this.view.groundPoint(x, y, this.grab) !== null;
  }

  /** Keeps the ground point grabbed at pointer-down under the pointer. */
  private panTo(x: number, y: number) {
    if (!this.hasGrab) return;
    this.view.rig.update();
    const p = this.view.groundPoint(x, y, this.v1);
    if (p) {
      this.shiftTarget(this.grab.x - p.x, this.grab.z - p.z);
      // Dragging the map ends following a guest.
      this.ui.stopFollowing();
    }
  }

  private shiftTarget(dx: number, dz: number) {
    const rig = this.view.rig;
    rig.target.x += dx;
    rig.target.z += dz;
    rig.clamp();
    rig.update();
  }

  private pinchState() {
    const [a, b] = [...this.pointers.values()];
    return { dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2 };
  }

  /** Right click / two-finger tap: put down a lifted building, else leave the build tool and close the build menu. */
  private cancelAction() {
    if (this.moving) this.endMove();
    else if (this.cellMoving) this.endCellMove();
    else this.ui.cancelBuild();
  }

  private updatePinch() {
    if (this.pointers.size < 2) return;
    const cur = this.pinchState();
    const tt = this.twoTap;
    if (tt && (Math.abs(cur.dist - tt.start.dist) > DRAG_THRESHOLD * 2 || Math.hypot(cur.midX - tt.start.midX, cur.midY - tt.start.midY) > DRAG_THRESHOLD * 2)) {
      tt.moved = true;
    }
    // Two fingers sliding the map (not just pinching to zoom) end following a guest.
    if (tt && Math.hypot(cur.midX - tt.start.midX, cur.midY - tt.start.midY) > DRAG_THRESHOLD * 2) this.ui.stopFollowing();
    const prev = this.pinch;
    this.view.rig.zoomBy(prev.dist / cur.dist);
    this.view.rig.update();
    const a = this.view.groundPoint(prev.midX, prev.midY, this.v1);
    const b = this.view.groundPoint(cur.midX, cur.midY, this.v2);
    if (a && b) this.shiftTarget(a.x - b.x, a.z - b.z);
    this.pinch = cur;
  }

  // ---------- tools ----------

  /** Cells of the path/queue line being drawn, start to end. */
  private lineCells(): { x: number; y: number }[] {
    const s = this.lineStart;
    const e = this.lineEnd;
    if (!s || !e) return [];
    const n = Math.max(Math.abs(e.x - s.x), Math.abs(e.y - s.y));
    const dx = Math.sign(e.x - s.x);
    const dy = Math.sign(e.y - s.y);
    return Array.from({ length: n + 1 }, (_, i) => ({ x: s.x + dx * i, y: s.y + dy * i }));
  }

  /** Free cells of the line (the ones that will be built) and what they cost. */
  private lineCost(): { free: number; cost: number } {
    const w = this.world;
    const surface = PATH_TOOLS[this.ui.tool];
    // A path tool also repaints path tiles of another surface (same price as a new tile).
    const can = (i: number) => (surface === undefined ? w.cells[i] === EMPTY : w.canLayPath(i, surface));
    const free = this.lineCells().filter((c) => w.inBounds(c.x, c.y) && can(w.idx(c.x, c.y))).length;
    return { free, cost: free * (this.ui.tool === 'queue' ? QUEUE_COST : PATH_COSTS[surface ?? 0]) };
  }

  /** Green strip over the line if it can be built (something free, enough money), red if not. */
  private previewLine() {
    const s = this.lineStart;
    const e = this.lineEnd;
    if (!s || !e) return;
    const { free, cost } = this.lineCost();
    const ok = free > 0 && cost <= this.world.money;
    this.view.setGridFocus((s.x + e.x) / 2 + 0.5, (s.y + e.y) / 2 + 0.5, Math.max(Math.abs(e.x - s.x), Math.abs(e.y - s.y)) / 2 + 4);
    this.view.setGhost({ x: Math.min(s.x, e.x), y: Math.min(s.y, e.y), w: Math.abs(e.x - s.x) + 1, h: Math.abs(e.y - s.y) + 1, state: ok ? 'ok' : 'bad' });
    this.ui.showLineCost(free ? cost : null);
  }

  /** Finger lifted: builds the free cells of the line, as many as the money allows. */
  private buildLine(x: number, y: number, mouse: boolean) {
    const queue = this.ui.tool === 'queue';
    let noMoney = false;
    for (const c of this.lineCells()) {
      const err = queue ? this.world.placeQueue(c.x, c.y) : this.world.placePath(c.x, c.y, PATH_TOOLS[this.ui.tool] ?? 0);
      if (err === 'noMoney') noMoney = true;
    }
    if (noMoney) this.ui.toast(t('err.noMoney'));
    this.lineStart = this.lineEnd = null;
    this.ui.showLineCost(null);
    this.view.setGhost(null);
    // A mouse keeps hovering (the one-cell preview comes back); a finger is gone.
    if (mouse) this.updateHover(x, y);
  }

  /** Paints bins/benches/lamps/demolition along the drag, filling the cells between pointer events. */
  private paintAt(x: number, y: number) {
    const cell = this.view.pickCell(x, y);
    if (!cell) return;
    const from = this.lastPaint ?? cell;
    const steps = Math.max(Math.abs(cell.x - from.x), Math.abs(cell.y - from.y));
    for (let i = 0; i <= steps; i++) {
      const k = steps ? i / steps : 0;
      const cx = Math.round(from.x + (cell.x - from.x) * k);
      const cy = Math.round(from.y + (cell.y - from.y) * k);
      if (this.ui.tool === 'zone') {
        if (this.world.inBounds(cx, cy)) this.ui.paintZone(this.world.idx(cx, cy));
      } else if (['bin', 'seat', 'light'].includes(this.ui.tool)) {
        const tool = this.ui.tool;
        const err = tool === 'bin' ? this.world.placeBin(cx, cy) : tool === 'seat' ? this.world.placeBench(cx, cy) : this.world.placeLamp(cx, cy);
        if (err === 'noMoney' && !this.noMoneyShown) {
          this.noMoneyShown = true;
          this.ui.toast(t('err.noMoney'));
        }
      } else {
        // RCT: paths and what stands on them go at once; a ride or a shop only on purpose — pressed (not swept over
        // by a drag) and confirmed with a second press (v0.54.6: a drag across the park took buildings with it).
        const b = this.world.buildingAt(cx, cy);
        if (b) {
          if (this.lastPaint === null) this.confirmDemolish(b);
          continue;
        }
        this.world.bulldoze(cx, cy);
      }
    }
    this.lastPaint = cell;
  }

  /** Building the demolish tool was pressed on once, and until when a second press demolishes it. */
  private demolishArmed: { id: number; until: number } | null = null;

  /** First press on a building: asks (with the refund); a second press on it within DEMOLISH_CONFIRM_MS demolishes. */
  private confirmDemolish(b: Building) {
    const now = performance.now();
    if (this.demolishArmed?.id === b.id && now < this.demolishArmed.until) {
      this.demolishArmed = null;
      this.world.bulldoze(b.x, b.y);
      this.ui.toast(`🧨 ${t('demolish.done').replace('{b}', t(`b.${b.def.id}`))}`);
      return;
    }
    this.demolishArmed = { id: b.id, until: now + DEMOLISH_CONFIRM_MS };
    const refund = Math.floor(b.def.cost * REFUND_RATE);
    this.ui.toast(`🧨 ${t('demolish.confirm').replace('{b}', t(`b.${b.def.id}`)).replace('{c}', this.ui.price(refund))}`);
  }

  private tap(x: number, y: number) {
    const cell = this.view.pickCell(x, y);
    // Off the map (water, sky): like any tap outside a window, it closes the open window.
    if (!cell) {
      if (!this.moving && !this.cellMoving) this.ui.closeWindows();
      return;
    }
    if (this.moving || this.cellMoving) {
      // Tap anywhere else finishes moving, like in Hay Day.
      this.endMove();
      this.endCellMove();
      return;
    }
    // Painting a zone: a tap on a building puts it (with its queue) into the zone.
    if (this.ui.tool === 'zone') {
      const b = this.view.pickBuilding(x, y) ?? this.world.buildingAt(cell.x, cell.y);
      if (b) this.ui.zoneBuilding(b);
      return;
    }
    // With the zones window open, a tap on a zone on the map opens it for painting.
    if (this.ui.tool === 'pan' && this.ui.zonesOpen && this.world.inBounds(cell.x, cell.y)) {
      const zone = this.ui.zoneAt(this.world.idx(cell.x, cell.y));
      if (zone !== null) return this.ui.editZone(zone);
    }
    // The coaster builder: a tap puts the station down (then the pieces come from the panel).
    if (this.ui.tool === COASTER_TOOL) {
      if (!this.builder.design && this.world.inBounds(cell.x, cell.y) && !this.builder.start(cell.x, cell.y)) this.ui.toast(t('track.noRoom'));
      return;
    }
    const def = BUILDING_BY_ID.get(this.ui.tool);
    // A quick tap on a bin / lamp / bench does nothing: like buildings, they are selected by holding (the ring).
    const item = this.downItem;
    this.downItem = null;
    if (!def && item) {
      this.ui.closeWindows();
      return;
    }
    if (!def) {
      // Looking around: the building whose model is under the finger (its roof or sign too, not only its cells);
      // a guest opens instead when one is right there — close to the finger if it's over a building.
      const hitBuilding = this.ui.tool === 'pan' ? this.view.pickBuilding(x, y) : null;
      // A worker (janitor, mechanic, mascot) opens their window, like in RCT.
      const wk = this.ui.tool === 'pan' ? this.view.pickWorker(x, y, hitBuilding ? GUEST_OVER_BUILDING : undefined) : null;
      if (wk) {
        this.ui.hidePanel();
        this.ui.showWorker(wk.id);
        return;
      }
      const g = this.ui.tool === 'pan' ? this.view.pickGuest(x, y, hitBuilding ? GUEST_OVER_BUILDING : undefined) : null;
      if (g) {
        this.ui.hidePanel();
        this.ui.showGuest(g);
        return;
      }
      // The ticket booth in front of the gate opens the finance window (entrance fee, loan, research).
      if (this.ui.tool === 'pan' && this.view.pickBooth(x, y)) {
        this.ui.hidePanel();
        this.ui.openFinance();
        return;
      }
      // A building opens its window; a tap anywhere else on the map closes whatever window is open.
      const b = hitBuilding ?? this.world.buildingAt(cell.x, cell.y);
      if (b) this.ui.showBuilding(b);
      else this.ui.closeWindows();
      return;
    }
    // A finger moves the building being bought to the tapped spot; it is built by tapping it there.
    if (!this.downMouse) return this.placeAround(def, cell);
    const rot = this.placementRot(def, cell);
    const a = anchor(def, rot, cell);
    const err = this.world.placeBuilding(def, a.x, a.y, rot);
    if (err) {
      // Tapping a red (blocked) spot leaves the purchase, like tapping away in farm games.
      if (err === 'noMoney') this.ui.toast(t('err.noMoney'));
      this.ui.setTool('pan');
      return;
    }
    this.updateHover(x, y);
  }

  private hoverAt: { x: number; y: number } | null = null;

  private updateHover(x: number, y: number) {
    this.hoverAt = { x, y };
    if (this.moving) return;
    const cell = this.view.pickCell(x, y);
    if (cell) this.view.setGridFocus(cell.x + 0.5, cell.y + 0.5);
    const tool = this.ui.tool;
    // Off the map the building being bought stays where it was last drawn.
    if (BUILDING_BY_ID.has(tool) && (!cell || !this.world.inBounds(cell.x, cell.y))) return;
    if (!cell || tool === 'pan' || !this.world.inBounds(cell.x, cell.y)) return this.view.setGhost(null);
    if (tool === COASTER_TOOL) {
      // Before the station: where it would go; then the track itself shows (ParkView.setTrackPreview).
      if (this.builder.design) return this.view.setGhost(null);
      const ok = this.world.cells[this.world.idx(cell.x, cell.y)] === EMPTY;
      return this.view.setGhost({ ...cell, w: 1, h: 1, state: ok ? 'ok' : 'bad' });
    }
    if (tool === 'bin' || tool === 'seat' || tool === 'light') {
      const i = this.world.idx(cell.x, cell.y);
      const taken = tool === 'bin' ? this.world.bins : tool === 'seat' ? this.world.benches : this.world.lamps;
      const ok = this.world.cells[i] === PATH && !taken[i];
      return this.view.setGhost({ ...cell, w: 1, h: 1, state: ok ? 'ok' : 'bad' });
    }
    if (tool in PATH_TOOLS || tool === 'queue') {
      const i = this.world.idx(cell.x, cell.y);
      const free = tool === 'queue' ? this.world.cells[i] === EMPTY : this.world.canLayPath(i, PATH_TOOLS[tool]);
      return this.view.setGhost({ ...cell, w: 1, h: 1, state: free ? 'ok' : 'bad' });
    }
    if (tool === 'zone') {
      // The zone brush (3 × 3 cells), or the whole building under the pointer (a tap adds it): green paints, red
      // erases (the switch on the panel).
      const state = this.ui.zonePainting ? 'ok' : 'demolish';
      const b = this.world.buildingAt(cell.x, cell.y);
      if (b) {
        const f = footprint(b.def, b.rot);
        return this.view.setGhost({ x: b.x, y: b.y, w: f.w, h: f.h, state });
      }
      return this.view.setGhost({ x: cell.x - 1, y: cell.y - 1, w: 3, h: 3, state });
    }
    if (tool === 'bulldoze') {
      const b = this.world.buildingAt(cell.x, cell.y);
      if (!b) return this.view.setGhost({ ...cell, w: 1, h: 1, state: 'demolish' });
      const f = footprint(b.def, b.rot);
      return this.view.setGhost({ x: b.x, y: b.y, w: f.w, h: f.h, state: 'demolish' });
    }
    const def = BUILDING_BY_ID.get(tool);
    if (!def) return this.view.setGhost(null);
    this.placeAround(def, cell);
  }

  /** Draws the building being bought centered on `cell`, turned toward the nearest path. */
  private placeAround(def: BuildingDef, cell: { x: number; y: number }) {
    const rot = this.placementRot(def, cell);
    const a = anchor(def, rot, cell);
    this.showPlacing(def, a.x, a.y, rot);
  }

  private showPlacing(def: BuildingDef, x: number, y: number, rot: Rotation) {
    const p = this.placing;
    this.placing = { x, y, rot, grabX: p?.grabX ?? 0, grabY: p?.grabY ?? 0, moved: p?.moved ?? false };
    const ok = this.world.checkBuilding(def, x, y, rot) === null;
    const f = footprint(def, rot);
    this.view.setGridFocus(x + f.w / 2, y + f.h / 2, Math.max(f.w, f.h) / 2 + 5);
    this.view.setPlaceModel({ def, x, y, rot, ok });
    this.view.setGhost(this.ghostFor(def, x, y, rot, ok));
  }

  /** Builds the building being bought where it is drawn (finger: tap on it, or the ✓ button). */
  private buildPlacing() {
    const p = this.placing;
    const def = BUILDING_BY_ID.get(this.ui.tool);
    if (!p || !def) return;
    const err = this.world.placeBuilding(def, p.x, p.y, p.rot);
    if (err) {
      this.ui.toast(t(err === 'noMoney' ? 'err.noMoney' : err === 'locked' ? 'err.locked' : 'move.bad'));
      return this.showPlacing(def, p.x, p.y, p.rot);
    }
    // Built: the copy goes away (it would cover the new building); the next tap brings another one there.
    this.placing = null;
    this.view.setPlaceModel(null);
    this.view.setGhost(null);
  }

  /**
   * Rotation for placing `def` around `cell`: turned so its entrance (and a ride's exit) faces the nearest path or
   * queue — unless the player turned it by hand. The choice becomes the current rotation, so ⟳ continues from it.
   */
  private placementRot(def: BuildingDef, cell: { x: number; y: number }): Rotation {
    if (this.ui.manualRot || !def.entrance) return this.ui.placeRot;
    let best = this.ui.placeRot;
    let bestScore = Infinity;
    for (let k = 0; k < 4; k++) {
      const rot = ((this.ui.placeRot + k) % 4) as Rotation;
      const a = anchor(def, rot, cell);
      let score = this.world.checkBuilding(def, a.x, a.y, rot) === 'occupied' ? 100 : 0;
      const e = this.world.entranceAt(def, a.x, a.y, rot);
      if (e) score += this.distanceToWalkway(e.x, e.y);
      const ex = this.world.exitAt(def, a.x, a.y, rot);
      if (ex) score += this.distanceToWalkway(ex.x, ex.y) * 0.7;
      if (score < bestScore - 1e-6) {
        bestScore = score;
        best = rot;
      }
    }
    this.ui.placeRot = best;
    return best;
  }

  /** Cells (Manhattan) from (x, y) to the nearest path or queue tile; big if out of the park or under a building. */
  private distanceToWalkway(x: number, y: number): number {
    const w = this.world;
    if (!w.inBounds(x, y)) return 50;
    const R = 8;
    let best = 30;
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const d = Math.abs(dx) + Math.abs(dy);
        if (d >= best || !w.inBounds(x + dx, y + dy)) continue;
        const c = w.cells[w.idx(x + dx, y + dy)];
        if (c === PATH || c === QUEUE) best = d;
      }
    }
    return best + (w.cells[w.idx(x, y)] === BUILDING ? 20 : 0);
  }

  private refreshGhost() {
    const p = this.placing;
    const def = BUILDING_BY_ID.get(this.ui.tool);
    // Turning the building being bought: around its middle (a finger isn't hovering anywhere).
    if (p && def && !this.downMouse) {
      const f = footprint(def, p.rot);
      return this.placeAround(def, { x: p.x + Math.floor(f.w / 2), y: p.y + Math.floor(f.h / 2) });
    }
    if (this.hoverAt) this.updateHover(this.hoverAt.x, this.hoverAt.y);
  }

  private ghostFor(def: BuildingDef, x: number, y: number, rot: Rotation, ok: boolean): Ghost {
    const f = footprint(def, rot);
    const e = this.world.entranceAt(def, x, y, rot);
    const ex = this.world.exitAt(def, x, y, rot);
    return {
      x,
      y,
      w: f.w,
      h: f.h,
      state: ok ? 'ok' : 'bad',
      entrance: e && { ...e, ok: this.view.walkable(e.x, e.y) },
      exit: ex && { ...ex, ok: this.world.isPath(ex.x, ex.y) },
    };
  }

  // ---------- moving buildings (Hay Day style) ----------

  private cancelHold() {
    clearTimeout(this.longPress);
    clearTimeout(this.ringTimer);
    this.ui.hideHoldRing();
  }

  private startMove(b: Building) {
    this.cancelHold();
    if (this.moving) this.endMove();
    this.endCellMove();
    this.ui.hidePanel();
    if (this.ui.tool !== 'pan') this.ui.setTool('pan');
    this.moving = { b, x: b.x, y: b.y, rot: b.rot, origin: { x: b.x, y: b.y, rot: b.rot }, grabX: 0, grabY: 0 };
    this.view.setBuildMode(true);
    this.updateMovePreview();
  }

  private moveTo(x: number, y: number) {
    const m = this.moving;
    if (!m || (m.x === x && m.y === y)) return;
    m.x = x;
    m.y = y;
    this.updateMovePreview();
  }

  private fits(m: Moving): boolean {
    return this.world.checkBuilding(m.b.def, m.x, m.y, m.rot, m.b) === null;
  }

  /** Finger lifted after dragging: a free spot takes the building at once, a blocked one sends it back. */
  private drop() {
    const m = this.moving;
    if (!m) return;
    this.view.setLifted(false);
    if (this.fits(m)) this.commit(m);
    else {
      m.x = m.origin.x;
      m.y = m.origin.y;
      m.rot = m.origin.rot;
      this.ui.toast(t('move.bad'));
      this.updateMovePreview();
    }
  }

  private commit(m: Moving) {
    const same = m.x === m.b.x && m.y === m.b.y && m.rot === m.b.rot;
    if (!same && this.world.moveBuilding(m.b, m.x, m.y, m.rot)) return;
    m.origin = { x: m.x, y: m.y, rot: m.rot };
    this.updateMovePreview();
  }

  /** Turns the selected building around its center (placed right away if it fits), or the selected bin / lamp / bench. */
  private rotateMove() {
    const c = this.cellMoving;
    if (c && c.kind !== 'tile') {
      this.world.rotateItem(c.kind, c.from);
      this.updateCellPreview();
      return;
    }
    const m = this.moving;
    if (!m) return;
    const before = footprint(m.b.def, m.rot);
    m.rot = ((m.rot + 1) % 4) as Rotation;
    const after = footprint(m.b.def, m.rot);
    m.x += Math.floor((before.w - after.w) / 2);
    m.y += Math.floor((before.h - after.h) / 2);
    if (this.fits(m)) this.commit(m);
    else this.updateMovePreview();
  }

  private updateMovePreview() {
    const m = this.moving;
    if (!m) return;
    const ok = this.fits(m);
    const f = footprint(m.b.def, m.rot);
    this.view.setGridFocus(m.x + f.w / 2, m.y + f.h / 2, Math.max(f.w, f.h) / 2 + 5);
    this.view.setMovePreview({ id: m.b.id, x: m.x, y: m.y, rot: m.rot });
    this.view.setGhost(this.ghostFor(m.b.def, m.x, m.y, m.rot, ok));
    this.ui.setMoveState(true, ok, Math.floor(m.b.def.cost * REFUND_RATE));
  }

  /** The trash button over a lifted building / tile / item: demolish it where it stands (half the price back). */
  private deleteMoving() {
    const c = this.cellMoving;
    if (c) {
      this.endCellMove();
      if (c.kind !== 'tile') this.world.removeItem(c.kind, c.from);
      else {
        // The tile goes with whatever stands on it (demolishing takes the items first, then the path).
        const x = c.from % this.world.size;
        const y = Math.floor(c.from / this.world.size);
        for (let k = 0; k < 4 && this.world.cells[c.from] !== EMPTY; k++) this.world.bulldoze(x, y);
      }
      return;
    }
    const m = this.moving;
    if (!m) return;
    const { x, y } = m.b;
    this.endMove();
    this.world.bulldoze(x, y);
  }

  // ---------- moving path tiles and bins / lamps / benches (hold, drag, let go) ----------

  /** Remembers how far the finger is from the lifted thing's cell center on screen, to keep that offset while dragging. */
  private grabCell(x: number, y: number) {
    const c = this.cellMoving;
    if (!c) return;
    const p = this.view.project(c.x + 0.5, 0, c.y + 0.5);
    const r = this.view.canvas.getBoundingClientRect();
    this.cellGrab = { x: x - r.left - p.x, y: y - r.top - p.y };
  }

  private startCellMove(kind: PathItem | 'tile', cell: { x: number; y: number }) {
    this.cancelHold();
    this.endMove();
    this.endCellMove();
    this.ui.hidePanel();
    this.cellMoving = { kind, from: this.world.idx(cell.x, cell.y), x: cell.x, y: cell.y };
    this.view.setBuildMode(true);
    this.updateCellPreview();
  }

  /** Whether the lifted tile / item can be put down where it is drawn now (back on its own cell is fine). */
  private cellFits(c: CellMoving): boolean {
    const w = this.world;
    if (!w.inBounds(c.x, c.y)) return false;
    const to = w.idx(c.x, c.y);
    if (to === c.from) return true;
    return c.kind === 'tile' ? w.cells[to] === EMPTY : w.canPutItem(c.kind, to);
  }

  private updateCellPreview() {
    const c = this.cellMoving;
    if (!c) return;
    const ok = this.cellFits(c);
    this.view.setGridFocus(c.x + 0.5, c.y + 0.5, 5);
    this.view.setGhost({ x: c.x, y: c.y, w: 1, h: 1, state: ok ? 'ok' : 'bad' });
    this.view.setCellCarry(c);
    const cost =
      c.kind === 'bin' ? BIN_COST : c.kind === 'lamp' ? LAMP_COST : c.kind === 'bench' ? BENCH_COST : this.world.cells[c.from] === QUEUE ? QUEUE_COST : (PATH_COSTS[this.world.surface[c.from] as 0 | 1 | 2] ?? PATH_COSTS[0]);
    // Bins, lamps and benches turn (to another side / corner of the tile); a bare tile has nothing to turn.
    // A path / queue tile is refunded in full; items give back part of their price.
    this.ui.setMoveState(true, ok, c.kind === 'tile' ? cost : Math.floor(cost * REFUND_RATE), c.kind !== 'tile');
  }

  /** Finger lifted: a fitting cell takes the tile / item at once (it stays selected), a blocked one sends it back. */
  private dropCell() {
    const c = this.cellMoving;
    if (!c) return;
    this.view.setLifted(false);
    const to = this.world.idx(c.x, c.y);
    if (to !== c.from) {
      const done = this.cellFits(c) && (c.kind === 'tile' ? this.world.moveTile(c.from, to) : this.world.moveItem(c.kind, c.from, to));
      if (done) c.from = to;
      else {
        c.x = c.from % this.world.size;
        c.y = Math.floor(c.from / this.world.size);
        this.ui.toast(t('move.bad'));
      }
    }
    this.updateCellPreview();
  }

  private endCellMove() {
    if (!this.cellMoving) return;
    this.cellMoving = null;
    this.view.setCellCarry(null);
    this.view.setLifted(false);
    this.view.setGhost(null);
    this.view.setBuildMode(this.ui.tool !== 'pan' || !!this.moving);
    this.ui.setMoveState(false, false);
  }

  /** Deselects the building; a position that doesn't fit (after a turn) is undone. */
  private endMove() {
    const m = this.moving;
    if (!m) return;
    this.moving = null;
    this.view.setLifted(false);
    this.view.setMovePreview(null);
    this.view.setGhost(null);
    this.view.setBuildMode(this.ui.tool !== 'pan');
    this.ui.setMoveState(false, false);
  }
}

/** Top-left cell of a building centered on the pointer's cell. */
function anchor(def: BuildingDef, rot: Rotation, cell: { x: number; y: number }) {
  const f = footprint(def, rot);
  return { x: cell.x - Math.floor((f.w - 1) / 2), y: cell.y - Math.floor((f.h - 1) / 2) };
}
