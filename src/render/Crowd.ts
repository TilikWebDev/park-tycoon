import * as THREE from 'three';
import { footprint } from '../game/buildings';
import { GRID_SIZE } from '../game/config';
import {
  ARRIVE_TOTAL,
  ARRIVE_WALK,
  BOOTH_X,
  BOOTH_Z,
  boothSide,
  DEPART_TIME,
  GATE_Z,
  LANE_X,
  PAY_TIME,
  PAY_X,
  ROAD_END_Z,
} from '../game/gate';
import { ENTER_TIME, EXIT_TIME, type Guest, type Simulation, type Worker } from '../game/Simulation';
import type { Building, World } from '../game/World';
import { toonMaterial, type Model } from './models';

const MAX = 3000;
/** Adult body measures (world units, feet at 0). A sitting person's hips are at the seat anchor. */
const HIP = 0.22;
const SHOULDER = 0.405;
const NECK = 0.42;
const PATH_TOP = 0.05;
/** Children: smaller body, relatively bigger head. */
const KID_SCALE = 0.64;
const KID_HEAD = 1.22;

type Limb = 'legL' | 'legR' | 'armL' | 'armR';
/**
 * body: fixed to the body (limbs swing around their pivot); head: scaled around the neck; balloon: sways in the hand;
 * broom: held in the right hand, swept side to side.
 */
type Group = 'body' | 'head' | 'balloon' | 'broom';

/** What a person looks like. Guests and workers both map to it. */
interface Look {
  kid: boolean;
  shirt: number;
  pants: number;
  skin: number;
  hair: number;
  shoes: number;
  /** 0 short hair, 1 long hair, 2 bald, 3 cap. */
  hairStyle: number;
  cap: number;
  /** 0 = none. */
  balloon: number;
  /** Janitors carry a broom. */
  broom?: boolean;
}

interface PartDef {
  geo: THREE.BufferGeometry;
  color: (l: Look) => number;
  group: Group;
  /** Pivot: body/limb parts in body space; head parts at the neck; the balloon in the right hand. */
  at: [number, number, number];
  limb?: Limb;
  show?: (l: Look) => boolean;
}

/** Box with its origin moved: geometry is offset from the part's pivot. */
const box = (w: number, h: number, d: number, ox = 0, oy = 0, oz = 0) => new THREE.BoxGeometry(w, h, d).translate(ox, oy, oz);

const EYES = 0x1b1b1b;
const STRING = 0xeeeeee;

const PARTS: PartDef[] = [
  // Legs and shoes swing from the hip.
  { geo: box(0.07, 0.19, 0.08, 0, -0.095, 0), color: (l) => l.pants, group: 'body', at: [-0.05, HIP, 0], limb: 'legL' },
  { geo: box(0.07, 0.19, 0.08, 0, -0.095, 0), color: (l) => l.pants, group: 'body', at: [0.05, HIP, 0], limb: 'legR' },
  { geo: box(0.075, 0.035, 0.11, 0, -0.2025, 0.015), color: (l) => l.shoes, group: 'body', at: [-0.05, HIP, 0], limb: 'legL' },
  { geo: box(0.075, 0.035, 0.11, 0, -0.2025, 0.015), color: (l) => l.shoes, group: 'body', at: [0.05, HIP, 0], limb: 'legR' },
  // Torso with a waistband in the pants color.
  { geo: box(0.2, 0.2, 0.12, 0, 0.1, 0), color: (l) => l.shirt, group: 'body', at: [0, HIP, 0] },
  { geo: box(0.205, 0.03, 0.125, 0, 0.015, 0), color: (l) => l.pants, group: 'body', at: [0, HIP, 0] },
  // Sleeves and hands swing from the shoulder.
  { geo: box(0.055, 0.12, 0.065, 0, -0.06, 0), color: (l) => l.shirt, group: 'body', at: [-0.13, SHOULDER, 0], limb: 'armL' },
  { geo: box(0.055, 0.12, 0.065, 0, -0.06, 0), color: (l) => l.shirt, group: 'body', at: [0.13, SHOULDER, 0], limb: 'armR' },
  { geo: box(0.045, 0.065, 0.05, 0, -0.1525, 0), color: (l) => l.skin, group: 'body', at: [-0.13, SHOULDER, 0], limb: 'armL' },
  { geo: box(0.045, 0.065, 0.05, 0, -0.1525, 0), color: (l) => l.skin, group: 'body', at: [0.13, SHOULDER, 0], limb: 'armR' },
  // Head, eyes, hair styles and cap, scaled around the neck.
  { geo: box(0.17, 0.17, 0.17, 0, 0.095, 0), color: (l) => l.skin, group: 'head', at: [0, NECK, 0] },
  { geo: box(0.026, 0.036, 0.01, -0.042, 0.1, 0.087), color: () => EYES, group: 'head', at: [0, NECK, 0] },
  { geo: box(0.026, 0.036, 0.01, 0.042, 0.1, 0.087), color: () => EYES, group: 'head', at: [0, NECK, 0] },
  { geo: box(0.18, 0.045, 0.18, 0, 0.19, -0.005), color: (l) => l.hair, group: 'head', at: [0, NECK, 0], show: (l) => l.hairStyle < 2 },
  { geo: box(0.18, 0.1, 0.04, 0, 0.14, -0.075), color: (l) => l.hair, group: 'head', at: [0, NECK, 0], show: (l) => l.hairStyle === 0 },
  { geo: box(0.19, 0.24, 0.05, 0, 0.08, -0.08), color: (l) => l.hair, group: 'head', at: [0, NECK, 0], show: (l) => l.hairStyle === 1 },
  { geo: box(0.186, 0.055, 0.186, 0, 0.2, 0), color: (l) => l.cap, group: 'head', at: [0, NECK, 0], show: (l) => l.hairStyle === 3 },
  { geo: box(0.16, 0.016, 0.09, 0, 0.18, 0.125), color: (l) => l.cap, group: 'head', at: [0, NECK, 0], show: (l) => l.hairStyle === 3 },
  // Janitor's broom in the right hand, leaning forward to the ground.
  { geo: box(0.022, 0.48, 0.022, 0, -0.1, 0).rotateX(-0.5), color: () => 0x8b5a2b, group: 'broom', at: [0.13, SHOULDER - 0.15, 0.03], show: (l) => !!l.broom },
  { geo: box(0.15, 0.05, 0.07, 0, -0.34, 0).rotateX(-0.5), color: () => 0xd9b44a, group: 'broom', at: [0.13, SHOULDER - 0.15, 0.03], show: (l) => !!l.broom },
  // Balloon on a string from the right hand.
  { geo: box(0.008, 0.5, 0.008, 0, 0.25, 0), color: () => STRING, group: 'balloon', at: [0.14, 0.25, 0.04], show: (l) => !!l.balloon },
  { geo: new THREE.IcosahedronGeometry(0.1, 1).scale(1, 1.15, 1).translate(0, 0.6, 0), color: (l) => l.balloon, group: 'balloon', at: [0.14, 0.25, 0.04], show: (l) => !!l.balloon },
];

/** One person to draw: where, facing, and the swing of each limb (radians around the hip/shoulder, + = backwards). */
interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  limbs: Record<Limb, number>;
  bob: number;
  sway: number;
  visible: boolean;
}

const SKINS = [0xf5d0b0, 0xe8b48f, 0xc68c63, 0x9a6440];

/**
 * Draws people as little pixel figures (instanced boxes per body part):
 * - guests walk the paths; entering a building they walk path cell → gate → walkway → seat (or counter),
 *   ride along with the seat, and walk back out;
 * - workers stand at buildings: ride operators wave guests in while boarding and hold the lever during
 *   the session, vendors hand over orders while someone is served.
 */
export class Crowd {
  private readonly parts: { mesh: THREE.InstancedMesh; def: PartDef }[] = [];
  private readonly yaws = new Map<number, number>();
  private readonly base = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly out = new THREE.Matrix4();
  private readonly zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly color = new THREE.Color();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly fwd = new THREE.Vector3();
  private readonly pos = { x: 0, y: 0 };
  private readonly pose: Pose = { x: 0, y: 0, z: 0, yaw: 0, limbs: { legL: 0, legR: 0, armL: 0, armR: 0 }, bob: 0, sway: 0, visible: true };
  private readonly route = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  private readonly staffLook: Look = { kid: false, shirt: 0, pants: 0x2c3e50, skin: 0, hair: 0x2b1d14, shoes: 0x1b1b1b, hairStyle: 3, cap: 0xffffff, balloon: 0 };
  private count = 0;

  constructor(
    scene: THREE.Scene,
    private readonly world: World,
    private readonly sim: Simulation,
    private readonly models: Map<number, Model>,
  ) {
    for (const def of PARTS) {
      const mesh = new THREE.InstancedMesh(def.geo, toonMaterial(0xffffff), MAX);
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.setColorAt(0, this.color.set(0xffffff));
      scene.add(mesh);
      this.parts.push({ mesh, def });
    }
  }

  update(time: number): void {
    this.count = 0;
    for (const g of this.sim.guests) {
      const p = this.guestPose(g, time);
      if (p.visible) this.draw(p, g);
    }
    for (const [id, model] of this.models) {
      const b = this.world.buildings.get(id);
      if (!b || !model.staff) continue;
      model.staff.forEach((a, i) => this.draw(this.staffPose(b, a, i, time), this.lookOf(b, i)));
    }
    for (const side of [-1, 1] as const) this.draw(this.cashierPose(side, time), this.cashierLook(side));
    for (const w of this.sim.workers) this.draw(this.workerPose(w, time), this.janitor);
    for (const { mesh } of this.parts) {
      mesh.count = this.count;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private draw(p: Pose, look: Look): void {
    if (this.count >= MAX) return;
    const n = this.count++;
    const scale = look.kid ? KID_SCALE : 1;
    const head = look.kid ? KID_HEAD : 1;
    this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.yaw);
    this.base.compose(this.v.set(p.x, p.y, p.z), this.q, this.s.set(scale, scale, scale));
    for (const { mesh, def } of this.parts) {
      if (def.show && !def.show(look)) {
        mesh.setMatrixAt(n, this.zero);
        continue;
      }
      const [ax, ay, az] = def.at;
      if (def.group === 'head') this.local.makeScale(head, head, head).setPosition(ax, ay + p.bob, az);
      else if (def.group === 'balloon') this.local.makeRotationZ(p.sway).setPosition(ax, ay + p.bob, az);
      else if (def.group === 'broom') this.local.makeRotationY(p.sway).setPosition(ax, ay + p.bob, az);
      else this.local.makeRotationX(def.limb ? p.limbs[def.limb] : 0).setPosition(ax, ay + p.bob, az);
      this.out.multiplyMatrices(this.base, this.local);
      mesh.setMatrixAt(n, this.out);
      mesh.setColorAt(n, this.color.set(def.color(look)));
    }
  }

  private setLimbs(p: Pose, legL: number, legR: number, armL: number, armR: number): void {
    p.limbs.legL = legL;
    p.limbs.legR = legR;
    p.limbs.armL = armL;
    p.limbs.armR = armR;
  }

  private walking(p: Pose, g: Guest, time: number): void {
    const phase = time * (g.kid ? 14 : 11) * g.speed + g.id;
    const s = Math.sin(phase) * 0.6;
    // A balloon holder keeps the right arm up.
    this.setLimbs(p, s, -s, -s * 0.8, g.balloon ? -0.5 : s * 0.8);
    p.bob = Math.abs(Math.sin(phase)) * 0.02;
  }

  // ---------- guests ----------

  private guestPose(g: Guest, time: number): Pose {
    const p = this.pose;
    p.visible = true;
    p.bob = 0;
    p.sway = Math.sin(time * 1.7 + g.id) * 0.12;
    this.setLimbs(p, 0, 0, 0, g.balloon ? -0.5 : 0);
    if (g.state === 'arriving' || g.state === 'departing') {
      this.outside(g, p, time);
      return p;
    }
    const b = g.target !== null ? this.world.buildings.get(g.target) : undefined;
    const model = b ? this.models.get(b.id) : undefined;

    if (b && model && (g.state === 'entering' || g.state === 'inside' || g.state === 'exiting')) {
      this.inBuilding(g, b, model, p, time);
      return p;
    }
    if (b && g.state === 'queuing') {
      this.inQueue(g, b, p, time);
      return p;
    }

    this.sim.position(g, this.pos);
    p.x = this.pos.x;
    p.z = this.pos.y;
    p.y = PATH_TOP;
    if (g.next !== g.cell) {
      const dx = (g.next % GRID_SIZE) - (g.cell % GRID_SIZE);
      const dz = Math.floor(g.next / GRID_SIZE) - Math.floor(g.cell / GRID_SIZE);
      this.yaws.set(g.id, Math.atan2(dx, dz));
      this.walking(p, g, time);
    }
    p.yaw = this.yaws.get(g.id) ?? 0;
    return p;
  }

  private readonly queuePts: THREE.Vector3[] = [];
  private readonly lastQ = new Map<number, number>();

  private cellCenter(i: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set((i % GRID_SIZE) + 0.5, PATH_TOP, Math.floor(i / GRID_SIZE) + 0.5);
  }

  /**
   * Standing in line: the line runs from the entrance cell along the queue tiles to the cell the guest joined from;
   * `qDist` is how far along it the guest is. Guests face the entrance and step forward as the line moves.
   */
  private inQueue(g: Guest, b: Building, p: Pose, time: number): void {
    const chain = this.world.queueChain(b);
    const pts = this.queuePts;
    while (pts.length < chain.length + 2) pts.push(new THREE.Vector3());
    let n = 0;
    for (const c of chain) this.cellCenter(c, pts[n++]);
    if (!chain.length || chain[chain.length - 1] !== g.cell) this.cellCenter(g.cell, pts[n++]);
    if (n === 1) {
      // A bare entrance: the line grows straight out from the building.
      const f = footprint(b.def, b.rot);
      const dx = pts[0].x - (b.x + f.w / 2);
      const dz = pts[0].z - (b.y + f.h / 2);
      const horizontal = Math.abs(dx) > Math.abs(dz);
      pts[n++].set(pts[0].x + (horizontal ? Math.sign(dx) : 0), PATH_TOP, pts[0].z + (horizontal ? 0 : Math.sign(dz)));
    }
    // Point at distance qDist along the line (past its end: keep going in the last direction).
    let d = g.qDist;
    let i = 0;
    for (; i < n - 2; i++) {
      const seg = pts[i].distanceTo(pts[i + 1]);
      if (d <= seg) break;
      d -= seg;
    }
    const a = pts[i];
    const c = pts[i + 1];
    const seg = a.distanceTo(c) || 1;
    const t = d / seg;
    const ux = (c.x - a.x) / seg;
    const uz = (c.z - a.z) / seg;
    p.x = a.x + (c.x - a.x) * t - uz * g.offX * 0.35;
    p.y = PATH_TOP;
    p.z = a.z + (c.z - a.z) * t + ux * g.offX * 0.35;
    p.yaw = Math.atan2(-ux, -uz); // towards the entrance
    this.yaws.set(g.id, p.yaw);
    const moving = Math.abs((this.lastQ.get(g.id) ?? g.qDist) - g.qDist) > 1e-4;
    this.lastQ.set(g.id, g.qDist);
    if (moving) this.walking(p, g, time);
  }

  /** Entering / inside / exiting along the route: path cell → gate → walkway end → seat (or counter). */
  private inBuilding(g: Guest, b: Building, model: Model, p: Pose, time: number): void {
    // In through the entrance; rides with an exit let riders out through the exit gate onto the exit cell.
    const viaExit = g.state === 'exiting' && !!model.exitGate;
    const at = viaExit ? this.world.exitAt(b.def, b.x, b.y, b.rot) : this.world.entranceAt(b.def, b.x, b.y, b.rot);
    const cell = at
      ? this.route[0].set(at.x + 0.5, PATH_TOP, at.y + 0.5)
      : this.route[0].set((g.cell % GRID_SIZE) + 0.5, PATH_TOP, Math.floor(g.cell / GRID_SIZE) + 0.5);
    const gateObj = viaExit ? model.exitGate : model.gate;
    const walkObj = viaExit ? model.exitWalkEnd : model.walkEnd;
    const gate = gateObj ? gateObj.getWorldPosition(this.route[1]) : this.route[1].copy(cell);
    gate.y = PATH_TOP;
    const route: THREE.Vector3[] = [cell, gate];
    let seatYaw = 0;
    let sitting = false;

    if (model.seats?.length) {
      const walkEnd = walkObj ? walkObj.getWorldPosition(this.route[2]) : this.route[2].copy(gate);
      walkEnd.y = PATH_TOP;
      const a = model.seats[g.slot % model.seats.length];
      const seat = a.getWorldPosition(this.route[3]);
      seat.y -= HIP * (g.kid ? KID_SCALE : 1);
      a.getWorldQuaternion(this.q);
      this.fwd.set(0, 0, 1).applyQuaternion(this.q);
      seatYaw = Math.atan2(this.fwd.x, this.fwd.z);
      sitting = !!model.sitting;
      route.push(walkEnd, seat);
    } else if (model.hidden) {
      const walkEnd = walkObj ? walkObj.getWorldPosition(this.route[2]) : this.route[2].copy(gate);
      walkEnd.y = PATH_TOP;
      route.push(walkEnd);
      seatYaw = Math.atan2(walkEnd.x - gate.x, walkEnd.z - gate.z);
    } else {
      // Counter: stand just outside the gate, side by side with the other customers, facing the vendor.
      let nx = cell.x - gate.x;
      let nz = cell.z - gate.z;
      const len = Math.hypot(nx, nz) || 1;
      nx /= len;
      nz /= len;
      const lateral = (g.slot - (b.def.capacity - 1) / 2) * 0.22;
      route[1].set(gate.x + nx * 0.16 - nz * lateral, PATH_TOP, gate.z + nz * 0.16 + nx * lateral);
      seatYaw = Math.atan2(-nx, -nz);
    }

    const last = route[route.length - 1];
    if (g.state === 'inside') {
      p.x = last.x;
      p.y = last.y;
      p.z = last.z;
      p.yaw = seatYaw;
      p.visible = !model.hidden;
      if (sitting) this.setLimbs(p, -Math.PI / 2, -Math.PI / 2, -0.5, g.balloon ? -1.2 : -0.5);
      else if (!model.seats?.length) this.setLimbs(p, 0, 0, -0.4, -0.9 + Math.sin(time * 5 + g.id) * 0.25); // reaching for the order
      return;
    }

    // 0 = on the path cell, 1 = at the end of the route.
    const k = g.state === 'entering' ? 1 - Math.max(0, g.timer) / ENTER_TIME : Math.max(0, g.timer) / EXIT_TIME;
    let total = 0;
    for (let i = 1; i < route.length; i++) total += route[i].distanceTo(route[i - 1]);
    let d = k * total;
    let i = 1;
    for (; i < route.length - 1; i++) {
      const seg = route[i].distanceTo(route[i - 1]);
      if (d <= seg) break;
      d -= seg;
    }
    const from = route[i - 1];
    const to = route[i];
    const seg = from.distanceTo(to) || 1;
    const t = Math.min(1, d / seg);
    p.x = from.x + (to.x - from.x) * t;
    p.y = from.y + (to.y - from.y) * t;
    p.z = from.z + (to.z - from.z) * t;
    const dir = g.state === 'entering' ? 1 : -1;
    p.yaw = seg > 0.01 ? Math.atan2((to.x - from.x) * dir, (to.z - from.z) * dir) : seatYaw;
    this.yaws.set(g.id, p.yaw);
    this.walking(p, g, time);
    p.visible = !(model.hidden && k > 0.92);
  }

  // ---------- outside the park: road, ticket booth, gate ----------

  /** Arriving: road → booth window (pays, hand forward) → gate → first path cell. Departing: gate → down the road. */
  private outside(g: Guest, p: Pose, time: number): void {
    const side = boothSide(g.id);
    const road = this.route[0].set(LANE_X + side * 0.3, PATH_TOP, ROAD_END_Z);
    const booth = this.route[1].set(LANE_X + side * PAY_X, PATH_TOP, BOOTH_Z);
    const inside = this.route[2].set(LANE_X + g.offX * 0.5, PATH_TOP, GATE_Z - 0.5);
    let from: THREE.Vector3;
    let to: THREE.Vector3;
    let t: number;
    if (g.state === 'departing') {
      road.x = LANE_X - side * 0.3;
      [from, to, t] = [inside, road, g.timer / DEPART_TIME];
    } else if (g.timer < ARRIVE_WALK) {
      [from, to, t] = [road, booth, g.timer / ARRIVE_WALK];
    } else if (g.timer < ARRIVE_WALK + PAY_TIME) {
      // At the window: facing the booth, handing over the money.
      p.x = booth.x;
      p.y = PATH_TOP;
      p.z = booth.z;
      p.yaw = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.setLimbs(p, 0, 0, g.balloon ? -0.5 : 0, -1.3 + Math.sin(time * 6 + g.id) * 0.2);
      return;
    } else {
      [from, to, t] = [booth, inside, (g.timer - ARRIVE_WALK - PAY_TIME) / (ARRIVE_TOTAL - ARRIVE_WALK - PAY_TIME)];
    }
    t = Math.min(1, Math.max(0, t));
    p.x = from.x + (to.x - from.x) * t;
    p.y = PATH_TOP;
    p.z = from.z + (to.z - from.z) * t;
    p.yaw = Math.atan2(to.x - from.x, to.z - from.z);
    this.walking(p, g, time);
  }

  private readonly janitor: Look = { kid: false, shirt: 0x2e8b57, pants: 0x1f3a2a, skin: SKINS[1], hair: 0x2b1d14, shoes: 0x1b1b1b, hairStyle: 3, cap: 0x3cb371, balloon: 0, broom: true };
  private readonly wPos = { x: 0, y: 0 };

  /** Janitor walking the paths with a broom, or sweeping on the spot. */
  private workerPose(w: Worker, time: number): Pose {
    const p = this.pose;
    this.sim.workerPosition(w, this.wPos);
    p.x = this.wPos.x;
    p.y = PATH_TOP;
    p.z = this.wPos.y;
    p.visible = true;
    p.bob = 0;
    p.sway = 0;
    this.setLimbs(p, 0, 0, 0, -0.35);
    if (w.next !== w.cell) {
      const dx = (w.next % GRID_SIZE) - (w.cell % GRID_SIZE);
      const dz = Math.floor(w.next / GRID_SIZE) - Math.floor(w.cell / GRID_SIZE);
      this.yaws.set(-w.id, Math.atan2(dx, dz));
      const s = Math.sin(time * 11 * w.speed + w.id) * 0.6;
      this.setLimbs(p, s, -s, -s * 0.8, -0.35);
      p.bob = Math.abs(Math.sin(time * 11 * w.speed + w.id)) * 0.02;
    } else if (w.sweep > 0) {
      const s = Math.sin(time * 9 + w.id);
      this.setLimbs(p, 0, 0, -0.9 + s * 0.2, -0.7 - s * 0.2);
      p.sway = s * 0.6;
    }
    p.yaw = this.yaws.get(-w.id) ?? 0;
    return p;
  }

  private readonly cashier: Look = { kid: false, shirt: 0xc0392b, pants: 0x2c3e50, skin: SKINS[1], hair: 0x2b1d14, shoes: 0x1b1b1b, hairStyle: 3, cap: 0xffffff, balloon: 0 };

  private cashierLook(side: -1 | 1): Look {
    this.cashier.skin = SKINS[side > 0 ? 0 : 2];
    return this.cashier;
  }

  /** Cashier inside the booth, facing the window; hands over a ticket while a guest pays. */
  private cashierPose(side: -1 | 1, time: number): Pose {
    const p = this.pose;
    p.x = LANE_X + side * (BOOTH_X + 0.05);
    p.y = PATH_TOP;
    p.z = BOOTH_Z;
    p.yaw = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    p.visible = true;
    p.bob = 0;
    p.sway = 0;
    const serving = this.sim.guests.some(
      (g) => g.state === 'arriving' && boothSide(g.id) === side && g.timer >= ARRIVE_WALK && g.timer < ARRIVE_WALK + PAY_TIME,
    );
    if (serving) {
      const s = Math.sin(time * 6 + side);
      this.setLimbs(p, 0, 0, -0.4, -1.3 - s * 0.3);
    } else {
      this.setLimbs(p, 0, 0, Math.sin(time * 1.5) * 0.06, -Math.sin(time * 1.5) * 0.06);
      p.yaw += Math.sin(time * 0.5 + side) * 0.3;
    }
    return p;
  }

  // ---------- staff ----------

  private lookOf(b: Building, i: number): Look {
    const l = this.staffLook;
    l.shirt = b.def.color;
    l.skin = SKINS[(b.id * 7 + i * 3) % SKINS.length];
    return l;
  }

  private staffPose(b: Building, a: THREE.Object3D, i: number, time: number): Pose {
    const p = this.pose;
    a.getWorldPosition(this.v);
    a.getWorldQuaternion(this.q);
    this.fwd.set(0, 0, 1).applyQuaternion(this.q);
    p.x = this.v.x;
    p.y = Math.max(PATH_TOP, this.v.y);
    p.z = this.v.z;
    p.yaw = Math.atan2(this.fwd.x, this.fwd.z);
    p.visible = true;
    p.bob = 0;
    p.sway = 0;
    const phase = b.id * 1.7 + i;
    const idleArm = Math.sin(time * 1.5 + phase) * 0.06;
    this.setLimbs(p, 0, 0, idleArm, -idleArm);

    let served = false;
    let boarding = false;
    for (const id of b.slots) {
      if (!id) continue;
      const g = this.sim.guest(id);
      if (g?.state === 'inside') served = true;
      if (g?.state === 'entering' || g?.state === 'exiting') boarding = true;
    }

    if (b.def.category === 'ride') {
      if (b.phase === 'running' || b.phase === 'testing') {
        // Hand on the control lever, a small push now and then.
        this.setLimbs(p, 0, 0, idleArm, -1.25 + Math.max(0, Math.sin(time * 2 + phase)) * 0.2);
      } else if (boarding || b.phase === 'unloading') {
        // Waving guests in / out.
        this.setLimbs(p, 0, 0, idleArm, -2.7 + Math.sin(time * 9 + phase) * 0.35);
      } else {
        p.yaw += Math.sin(time * 0.6 + phase) * 0.35; // looking around for guests
      }
    } else if (served) {
      // Serving: both hands forward, passing the order over the counter.
      const s = Math.sin(time * 6 + phase);
      this.setLimbs(p, 0, 0, -1.1 + s * 0.25, -1.3 - s * 0.3);
    } else {
      p.yaw += Math.sin(time * 0.6 + phase) * 0.35;
    }
    return p;
  }
}
