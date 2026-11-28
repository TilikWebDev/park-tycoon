import * as THREE from 'three';
import { BUILDING_BY_ID, footprint, type BuildingDef, type Rotation } from '../game/buildings';
import { BUILDING, EMPTY, PATH, QUEUE, type Building, type World } from '../game/World';
import { t } from '../i18n';
import type { Ghost, ParkView } from '../render/ParkView';
import type { Ui } from '../ui/Ui';

type Mode = 'none' | 'pan' | 'paint' | 'tap' | 'pinch' | 'drag';

/** Movement in px after which a tap turns into a camera drag. */
const DRAG_THRESHOLD = 8;
/** Holding a building this long (ms) picks it up for moving (Hay Day style); the ring shows after RING_DELAY. */
const LONG_PRESS = 550;
const RING_DELAY = 120;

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
  private downAt = { x: 0, y: 0 };
  private readonly grab = new THREE.Vector3();
  private hasGrab = false;
  private lastPaint: { x: number; y: number } | null = null;
  private noMoneyShown = false;
  private pinch = { dist: 0, midX: 0, midY: 0 };
  private readonly keys = new Set<string>();
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private longPress = 0;
  private ringTimer = 0;
  private moving: Moving | null = null;

  constructor(
    private readonly view: ParkView,
    private readonly world: World,
    private readonly ui: Ui,
  ) {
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
      if (tool !== 'pan') this.endMove();
      this.view.setGhost(null);
      this.view.setBuildMode(tool !== 'pan' || !!this.moving);
    });
    ui.onCommand((cmd, b) => {
      if (cmd === 'move' && b) this.startMove(b);
      else if (cmd === 'rotateMove') this.rotateMove();
      else if (cmd === 'finishMove') this.endMove();
      else if (cmd === 'rotatePlacement') this.refreshGhost();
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
      if (right || forward) rig.panLocal(right, forward);
    }
    const m = this.moving;
    this.ui.frame(m ? this.view.buildingAnchor({ id: m.b.id, x: m.x, y: m.y, rot: m.rot, def: m.b.def }) : null);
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
    if (this.pointers.size === 2) {
      this.mode = 'pinch';
      this.pinch = this.pinchState();
      return;
    }
    if (this.pointers.size > 2) return;
    this.downAt = { x: e.clientX, y: e.clientY };
    if (e.button === 1 || e.button === 2) return this.startPan(e.clientX, e.clientY);

    const cell = this.view.pickCell(e.clientX, e.clientY);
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
    if (['path', 'queue', 'bin', 'seat', 'light', 'bulldoze'].includes(this.ui.tool)) {
      this.mode = 'paint';
      this.lastPaint = null;
      this.noMoneyShown = false;
      this.paintAt(e.clientX, e.clientY);
      return;
    }
    this.mode = 'tap';
    const b = cell && this.ui.tool === 'pan' ? this.world.buildingAt(cell.x, cell.y) : undefined;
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
    }
  };

  private onMove = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    if (e.pointerType === 'mouse' && !p) this.updateHover(e.clientX, e.clientY);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    switch (this.mode) {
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
      case 'drag': {
        const m = this.moving;
        const cell = this.view.pickCell(e.clientX, e.clientY);
        if (m && cell) this.moveTo(cell.x - m.grabX, cell.y - m.grabY);
        break;
      }
    }
  };

  private onUp = (e: PointerEvent) => {
    this.cancelHold();
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    if (this.mode === 'tap') this.tap(e.clientX, e.clientY);
    else if (this.mode === 'drag') this.drop();
    // After a pinch the remaining finger does nothing until all fingers are lifted.
    this.mode = 'none';
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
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
      if (this.moving) this.rotateMove();
      else if (BUILDING_BY_ID.has(this.ui.tool)) {
        this.ui.rotatePlacement();
        this.refreshGhost();
      }
    } else if (e.code === 'Enter' && this.moving) this.endMove();
    else if (e.code === 'Escape') {
      if (this.moving) this.endMove();
      else this.ui.setTool('pan');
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
    if (p) this.shiftTarget(this.grab.x - p.x, this.grab.z - p.z);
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

  private updatePinch() {
    if (this.pointers.size < 2) return;
    const cur = this.pinchState();
    const prev = this.pinch;
    this.view.rig.zoomBy(prev.dist / cur.dist);
    this.view.rig.update();
    const a = this.view.groundPoint(prev.midX, prev.midY, this.v1);
    const b = this.view.groundPoint(cur.midX, cur.midY, this.v2);
    if (a && b) this.shiftTarget(a.x - b.x, a.z - b.z);
    this.pinch = cur;
  }

  // ---------- tools ----------

  /** Paints path/demolition along the drag, filling the cells between pointer events. */
  private paintAt(x: number, y: number) {
    const cell = this.view.pickCell(x, y);
    if (!cell) return;
    const from = this.lastPaint ?? cell;
    const steps = Math.max(Math.abs(cell.x - from.x), Math.abs(cell.y - from.y));
    for (let i = 0; i <= steps; i++) {
      const k = steps ? i / steps : 0;
      const cx = Math.round(from.x + (cell.x - from.x) * k);
      const cy = Math.round(from.y + (cell.y - from.y) * k);
      if (['path', 'queue', 'bin', 'seat', 'light'].includes(this.ui.tool)) {
        const tool = this.ui.tool;
        const err =
          tool === 'path'
            ? this.world.placePath(cx, cy)
            : tool === 'queue'
              ? this.world.placeQueue(cx, cy)
              : tool === 'bin'
                ? this.world.placeBin(cx, cy)
                : tool === 'seat'
                  ? this.world.placeBench(cx, cy)
                  : this.world.placeLamp(cx, cy);
        if (err === 'noMoney' && !this.noMoneyShown) {
          this.noMoneyShown = true;
          this.ui.toast(t('err.noMoney'));
        }
      } else this.world.bulldoze(cx, cy);
    }
    this.lastPaint = cell;
  }

  private tap(x: number, y: number) {
    const cell = this.view.pickCell(x, y);
    if (!cell) return;
    if (this.moving) {
      // Tap anywhere else finishes moving, like in Hay Day.
      this.endMove();
      return;
    }
    const def = BUILDING_BY_ID.get(this.ui.tool);
    if (!def) {
      // Looking around: a guest under the finger opens the guest window, otherwise the building there.
      const g = this.ui.tool === 'pan' ? this.view.pickGuest(x, y) : null;
      if (g) {
        this.ui.hidePanel();
        this.ui.showGuest(g);
        return;
      }
      const b = this.world.buildingAt(cell.x, cell.y);
      if (b) this.ui.showBuilding(b);
      else this.ui.hidePanel();
      return;
    }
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
    if (!cell || tool === 'pan' || !this.world.inBounds(cell.x, cell.y)) return this.view.setGhost(null);
    if (tool === 'bin' || tool === 'seat' || tool === 'light') {
      const i = this.world.idx(cell.x, cell.y);
      const taken = tool === 'bin' ? this.world.bins : tool === 'seat' ? this.world.benches : this.world.lamps;
      const ok = this.world.cells[i] === PATH && !taken[i];
      return this.view.setGhost({ ...cell, w: 1, h: 1, state: ok ? 'ok' : 'bad' });
    }
    if (tool === 'path' || tool === 'queue') {
      const free = this.world.cells[this.world.idx(cell.x, cell.y)] === EMPTY;
      return this.view.setGhost({ ...cell, w: 1, h: 1, state: free ? 'ok' : 'bad' });
    }
    if (tool === 'bulldoze') {
      const b = this.world.buildingAt(cell.x, cell.y);
      if (!b) return this.view.setGhost({ ...cell, w: 1, h: 1, state: 'demolish' });
      const f = footprint(b.def, b.rot);
      return this.view.setGhost({ x: b.x, y: b.y, w: f.w, h: f.h, state: 'demolish' });
    }
    const def = BUILDING_BY_ID.get(tool);
    if (!def) return this.view.setGhost(null);
    const rot = this.placementRot(def, cell);
    const a = anchor(def, rot, cell);
    this.view.setGhost(this.ghostFor(def, a.x, a.y, rot, this.world.checkBuilding(def, a.x, a.y, rot) === null));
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

  /** Turns the selected building around its center; it is placed right away if it fits there. */
  private rotateMove() {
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
    this.ui.setMoveState(true, ok);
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
