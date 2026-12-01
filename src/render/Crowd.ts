import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import * as THREE from 'three';
import { footprint } from '../game/buildings';
import { GRID_SIZE } from '../game/config';
import {
  ARRIVE_TOTAL,
  ARRIVE_WALK,
  BOOTH_X,
  BOOTH_Z,
  BOOTH_SIDE,
  boothSide,
  DEPART_TIME,
  GATE_Z,
  LANE_X,
  PAY_TIME,
  PAY_X,
  arrivalPath,
  departurePath,
  pathLength,
  type Point3,
} from '../game/gate';
import { BENCH_OFFSET, BENCH_SEAT_Y, ENTERTAIN_RADIUS, LOOSE_BALLOON_LIFE, walkInTime, type Guest, type GuestState, type Simulation, type Worker } from '../game/Simulation';
import { turnOffset, type Building, type PathItem, type World } from '../game/World';
import { toonMaterial, walkU, type Model } from './models';

const MAX = 3000;
/** Adult body measures (world units, feet at 0). A sitting person's hips are at the seat anchor. */
const HIP = 0.25;
const SHOULDER = 0.43;
const NECK = 0.47;
const PATH_TOP = 0.05;
/** A fall when the ground is taken away: how long (s) and how high the little hop at its start is. */
const FALL_TIME = 0.5;
const FALL_HOP = 0.16;
/** A last drawn spot older than this (s) is stale (they were hidden since); unseen riders fall from this high. */
const FALL_FRESH = 0.5;
const FALL_UNSEEN = 0.5;
/** A person's forward axis (local): the walking lean turns around it. */
const FORWARD = new THREE.Vector3(0, 0, 1);
/** Children: smaller body, relatively bigger head. */
const KID_SCALE = 0.64;
/** Walking round a ride's rim: one waypoint every this many radians. */
const RIM_STEP = 0.3;
const KID_HEAD = 1.22;
/**
 * Everyone (guests, staff, mascots) is drawn at this size: an adult is about 0.6 of a cell tall, so rides look big
 * next to people (was 1, ~0.7 of a cell — people looked a bit too big). The measures above are scaled by it.
 */
const PERSON_SCALE = 0.85;
/**
 * Width and depth of the body against its height (1 — as built). v0.55.4: thinner (0.82 → 0.68) with longer legs and
 * a smaller head — slim tycoon-game people rather than chubby chibis.
 */
const SLIM = 0.68;
/** Where on its cell each path item stands (unturned), as ParkView draws them: a vandal faces it. */
const ITEM_SPOT: Record<PathItem, [number, number]> = { bin: [0.34, -0.34], lamp: [0.38, 0.38], bench: [BENCH_OFFSET, 0] };
/** Walking back out of a line: the side of it they pass the others on, and how far (cells) they ease in and out. */
const OUT_SIDE = 0.26;
const OUT_BLEND = 0.6;
/**
 * On the paths a change of state (walking → in line, in line → walking back out, …) can move the drawn guest by a
 * fraction of a cell at once; instead the old spot fades into the new one over EASE_TIME seconds. Bigger moves
 * (EASE_MAX cells and more) are real jumps and are not eased.
 */
const EASED_STATES = new Set<GuestState>(['idle', 'walking', 'queuing', 'unqueuing', 'leaving', 'dancing']);
const EASE_TIME = 0.25;
const EASE_MAX = 1.2;
/** Head size of people (hair and caps with it) relative to the body: a little smaller than the old chibi heads. */
const HEAD_SCALE = 0.55;

/** Overall size of a person: children smaller, everyone scaled by PERSON_SCALE. */
/** Teenagers: between kids and adults. */
const TEEN_SCALE = 0.86;
const TEEN_HEAD = 1.08;
const bodyScale = (kid: boolean | undefined, teen?: boolean) => (kid ? KID_SCALE : teen ? TEEN_SCALE : 1) * PERSON_SCALE;

type Limb = 'legL' | 'legR' | 'armL' | 'armR';
/**
 * body: fixed to the body (limbs swing around their pivot); head: scaled around the neck; balloon: sways in the hand;
 * tool: held in the right hand (a janitor's broom swept side to side, a mechanic's wrench).
 */
type Group = 'body' | 'head' | 'balloon' | 'tool' | 'umbrella';

/** What a person looks like. Guests and workers both map to it. */
interface Look {
  kid: boolean;
  teen?: boolean;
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
  /** Umbrella color, 0 = none; it is opened over the head only in the rain (see `umbrellaOpen`). */
  umbrella?: number;
  /** Janitors carry a broom, mechanics a wrench. */
  tool?: 'broom' | 'wrench';
  /** Park staff uniform: a vest over the shirt with a reflective stripe; the color tells the job. */
  vest?: number;
  stripe?: number;
  /** Mascot costume (entertainers): ears and a bigger head. */
  costume?: 'bear' | 'panda' | 'bunny';
  ears?: number;
  /** Head size factor on top of the kid factor (mascots have big heads). */
  headScale?: number;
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

/** Set before drawing each person: an umbrella they carry is open over their head (it rains, they are outside). */
let umbrellaOpen = false;

const EYES = 0x1b1b1b;
const STRING = 0xeeeeee;

/** Rounded shapes for the cozy style: capsule, scaled ball, rounded box, hair cap (top part of a sphere). */
const caps = (r: number, len: number, ox = 0, oy = 0, oz = 0) => new THREE.CapsuleGeometry(r, len, 4, 12).translate(ox, oy, oz);
const sph = (r: number, ox = 0, oy = 0, oz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.SphereGeometry(r, 18, 12).scale(sx, sy, sz).translate(ox, oy, oz);
const rb = (w: number, h: number, d: number, ox = 0, oy = 0, oz = 0, r = Math.min(w, h, d) * 0.3) =>
  new RoundedBoxGeometry(w, h, d, 3, r).translate(ox, oy, oz);
const hairCap = (r: number, cover: number, ox = 0, oy = 0, oz = 0) =>
  new THREE.SphereGeometry(r, 18, 10, 0, Math.PI * 2, 0, Math.PI * cover).translate(ox, oy, oz);

const CHEEKS = 0xff9aa2;
const MOUTH = 0x8a3b3b;

const PARTS: PartDef[] = [
  // Legs (capsules) and round shoes swing from the hip.
  { geo: caps(0.034, 0.16, 0, -0.115, 0), color: (l) => l.pants, group: 'body', at: [-0.048, HIP, 0], limb: 'legL' },
  { geo: caps(0.034, 0.16, 0, -0.115, 0), color: (l) => l.pants, group: 'body', at: [0.048, HIP, 0], limb: 'legR' },
  { geo: sph(0.043, 0, -0.232, 0.018, 1, 0.6, 1.45), color: (l) => l.shoes, group: 'body', at: [-0.048, HIP, 0], limb: 'legL' },
  { geo: sph(0.043, 0, -0.232, 0.018, 1, 0.6, 1.45), color: (l) => l.shoes, group: 'body', at: [0.048, HIP, 0], limb: 'legR' },
  // Soft rounded torso with a waistband in the pants color.
  // Torso: wider at the shoulders, narrower at the waist (a tapered oval), round shoulders, a short neck.
  { geo: new THREE.CylinderGeometry(0.1, 0.078, 0.19, 16).scale(1, 1, 0.62).translate(0, 0.095, 0), color: (l) => l.shirt, group: 'body', at: [0, HIP, 0] },
  { geo: sph(0.042, -0.072, 0.18, 0, 1, 0.8, 1), color: (l) => l.shirt, group: 'body', at: [0, HIP, 0] },
  { geo: sph(0.042, 0.072, 0.18, 0, 1, 0.8, 1), color: (l) => l.shirt, group: 'body', at: [0, HIP, 0] },
  { geo: new THREE.CylinderGeometry(0.022, 0.026, 0.05, 10).translate(0, -0.012, 0), color: (l) => l.skin, group: 'body', at: [0, NECK, 0] },
  { geo: new THREE.CylinderGeometry(0.08, 0.084, 0.045, 16).scale(1, 1, 0.66).translate(0, 0.015, 0), color: (l) => l.pants, group: 'body', at: [0, HIP, 0] },
  // Sleeves and round hands swing from the shoulder.
  { geo: caps(0.027, 0.13, 0, -0.075, 0), color: (l) => l.shirt, group: 'body', at: [-0.118, SHOULDER, 0], limb: 'armL' },
  { geo: caps(0.027, 0.13, 0, -0.075, 0), color: (l) => l.shirt, group: 'body', at: [0.118, SHOULDER, 0], limb: 'armR' },
  { geo: sph(0.027, 0, -0.18, 0), color: (l) => l.skin, group: 'body', at: [-0.118, SHOULDER, 0], limb: 'armL' },
  { geo: sph(0.027, 0, -0.18, 0), color: (l) => l.skin, group: 'body', at: [0.118, SHOULDER, 0], limb: 'armR' },
  // Round head with a simple friendly face: oval eyes, pink cheeks, a small smile. Scaled around the neck.
  { geo: sph(0.105, 0, 0.1, 0, 0.94, 1.06, 0.98), color: (l) => l.skin, group: 'head', at: [0, NECK, 0] },
  // Small ears on the sides.
  { geo: sph(0.024, -0.098, 0.095, -0.005, 0.55, 1, 0.85), color: (l) => l.skin, group: 'head', at: [0, NECK, 0] },
  { geo: sph(0.024, 0.098, 0.095, -0.005, 0.55, 1, 0.85), color: (l) => l.skin, group: 'head', at: [0, NECK, 0] },
  { geo: sph(0.016, -0.038, 0.115, 0.098, 1, 1.35, 0.6), color: () => EYES, group: 'head', at: [0, NECK, 0] },
  { geo: sph(0.016, 0.038, 0.115, 0.098, 1, 1.35, 0.6), color: () => EYES, group: 'head', at: [0, NECK, 0] },
  { geo: sph(0.017, -0.062, 0.078, 0.082, 1, 0.75, 0.5), color: () => CHEEKS, group: 'head', at: [0, NECK, 0] },
  { geo: sph(0.017, 0.062, 0.078, 0.082, 1, 0.75, 0.5), color: () => CHEEKS, group: 'head', at: [0, NECK, 0] },
  {
    geo: new THREE.TorusGeometry(0.022, 0.006, 6, 10, Math.PI).rotateZ(Math.PI).translate(0, 0.074, 0.1),
    color: () => MOUTH,
    group: 'head',
    at: [0, NECK, 0],
  },
  // Hair (all of it above the eyes and behind the ears, never over the face): a cap over the top and back, tilted so
  // it sits higher at the forehead; a small tuft on top at the front. Long hair: the same, plus a soft fall at the
  // back down to the neck, no wider than the head. Balding elders: a band of hair round the back only.
  // The cap is tilted round the head's own centre (tilted round the neck it slid back off the forehead).
  {
    geo: new THREE.SphereGeometry(0.114, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.45).scale(0.96, 1.02, 1).rotateX(-0.3).translate(0, 0.1, 0),
    color: (l) => l.hair,
    group: 'head',
    at: [0, NECK, 0],
    show: (l) => l.hairStyle < 2,
  },
  { geo: sph(0.042, 0.025, 0.202, 0.035, 1.35, 0.55, 1.1), color: (l) => l.hair, group: 'head', at: [0, NECK, 0], show: (l) => l.hairStyle < 2 },
  { geo: sph(0.09, 0, 0.075, -0.058, 1.0, 1.3, 0.62), color: (l) => l.hair, group: 'head', at: [0, NECK, 0], show: (l) => l.hairStyle === 1 },
  {
    geo: new THREE.SphereGeometry(0.108, 18, 6, Math.PI * 1.12, Math.PI * 0.76, Math.PI * 0.4, Math.PI * 0.2).translate(0, 0.1, 0),
    color: (l) => l.hair,
    group: 'head',
    at: [0, NECK, 0],
    show: (l) => l.hairStyle === 2 && !l.costume,
  },
  { geo: hairCap(0.114, 0.47, 0, 0.11, 0), color: (l) => l.cap, group: 'head', at: [0, NECK, 0], show: (l) => l.hairStyle === 3 },
  { geo: sph(0.09, 0, 0.16, 0.1, 1, 0.16, 0.85), color: (l) => l.cap, group: 'head', at: [0, NECK, 0], show: (l) => l.hairStyle === 3 },
  // Staff vest over the torso, with a reflective band across it.
  { geo: rb(0.224, 0.175, 0.16, 0, 0.098, 0, 0.06), color: (l) => l.vest ?? 0, group: 'body', at: [0, HIP, 0], show: (l) => l.vest !== undefined },
  { geo: rb(0.23, 0.032, 0.166, 0, 0.1, 0, 0.014), color: (l) => l.stripe ?? 0, group: 'body', at: [0, HIP, 0], show: (l) => l.vest !== undefined },
  // Janitor's broom in the right hand, leaning forward to the ground.
  { geo: box(0.022, 0.48, 0.022, 0, -0.1, 0).rotateX(-0.5), color: () => 0x8b5a2b, group: 'tool', at: [0.13, SHOULDER - 0.15, 0.03], show: (l) => l.tool === 'broom' },
  { geo: box(0.15, 0.05, 0.07, 0, -0.34, 0).rotateX(-0.5), color: () => 0xd9b44a, group: 'tool', at: [0.13, SHOULDER - 0.15, 0.03], show: (l) => l.tool === 'broom' },
  // Mechanic's wrench in the right hand (handle + open jaw), and a toolbox in the left.
  { geo: box(0.025, 0.14, 0.025, 0, -0.22, 0.035), color: () => 0xb8c0c8, group: 'body', at: [0.13, SHOULDER, 0], limb: 'armR', show: (l) => l.tool === 'wrench' },
  { geo: box(0.07, 0.035, 0.03, 0, -0.3, 0.035), color: () => 0xb8c0c8, group: 'body', at: [0.13, SHOULDER, 0], limb: 'armR', show: (l) => l.tool === 'wrench' },
  { geo: box(0.06, 0.08, 0.14, 0, -0.2, 0), color: () => 0xd63c2f, group: 'body', at: [-0.13, SHOULDER, 0], limb: 'armL', show: (l) => l.tool === 'wrench' },
  // Mascot ears: round ones (bear, panda) or long ones (bunny), on top of the head.
  { geo: sph(0.045, -0.078, 0.18, -0.01), color: (l) => l.ears ?? 0, group: 'head', at: [0, NECK, 0], show: (l) => l.costume === 'bear' || l.costume === 'panda' },
  { geo: sph(0.045, 0.078, 0.18, -0.01), color: (l) => l.ears ?? 0, group: 'head', at: [0, NECK, 0], show: (l) => l.costume === 'bear' || l.costume === 'panda' },
  { geo: caps(0.026, 0.12, -0.04, 0.27, -0.01).rotateZ(0.12), color: (l) => l.ears ?? 0, group: 'head', at: [0, NECK, 0], show: (l) => l.costume === 'bunny' },
  { geo: caps(0.026, 0.12, 0.04, 0.27, -0.01).rotateZ(-0.12), color: (l) => l.ears ?? 0, group: 'head', at: [0, NECK, 0], show: (l) => l.costume === 'bunny' },
  // Balloon on a string from the right hand.
  // Umbrella held up in the left hand: a stick and a soft dome canopy with a little tip, open only in the rain.
  { geo: box(0.012, 0.42, 0.012, 0, 0.21, 0), color: () => 0x5a4636, group: 'umbrella', at: [-0.08, SHOULDER + 0.05, 0.06], show: (l) => umbrellaOpen && !!l.umbrella },
  {
    geo: new THREE.SphereGeometry(0.3, 16, 6, 0, Math.PI * 2, 0, Math.PI * 0.34).scale(1, 0.7, 1).translate(0, 0.24, 0),
    color: (l) => l.umbrella ?? 0,
    group: 'umbrella',
    at: [-0.08, SHOULDER + 0.05, 0.06],
    show: (l) => umbrellaOpen && !!l.umbrella,
  },
  { geo: sph(0.02, 0, 0.45, 0), color: () => 0xfff8ec, group: 'umbrella', at: [-0.08, SHOULDER + 0.05, 0.06], show: (l) => umbrellaOpen && !!l.umbrella },
  { geo: box(0.008, 0.5, 0.008, 0, 0.25, 0), color: () => STRING, group: 'balloon', at: [0.14, 0.25, 0.04], show: (l) => !!l.balloon },
  { geo: new THREE.SphereGeometry(0.1, 18, 14).scale(1, 1.15, 1).translate(0, 0.6, 0), color: (l) => l.balloon, group: 'balloon', at: [0.14, 0.25, 0.04], show: (l) => !!l.balloon },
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
  /** Side-to-side lean of the whole person while walking (radians); reset to 0 after each draw. */
  roll?: number;
  visible: boolean;
}

const SKINS = [0xf5d0b0, 0xe8b48f, 0xc68c63, 0x9a6440];

/** Mascot costumes for entertainers: fur color everywhere, a big head, ears. */
const MASCOT_BASE = { kid: false, hair: 0, hairStyle: 2, cap: 0, balloon: 0, headScale: 1.35 };
const MASCOTS: Look[] = [
  { ...MASCOT_BASE, costume: 'bear', shirt: 0xb07444, pants: 0xb07444, shoes: 0x7a4a2a, skin: 0xd9a26e, ears: 0x7a4a2a },
  { ...MASCOT_BASE, costume: 'panda', shirt: 0xf6f6f6, pants: 0x2b2b2b, shoes: 0x2b2b2b, skin: 0xfafafa, ears: 0x2b2b2b },
  { ...MASCOT_BASE, costume: 'bunny', shirt: 0xffb6cf, pants: 0xffb6cf, shoes: 0xff8fb5, skin: 0xfff0f5, ears: 0xffb6cf },
];

/** Park staff uniform (operators, vendors, cashiers); hired staff change the colors for their job. */
const PARK_UNIFORM: Look = {
  kid: false, shirt: 0xfaf6ee, pants: 0x22304a, skin: SKINS[0], hair: 0x2b1d14, shoes: 0x1b1b1b, hairStyle: 3,
  cap: 0xc0392b, balloon: 0, vest: 0xc0392b, stripe: 0xf1c40f,
};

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
  /** Narrower across and front to back, same height (see draw). */
  private readonly slim = new THREE.Matrix4().makeScale(SLIM, 1, SLIM);
  private readonly unit = new THREE.Matrix4();
  private readonly slimBase = new THREE.Matrix4();
  private readonly zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly color = new THREE.Color();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly fwd = new THREE.Vector3();
  private readonly pos = { x: 0, y: 0 };
  /** Scratch: a walker's drawn position and heading (Simulation.walkPose). */
  private readonly walk = { x: 0, y: 0, dx: 0, dy: 0 };
  private readonly qRoll = new THREE.Quaternion();
  /** Where each guest was last drawn (a falling guest starts from there), who is falling, and who already fell. */
  private readonly lastAt = new Map<number, [number, number, number, number]>();
  private readonly falls = new Map<number, { x: number; y: number; z: number; t0: number }>();
  private readonly fell = new Set<number>();
  private readonly pose: Pose = { x: 0, y: 0, z: 0, yaw: 0, limbs: { legL: 0, legR: 0, armL: 0, armR: 0 }, bob: 0, sway: 0, visible: true };
  private readonly route = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  /** Ride operators and vendors: the park uniform — white shirt, red vest with a yellow band, red cap. */
  private readonly staffLook: Look = { ...PARK_UNIFORM, skin: 0, hair: 0x2b1d14 };
  private count = 0;
  /** Balloons guests let go of: a balloon and its string per instance, rising and drifting. */
  private readonly loose: THREE.InstancedMesh;
  private readonly looseString: THREE.InstancedMesh;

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
    this.loose = new THREE.InstancedMesh(new THREE.SphereGeometry(0.1, 18, 14).scale(1, 1.15, 1), toonMaterial(0xffffff), 32);
    this.looseString = new THREE.InstancedMesh(new THREE.BoxGeometry(0.008, 0.4, 0.008).translate(0, -0.3, 0), toonMaterial(STRING), 32);
    for (const m of [this.loose, this.looseString]) {
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = true;
      scene.add(m);
    }
    this.loose.setColorAt(0, this.color.set(0xffffff));
  }

  private drawLooseBalloons(time: number): void {
    const list = this.sim.looseBalloons;
    const n = Math.min(list.length, 32);
    for (let i = 0; i < n; i++) {
      const b = list[list.length - n + i];
      const a = b.age;
      // Rises faster and faster, drifting downwind with a little wobble; shrinks away near the end.
      const y = 1.05 + a * 0.5 + a * a * 0.06;
      const x = b.x + a * 0.12 + Math.sin(time * 2 + i) * 0.05;
      const z = b.y - a * 0.08;
      const s = Math.min(1, (LOOSE_BALLOON_LIFE - a) / 2);
      this.q.setFromAxisAngle(this.v.set(0, 0, 1), Math.sin(time * 1.7 + i) * 0.2);
      this.out.compose(this.v.set(x, y, z), this.q, this.s.set(s, s, s));
      this.loose.setMatrixAt(i, this.out);
      this.looseString.setMatrixAt(i, this.out);
      this.loose.setColorAt(i, this.color.set(b.color));
    }
    this.loose.count = this.looseString.count = n;
    this.loose.instanceMatrix.needsUpdate = this.looseString.instanceMatrix.needsUpdate = true;
    if (this.loose.instanceColor) this.loose.instanceColor.needsUpdate = true;
  }

  update(time: number): void {
    this.count = 0;
    const raining = this.world.raining;
    for (const g of this.sim.guests) {
      // The guest we look through (first person) isn't drawn: their hair and cap would cover the view.
      if (g.id === this.hiddenGuest) continue;
      const p = this.guestPose(g, time);
      if (!p.visible) continue;
      // Outside in the rain with an umbrella: open it and hold it up.
      umbrellaOpen = raining && !!g.umbrella && g.state !== 'entering' && g.state !== 'inside' && g.state !== 'exiting';
      if (umbrellaOpen) p.limbs.armL = -1.9;
      this.draw(p, g);
    }
    umbrellaOpen = false;
    for (const [id, model] of this.models) {
      const b = this.world.buildings.get(id);
      if (!b || !model.staff) continue;
      model.staff.forEach((a, i) => this.draw(this.staffPose(b, a, i, time), this.lookOf(b, i)));
    }
    this.draw(this.cashierPose(BOOTH_SIDE, time), this.cashierLook(BOOTH_SIDE));
    for (const w of this.sim.workers) {
      const look = w.kind === 'mechanic' ? this.mechanic : w.kind === 'guard' ? this.guard : w.kind === 'entertainer' ? MASCOTS[w.id % MASCOTS.length] : this.janitor;
      this.draw(this.workerPose(w, time), look);
    }
    this.drawLooseBalloons(time);
    for (const { mesh } of this.parts) {
      mesh.count = this.count;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private draw(p: Pose, look: Look): void {
    if (this.count >= MAX) return;
    const n = this.count++;
    const scale = bodyScale(look.kid, look.teen);
    // Mascot costumes keep their big heads (headScale); people get HEAD_SCALE.
    const head = (look.kid ? KID_HEAD : look.teen ? TEEN_HEAD : 1) * (look.headScale ?? HEAD_SCALE);
    this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.yaw);
    if (p.roll) this.q.multiply(this.qRoll.setFromAxisAngle(FORWARD, p.roll));
    p.roll = 0;
    this.base.compose(this.v.set(p.x, p.y, p.z), this.q, this.s.set(scale, scale, scale));
    // People are a bit slimmer than they are tall (body, arms, legs and what they hold — not the head); mascot
    // costumes stay round.
    this.slimBase.multiplyMatrices(this.base, look.costume ? this.unit : this.slim);
    for (const { mesh, def } of this.parts) {
      if (def.show && !def.show(look)) {
        mesh.setMatrixAt(n, this.zero);
        continue;
      }
      const [ax, ay, az] = def.at;
      if (def.group === 'head') this.local.makeScale(head, head, head).setPosition(ax, ay + p.bob, az);
      else if (def.group === 'balloon') this.local.makeRotationZ(p.sway).setPosition(ax, ay + p.bob, az);
      else if (def.group === 'umbrella') this.local.makeRotationZ(p.sway * 0.3).setPosition(ax, ay + p.bob, az);
      else if (def.group === 'tool') this.local.makeRotationY(p.sway).setPosition(ax, ay + p.bob, az);
      else this.local.makeRotationX(def.limb ? p.limbs[def.limb] : 0).setPosition(ax, ay + p.bob, az);
      this.out.multiplyMatrices(def.group === 'head' ? this.base : this.slimBase, this.local);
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

  /**
   * Walking: legs swing from the hip, the arms swing less and against the legs, the body rises softly at each step
   * (twice a stride) and leans a little over the foot it stands on. The elderly take shorter, slower steps.
   */
  private walking(p: Pose, g: Guest, time: number): void {
    const phase = time * (g.kid ? 13 : g.elder ? 8.5 : 10) * g.speed + g.id;
    const sin = Math.sin(phase);
    const leg = sin * (g.elder ? 0.32 : g.kid ? 0.55 : 0.5);
    const arm = sin * (g.elder ? 0.2 : 0.38);
    // A balloon holder keeps the right arm up.
    this.setLimbs(p, leg, -leg, -arm, g.balloon ? -0.5 : arm);
    p.bob = (1 - Math.cos(phase * 2)) * 0.5 * (g.elder ? 0.008 : 0.016);
    p.roll = sin * (g.elder ? 0.03 : 0.045);
  }

  // ---------- guests ----------

  /** Point just above the guest's head as drawn now, for the emote bubble; false if the guest isn't drawn. */
  headOf(g: Guest, time: number, out: THREE.Vector3): boolean {
    const p = this.guestPose(g, time);
    out.set(p.x, p.y + (NECK + 0.3 * HEAD_SCALE) * bodyScale(g.kid, g.teen), p.z);
    return p.visible;
  }

  /** Point just above a worker's head (for the selection marker and picking). */
  workerHead(w: Worker, time: number, out: THREE.Vector3): void {
    const p = this.workerPose(w, time);
    out.set(p.x, p.y + (NECK + 0.3 * HEAD_SCALE) * bodyScale(false), p.z);
  }

  /** Guest not drawn (the one whose eyes the first-person camera uses), or null. */
  hiddenGuest: number | null = null;

  /**
   * The guest's eyes as drawn now (inside the head, at eye height) for the first-person camera; returns the way the
   * body faces (yaw), or null if the guest isn't drawn (e.g. inside the haunted house).
   */
  eyeOf(g: Guest, time: number, out: THREE.Vector3): number | null {
    const p = this.guestPose(g, time);
    if (!p.visible) return null;
    const s = bodyScale(g.kid, g.teen);
    // Without the walking bob: it shakes a camera at the eyes.
    out.set(p.x, p.y + (NECK + 0.13 * HEAD_SCALE) * s, p.z);
    return p.yaw;
  }

  /** Per guest on the paths: last state and drawn spot, and the offset still fading out after a change of state. */
  private readonly ease = new Map<number, { state: GuestState; x: number; z: number; time: number; ox: number; oz: number; t0: number }>();

  /** The guest's pose, with the jump of a state change on the paths eased out (see EASED_STATES). */
  /** The guest's pose as drawn: eased between states, and falling for a moment when the ground was taken away. */
  private guestPose(g: Guest, time: number): Pose {
    return this.falling(g, this.easedPose(g, time), time);
  }

  /**
   * Lost the ground (a path tile or a ride lifted from under them — `Guest.strand`): from exactly where they were
   * drawn (a seat up on the ride, mid-step), a short fall with a little hop and the arms thrown up, onto the grass
   * right below; the simulation lands them there (`landAt`) and they walk on to a path. No physics: a fixed arc.
   */
  private falling(g: Guest, p: Pose, time: number): Pose {
    let f = this.falls.get(g.id);
    if (g.strand && !f && !this.fell.has(g.id)) {
      this.fell.add(g.id);
      // Drawn a moment ago: from there. Not drawn while riding (inside a closed car): from above where they land.
      const at = this.lastAt.get(g.id);
      if (at && time - at[3] < FALL_FRESH) {
        f = { x: at[0], y: at[1], z: at[2], t0: time };
        this.sim.landAt(g, at[0], at[2]);
      } else f = { x: p.x, y: p.y + FALL_UNSEEN, z: p.z, t0: time };
      this.falls.set(g.id, f);
    } else if (!g.strand && !f) this.fell.delete(g.id);
    if (f) {
      const k = (time - f.t0) / FALL_TIME;
      if (k >= 1 || k < 0) this.falls.delete(g.id);
      else {
        const ground = p.y;
        p.x = f.x + (p.x - f.x) * k;
        p.z = f.z + (p.z - f.z) * k;
        p.y = ground + Math.max(0, f.y - ground) * (1 - k * k) + FALL_HOP * 4 * k * (1 - k);
        p.bob = 0;
        p.visible = true;
        this.setLimbs(p, 0.35, -0.35, -2.5, -2.5);
      }
    }
    if (p.visible) {
      if (this.lastAt.size > this.sim.guests.length + 200) this.lastAt.clear();
      const at = this.lastAt.get(g.id);
      if (at) {
        at[0] = p.x;
        at[1] = p.y;
        at[2] = p.z;
        at[3] = time;
      } else this.lastAt.set(g.id, [p.x, p.y, p.z, time]);
    }
    return p;
  }

  private easedPose(g: Guest, time: number): Pose {
    const p = this.rawPose(g, time);
    let e = this.ease.get(g.id);
    if (!p.visible || !EASED_STATES.has(g.state)) {
      if (e) this.ease.delete(g.id);
      return p;
    }
    if (!e) {
      // Forget guests long gone now and then (they are dropped from the simulation without a last pose).
      if (this.ease.size > this.sim.guests.length + 100) this.ease.clear();
      this.ease.set(g.id, (e = { state: g.state, x: p.x, z: p.z, time, ox: 0, oz: 0, t0: time }));
      return p;
    }
    // The pose may be asked several times a frame (drawing, the follow camera): the state is tracked once per time.
    if (time !== e.time) {
      if (e.state !== g.state) {
        const k = Math.exp(-(e.time - e.t0) / EASE_TIME);
        const dx = e.x + e.ox * k - p.x;
        const dz = e.z + e.oz * k - p.z;
        const far = Math.hypot(dx, dz) >= EASE_MAX;
        e.ox = far ? 0 : dx;
        e.oz = far ? 0 : dz;
        e.t0 = time;
      }
      e.state = g.state;
      e.x = p.x;
      e.z = p.z;
      e.time = time;
    }
    if (e.ox || e.oz) {
      const k = Math.exp(-(time - e.t0) / EASE_TIME);
      p.x += e.ox * k;
      p.z += e.oz * k;
      if (k < 0.01) e.ox = e.oz = 0;
    }
    return p;
  }

  private rawPose(g: Guest, time: number): Pose {
    const p = this.pose;
    p.visible = true;
    p.bob = 0;
    p.sway = Math.sin(time * 1.7 + g.id) * 0.12;
    this.setLimbs(p, 0, 0, 0, g.balloon ? -0.5 : 0);
    if (g.state === 'arriving' || g.state === 'departing') {
      this.outside(g, p, time);
      return p;
    }
    if (g.state === 'sitting') {
      // On the bench (at the side of the cell its turn puts it), one of two seats, facing the middle of the path.
      const scale = bodyScale(g.kid, g.teen);
      const turn = this.world.itemTurn('bench', g.bench);
      const [ox, oz] = turnOffset(BENCH_OFFSET + 0.02, g.seat ? 0.13 : -0.13, turn);
      const [fx, fz] = turnOffset(1, 0, turn);
      p.x = (g.bench % GRID_SIZE) + 0.5 + ox;
      p.z = Math.floor(g.bench / GRID_SIZE) + 0.5 + oz;
      p.y = BENCH_SEAT_Y - HIP * scale;
      p.yaw = Math.atan2(fx, fz);
      p.sway = 0;
      this.setLimbs(p, -Math.PI / 2, -Math.PI / 2, -0.3, -0.3);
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
      this.clapAtShow(g, p, time);
      return p;
    }
    // Gave up at the line: walks back out along it, past the people still waiting.
    if (b && g.state === 'unqueuing') {
      this.inQueue(g, b, p, time, true);
      return p;
    }
    if (this.outFrom.size) this.outFrom.delete(g.id);

    // Walking: along a curve through the corners (Simulation.walkPose), facing where the curve goes. Between two
    // steps (arrived at a tile, the next one not taken yet — one simulation tick) the walker stays on the curve
    // towards the tile they are about to take: drawing them at the tile centre made them jump to the inside of a
    // corner and back for a frame (and drop their arms and legs), it looked like a blink.
    const after = g.next === g.cell ? this.upcoming(g) : -1;
    if (g.next !== g.cell) {
      this.sim.guestWalkPose(g, this.walk);
      p.x = this.walk.x;
      p.z = this.walk.y;
      this.yaws.set(g.id, Math.atan2(this.walk.dx, this.walk.dy));
    } else if (after >= 0) {
      this.sim.walkPose(g.prevCell, g.cell, after, -1, 0, this.walk);
      p.x = this.walk.x + g.offX;
      p.z = this.walk.y + g.offY;
    } else {
      this.sim.position(g, this.pos);
      p.x = this.pos.x;
      p.z = this.pos.y;
    }
    p.y = PATH_TOP;
    if (g.next !== g.cell || after >= 0) this.walking(p, g, time);
    p.yaw = this.yaws.get(g.id) ?? 0;
    if (g.state === 'dancing') this.dancing(g, p, time);
    if (g.state === 'vandalizing') this.vandalizing(g, p, time);
    if (g.state === 'listening') this.listening(g, p, time);
    return p;
  }

  /**
   * Smashing a bench / lamp / bin: steps up to it and kicks it again and again, arms flailing, the whole body shaking
   * with rage.
   */
  private vandalizing(g: Guest, p: Pose, time: number): void {
    const c = g.vandalCell;
    const turn = this.world.itemTurn(g.vandalKind, c);
    const [ox, oz] = turnOffset(ITEM_SPOT[g.vandalKind][0], ITEM_SPOT[g.vandalKind][1], turn);
    const ix = (c % GRID_SIZE) + 0.5 + ox;
    const iz = Math.floor(c / GRID_SIZE) + 0.5 + oz;
    const yaw = Math.atan2(ix - p.x, iz - p.z);
    // Close up to it (a bench is long: from the side of the path).
    const d = Math.hypot(ix - p.x, iz - p.z);
    if (d > 0.38) {
      const k = (d - 0.38) / d;
      p.x += (ix - p.x) * k;
      p.z += (iz - p.z) * k;
    }
    this.yaws.set(g.id, yaw);
    p.yaw = yaw;
    const t = time * 9 + g.id;
    const kick = Math.max(0, Math.sin(t));
    const flail = Math.sin(time * 13 + g.id);
    this.setLimbs(p, 0.15, -1.5 * kick, -1.1 + flail * 0.7, -1.6 - flail * 0.7);
    p.bob = kick * 0.05;
    p.sway = Math.sin(time * 17 + g.id) * 0.18;
  }

  /** Talked to by a security guard: stands facing them, arms down, nodding now and then. */
  private listening(g: Guest, p: Pose, time: number): void {
    const w = this.sim.workers.find((o) => o.id === g.calmBy);
    if (w) {
      this.sim.workerPosition(w, this.wPos);
      const yaw = Math.atan2(this.wPos.x - p.x, this.wPos.y - p.z);
      this.yaws.set(g.id, yaw);
      p.yaw = yaw;
    }
    this.setLimbs(p, 0, 0, 0.12, 0.12);
    p.bob = Math.max(0, Math.sin(time * 2.2 + g.id)) * -0.02;
    p.sway = 0;
  }

  /** Dancing with a mascot: facing it, hips swaying, stepping from foot to foot, arms up in time with the music. */
  private dancing(g: Guest, p: Pose, time: number): void {
    const w = this.sim.workers.find((o) => o.id === g.danceWith);
    if (!w) return;
    this.sim.workerPosition(w, this.wPos);
    const yaw = Math.atan2(this.wPos.x - p.x, this.wPos.y - p.z);
    this.yaws.set(g.id, yaw);
    p.yaw = yaw;
    // Everyone dances to the mascot's beat; the partner mirrors it, the others are a little off.
    const beat = time * 7 + w.id + (w.partner === g.id ? Math.PI : g.id * 0.7);
    const s = Math.sin(beat);
    const up = w.partner === g.id ? -2.4 : -1.6 - (g.id % 3) * 0.35;
    this.setLimbs(p, s * 0.3, -s * 0.3, up + s * 0.5, up - s * 0.5);
    p.bob = Math.abs(s) * 0.05;
    p.sway = s * 0.25;
  }

  /** In a line next to a mascot's show: turn to it and clap along. */
  private clapAtShow(g: Guest, p: Pose, time: number): void {
    for (const w of this.sim.workers) {
      if (w.kind !== 'entertainer' || w.work <= 0) continue;
      this.sim.workerPosition(w, this.wPos);
      const dx = this.wPos.x - p.x;
      const dz = this.wPos.y - p.z;
      if (dx * dx + dz * dz > ENTERTAIN_RADIUS * ENTERTAIN_RADIUS) continue;
      p.yaw = Math.atan2(dx, dz);
      const clap = Math.abs(Math.sin(time * 9 + g.id));
      this.setLimbs(p, p.limbs.legL, p.limbs.legR, -1.3 + clap * 0.35, -1.3 + clap * 0.35);
      return;
    }
  }

  private readonly queuePts: THREE.Vector3[] = [];
  private readonly lastQ = new Map<number, number>();
  /** Guests walking back out of a line: where along it they started, their side offset there, the easing length. */
  private readonly outFrom = new Map<number, { q: number; side: number; blend: number }>();

  private cellCenter(i: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set((i % GRID_SIZE) + 0.5, PATH_TOP, Math.floor(i / GRID_SIZE) + 0.5);
  }

  /**
   * Standing in line: the line runs from the entrance cell along the queue tiles to the cell the guest joined from;
   * `qDist` is how far along it the guest is. Guests face the entrance and step forward as the line moves.
   */
  private inQueue(g: Guest, b: Building, p: Pose, time: number, out = false): void {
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
    // Waiting: a little to the side of the line by the guest's own offset. Walking back out: on one side of it,
    // past the others, facing away from the entrance — sliding over from where they stood, not jumping.
    let side = g.offX * 0.35;
    let len = 0;
    let from: { q: number; side: number; blend: number } | undefined;
    if (out) {
      for (let j = 0; j < n - 1; j++) len += pts[j].distanceTo(pts[j + 1]);
      from = this.outFrom.get(g.id);
      // Who stepped out near the end of the line has less room to ease over: the whole way left.
      if (!from) this.outFrom.set(g.id, (from = { q: g.qDist, side, blend: Math.max(0.05, Math.min(OUT_BLEND, (len - g.qDist) / 2)) }));
      const k = Math.min(1, Math.max(0, (g.qDist - from.q) / from.blend));
      side = from.side + (OUT_SIDE - from.side) * k;
    }
    p.x = a.x + (c.x - a.x) * t - uz * side;
    p.y = PATH_TOP;
    p.z = a.z + (c.z - a.z) * t + ux * side;
    if (from) {
      // Near the end of the line: ease into the spot the guest takes on the path once free (cell + own offset).
      const left = len - g.qDist;
      if (left < from.blend) {
        const f = 1 - Math.max(0, left) / from.blend;
        const end = pts[n - 1];
        p.x += (end.x + g.offX - p.x) * f;
        p.z += (end.z + g.offY - p.z) * f;
      }
    }
    p.yaw = out ? Math.atan2(ux, uz) : Math.atan2(-ux, -uz); // towards the entrance (or away from it)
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
      seat.y -= HIP * bodyScale(g.kid, g.teen);
      a.getWorldQuaternion(this.q);
      this.fwd.set(0, 0, 1).applyQuaternion(this.q);
      seatYaw = Math.atan2(this.fwd.x, this.fwd.z);
      sitting = !!model.sitting;
      if (model.rim) {
        // Round the rim: from where the gate meets it to the point next to the seat, then in.
        model.rim.center.getWorldPosition(this.rimC);
        model.rim.edge.getWorldPosition(this.rimE);
        const r = Math.hypot(this.rimE.x - this.rimC.x, this.rimE.z - this.rimC.z);
        const y = this.rimE.y;
        const a0 = Math.atan2(gate.z - this.rimC.z, gate.x - this.rimC.x);
        const a1 = Math.atan2(seat.z - this.rimC.z, seat.x - this.rimC.x);
        let da = a1 - a0;
        da = Math.atan2(Math.sin(da), Math.cos(da)); // the shorter way round
        const steps = Math.max(1, Math.ceil(Math.abs(da) / RIM_STEP));
        while (this.rimPts.length <= steps) this.rimPts.push(new THREE.Vector3());
        for (let s = 0; s <= steps; s++) {
          const a = a0 + (da * s) / steps;
          route.push(this.rimPts[s].set(this.rimC.x + Math.cos(a) * r, y, this.rimC.z + Math.sin(a) * r));
        }
        route.push(seat);
      } else if (model.approach?.length) {
        // To the clear point level with the seat first, then in (bumper cars parked in rows).
        // (At its own height: the floor of an arena, the top of a station platform.)
        const near = model.approach[g.slot % model.approach.length].getWorldPosition(this.near);
        near.y = Math.max(near.y, PATH_TOP);
        route.push(walkEnd, near, seat);
      } else route.push(walkEnd, seat);
    } else if (model.walk?.length) {
      // Walk-through: in up to the start of the walk (out from its end, see viaExit / exitWalkEnd).
      const walkEnd = walkObj ? walkObj.getWorldPosition(this.route[2]) : this.route[2].copy(gate);
      walkEnd.y = PATH_TOP;
      route.push(walkEnd);
      if (g.state === 'inside') {
        this.walkThrough(g, b, model, p, time);
        return;
      }
      seatYaw = Math.atan2(walkEnd.x - gate.x, walkEnd.z - gate.z);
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
      // Three side by side at the counter, more customers in a row behind them.
      const perRow = Math.min(3, b.def.capacity);
      const lateral = ((g.slot % perRow) - (perRow - 1) / 2) * 0.24;
      const back = 0.16 + Math.floor(g.slot / perRow) * 0.24;
      route[1].set(gate.x + nx * back - nz * lateral, PATH_TOP, gate.z + nz * back + nx * lateral);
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
    const walkTime = walkInTime(b.def);
    const k = g.state === 'entering' ? 1 - Math.max(0, g.timer) / walkTime : Math.max(0, g.timer) / walkTime;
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
    // Still in the seat (a Ferris wheel rider waiting for their cabin to come down): sitting, facing forward.
    if (sitting && k >= 0.999) {
      p.yaw = seatYaw;
      this.setLimbs(p, -Math.PI / 2, -Math.PI / 2, -0.5, g.balloon ? -1.2 : -0.5);
      p.bob = 0;
    }
  }

  private readonly walkPts: THREE.Vector3[] = [];
  private readonly rimPts: THREE.Vector3[] = [];
  private readonly rimC = new THREE.Vector3();
  private readonly near = new THREE.Vector3();
  private readonly rimE = new THREE.Vector3();

  /**
   * Inside a walk-through (the haunted house): waiting at the start while the group gathers, then walking slowly in
   * single file along the walk (`walkU`), flinching at the scares — arms up, a hop back — and waiting at the end.
   */
  private walkThrough(g: Guest, b: Building, model: Model, p: Pose, time: number): void {
    const walk = model.walk!;
    const pts = this.walkPts;
    while (pts.length < walk.length) pts.push(new THREE.Vector3());
    for (let i = 0; i < walk.length; i++) {
      walk[i].getWorldPosition(pts[i]);
      pts[i].y = PATH_TOP;
    }
    const cap = b.def.capacity;
    const progress = this.sim.rideProgress(b);
    const running = b.phase === 'running' && progress !== null;
    const u = running ? walkU(progress, g.slot, cap) : b.phase === 'unloading' ? 1 : 0;
    // Point at u along the walk.
    let total = 0;
    for (let i = 1; i < walk.length; i++) total += pts[i].distanceTo(pts[i - 1]);
    let d = u * total;
    let i = 1;
    for (; i < walk.length - 1; i++) {
      const seg = pts[i].distanceTo(pts[i - 1]);
      if (d <= seg) break;
      d -= seg;
    }
    const from = pts[i - 1];
    const to = pts[i];
    const seg = from.distanceTo(to) || 1;
    const t = Math.min(1, d / seg);
    const ux = (to.x - from.x) / seg;
    const uz = (to.z - from.z) / seg;
    p.x = from.x + (to.x - from.x) * t;
    p.y = PATH_TOP;
    p.z = from.z + (to.z - from.z) * t;
    p.yaw = Math.atan2(ux, uz);
    // Waiting at the start or the end: a little crowd instead of everyone on one spot.
    const walking = u > 0 && u < 1;
    if (!walking) {
      const side = ((g.slot % 3) - 1) * 0.16;
      const back = Math.floor(g.slot / 3) * 0.17 * (u === 0 ? -1 : 1);
      p.x += -uz * side + ux * back;
      p.z += ux * side + uz * back;
    }
    this.yaws.set(g.id, p.yaw);
    // A slow, careful walk (half the usual step).
    if (walking) this.walking(p, g, time * 0.55);
    // A scare next to the guest: both arms flung up, a hop and a lean back.
    const scared = running && (model.scares ?? []).some((a) => u > a - 0.03 && u < a + 0.07);
    if (scared) {
      const shake = Math.sin(time * 30 + g.id) * 0.15;
      this.setLimbs(p, 0.35, -0.35, -2.7 + shake, -2.7 - shake);
      p.bob = 0.06 + Math.abs(Math.sin(time * 14 + g.id)) * 0.05;
      p.yaw += Math.sin(time * 20 + g.id) * 0.25;
    }
  }

  // ---------- outside the park: road, ticket booth, gate ----------

  /**
   * Outside the park. Arriving: out of the tunnel, up the stairs, to the booth window (pays, hand forward), through
   * the gate. Departing: through the gate, down the stairs into the tunnel. Up the stairs on the right half, down on
   * the left, so the two streams don't walk through each other.
   */
  private outside(g: Guest, p: Pose, time: number): void {
    const side = boothSide(g.id);
    const lane = 0.12 + Math.abs(g.offX) * 0.6;
    if (g.state === 'departing') return this.alongPath(p, g, departurePath(-lane), g.timer / DEPART_TIME, time);
    if (g.timer < ARRIVE_WALK) return this.alongPath(p, g, arrivalPath(lane), g.timer / ARRIVE_WALK, time);
    const booth = this.route[1].set(LANE_X + side * PAY_X, PATH_TOP, BOOTH_Z);
    if (g.timer < ARRIVE_WALK + PAY_TIME) {
      // At the window: facing the booth, handing over the money.
      p.x = booth.x;
      p.y = PATH_TOP;
      p.z = booth.z;
      p.yaw = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.setLimbs(p, 0, 0, g.balloon ? -0.5 : 0, -1.3 + Math.sin(time * 6 + g.id) * 0.2);
      return;
    }
    const inside = this.route[2].set(LANE_X + g.offX * 0.5, PATH_TOP, GATE_Z - 0.5);
    const t = Math.min(1, Math.max(0, (g.timer - ARRIVE_WALK - PAY_TIME) / (ARRIVE_TOTAL - ARRIVE_WALK - PAY_TIME)));
    p.x = booth.x + (inside.x - booth.x) * t;
    p.y = PATH_TOP;
    p.z = booth.z + (inside.z - booth.z) * t;
    p.yaw = Math.atan2(inside.x - booth.x, inside.z - booth.z);
    this.walking(p, g, time);
  }

  /** Walks the guest along a polyline (points in world units, y = height above the path level), t = 0..1. */
  private alongPath(p: Pose, g: Guest, pts: Point3[], t: number, time: number): void {
    let d = Math.min(1, Math.max(0, t)) * pathLength(pts);
    let i = 1;
    for (; i < pts.length - 1; i++) {
      const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
      if (d <= seg) break;
      d -= seg;
    }
    const a = pts[i - 1];
    const b = pts[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) || 1;
    const k = Math.min(1, d / seg);
    p.x = a.x + (b.x - a.x) * k;
    p.y = PATH_TOP + a.y + (b.y - a.y) * k;
    p.z = a.z + (b.z - a.z) * k;
    p.yaw = Math.atan2(b.x - a.x, b.z - a.z);
    this.walking(p, g, time);
  }

  /** Janitors: green work clothes, lime safety vest, green cap. Mechanics: navy overalls, orange vest, yellow hard hat. */
  private readonly janitor: Look = {
    ...PARK_UNIFORM, shirt: 0x2e8b57, pants: 0x1f3a2a, skin: SKINS[1], cap: 0x2e8b57, vest: 0xb5e61d, stripe: 0xe8eef2, tool: 'broom',
  };
  private readonly mechanic: Look = {
    ...PARK_UNIFORM, shirt: 0x2c4a7a, pants: 0x2c4a7a, skin: SKINS[2], cap: 0xf2c94c, vest: 0xf28c28, stripe: 0xe8eef2, tool: 'wrench',
  };
  /** Security guard: dark navy uniform and peaked cap, a gold badge stripe. */
  private readonly guard: Look = {
    ...PARK_UNIFORM, shirt: 0x2f3f66, pants: 0x1f2a44, skin: SKINS[3], cap: 0x22304d, vest: 0x2f3f66, stripe: 0xf2c94c,
  };
  private readonly wPos = { x: 0, y: 0 };

  /**
   * The tile a walker standing between two steps is about to step onto (their route's next tile, or the one they
   * already picked to wander to), or -1 if they are really stopping there.
   */
  private upcoming(g: Guest): number {
    if (g.state !== 'walking' && g.state !== 'leaving') return -1;
    const n = g.route.length ? g.route[g.route.length - 1] : (g.ahead ?? -1);
    return n >= 0 && n !== g.cell ? n : -1;
  }

  /** Worker walking the paths; a janitor sweeping, a mechanic hammering away at a ride, a mascot dancing. */
  private workerPose(w: Worker, time: number): Pose {
    const p = this.pose;
    this.sim.workerPosition(w, this.wPos);
    p.x = this.wPos.x;
    p.y = PATH_TOP;
    p.z = this.wPos.y;
    // Walking: round the corners like the guests do (between two steps: on the curve towards the next tile).
    const wAfter = w.next === w.cell && w.route.length ? w.route[w.route.length - 1] : -1;
    if (w.next !== w.cell) {
      this.sim.workerWalkPose(w, this.walk);
      p.x = this.walk.x;
      p.z = this.walk.y;
    } else if (wAfter >= 0 && wAfter !== w.cell) {
      this.sim.walkPose(w.prevCell, w.cell, wAfter, -1, 0, this.walk);
      p.x = this.walk.x + w.offX;
      p.z = this.walk.y + w.offY;
    }
    p.visible = true;
    p.bob = 0;
    p.sway = 0;
    this.setLimbs(p, 0, 0, 0, -0.35);
    if (w.next !== w.cell) {
      this.yaws.set(-w.id, Math.atan2(this.walk.dx, this.walk.dy));
      const s = Math.sin(time * 11 * w.speed + w.id) * 0.6;
      this.setLimbs(p, s, -s, -s * 0.8, -0.35);
      p.bob = Math.abs(Math.sin(time * 11 * w.speed + w.id)) * 0.02;
      // A guard on patrol strolls with hands behind the back; hurrying to someone, swings the arms.
      if (w.kind === 'guard' && w.job < 0) this.setLimbs(p, s, -s, 0.55, 0.55);
    } else if (w.work > 0 && w.kind === 'guard') {
      // Talking an angry guest down: facing them, wagging a raised finger, the other hand on the hip.
      const g = this.sim.guest(w.job);
      if (g) {
        this.sim.position(g, this.pos);
        this.yaws.set(-w.id, Math.atan2(this.pos.x - p.x, this.pos.y - p.z));
      }
      const s = Math.sin(time * 8 + w.id);
      this.setLimbs(p, 0, 0, 0.35, -1.75 + s * 0.25);
      p.sway = s * 0.05;
    } else if (w.kind === 'guard') {
      // Standing: hands behind the back, looking around now and then.
      this.setLimbs(p, 0, 0, 0.55, 0.55);
      this.yaws.set(-w.id, (this.yaws.get(-w.id) ?? 0) + Math.sin(time * 0.7 + w.id) * 0.004);
    } else if (w.work > 0 && w.kind === 'janitor' && this.world.hasBroken(w.task)) {
      // Fixing what vandals smashed: bent over it, hammering.
      const s = Math.max(0, Math.sin(time * 10 + w.id));
      this.setLimbs(p, 0.35, 0.35, -0.7, -0.6 - s * 1.1);
      p.bob = -0.05 - s * 0.01;
    } else if (w.work > 0 && w.kind === 'entertainer') {
      // Dance: arms up waving in turn, little hops; facing the partner, or turning round to call guests over.
      const s = Math.sin(time * 7 + w.id);
      this.setLimbs(p, s * 0.25, -s * 0.25, -2.6 + s * 0.5, -2.6 - s * 0.5);
      p.bob = Math.abs(Math.sin(time * 7 + w.id)) * 0.07;
      const partner = w.partner >= 0 ? this.sim.guest(w.partner) : undefined;
      if (partner?.state === 'dancing') {
        this.sim.position(partner, this.pos);
        this.yaws.set(-w.id, Math.atan2(this.pos.x - p.x, this.pos.y - p.z) + Math.sin(time * 1.5 + w.id) * 0.25);
      } else this.yaws.set(-w.id, time * 1.4 + w.id);
    } else if (w.work > 0 && w.kind === 'mechanic') {
      // Face the ride and work on it with the wrench.
      const b = this.world.buildings.get(w.job);
      if (b) {
        const f = footprint(b.def, b.rot);
        this.yaws.set(-w.id, Math.atan2(b.x + f.w / 2 - p.x, b.y + f.h / 2 - p.z));
      }
      const s = Math.sin(time * 12 + w.id);
      this.setLimbs(p, 0, 0, -0.35, -1.3 + s * 0.45);
      p.bob = -Math.abs(s) * 0.01;
    } else if (w.work > 0) {
      const s = Math.sin(time * 9 + w.id);
      this.setLimbs(p, 0, 0, -0.9 + s * 0.2, -0.7 - s * 0.2);
      p.sway = s * 0.6;
    }
    p.yaw = this.yaws.get(-w.id) ?? 0;
    return p;
  }

  private readonly cashier: Look = { ...PARK_UNIFORM, skin: SKINS[1] };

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
