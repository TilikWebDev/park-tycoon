import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { GRID_SIZE } from '../game/config';
import type { BuildingDef } from '../game/buildings';
import { DX, DZ, gates, layOut, LEVEL, pointAt, previewPoints, SEATS_PER_CAR, stationLength, testRun, TIME_STEP, TRACK_BASE, trackShape, trainCars, type Cursor, type TrackDesign } from '../game/track';

/**
 * Procedural low-poly models, one per building type. A model's origin is the building's top-left cell corner;
 * one cell = 1 world unit, x = grid column, z = grid row.
 *
 * Guest animation contract (used by Crowd, extend it rather than hard-coding per ride):
 * - `gate`: the entrance on the footprint edge (an arch for rides, a mat for shops), next to the entrance cell.
 * - `walkEnd`: end of the paved walkway inside, from the gate towards the platform/door.
 * - `seats`: one anchor per guest place. The guest walks path cell → gate → walkEnd → seat, stays there during the
 *   session (following the moving anchor), then walks back the same way.
 * - `hidden`: guests disappear at the end of the walkway (toilets).
 * - `walk`: a walk-through (the haunted house): the guests walk in single file along these points during the session
 *   (see `walkU`), wait at the first one while loading and at the last one while unloading, leave through the exit.
 *   `scares`: where along the walk (0..1) something jumps out; guests passing it get a fright.
 * - `sitting`: pose on the seat.
 * - `staff`: where workers stand (+z = where they face): ride operators by the gate, vendors behind counters.
 */
export interface RideState {
  phase: string;
  boarding: ReadonlySet<number>;
}

export interface Model {
  object: THREE.Group;
  /**
   * `progress`: 0..1 of the running ride session, null while the ride stands (loading/unloading).
   * `turn`: step-loading rides — which place is at the bottom, in places (fractional while turning).
   * `ride`: what the ride is doing (`phase`: loading / running / unloading…) and which seats (slot indices) have a
   * guest getting in or out right now (`boarding`: teacups open that cup's door).
   */
  update?: (time: number, progress: number | null, turn: number, ride: RideState) => void;
  /** One anchor per guest place (ride seats, tables). Anchor +z = where the guest faces. Absent → guests stand at the gate. */
  seats?: THREE.Object3D[];
  /** Guests are not drawn while inside (toilets). */
  hidden?: boolean;
  /** Walk-through: the path inside, start to end (see the contract above). */
  walk?: THREE.Object3D[];
  /** Places along `walk` (0..1) where a scare jumps out. */
  scares?: number[];
  /** Guests sit (legs forward) on the seats. */
  sitting?: boolean;
  /**
   * Round platform with things on it (teacups): guests walk around its rim — from the gate to the point next to
   * their seat — instead of straight across. `center` and a point on the `edge` give the circle.
   */
  rim?: { center: THREE.Object3D; edge: THREE.Object3D };
  /**
   * One point per seat to walk to first, in the clear, before stepping into the seat (bumper cars parked in a row:
   * up the free middle of the floor to the point level with the car, then in from the side, not through the others).
   */
  approach?: THREE.Object3D[];
  gate?: THREE.Object3D;
  walkEnd?: THREE.Object3D;
  /** Ride exit: gate on the edge next to the exit cell and the inner end of its walkway. */
  exitGate?: THREE.Object3D;
  exitWalkEnd?: THREE.Object3D;
  staff?: THREE.Object3D[];
}

type Parts = Omit<Model, 'object'>;

/** Walk-through: gap between guests in the file, as a share of the walk. */
const WALK_GAP = 0.055;

/**
 * Where guest `slot` is along a walk-through (0 = start, 1 = end) at `progress` (0..1) of the session: the first
 * guest leads, the others follow WALK_GAP apart; everyone is at the end when the session ends.
 */
export function walkU(progress: number, slot: number, capacity: number): number {
  const lead = progress * (1 + WALK_GAP * (capacity - 1));
  return Math.min(1, Math.max(0, lead - WALK_GAP * slot));
}
type Builder = (g: THREE.Group, def: BuildingDef) => Parts | void;

// ---------- materials ----------

/**
 * Soft cartoon light ramp: shadow sides stay bright and colorful (no black), with a gentle smooth turn into light —
 * the cozy mobile-game look. 32 steps, filtered, so there are no hard bands.
 */
const toonRamp = (() => {
  const N = 32;
  const data = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const x = i / (N - 1);
    const soft = x * x * (3 - 2 * x); // smoothstep: a soft knee between shade and light
    data[i] = Math.round(255 * (0.6 + 0.4 * soft));
  }
  const t = new THREE.DataTexture(data, N, 1, THREE.RedFormat);
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
})();

// ---------- night light: lamps and lit rides light everything around them ----------

/** Texels of the light map per grid cell. */
export const LIGHT_TEXELS = 2;
const LIGHT_SIZE = GRID_SIZE * LIGHT_TEXELS;

/**
 * Shared uniforms of the light map: the colored light reaching each spot of the park at full night (RGB), how strong
 * it is now (0 by day) and the area the map covers (x, z, width, depth). ParkView fills the map from lamps (warm
 * white) and rides (each its own color) and sets the strength from the time of day.
 */
export const NIGHT_LIGHT = {
  lampMap: {
    value: (() => {
      const t = new THREE.DataTexture(new Uint8Array(LIGHT_SIZE * LIGHT_SIZE * 4), LIGHT_SIZE, LIGHT_SIZE, THREE.RGBAFormat);
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      return t;
    })(),
  },
  lampStrength: { value: 0 },
  lampArea: { value: new THREE.Vector4(0, 0, GRID_SIZE, GRID_SIZE) },
};

/**
 * Makes a material take the night light: every surface (ground, paths, buildings, people) gets warm light added in
 * proportion to its own color — so it looks lit, not fogged.
 */
export function nightLit<M extends THREE.Material>(m: M): M {
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, NIGHT_LIGHT);
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'varying vec2 vLampXZ;\nvoid main() {')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        #ifdef USE_INSTANCING
          vLampXZ = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xz;
        #else
          vLampXZ = (modelMatrix * vec4(transformed, 1.0)).xz;
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        'uniform sampler2D lampMap;\nuniform float lampStrength;\nuniform vec4 lampArea;\nvarying vec2 vLampXZ;\nvoid main() {',
      )
      .replace(
        '#include <opaque_fragment>',
        `vec2 lampUv = (vLampXZ - lampArea.xy) / lampArea.zw;
        outgoingLight += diffuseColor.rgb * lampStrength * texture2D(lampMap, lampUv).rgb;
        #include <opaque_fragment>`,
      );
  };
  return m;
}

export function toonMaterial(color: number, params: THREE.MeshToonMaterialParameters = {}): THREE.MeshToonMaterial {
  return nightLit(new THREE.MeshToonMaterial({ color, gradientMap: toonRamp, ...params }));
}

const materials = new Map<number, THREE.MeshToonMaterial>();
/** Shared material per color. */
export function mat(color: number): THREE.MeshToonMaterial {
  let m = materials.get(color);
  if (!m) {
    m = toonMaterial(color);
    materials.set(color, m);
  }
  return m;
}

const lights = new Map<string, { m: THREE.MeshToonMaterial; phase: 0 | 1 }>();
/** Glowing material (bulbs, windows). */
/**
 * Brightness of everything that glows (bulbs, windows, lamps): dim in the day, bright at night. At night the bulbs
 * chase like fairground lights: the two bulb groups (phase 0 / 1) take turns being bright (`chase` 0..1 = how much).
 */
export function setGlowLevel(level: number, time: number, chase: number): void {
  const wave = 0.5 + 0.5 * Math.sin(time * 5);
  for (const { m, phase } of lights.values()) {
    const on = phase === 0 ? wave : 1 - wave;
    m.emissiveIntensity = level * (1 - chase * 0.65 * (1 - on));
  }
}

/** Glowing material; bulbs in a row alternate `phase` 0 / 1 so they chase at night. */
function glow(color: number, phase: 0 | 1 = 0): THREE.MeshToonMaterial {
  const key = `${color}:${phase}`;
  let l = lights.get(key);
  if (!l) {
    l = { m: toonMaterial(color, { emissive: color, emissiveIntensity: 0.9 }), phase };
    lights.set(key, l);
  }
  return l.m;
}

// ---------- shape helpers ----------

type Color = number | THREE.Material;
const material = (c: Color) => (typeof c === 'number' ? mat(c) : c);

function add<T extends THREE.Mesh>(parent: THREE.Object3D, mesh: T): T {
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/** Box standing on `y` (its bottom), centered at x/z. */
function box(p: THREE.Object3D, w: number, h: number, d: number, c: Color, x: number, y: number, z: number) {
  const m = add(p, new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material(c)));
  m.position.set(x, y + h / 2, z);
  return m;
}


function cone(p: THREE.Object3D, r: number, h: number, c: Color, x: number, y: number, z: number, seg = 16) {
  const m = add(p, new THREE.Mesh(new THREE.ConeGeometry(r, h, seg), material(c)));
  m.position.set(x, y + h / 2, z);
  return m;
}


const UP = new THREE.Vector3(0, 1, 0);
/** Thin cylinder from `a` to `b`. */
function beam(p: THREE.Object3D, a: THREE.Vector3Like, b: THREE.Vector3Like, r: number, c: Color, seg = 6) {
  const from = new THREE.Vector3().copy(a);
  const dir = new THREE.Vector3().copy(b).sub(from);
  const m = add(p, new THREE.Mesh(new THREE.CylinderGeometry(r, r, dir.length(), seg), material(c)));
  m.position.copy(from).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(UP, dir.normalize());
  return m;
}


// ---------- cozy style helpers: rounded, chunky, painted ----------

/** Rounded box standing on `y`, centered at x/z; `r` = corner radius (default: a quarter of the smallest side). */
function rbox(p: THREE.Object3D, w: number, h: number, d: number, c: Color, x: number, y: number, z: number, r?: number) {
  const radius = Math.min(r ?? Math.min(w, h, d) * 0.25, Math.min(w, h, d) / 2 - 1e-3);
  const m = add(p, new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, radius), material(c)));
  m.position.set(x, y + h / 2, z);
  return m;
}

/** Smooth ball centered at x/y/z. */
function ball(p: THREE.Object3D, r: number, c: Color, x: number, y: number, z: number) {
  const m = add(p, new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), material(c)));
  m.position.set(x, y, z);
  return m;
}

/** Capsule standing on `y` (total height h), centered at x/z. */
function capsule(p: THREE.Object3D, r: number, h: number, c: Color, x: number, y: number, z: number) {
  const m = add(p, new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.001, h - 2 * r), 6, 14), material(c)));
  m.position.set(x, y + h / 2, z);
  return m;
}

const puckCache = new Map<string, THREE.LatheGeometry>();
/** Cylinder with softly rounded top and bottom edges (a "puck"), standing on `y`. */
function puck(p: THREE.Object3D, r: number, h: number, c: Color, x: number, y: number, z: number, bevel = Math.min(h / 3, r / 4)) {
  const key = `${r}|${h}|${bevel}`;
  let geo = puckCache.get(key);
  if (!geo) {
    const pts: THREE.Vector2[] = [new THREE.Vector2(0, 0)];
    for (let i = 0; i <= 4; i++) {
      const a = -Math.PI / 2 + (i / 4) * (Math.PI / 2);
      pts.push(new THREE.Vector2(r - bevel + Math.cos(a) * bevel, bevel + Math.sin(a) * bevel));
    }
    for (let i = 0; i <= 4; i++) {
      const a = (i / 4) * (Math.PI / 2);
      pts.push(new THREE.Vector2(r - bevel + Math.cos(a) * bevel, h - bevel + Math.sin(a) * bevel));
    }
    pts.push(new THREE.Vector2(0, h));
    geo = new THREE.LatheGeometry(pts, 32);
    puckCache.set(key, geo);
  }
  const m = add(p, new THREE.Mesh(geo, material(c)));
  m.position.set(x, y, z);
  return m;
}

/**
 * Pennant on a pole top: a thin flat triangle (not a cone — from above that reads as a pyramid) flying towards +x
 * from the pole at x/z, its top edge at `top`, with a soft wave so it shows from every side.
 */
function pennant(p: THREE.Object3D, c: number, x: number, top: number, z: number, len = 0.2, h = 0.13) {
  const n = 6;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    const half = (h / 2) * (1 - k); // narrows to a point at the tip
    const wave = Math.sin(k * Math.PI * 1.4) * 0.025 * k;
    pos.push(k * len, -h / 2 + half, wave, k * len, -h / 2 - half, wave);
    if (i < n) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const m = add(p, new THREE.Mesh(geo, matDouble(c)));
  m.position.set(x, top, z);
  return m;
}

/** Ring (torus) lying flat at height y: trims, rims. */
function ring(p: THREE.Object3D, r: number, tube: number, c: Color, x: number, y: number, z: number) {
  const m = add(p, new THREE.Mesh(new THREE.TorusGeometry(r, tube, 8, 40), material(c)));
  m.rotation.x = Math.PI / 2;
  m.position.set(x, y, z);
  return m;
}

/**
 * Striped circus canopy: a soft cone of alternating color wedges with a scalloped valance (little rounded flaps)
 * along the edge. Returns the group; the base of the cone is at `y`.
 */
function canopy(p: THREE.Object3D, r: number, h: number, colors: number[], seg: number, x: number, y: number, z: number) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  p.add(g);
  const step = (Math.PI * 2) / seg;
  for (let i = 0; i < seg; i++) {
    const w = add(g, new THREE.Mesh(new THREE.ConeGeometry(r, h, 4, 1, true, i * step, step), matDouble(colors[i % colors.length])));
    w.position.y = h / 2;
  }
  // Scalloped flaps hanging from the rim.
  for (let i = 0; i < seg * 2; i++) {
    const a = ((i + 0.5) / (seg * 2)) * Math.PI * 2;
    const flap = ball(g, r * 0.11, colors[Math.floor(i / 2) % colors.length], Math.cos(a) * r * 0.98, -r * 0.04, Math.sin(a) * r * 0.98);
    flap.scale.set(1, 0.75, 0.35);
    flap.rotation.y = -a + Math.PI / 2;
  }
  return g;
}

const doubleMats = new Map<number, THREE.MeshToonMaterial>();
/** Material seen from both sides (open bowls, canopies). */
function matDouble(color: number): THREE.MeshToonMaterial {
  let m = doubleMats.get(color);
  if (!m) {
    m = toonMaterial(color, { side: THREE.DoubleSide });
    doubleMats.set(color, m);
  }
  return m;
}

/** Painted wood: soft vertical boards with grain, tinted by the material color. Shared texture. */
const woodTexture = (() => {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, S, S);
  const boards = 4;
  const bw = S / boards;
  for (let i = 0; i < boards; i++) {
    ctx.fillStyle = ['#f4f0ea', '#ebe5dc', '#f8f5f0', '#eee8df'][i];
    ctx.fillRect(i * bw + 1, 0, bw - 2, S);
    ctx.strokeStyle = 'rgba(150, 120, 90, 0.18)';
    for (let k = 0; k < 3; k++) {
      ctx.beginPath();
      const gx = i * bw + 5 + k * 8;
      ctx.moveTo(gx, 0);
      ctx.bezierCurveTo(gx + 3, S * 0.3, gx - 3, S * 0.7, gx + 1, S);
      ctx.stroke();
    }
  }
  ctx.fillStyle = 'rgba(120, 90, 60, 0.35)';
  for (let i = 1; i < boards; i++) ctx.fillRect(i * bw - 1, 0, 2, S);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
})();

const woodMats = new Map<number, THREE.MeshToonMaterial>();
/** Painted-wood material in the given color. */
export function wood(color: number): THREE.MeshToonMaterial {
  let m = woodMats.get(color);
  if (!m) {
    m = toonMaterial(color, { map: woodTexture });
    woodMats.set(color, m);
  }
  return m;
}

/** Invisible point where a guest sits or stands; +z is where they face. */
function anchor(p: THREE.Object3D, x: number, y: number, z: number, yaw = 0) {
  const a = new THREE.Object3D();
  a.position.set(x, y, z);
  a.rotation.y = yaw;
  p.add(a);
  return a;
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Ride motion over a session: speeds up for the first 15%, cruises, slows down for the last 15%. 0..1 → 0..1. */
export function easeRun(p: number): number {
  const a = 0.15;
  const x = Math.min(1, Math.max(0, p));
  const raw = x < a ? (x * x) / (2 * a) : x < 1 - a ? x - a / 2 : 1 - a - ((1 - x) * (1 - x)) / (2 * a);
  return raw / (1 - a);
}

const PALETTE = [0xef5a4f, 0x4aa8e8, 0xffc93c, 0xa77bd6, 0x3cc4a8, 0xff9645, 0xff7fae, 0x6cc860];
const WHITE = 0xfff8ec;
const GOLD = 0xffc93c;
const CREAM = 0xf6e6c4;

// ---------- rides ----------

const builders: Record<string, Builder> = {
  carousel(g, def) {
    // Cozy style: rounded cream base with a gold trim, raspberry platform, chunky striped canopy with scallops.
    puck(g, 0.99, 0.12, CREAM, 1, 0, 1);
    ring(g, 0.985, 0.025, GOLD, 1, 0.115, 1);
    const spin = new THREE.Group();
    spin.position.set(1, 0.12, 1);
    g.add(spin);
    puck(spin, 0.9, 0.09, 0xd2456a, 0, 0, 0);
    ring(spin, 0.9, 0.022, WHITE, 0, 0.085, 0);
    capsule(spin, 0.17, 1.3, WHITE, 0, 0.05, 0);
    for (const y of [0.32, 0.72, 1.08]) ring(spin, 0.175, 0.03, GOLD, 0, y, 0);

    const horses: THREE.Group[] = [];
    const seats: THREE.Object3D[] = [];
    const horseColors = [WHITE, 0xc98a5a, 0xf2c6d8, 0xd9a05b, WHITE, 0xb9d6f2];
    const manes = [0xffc93c, 0x7a4a2a, 0xd2456a, 0x7a4a2a, 0x4aa8e8, 0xffffff];
    // def.capacity horses: the first half on the outer ring, the rest on an inner one, between them.
    const outer = Math.ceil(def.capacity / 2);
    for (let i = 0; i < def.capacity; i++) {
      const inner = i >= outer;
      const k = inner ? i - outer : i;
      const n = inner ? def.capacity - outer : outer;
      const a = ((k + (inner ? 0.5 : 0)) / n) * Math.PI * 2;
      const r = inner ? 0.37 : 0.67;
      const h = new THREE.Group();
      h.position.set(Math.cos(a) * r, 0.09, Math.sin(a) * r);
      h.rotation.y = -a; // +z along the direction of travel
      spin.add(h);
      capsule(h, 0.022, 1.18, GOLD, 0, 0, 0);
      const body = new THREE.Group();
      body.position.y = 0.3;
      h.add(body);
      const c = horseColors[i % horseColors.length];
      // Chubby toy horse: capsule body, rounded head on a short neck, little legs, mane, tail and a red saddle.
      const torso = capsule(body, 0.065, 0.27, c, 0, -0.065, 0);
      torso.rotation.x = Math.PI / 2;
      torso.position.set(0, 0, 0);
      capsule(body, 0.04, 0.14, c, 0, 0.02, 0.1).rotation.x = -0.5;
      const head = rbox(body, 0.08, 0.08, 0.13, c, 0, 0.1, 0.16, 0.035);
      head.rotation.x = 0.35;
      ball(body, 0.012, 0x3a2a22, 0.035, 0.155, 0.19);
      ball(body, 0.012, 0x3a2a22, -0.035, 0.155, 0.19);
      rbox(body, 0.035, 0.1, 0.06, manes[i % manes.length], 0, 0.1, 0.08, 0.015);
      ball(body, 0.04, manes[i % manes.length], 0, 0.02, -0.15);
      rbox(body, 0.11, 0.035, 0.11, 0xd94040, 0, 0.05, -0.01, 0.015);
      for (const [lx, lz] of [[0.035, 0.08], [-0.035, 0.08], [0.035, -0.08], [-0.035, -0.08]]) capsule(body, 0.018, 0.13, c, lx, -0.16, lz);
      horses.push(body);
      seats.push(anchor(body, 0, 0.13, -0.02));
    }
    // Canopy: rim band with bulbs, striped cone with scallops, gold ball and a pennant on top.
    puck(spin, 1.06, 0.1, GOLD, 0, 1.22, 0, 0.03);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      ball(spin, 0.03, glow(i % 2 ? 0xffe680 : 0xff9ec0, (i % 2) as 0 | 1), Math.cos(a) * 1.07, 1.27, Math.sin(a) * 1.07);
    }
    canopy(spin, 1.1, 0.52, [def.color, WHITE], 12, 0, 1.32, 0);
    ball(spin, 0.08, GOLD, 0, 1.9, 0);
    capsule(spin, 0.012, 0.3, 0x8a6a50, 0, 1.92, 0);
    pennant(spin, 0xef5a4f, 0.008, 2.2, 0);

    return {
      seats,
      sitting: true,
      // Riders walk round the cream base, outside the horses, to the point level with their horse, then straight in
      // (inner horses sit between outer ones) — not through the poles and the other horses.
      rim: { center: anchor(g, 1, 0.12, 1), edge: anchor(g, 1.95, 0.12, 1) },
      update(t, p) {
        // Negative turn: the horses (facing +z along the circle) ride forwards, not backwards.
        // Two calm turns a session (it spun four times, too fast); horses rise and fall slowly.
        spin.rotation.y = p === null ? 0 : -easeRun(p) * Math.PI * 2 * 2;
        horses.forEach((hb, i) => (hb.position.y = 0.3 + (p === null ? 0 : Math.sin(t * 2.2 + i * 1.3) * 0.07)));
      },
    };
  },

  ferris(g, def) {
    const cx = 1.5;
    // The wheel stands at the front of its plot, by the entrance and exit (RCT: the station is right at the bottom
    // car). v0.55.12: it stood in the middle, riders walked 3–4 cells to each cabin and the wheel loaded very slowly.
    const cz = 2.25;
    const hubY = 2.05;
    const r = 1.3;
    // Cream stone base, wooden loading deck, a little ticket hut.
    rbox(g, 2.8, 0.14, 1.3, 0xe9dcc2, cx, 0, cz, 0.05);
    rbox(g, 1.0, 0.06, 0.5, wood(0xc98e57), cx, 0.13, cz + 0.45, 0.025);
    rbox(g, 0.36, 0.42, 0.32, wood(def.color), cx + 1.1, 0.13, cz + 0.45, 0.04);
    rbox(g, 0.44, 0.07, 0.4, WHITE, cx + 1.1, 0.55, cz + 0.45, 0.03);
    // Chunky white A-frames with gold joints.
    for (const side of [-0.38, 0.38]) {
      beam(g, v(cx - 1.0, 0.13, cz + side), v(cx, hubY, cz + side * 0.6), 0.055, WHITE, 12);
      beam(g, v(cx + 1.0, 0.13, cz + side), v(cx, hubY, cz + side * 0.6), 0.055, WHITE, 12);
      beam(g, v(cx - 0.55, 1.1, cz + side * 0.8), v(cx + 0.55, 1.1, cz + side * 0.8), 0.035, WHITE, 10);
      for (const x of [cx - 1.0, cx + 1.0]) puck(g, 0.09, 0.05, GOLD, x, 0.13, cz + side);
    }
    const wheel = new THREE.Group();
    wheel.position.set(cx, hubY, cz);
    g.add(wheel);
    beam(wheel, v(0, 0, -0.32), v(0, 0, 0.32), 0.1, 0xd9c08a, 16);
    for (const z of [-0.33, 0.33]) ball(wheel, 0.11, GOLD, 0, 0, z);
    for (const side of [-0.2, 0.2]) {
      add(wheel, new THREE.Mesh(new THREE.TorusGeometry(r, 0.05, 12, 72), mat(def.color))).position.z = side;
      add(wheel, new THREE.Mesh(new THREE.TorusGeometry(r * 0.45, 0.035, 10, 40), mat(def.color))).position.z = side;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        beam(wheel, v(0, 0, side), v(Math.cos(a) * r, Math.sin(a) * r, side), 0.02, WHITE, 8);
      }
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        ball(wheel, 0.032, glow(i % 2 ? 0xffe680 : 0x8fe0ff, (i % 2) as 0 | 1), Math.cos(a) * (r + 0.05), Math.sin(a) * (r + 0.05), side);
      }
    }
    // Round gondolas: a colored bowl with a little dome roof on a hanger; they always hang upright.
    const cabins: THREE.Group[] = [];
    const seats: THREE.Object3D[] = [];
    const count = 8;
    for (let i = 0; i < count; i++) {
      const c = new THREE.Group();
      const color = PALETTE[i % PALETTE.length];
      // Axle between the two rims (at z = ±0.2) that the gondola hangs from, with gold bushings on the rims;
      // without it the gondolas looked like they float in the air.
      beam(c, v(0, 0, -0.24), v(0, 0, 0.24), 0.022, 0x8a8f99, 10);
      for (const z of [-0.2, 0.2]) {
        const bush = add(c, new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.05, 14), mat(GOLD)));
        bush.rotation.x = Math.PI / 2;
        bush.position.z = z;
      }
      capsule(c, 0.018, 0.2, 0x8a8f99, 0, -0.18, 0);
      const roof = add(c, new THREE.Mesh(new THREE.SphereGeometry(0.19, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(WHITE)));
      roof.scale.y = 0.45;
      roof.position.y = -0.2;
      ring(c, 0.19, 0.018, color, 0, -0.2, 0);
      for (const [px, pz] of [[0.13, 0.13], [-0.13, 0.13], [0.13, -0.13], [-0.13, -0.13]]) capsule(c, 0.012, 0.22, 0xd9d9e0, px, -0.42, pz);
      const bowl = add(c, new THREE.Mesh(new THREE.SphereGeometry(0.2, 18, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), matDouble(color)));
      bowl.scale.y = 0.6;
      bowl.position.y = -0.38;
      ring(c, 0.2, 0.02, WHITE, 0, -0.38, 0);
      g.add(c);
      cabins.push(c);
      // Two seats side by side, facing out of the wheel.
      for (let s = 0; s < def.cabinSeats; s++) seats.push(anchor(c, def.cabinSeats > 1 ? (s ? 0.075 : -0.075) : 0, -0.38, 0));
    }
    const place = (rot: number) => {
      wheel.rotation.z = rot;
      cabins.forEach((c, i) => {
        const a = -Math.PI / 2 + (i / count) * Math.PI * 2 + rot;
        c.position.set(cx + Math.cos(a) * r, hubY + Math.sin(a) * r, cz);
      });
    };
    place(0);
    // Cabin i is at the bottom when the wheel is turned back by i places; a session is one more full turn.
    return {
      seats,
      sitting: true,
      update: (_t, p, turn) => place(-(turn / count) * Math.PI * 2 + (p === null ? 0 : easeRun(p) * Math.PI * 2)),
    };
  },

  coaster(g, def) {
    const pts = [
      [0.7, 0.5, 0.55], [2.0, 0.5, 0.55], [3.3, 2.2, 0.55], [4.45, 1.6, 1.2], [4.45, 0.6, 2.2],
      [3.2, 1.4, 2.5], [1.8, 0.7, 2.45], [0.55, 1.3, 1.8], [0.5, 0.6, 1.0],
    ].map(([x, y, z]) => v(x, y, z));
    const curve = new THREE.CatmullRomCurve3(pts, true);
    const N = 260;
    const left: THREE.Vector3[] = [];
    const right: THREE.Vector3[] = [];
    const tan = new THREE.Vector3();
    const side = new THREE.Vector3();
    for (let i = 0; i < N; i++) {
      const u = i / N;
      const p = curve.getPointAt(u);
      curve.getTangentAt(u, tan);
      side.crossVectors(tan, UP).normalize().multiplyScalar(0.09);
      left.push(p.clone().add(side));
      right.push(p.clone().sub(side));
    }
    // Chunky rounded rails, a thick spine below, wooden sleepers.
    for (const rail of [left, right]) {
      add(g, new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rail, true), N, 0.03, 10, true), mat(def.color)));
    }
    add(g, new THREE.Mesh(new THREE.TubeGeometry(curve, N, 0.045, 10, true), mat(0xa8412f))).position.y = -0.06;
    for (let i = 0; i < 90; i++) {
      const u = i / 90;
      const p = curve.getPointAt(u);
      curve.getTangentAt(u, tan);
      const tie = rbox(g, 0.26, 0.03, 0.05, 0x9a6638, 0, 0, 0, 0.012);
      tie.position.copy(p);
      tie.position.y -= 0.02;
      tie.lookAt(p.clone().add(tan));
    }
    for (let i = 0; i < 32; i++) {
      const p = curve.getPointAt(i / 32);
      if (p.y > 0.3) {
        beam(g, v(p.x, 0, p.z), v(p.x, p.y - 0.08, p.z), 0.03, WHITE, 10);
        puck(g, 0.06, 0.04, 0xd8cdb8, p.x, 0, p.z);
      }
    }
    // Chasing bulbs along the outer side of the track, red and gold.
    for (let i = 0; i < 64; i++) {
      const u = i / 64;
      const p = curve.getPointAt(u);
      curve.getTangentAt(u, tan);
      side.crossVectors(tan, UP).normalize().multiplyScalar(0.15);
      ball(g, 0.026, glow(i % 2 ? 0xffd23f : 0xff5f5f, (i % 2) as 0 | 1), p.x + side.x, p.y - 0.03, p.z + side.z);
    }
    // Station: wooden platform, steps up from the walkway, striped roof with scallops on rounded posts.
    rbox(g, 1.5, 0.34, 0.42, wood(0xd9b98a), 1.35, 0, 0.98, 0.04);
    for (let i = 0; i < 3; i++) rbox(g, 0.12, 0.11 * (i + 1), 0.4, wood(0xc9a474), 0.24 + i * 0.12, 0, 0.98, 0.02);
    // On the line of the steps (z 0.98): with the model nudged (`oz` in buildings.ts) that is the middle of the
    // entrance cell, so the walkway from the arch runs straight to the steps.
    const walkEnd = anchor(g, 0.2, 0, 0.98);
    for (const [x, z] of [[0.65, 0.4], [2.05, 0.4], [0.65, 1.15], [2.05, 1.15]]) capsule(g, 0.035, 1.08, WHITE, x, 0, z);
    for (let i = 0; i < 8; i++) rbox(g, 0.205, 0.07, 0.94, i % 2 ? WHITE : def.color, 0.63 + i * 0.205, 1.04, 0.78, 0.025);
    for (let i = 0; i < 16; i++) {
      for (const z of [0.31, 1.25]) {
        const f = ball(g, 0.05, Math.floor(i / 2) % 2 ? WHITE : def.color, 0.6 + i * 0.1, 1.02, z);
        f.scale.set(1, 0.65, 0.4);
      }
    }
    for (let i = 0; i < 9; i++) {
      for (const z of [0.28, 1.28]) ball(g, 0.026, glow(i % 2 ? 0xffd23f : WHITE, (i % 2) as 0 | 1), 0.6 + i * 0.19, 0.97, z);
    }

    // Train: one rounded car per place (def.capacity), one rider each, parked at the station between sessions.
    let station = 0;
    let best = Infinity;
    // Where the first car stops: far enough along the station that the whole train (8 cars) stands under its roof.
    const stop = v(2.12, 0.5, 0.55);
    for (let i = 0; i < 400; i++) {
      const d = curve.getPointAt(i / 400).distanceToSquared(stop);
      if (d < best) {
        best = d;
        station = i / 400;
      }
    }
    const cars: THREE.Group[] = [];
    const seats: THREE.Object3D[] = [];
    // Cars of def.cabinSeats riders side by side (two: a wider car).
    const per = def.cabinSeats;
    const carW = per > 1 ? 0.27 : 0.21;
    for (let i = 0; i < Math.ceil(def.capacity / per); i++) {
      const car = new THREE.Group();
      const c = i === 0 ? GOLD : PALETTE[(i + 1) % PALETTE.length];
      rbox(car, carW, 0.08, 0.25, c, 0, -0.01, 0, 0.035);
      rbox(car, carW, 0.11, 0.05, c, 0, 0.04, 0.1, 0.022);
      rbox(car, carW - 0.02, 0.12, 0.04, 0x4a3a5a, 0, 0.04, -0.105, 0.018);
      if (i === 0) ball(car, 0.03, glow(0xfff2b0), 0, 0.06, 0.13);
      g.add(car);
      cars.push(car);
      for (let s = 0; s < per; s++) seats.push(anchor(car, per > 1 ? (s ? 0.062 : -0.062) : 0, 0.09, 0));
    }
    const p = new THREE.Vector3();
    const place = (along: number) => {
      cars.forEach((car, i) => {
        const u = (((station + along - i * 0.026) % 1) + 1) % 1;
        curve.getPointAt(u, p);
        curve.getTangentAt(u, tan);
        car.position.set(p.x, p.y + 0.04, p.z);
        car.lookAt(p.x + tan.x, p.y + 0.04 + tan.y, p.z + tan.z);
      });
    };
    place(0);
    return { seats, walkEnd, sitting: true, update: (_t, prog) => place(prog === null ? 0 : easeRun(prog) * 2) };
  },

  bumper(g, def) {
    // Square-ish arena (model area W × H) with padded walls; openings in the walls wherever the entrance and exit
    // gates are (taken from the definition, so moving a gate never leaves a wall in the way).
    const { w: W, h: H, scale } = def.model;
    const offX = (def.w - W * scale) / 2;
    const offZ = (def.h - H * scale) / 2;
    const gaps: { edge: 'n' | 's' | 'w' | 'e'; at: number }[] = [];
    for (const cell of [def.entrance, def.exit]) {
      if (!cell) continue;
      const p = gatePoint(cell, def.w, def.h);
      const edge = p.nz < 0 ? 'n' : p.nz > 0 ? 's' : p.nx < 0 ? 'w' : 'e';
      gaps.push({ edge, at: edge === 'n' || edge === 's' ? (p.x - offX) / scale : (p.z - offZ) / scale });
    }
    rbox(g, W - 0.14, 0.07, H - 0.14, 0x4b5468, W / 2, 0, H / 2, 0.03);
    for (let x = 0.5; x < W - 0.2; x += 0.5) rbox(g, 0.05, 0.072, H - 0.3, 0x5a6479, x, 0, H / 2, 0.02);
    const T = 0.1;
    const wall = (edge: 'n' | 's' | 'w' | 'e') => {
      const along = edge === 'n' || edge === 's';
      const len = along ? W : H;
      const cuts = gaps.filter((q) => q.edge === edge).map((q) => q.at).sort((a, b) => a - b);
      let from = 0;
      for (const c of [...cuts, Infinity]) {
        const to = c === Infinity ? len : c - 0.3;
        if (to - from > 0.08) {
          const mid = (from + to) / 2;
          const x = along ? mid : edge === 'w' ? T * 0.8 : W - T * 0.8;
          const z = along ? (edge === 'n' ? T * 0.8 : H - T * 0.8) : mid;
          const w = along ? to - from : T;
          const d = along ? T : to - from;
          rbox(g, w, 0.18, d, def.color, x, 0.05, z, 0.045);
          rbox(g, w + 0.01, 0.04, d + 0.01, GOLD, x, 0.21, z, 0.018);
        }
        from = c + 0.3;
      }
    };
    for (const e of ['n', 's', 'w', 'e'] as const) wall(e);
    const corners: [number, number][] = [[0.12, 0.12], [W - 0.12, 0.12], [0.12, H - 0.12], [W - 0.12, H - 0.12]];
    for (const [x, z] of corners) {
      capsule(g, 0.05, 1.34, 0xd9dde6, x, 0, z);
      ball(g, 0.07, GOLD, x, 1.36, z);
    }
    for (const z of [0.12, H - 0.12]) beam(g, v(0.12, 1.3, z), v(W - 0.12, 1.3, z), 0.045, def.color, 12);
    for (const x of [0.12, W - 0.12]) beam(g, v(x, 1.3, 0.12), v(x, 1.3, H - 0.12), 0.045, def.color, 12);
    const nx = Math.round((W - 0.5) / 0.25);
    for (let i = 0; i < nx; i++) {
      for (const z of [0.12, H - 0.12]) cone(g, 0.065, 0.13, PALETTE[i % PALETTE.length], 0.35 + i * 0.25, 1.14, z, 12).rotation.x = Math.PI;
    }
    // Neon bulbs around the canopy frame: pink and cyan, chasing.
    for (let i = 0; i * 0.22 < W - 0.3; i++) {
      for (const z of [0.12, H - 0.12]) ball(g, 0.03, glow(i % 2 ? 0x6fe0ff : 0xff6fb5, (i % 2) as 0 | 1), 0.18 + i * 0.22, 1.36, z);
    }
    for (let i = 0; 0.3 + i * 0.2 < H - 0.25; i++) {
      for (const x of [0.12, W - 0.12]) ball(g, 0.03, glow(i % 2 ? 0x6fe0ff : 0xff6fb5, (i % 2) as 0 | 1), x, 1.36, 0.3 + i * 0.2);
    }
    // Bumper cars: chubby bodies on a fat rubber ring, a pole with a spark on top. Parked along the side walls
    // between sessions, so the walkways from the gates stay clear.
    const cars: THREE.Group[] = [];
    const seats: THREE.Object3D[] = [];
    const approach: THREE.Object3D[] = [];
    const parking: THREE.Vector3[] = [];
    const perSide = Math.ceil(def.capacity / 2);
    for (let i = 0; i < def.capacity; i++) {
      const car = new THREE.Group();
      const rubber = add(car, new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.04, 10, 24), mat(0x2b2f3a)));
      rubber.rotation.x = Math.PI / 2;
      rubber.position.y = 0.05;
      rbox(car, 0.2, 0.1, 0.27, PALETTE[i % PALETTE.length], 0, 0.02, 0, 0.045);
      rbox(car, 0.18, 0.09, 0.045, 0x3a3a4a, 0, 0.11, -0.095, 0.02);
      capsule(car, 0.01, 0.95, 0x9aa0aa, 0, 0.11, -0.12);
      ball(car, 0.025, glow(0xffe680), 0, 1.06, -0.12);
      g.add(car);
      cars.push(car);
      seats.push(anchor(car, 0, 0.11, 0.01));
      // Parked in two rows along the side walls between sessions.
      const side = i < perSide ? 0.42 : W - 0.42;
      const k = i % perSide;
      parking.push(v(side, 0.07, H * (0.2 + (perSide > 1 ? (k / (perSide - 1)) * 0.6 : 0.3))));
      // Level with the parked car, a third of the way into the free middle of the floor.
      approach.push(anchor(g, i < perSide ? side + 0.34 : side - 0.34, 0.07, parking[i].z));
    }
    const prev = cars.map(() => new THREE.Vector3());
    const place = (p: number | null) => {
      const run = p === null ? 0 : p * def.duration;
      const w = p === null ? 0 : Math.min(1, p * 8, (1 - p) * 8);
      cars.forEach((car, i) => {
        const a = run * 0.6; // unhurried bumping (was 0.9)
        const fx = W / 2 + (W / 2 - 0.45) * Math.sin(a * 0.9 + i * 1.1);
        const fz = H / 2 + (H / 2 - 0.45) * Math.sin(a * 1.3 + i * 2.3);
        const x = parking[i].x + (fx - parking[i].x) * w;
        const z = parking[i].z + (fz - parking[i].z) * w;
        const dx = x - prev[i].x;
        const dz = z - prev[i].z;
        if (dx * dx + dz * dz > 1e-6) car.rotation.y = Math.atan2(dx, dz);
        else if (p === null) car.rotation.y = 0;
        prev[i].set(x, 0, z);
        car.position.set(x, 0.07, z);
      });
    };
    place(null);
    return { seats, approach, sitting: true, update: (_t, p) => place(p) };
  },

  ghost(g, def) {
    // A haunted ruin you walk through. Model area 2×2: the entrance gate is in the middle of the front (z = 2), the
    // exit on the east side (x = 2, z = 1). No roof and walls lower than a person, so from above you see the guests
    // inside. A U-shaped corridor runs around a crypt in the middle: in by the front door, west, along the back,
    // down the east side and out of the side door. Four scares hide on the way (see `scares` and update()).
    const STONE = 0x8f7cb8;
    const CRYPT = 0x7a68a3;
    const CAP = 0x5b4a82;
    const FLOOR = 0x4a3d5c;
    const ROOF = 0x4b3b6e;
    const BONE = 0xf3ecdc;
    const H = 0.42;

    // Dark plank floor.
    rbox(g, 1.98, 0.05, 1.98, FLOOR, 1, 0, 1, 0.02);
    for (let i = 0; i < 9; i++) rbox(g, 0.012, 0.052, 1.9, 0x3c3150, 0.2 + i * 0.2, 0, 1, 0.004);
    // Walls (axis-aligned, from (x1, z1) to (x2, z2)) with a darker capping on top.
    const wall = (x1: number, z1: number, x2: number, z2: number, h = H, c = STONE) => {
      const w = Math.max(0.07, Math.abs(x2 - x1));
      const d = Math.max(0.07, Math.abs(z2 - z1));
      rbox(g, w, h, d, wood(c), (x1 + x2) / 2, 0.04, (z1 + z2) / 2, 0.025);
      rbox(g, w + 0.03, 0.04, d + 0.03, CAP, (x1 + x2) / 2, 0.04 + h, (z1 + z2) / 2, 0.015);
    };
    wall(0.035, 0.035, 0.035, 1.965); // west
    wall(0.035, 0.035, 1.965, 0.035); // back
    wall(0.035, 1.965, 0.84, 1.965); // front, left of the door
    wall(1.16, 1.965, 1.965, 1.965); // front, right of the door
    wall(1.965, 0.035, 1.965, 0.84); // east, behind the exit door
    wall(1.965, 1.16, 1.965, 1.965); // east, in front of the exit door
    wall(1.3, 1.42, 1.965, 1.42, H, CRYPT); // closes the front-right garden off the corridor
    // Door posts with little lanterns, front door and side door.
    for (const [x, z] of [[0.84, 1.965], [1.16, 1.965], [1.965, 0.84], [1.965, 1.16]] as const) {
      capsule(g, 0.045, 0.62, CAP, x, 0.04, z);
      ball(g, 0.04, glow(0xb98cff, x > 1.9 ? 1 : 0), x, 0.68, z);
    }

    // The crypt in the middle: a stone block, a slab on top with a coffin lid and a crooked cross.
    rbox(g, 0.62, H + 0.08, 0.74, wood(CRYPT), 0.99, 0.04, 1.05, 0.04);
    rbox(g, 0.68, 0.05, 0.8, CAP, 0.99, H + 0.12, 1.05, 0.02);
    rbox(g, 0.22, 0.06, 0.5, 0x6b4a3a, 0.99, H + 0.17, 1.08, 0.03);
    const cross = new THREE.Group();
    cross.position.set(0.99, H + 0.17, 0.75);
    cross.rotation.z = 0.15;
    g.add(cross);
    rbox(cross, 0.04, 0.3, 0.04, 0xc6c4d0, 0, 0, 0, 0.012);
    rbox(cross, 0.16, 0.04, 0.04, 0xc6c4d0, 0, 0.19, 0, 0.012);

    // A tall crooked tower in the back-left corner (behind the corridor from the usual view), pointed roof.
    puck(g, 0.15, 1.35, wood(0x7f6aac), 0.17, 0.04, 0.17, 0.04);
    ring(g, 0.16, 0.02, CAP, 0.17, 0.9, 0.17);
    cone(g, 0.22, 0.5, ROOF, 0.17, 1.39, 0.17, 20);
    ball(g, 0.04, GOLD, 0.17, 1.9, 0.17);
    rbox(g, 0.07, 0.16, 0.04, glow(0xffd23f, 1), 0.17, 1.05, 0.32, 0.02);

    // The garden in front on the right: tombstones, glowing pumpkins, a bare tree.
    for (const [x, z] of [[1.45, 1.6], [1.75, 1.75], [1.8, 1.55]]) {
      rbox(g, 0.12, 0.13, 0.05, 0xc6c4d0, x, 0.05, z, 0.02);
      ball(g, 0.06, 0xc6c4d0, x, 0.18, z).scale.set(1, 0.85, 0.4);
    }
    for (const [x, z, ph] of [[1.5, 1.82, 0], [0.7, 1.86, 1]] as const) {
      ball(g, 0.08, 0xff8a2a, x, 0.12, z).scale.set(1, 0.8, 1);
      for (const dx of [-0.028, 0.028]) ball(g, 0.014, glow(0xffd23f, ph), x + dx, 0.14, z + 0.07);
    }
    capsule(g, 0.03, 0.55, 0x5a4a44, 1.62, 0.05, 1.7);
    beam(g, v(1.62, 0.45, 1.7), v(1.78, 0.66, 1.62), 0.018, 0x5a4a44, 8);
    beam(g, v(1.62, 0.38, 1.7), v(1.5, 0.56, 1.78), 0.015, 0x5a4a44, 8);
    // Cobwebs in two corners of the corridor.
    for (const [x, z, a] of [[0.08, 1.92, 0], [1.92, 0.08, Math.PI]] as const) {
      const web = add(g, new THREE.Mesh(new THREE.CircleGeometry(0.2, 6, 0, Math.PI / 2), toonMaterial(0xe8e4f4, { transparent: true, opacity: 0.55, side: THREE.DoubleSide })));
      web.position.set(x, H + 0.04, z);
      web.rotation.set(Math.PI / 2, 0, a + Math.PI);
    }

    // The walk: in by the front door, west, along the back, down the east side, out of the side door.
    const pts: [number, number][] = [[1.0, 1.72], [0.36, 1.7], [0.35, 0.36], [1.64, 0.34], [1.64, 1.0], [1.88, 1.0]];
    const walk = pts.map(([x, z]) => anchor(g, x, 0, z));
    const lens = pts.slice(1).map(([x, z], i) => Math.hypot(x - pts[i][0], z - pts[i][1]));
    const total = lens.reduce((a, b) => a + b, 0);
    /** Share of the walk at `f` of segment `seg`. */
    const at = (seg: number, f: number) => (lens.slice(0, seg).reduce((a, b) => a + b, 0) + lens[seg] * f) / total;

    // ---- scares: each pops out (scale and slide) when guests come near, and slowly hides again ----
    const ghostMat = toonMaterial(0xf6f4ff, { emissive: 0xb8c4ff, emissiveIntensity: 0.35 });
    const boneMat = toonMaterial(BONE, { emissive: 0x6a6070, emissiveIntensity: 0.2 });
    const scares: { u: number; obj: THREE.Group; pop: number; apply: (k: number, t: number) => void }[] = [];
    const scare = (u: number, apply: (obj: THREE.Group, k: number, t: number) => void) => {
      const obj = new THREE.Group();
      g.add(obj);
      const s = { u, obj, pop: 0, apply: (k: number, t: number) => apply(obj, k, t) };
      s.apply(0, 0);
      scares.push(s);
      return obj;
    };

    // 1. A big spider drops down on its thread from a beam over the front corridor.
    rbox(g, 0.05, 0.05, 0.6, 0x5a4a44, 0.62, 0.86, 1.66, 0.015);
    const spider = scare(at(0, 0.55), (o, k, t) => {
      o.position.set(0.62, 0.86 - k * 0.42 + Math.sin(t * 9) * 0.015 * k, 1.66);
      o.scale.setScalar(Math.max(0.001, k));
    });
    ball(spider, 0.09, 0x2a2233, 0, -0.1, 0);
    ball(spider, 0.06, 0x2a2233, 0, -0.02, 0.06);
    for (const dx of [-0.025, 0.025]) ball(spider, 0.017, glow(0xff5f5f), dx, -0.01, 0.11);
    for (let i = 0; i < 4; i++) {
      for (const sx of [-1, 1]) beam(spider, v(0, -0.08, -0.06 + i * 0.05), v(sx * 0.2, -0.2, -0.1 + i * 0.07), 0.012, 0x2a2233, 5);
    }
    capsule(spider, 0.004, 0.45, 0xe8e4f4, 0, -0.02, 0);

    // 2. A ghost bursts out of the west wall.
    const ghost = scare(at(1, 0.45), (o, k, t) => {
      o.position.set(0.02 + k * 0.24, 0.42 + Math.sin(t * 6) * 0.02 * k, 0.4 + 1.34 * (1 - 0.45));
      o.scale.setScalar(Math.max(0.001, k * 1.15));
      o.rotation.z = (1 - k) * 0.6;
    });
    ghost.rotation.y = Math.PI / 4; // into the corridor, towards the guests coming up from the front
    ball(ghost, 0.14, ghostMat, 0, 0.12, 0);
    const skirt = add(ghost, new THREE.Mesh(new THREE.ConeGeometry(0.145, 0.24, 16, 1, true), ghostMat));
    skirt.rotation.x = Math.PI;
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      ball(ghost, 0.035, ghostMat, Math.cos(a) * 0.11, -0.11, Math.sin(a) * 0.11);
    }
    for (const dx of [-0.05, 0.05]) ball(ghost, 0.026, 0x2a2140, dx, 0.16, 0.12).scale.set(1, 1.4, 0.5);
    ball(ghost, 0.035, 0x2a2140, 0, 0.07, 0.13).scale.set(1, 1.3, 0.5); // "Boo!" mouth
    for (const sx of [-1, 1]) capsule(ghost, 0.03, 0.2, ghostMat, sx * 0.14, 0.05, 0.06).rotation.z = sx * -1.1;

    // 3. A skeleton jumps out of the back wall, arms up.
    const skel = scare(at(2, 0.45), (o, k, t) => {
      o.position.set(0.35 + 1.29 * 0.45, 0.06 + Math.abs(Math.sin(t * 8)) * 0.03 * k, 0.0 + k * 0.24);
      o.scale.setScalar(Math.max(0.001, k));
    });
    skel.rotation.y = -Math.PI / 4; // into the corridor, towards the guests coming along from the west
    ball(skel, 0.085, boneMat, 0, 0.52, 0);
    for (const dx of [-0.03, 0.03]) ball(skel, 0.022, 0x1e1828, dx, 0.53, 0.07);
    rbox(skel, 0.08, 0.035, 0.03, boneMat, 0, 0.42, 0.04, 0.01);
    capsule(skel, 0.018, 0.3, boneMat, 0, 0.12, 0);
    for (let i = 0; i < 4; i++) rbox(skel, 0.2 - i * 0.025, 0.02, 0.1, boneMat, 0, 0.36 - i * 0.05, 0.01, 0.008);
    for (const sx of [-1, 1]) {
      capsule(skel, 0.016, 0.26, boneMat, sx * 0.1, 0.38, 0.02).rotation.z = sx * -2.5;
      capsule(skel, 0.016, 0.26, boneMat, sx * 0.05, 0.0, 0);
    }

    // 4. Zombie hands grab out of the crypt's east wall.
    const hands = scare(at(3, 0.4), (o, k, t) => {
      o.position.set(1.28 + k * 0.16, 0.3, 0.34 + 0.66 * 0.4);
      o.scale.setScalar(Math.max(0.001, k));
      o.rotation.z = Math.sin(t * 10) * 0.12 * k;
    });
    for (const dz of [-0.09, 0.09]) {
      const arm = new THREE.Group();
      arm.position.set(0, dz * 0.4, dz);
      hands.add(arm);
      capsule(arm, 0.035, 0.22, 0x7fae6a, 0, 0, 0).rotation.z = -Math.PI / 2;
      ball(arm, 0.05, 0x8fbf78, 0.24, 0, 0);
      for (let f = 0; f < 3; f++) capsule(arm, 0.012, 0.07, 0x8fbf78, 0.27, 0.02, -0.03 + f * 0.03).rotation.z = -Math.PI / 2;
    }

    const lantern = glow(0xb98cff, 0);
    let lastT = 0;
    return {
      walk,
      walkEnd: walk[0],
      exitWalkEnd: walk[walk.length - 1],
      scares: scares.map((s) => s.u),
      update(t, progress) {
        const dt = Math.min(0.1, Math.max(0, t - lastT));
        lastT = t;
        for (const s of scares) {
          // Out while a guest is close (just before to a little after it); out fast, back in slowly.
          let near = false;
          if (progress !== null) {
            for (let k = 0; k < def.capacity && !near; k++) {
              const u = walkU(progress, k, def.capacity);
              near = u > s.u - 0.05 && u < s.u + 0.07;
            }
          }
          s.pop += ((near ? 1 : 0) - s.pop) * (1 - Math.exp(-dt * (near ? 22 : 2.5)));
          s.apply(s.pop, t);
        }
        lantern.emissiveIntensity = 0.6 + 0.4 * Math.abs(Math.sin(t * 2.3) * Math.sin(t * 1.3));
      },
    };
  },

  // ---------- food & facilities ----------

  foodcourt(g, def) {
    // Cobbled terrace, two open wooden kitchens with striped awnings, round tables under striped umbrellas.
    rbox(g, 2.92, 0.06, 1.92, 0xe9dcc3, 1.5, 0, 1, 0.025);
    for (let x = 0; x < 6; x++) for (let z = 0; z < 4; z++) if ((x + z) % 2) rbox(g, 0.44, 0.065, 0.44, 0xddcaa6, 0.27 + x * 0.49, 0, 0.27 + z * 0.49, 0.03);
    const staff: THREE.Object3D[] = [];
    // Open kiosk: back wall, counter in front, the cook stands between them.
    const kiosk = (x: number, color: number) => {
      rbox(g, 0.86, 0.86, 0.08, wood(0xfff0dc), x, 0.05, 0.1, 0.03);
      for (const sx of [-0.4, 0.4]) rbox(g, 0.08, 0.46, 0.36, wood(0xfff0dc), x + sx, 0.05, 0.28, 0.03);
      rbox(g, 0.84, 0.4, 0.12, wood(color), x, 0.05, 0.47, 0.035);
      rbox(g, 0.92, 0.06, 0.18, WHITE, x, 0.44, 0.47, 0.025);
      const aw = new THREE.Group();
      aw.position.set(x, 0.92, 0.32);
      aw.rotation.x = 0.3;
      g.add(aw);
      for (let i = 0; i < 6; i++) rbox(aw, 0.155, 0.035, 0.46, i % 2 ? WHITE : color, -0.39 + i * 0.155, 0, 0, 0.015);
      for (let i = 0; i < 6; i++) ball(aw, 0.075, i % 2 ? WHITE : color, -0.39 + i * 0.155, -0.005, 0.23).scale.set(1, 0.6, 0.35);
      rbox(g, 0.62, 0.17, 0.06, wood(color), x, 1.0, 0.1, 0.03);
      staff.push(anchor(g, x, 0.05, 0.28));
    };
    kiosk(0.62, def.color);
    kiosk(2.38, 0xe05a4a);
    const seats: THREE.Object3D[] = [];
    const umbrellas = [0xef5a4f, 0x4aa8e8, 0xffc93c, 0x6cc860];
    [0.55, 1.18, 1.82, 2.45].forEach((x, i) => {
      const z = 1.3;
      capsule(g, 0.035, 0.34, 0x9a8f80, x, 0.05, z);
      puck(g, 0.18, 0.04, WHITE, x, 0.36, z);
      capsule(g, 0.014, 0.52, 0xe8e0d0, x, 0.39, z);
      canopy(g, 0.32, 0.15, [umbrellas[i], WHITE], 8, x, 0.85, z);
      ball(g, 0.025, umbrellas[i], x, 1.01, z);
      for (const dz of [-0.28, 0.28]) {
        puck(g, 0.07, 0.2, wood(0xb07a45), x, 0.05, z + dz);
        seats.push(anchor(g, x, 0.25, z + dz, dz > 0 ? Math.PI : 0));
      }
    });
    return { seats, staff, sitting: true };
  },

  toilet(g) {
    // A proper little toilet house, taller than the guests: painted light-blue boards, a gabled roof, two
    // full-height doors with a boy and a girl figure, and "WC" plates over the doors and on the gable.
    rbox(g, 0.88, 0.05, 0.8, 0xc9c2b4, 0.5, 0, 0.48, 0.02);
    rbox(g, 0.82, 0.95, 0.68, wood(0xdcecf7), 0.5, 0.04, 0.47, 0.04);
    const gable = new THREE.Shape([new THREE.Vector2(-0.5, 0), new THREE.Vector2(0.5, 0), new THREE.Vector2(0, 0.34)]);
    const roof = add(
      g,
      new THREE.Mesh(new THREE.ExtrudeGeometry(gable, { depth: 0.78, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 3 }), mat(0x4f7fae)),
    );
    roof.position.set(0.5, 0.98, 0.08);
    // Doors (blue / pink) with knobs and a white figure each: a boy (round body) and a girl (dress).
    for (const [x, color] of [[0.28, 0x4f86c6], [0.72, 0xe07a9a]] as const) {
      rbox(g, 0.3, 0.68, 0.04, color, x, 0.05, 0.82, 0.03);
      rbox(g, 0.34, 0.05, 0.05, WHITE, x, 0.72, 0.825, 0.02);
      ball(g, 0.02, GOLD, x + (x < 0.5 ? 0.1 : -0.1), 0.38, 0.85);
      // Flat painted pictogram on the door (a hair in front of it, so the faces never overlap).
      const icon = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.26), pictogram(x < 0.5 ? 'boy' : 'girl'));
      icon.position.set(x, 0.47, 0.846);
      g.add(icon);
    }
    // One "WC" plate over the doors, on a small backing board standing off the wall.
    rbox(g, 0.44, 0.17, 0.025, WHITE, 0.5, 0.79, 0.825, 0.012);
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.14), signMaterial('WC'));
    plate.position.set(0.5, 0.875, 0.8395);
    g.add(plate);
    return { hidden: true, staff: [] }; // no attendant at the toilets
  },

  firstaid(g) {
    // A small white clinic: a flat roof with a red cross sign on top, a pale-blue door with a red cross over it,
    // a window on each side. Guests go in to lie down (not drawn inside).
    const RED = 0xd9534f;
    rbox(g, 0.88, 0.05, 0.8, 0xc9c2b4, 0.5, 0, 0.48, 0.02);
    rbox(g, 0.82, 0.82, 0.68, WHITE, 0.5, 0.04, 0.47, 0.04);
    rbox(g, 0.9, 0.08, 0.76, RED, 0.5, 0.86, 0.47, 0.03);
    // Door and windows on the front (+z).
    rbox(g, 0.28, 0.56, 0.04, 0x9cc8e6, 0.5, 0.05, 0.82, 0.03);
    ball(g, 0.02, GOLD, 0.6, 0.32, 0.845);
    for (const x of [0.2, 0.8]) rbox(g, 0.16, 0.18, 0.03, 0xbfe3f5, x, 0.42, 0.82, 0.02);
    // Red cross plate over the door.
    rbox(g, 0.26, 0.2, 0.025, WHITE, 0.5, 0.64, 0.83, 0.02);
    rbox(g, 0.16, 0.05, 0.02, RED, 0.5, 0.715, 0.845, 0.008);
    rbox(g, 0.05, 0.16, 0.02, RED, 0.5, 0.655, 0.845, 0.008);
    // A big cross sign standing on the roof, seen from afar.
    rbox(g, 0.36, 0.3, 0.05, WHITE, 0.5, 0.94, 0.5, 0.03);
    rbox(g, 0.26, 0.08, 0.06, RED, 0.5, 1.05, 0.5, 0.01);
    rbox(g, 0.08, 0.24, 0.06, RED, 0.5, 0.97, 0.5, 0.01);
    return { hidden: true, staff: [] };
  },

  // ---------- decor ----------

  tree(g, def) {
    // Cozy round tree: tapered trunk with a root flare, a crown of soft overlapping balls, lighter on top.
    const t = varied(g);
    capsule(t, 0.075, 0.55, 0x8a5a36, 0, -0.04, 0);
    puck(t, 0.11, 0.05, 0x7a4e2e, 0, 0, 0);
    const dark = 0x4f9a3c;
    const light = 0x8ccc58;
    ball(t, 0.3, def.color, 0, 0.72, 0);
    ball(t, 0.22, dark, 0.2, 0.62, 0.05);
    ball(t, 0.22, dark, -0.18, 0.64, -0.08);
    ball(t, 0.2, def.color, 0.05, 0.66, 0.2);
    ball(t, 0.2, light, -0.06, 0.92, 0.04);
    ball(t, 0.14, light, 0.12, 0.98, -0.06);
  },

  pine(g, def) {
    // Soft fir: three rounded tiers, lighter on top, on a short trunk.
    const t = varied(g);
    capsule(t, 0.06, 0.34, 0x8a5a36, 0, -0.04, 0);
    const tiers: [number, number, number, number][] = [[0.36, 0.42, 0.2, def.color], [0.28, 0.38, 0.46, 0x4f9a5a], [0.19, 0.32, 0.7, 0x6cb86a]];
    for (const [r, h, y, c] of tiers) {
      cone(t, r, h, c, 0, y, 0, 18);
      ball(t, r * 0.92, c, 0, y + 0.02, 0).scale.set(1, 0.28, 1);
    }
    ball(t, 0.05, 0x8ccc58, 0, 1.04, 0);
  },

  bush(g, def) {
    const t = varied(g);
    ball(t, 0.22, def.color, 0, 0.17, 0);
    ball(t, 0.17, 0x4f9a3c, 0.15, 0.13, 0.08);
    ball(t, 0.16, 0x8ccc58, -0.13, 0.13, -0.05);
    ball(t, 0.12, 0x8ccc58, 0.02, 0.3, 0.04);
    for (const [x, z] of [[0.12, 0.17], [-0.16, 0.08], [0.02, -0.18]]) ball(t, 0.028, 0xff8fb0, x, 0.22, z);
  },

  flowers(g) {
    // Round stone planter with soil and plump flowers on stems.
    puck(g, 0.42, 0.12, 0xd8cdb8, 0.5, 0, 0.5, 0.04);
    puck(g, 0.37, 0.13, 0x7a5232, 0.5, 0, 0.5, 0.03);
    const colors = [0xef5a4f, 0xffc93c, WHITE, 0xff7fae, 0xa77bd6];
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + Math.random() * 0.3;
      const rr = i % 2 ? 0.24 : 0.12;
      const x = 0.5 + Math.cos(a) * rr;
      const z = 0.5 + Math.sin(a) * rr;
      capsule(g, 0.012, 0.12, 0x4f9a3c, x, 0.11, z);
      ball(g, 0.045, colors[(Math.random() * colors.length) | 0], x, 0.25, z);
      ball(g, 0.018, GOLD, x, 0.285, z);
    }
    ball(g, 0.08, 0x6cb86a, 0.5, 0.18, 0.5);
  },

  lamp(g) {
    puck(g, 0.08, 0.08, 0x2f4a3a, 0.5, 0, 0.5);
    capsule(g, 0.026, 1.0, 0x2f4a3a, 0.5, 0.06, 0.5);
    ball(g, 0.085, glow(0xffe8a0), 0.5, 1.08, 0.5);
    cone(g, 0.12, 0.1, 0x2f4a3a, 0.5, 1.14, 0.5, 18);
    ball(g, 0.025, 0x2f4a3a, 0.5, 1.26, 0.5);
  },

  bench(g) {
    // Wooden slats on rounded dark iron legs.
    const iron = 0x4f4a44;
    for (const x of [0.2, 0.8]) {
      rbox(g, 0.06, 0.2, 0.3, iron, x, 0, 0.5, 0.025);
      rbox(g, 0.06, 0.26, 0.05, iron, x, 0.2, 0.37, 0.02);
    }
    for (let i = 0; i < 3; i++) rbox(g, 0.74, 0.035, 0.085, wood(0xc98e57), 0.5, 0.2, 0.42 + i * 0.09, 0.015);
    for (let i = 0; i < 2; i++) rbox(g, 0.74, 0.075, 0.035, wood(0xb87d4a), 0.5, 0.29 + i * 0.1, 0.36, 0.015);
  },

  sign(g, def) {
    // Signpost: a wooden post on a small stone foot, three painted arrow boards pointing different ways.
    puck(g, 0.14, 0.06, 0xc9b28a, 0.5, 0, 0.5, 0.02);
    capsule(g, 0.035, 0.98, 0x8a5a36, 0.5, 0.04, 0.5);
    ball(g, 0.05, GOLD, 0.5, 1.03, 0.5);
    const arrow = new THREE.Shape();
    arrow.moveTo(0.03, -0.055);
    arrow.lineTo(0.33, -0.055);
    arrow.lineTo(0.41, 0);
    arrow.lineTo(0.33, 0.055);
    arrow.lineTo(0.03, 0.055);
    arrow.closePath();
    const boards: [number, number, number][] = [[0.88, 0.35, def.color], [0.72, 2.5, 0xf2b84b], [0.56, -1.4, 0xe0574a]];
    for (const [y, yaw, color] of boards) {
      const pivot = new THREE.Group();
      pivot.position.set(0.5, y, 0.5);
      pivot.rotation.y = yaw;
      g.add(pivot);
      const geo = new THREE.ExtrudeGeometry(arrow, { depth: 0.03, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 2 });
      geo.translate(0, 0, -0.015);
      add(pivot, new THREE.Mesh(geo, mat(color)));
      // A light stripe painted along the board.
      rbox(pivot, 0.2, 0.014, 0.052, WHITE, 0.19, -0.007, 0, 0.005); // a bit thicker than the board: no shared faces
    }
  },

  fountain(g, def) {
    // Round stone basin with a rounded rim, a tiered column and bouncing water drops.
    // The water discs sit a hair above the stone tops: same-height tops flicker (z-fighting).
    puck(g, 0.96, 0.24, 0xe2d6c0, 1, 0, 1, 0.07);
    puck(g, 0.84, 0.05, def.color, 1, 0.2, 1, 0.02);
    ring(g, 0.9, 0.05, 0xf0e6d2, 1, 0.24, 1);
    capsule(g, 0.13, 0.62, 0xeee4d2, 1, 0.2, 1);
    puck(g, 0.36, 0.1, 0xe2d6c0, 1, 0.72, 1, 0.04);
    puck(g, 0.3, 0.04, def.color, 1, 0.79, 1, 0.015);
    const jet = cone(g, 0.06, 0.3, 0xcff0ff, 1, 0.82, 1, 16);
    const drops: THREE.Mesh[] = [];
    for (let i = 0; i < 10; i++) drops.push(ball(g, 0.03, 0xcff0ff, 1, 1, 1));
    return {
      update(t) {
        jet.scale.y = 1 + Math.sin(t * 6) * 0.2;
        drops.forEach((d, i) => {
          const k = (t * 0.8 + i / 10) % 1;
          const a = (i / 10) * Math.PI * 2;
          const rr = 0.15 + k * 0.55;
          d.position.set(1 + Math.cos(a) * rr, 1.1 + k * 0.4 - k * k * 1.2, 1 + Math.sin(a) * rr);
        });
      },
    };
  },

};

/** Decor gets a random turn and size so a row of trees doesn't look stamped. */
function varied(g: THREE.Group): THREE.Group {
  const t = new THREE.Group();
  t.position.set(0.5, 0, 0.5);
  t.rotation.y = Math.random() * Math.PI * 2;
  const s = 0.85 + Math.random() * 0.35;
  t.scale.set(s, s, s);
  g.add(t);
  return t;
}

const pictograms = new Map<string, THREE.MeshToonMaterial>();
/** Flat white toilet pictogram (boy: round body, girl: dress) on a transparent background. */
function pictogram(kind: 'boy' | 'girl'): THREE.MeshToonMaterial {
  let m = pictograms.get(kind);
  if (m) return m;
  const W = 128;
  const H = 222;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(W / 2, 30, 24, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  if (kind === 'boy') {
    ctx.roundRect(W / 2 - 30, 62, 60, 92, 18);
    ctx.fill();
    ctx.fillRect(W / 2 - 26, 140, 20, 76);
    ctx.fillRect(W / 2 + 6, 140, 20, 76);
  } else {
    ctx.moveTo(W / 2, 60);
    ctx.lineTo(W / 2 + 44, 168);
    ctx.lineTo(W / 2 - 44, 168);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(W / 2 - 22, 160, 16, 56);
    ctx.fillRect(W / 2 + 6, 160, 16, 56);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  m = toonMaterial(0xffffff, { map: tex, transparent: true, alphaTest: 0.5 });
  pictograms.set(kind, m);
  return m;
}

const signMats = new Map<string, THREE.MeshToonMaterial>();
/** White bold letters on a blue sign (rounded plate or a round badge). */
function signMaterial(text: string, round = false): THREE.MeshToonMaterial {
  const key = `${text}|${round}`;
  let m = signMats.get(key);
  if (m) return m;
  const W = 256;
  const H = round ? 256 : 96;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#2f6fb5';
  ctx.beginPath();
  if (round) ctx.arc(W / 2, H / 2, W / 2 - 4, 0, Math.PI * 2);
  else ctx.roundRect(4, 4, W - 8, H - 8, 22);
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${round ? 110 : 70}px "Arial Rounded MT Bold", "Arial Black", system-ui, sans-serif`;
  ctx.fillText(text, W / 2, H / 2 + 4);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  m = toonMaterial(0xffffff, { map: tex, transparent: round });
  signMats.set(key, m);
  return m;
}

// ---------- novelty shops: the kiosk is the product, like in tycoon games ----------

const patternMats = new Map<string, THREE.MeshToonMaterial>();
/** Material with a painted pattern (vertical stripes or a waffle grid), seen from both sides (open kiosk walls). */
function patternMat(kind: 'stripes' | 'waffle', c1: number, c2: number, repeat = 1): THREE.MeshToonMaterial {
  const key = `${kind}|${c1}|${c2}|${repeat}`;
  let m = patternMats.get(key);
  if (m) return m;
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
  ctx.fillStyle = hex(c1);
  ctx.fillRect(0, 0, S, S);
  ctx.fillStyle = hex(c2);
  if (kind === 'stripes') {
    for (let i = 0; i < 8; i += 2) ctx.fillRect((i * S) / 8, 0, S / 8, S);
  } else {
    // Waffle: a diamond grid of darker grooves.
    ctx.strokeStyle = hex(c2);
    ctx.lineWidth = 5;
    for (let i = -S; i < 2 * S; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + S, S);
      ctx.moveTo(i + S, 0);
      ctx.lineTo(i, S);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, 1);
  tex.anisotropy = 4;
  m = toonMaterial(0xffffff, { map: tex, side: THREE.DoubleSide });
  patternMats.set(key, m);
  return m;
}

/** Top half of a ball (a dome), squashed by `sy`, sitting on height y, centred on the cell. */
function dome(g: THREE.Object3D, r: number, c: Color, y: number, sy = 1) {
  const d = add(g, new THREE.Mesh(new THREE.SphereGeometry(r, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2), material(c)));
  d.scale.y = sy;
  d.position.set(0.5, y, 0.5);
  return d;
}

/** Height of the kiosk roof top, where the big product sign stands. */
const ROOF_TOP = 1.06;

/**
 * Tycoon-style food kiosk: a square painted booth with a wide open counter across the whole front (the vendor is
 * always in view), a striped scalloped awning, and a flat roof for a big product sign on top.
 */
function kiosk(g: THREE.Group, color: number): void {
  rbox(g, 0.86, 0.05, 0.76, 0xd8c7a6, 0.5, 0, 0.47, 0.02);
  rbox(g, 0.82, 0.95, 0.08, wood(0xfff0dc), 0.5, 0.04, 0.15, 0.03);
  for (const x of [0.12, 0.88]) rbox(g, 0.08, 0.95, 0.66, wood(0xfff0dc), x, 0.04, 0.47, 0.03);
  rbox(g, 0.76, 0.3, 0.12, wood(color), 0.5, 0.04, 0.78, 0.035);
  rbox(g, 0.86, 0.05, 0.2, WHITE, 0.5, 0.34, 0.78, 0.02);
  rbox(g, 0.94, 0.09, 0.82, wood(color), 0.5, 0.97, 0.47, 0.035);
  // Striped awning over the counter, scallops along its edge.
  const aw = new THREE.Group();
  aw.position.set(0.5, 0.95, 0.9);
  aw.rotation.x = 0.45;
  g.add(aw);
  for (let i = 0; i < 6; i++) rbox(aw, 0.155, 0.03, 0.26, i % 2 ? WHITE : color, -0.39 + i * 0.155, 0, 0, 0.013);
  for (let i = 0; i < 6; i++) ball(aw, 0.075, i % 2 ? WHITE : color, -0.39 + i * 0.155, -0.005, 0.13).scale.set(1, 0.6, 0.35);
}

/** Burger bar: kiosk with a giant burger on the roof. */
const burgerShop: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  const bun = 0xe8a95a;
  puck(g, 0.32, 0.11, bun, 0.5, y, 0.5, 0.05);
  puck(g, 0.34, 0.08, 0x6b3d1f, 0.5, y + 0.1, 0.5, 0.03);
  const cheese = rbox(g, 0.5, 0.02, 0.5, 0xffc93c, 0.5, y + 0.18, 0.5, 0.008);
  cheese.rotation.y = Math.PI / 4;
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 2;
    ball(g, 0.035, 0xffc93c, 0.5 + Math.cos(a) * 0.35, y + 0.16, 0.5 + Math.sin(a) * 0.35).scale.set(1, 1.5, 1);
  }
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    ball(g, 0.045, 0x6cc860, 0.5 + Math.cos(a) * 0.31, y + 0.2, 0.5 + Math.sin(a) * 0.31).scale.set(1, 0.45, 1);
  }
  puck(g, 0.3, 0.035, 0xe5483a, 0.5, y + 0.2, 0.5, 0.012);
  dome(g, 0.33, bun, y + 0.235, 0.7);
  for (let i = 0; i < 14; i++) {
    const phi = 0.25 + (i % 3) * 0.3;
    const th = i * 2.4;
    const seed = ball(
      g,
      0.017,
      0xfff6dc,
      0.5 + Math.sin(phi) * Math.cos(th) * 0.33,
      y + 0.235 + Math.cos(phi) * 0.33 * 0.7,
      0.5 + Math.sin(phi) * Math.sin(th) * 0.33,
    );
    seed.scale.set(1, 0.5, 1.6);
    seed.rotation.y = th;
  }
  return { staff: [anchor(g, 0.5, 0.05, 0.52)] };
};

/** Ice cream stall: kiosk with a giant waffle cone and scoops on the roof. */
const iceCreamShop: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  const c = add(g, new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.42, 24), patternMat('waffle', 0xe8b06a, 0xb97a3a, 2)));
  c.rotation.x = Math.PI;
  c.position.set(0.5, y + 0.21, 0.5);
  ring(g, 0.175, 0.03, 0xd79a50, 0.5, y + 0.42, 0.5);
  ball(g, 0.21, def.color, 0.5, y + 0.52, 0.5);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ball(g, i % 2 ? 0.045 : 0.035, def.color, 0.5 + Math.cos(a) * 0.19, y + 0.43, 0.5 + Math.sin(a) * 0.19).scale.set(1, 1.5, 1);
  }
  ball(g, 0.15, 0xfff3e0, 0.5, y + 0.74, 0.5);
  ball(g, 0.055, 0xe03a3a, 0.5, y + 0.92, 0.5);
  beam(g, v(0.5, y + 0.96, 0.5), v(0.54, y + 1.05, 0.48), 0.009, 0x4f7a3a, 6);
  const sprinkle = [0xffc93c, 0x4aa8e8, 0x6cc860, 0xffffff, 0xa77bd6];
  for (let i = 0; i < 14; i++) {
    const phi = 0.4 + ((i * 7) % 8) * 0.12;
    const th = i * 2.1;
    const sp = capsule(
      g,
      0.007,
      0.04,
      sprinkle[i % sprinkle.length],
      0.5 + Math.sin(phi) * Math.cos(th) * 0.21,
      y + 0.5 + Math.cos(phi) * 0.21,
      0.5 + Math.sin(phi) * Math.sin(th) * 0.21,
    );
    sp.rotation.set(th, 0, 1.2);
  }
  return { staff: [anchor(g, 0.5, 0.05, 0.52)] };
};

/** Drinks stall: kiosk with a giant striped soda cup and a bent straw on the roof. */
const drinksShop: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  const cup = add(g, new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.16, 0.46, 28), patternMat('stripes', def.color, WHITE, 3)));
  cup.position.set(0.5, y + 0.23, 0.5);
  ring(g, 0.225, 0.025, WHITE, 0.5, y + 0.46, 0.5);
  dome(g, 0.23, WHITE, y + 0.46, 0.35);
  beam(g, v(0.55, y + 0.5, 0.48), v(0.62, y + 0.85, 0.46), 0.035, 0xef5a4f, 12);
  ball(g, 0.035, 0xef5a4f, 0.62, y + 0.85, 0.46);
  beam(g, v(0.62, y + 0.85, 0.46), v(0.52, y + 0.95, 0.45), 0.035, 0xef5a4f, 12);
  return { staff: [anchor(g, 0.5, 0.05, 0.52)] };
};

/** Coffee stall: kiosk with a giant steaming mug on the roof. */
const coffeeShop: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  puck(g, 0.24, 0.4, WHITE, 0.5, y, 0.5, 0.04);
  puck(g, 0.245, 0.1, def.color, 0.5, y + 0.14, 0.5, 0.02);
  puck(g, 0.2, 0.02, 0x5a3420, 0.5, y + 0.385, 0.5, 0.008);
  const handle = add(g, new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.03, 10, 24), mat(WHITE)));
  handle.position.set(0.76, y + 0.22, 0.5);
  // Steam: three soft puffs rising and fading in turn.
  const steamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, depthWrite: false });
  const puffs: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const p = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8), steamMat.clone());
    g.add(p);
    puffs.push(p);
  }
  return {
    staff: [anchor(g, 0.5, 0.05, 0.52)],
    update(t) {
      puffs.forEach((p, i) => {
        const k = (t * 0.45 + i / 3) % 1;
        p.position.set(0.5 + Math.sin(t * 2 + i * 2) * 0.06, y + 0.45 + k * 0.45, 0.5);
        p.scale.setScalar(0.7 + k * 0.8);
        (p.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - k);
      });
    },
  };
};

/** Hot dog stall: kiosk with a giant hot dog (bun, sausage, a zigzag of mustard) on the roof. */
const hotdogShop: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  for (const dz of [-0.07, 0.07]) {
    const bun = capsule(g, 0.1, 0.62, 0xe8b06a, 0.5, y, 0.5 + dz);
    bun.rotation.z = Math.PI / 2;
    bun.position.y = y + 0.1;
  }
  const sausage = capsule(g, 0.085, 0.8, 0xc0503a, 0.5, y, 0.5);
  sausage.rotation.z = Math.PI / 2;
  sausage.position.y = y + 0.17;
  for (let i = 0; i < 9; i++) ball(g, 0.024, 0xffd23f, 0.2 + i * 0.075, y + 0.255, 0.5 + (i % 2 ? 0.03 : -0.03));
  return { staff: [anchor(g, 0.5, 0.05, 0.52)] };
};

/** Popcorn stall: kiosk with a striped popcorn bucket overflowing on the roof; kernels pop out now and then. */
const popcornShop: Builder = (g) => {
  kiosk(g, 0xe05a4a);
  const y = ROOF_TOP;
  const bucket = add(g, new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.17, 0.38, 28), patternMat('stripes', 0xe05a4a, WHITE, 4)));
  bucket.position.set(0.5, y + 0.19, 0.5);
  ring(g, 0.245, 0.02, WHITE, 0.5, y + 0.38, 0.5);
  const corn = [0xfff4d6, 0xffe9a8, 0xfff8e8];
  for (let i = 0; i < 22; i++) {
    const a = i * 2.4;
    const r = 0.04 + (i % 5) * 0.042;
    ball(g, 0.055, corn[i % 3], 0.5 + Math.cos(a) * r, y + 0.42 + (0.2 - r) * 0.5 + (i % 3) * 0.02, 0.5 + Math.sin(a) * r);
  }
  const pops: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) pops.push(ball(g, 0.04, corn[i], 0.5, y + 0.5, 0.5));
  return {
    staff: [anchor(g, 0.5, 0.05, 0.52)],
    update(t) {
      pops.forEach((p, i) => {
        const k = (t * 0.6 + i / 3) % 1;
        const a = i * 2.1 + Math.floor(t * 0.6 + i / 3) * 1.3;
        p.position.set(0.5 + Math.cos(a) * k * 0.25, y + 0.55 + k * 0.45 - k * k * 0.5, 0.5 + Math.sin(a) * k * 0.25);
      });
    },
  };
};

/**
 * Cotton candy stall: kiosk with a giant cotton candy on the roof — one big oval fluffy cloud covered in soft
 * bumps (lighter on top, deeper pink below) on a thin white paper stick.
 */
const cottonCandyShop: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  // Paper stick: a thin tube with a slightly wider grip at the bottom.
  capsule(g, 0.022, 0.5, WHITE, 0.5, y, 0.5);
  capsule(g, 0.03, 0.14, 0xf3e6d0, 0.5, y, 0.5);
  const cy = y + 0.62;
  const R = 0.27;
  const body = ball(g, R, def.color, 0.5, cy, 0.5);
  body.scale.set(1, 1.15, 1);
  // Fluffy surface: bumps spread evenly over the oval (golden-angle spiral), pinker below, lighter on top.
  const n = 46;
  for (let i = 0; i < n; i++) {
    const k = (i + 0.5) / n;
    const phi = Math.acos(1 - 2 * k);
    const th = i * 2.39996;
    const nx = Math.sin(phi) * Math.cos(th);
    const ny = Math.cos(phi);
    const nz = Math.sin(phi) * Math.sin(th);
    // Close shades and big, deeply sunk bumps: they melt into one soft surface instead of reading as beads.
    const color = ny > 0.45 ? 0xffc6e4 : ny > -0.2 ? 0xffb6dd : 0xffa4d4;
    ball(g, 0.105 + ((i * 7) % 5) * 0.008, color, 0.5 + nx * R * 0.8, cy + ny * R * 0.95, 0.5 + nz * R * 0.8);
  }
  // A couple of wisps sticking out.
  for (const [dx, dy, dz] of [[0.2, 0.1, 0.12], [-0.18, 0.22, -0.1], [0.05, 0.3, -0.2]]) ball(g, 0.07, 0xffc6e4, 0.5 + dx, cy + dy, 0.5 + dz);
  return { staff: [anchor(g, 0.5, 0.05, 0.52)] };
};

/** Balloon stall: kiosk with a big bunch of balloons on strings tied to the roof, swaying in the breeze. */
const balloonShop: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  puck(g, 0.06, 0.06, 0x8a5a36, 0.5, y, 0.5);
  const colors = [0xe84a5f, 0xffc93c, 0x4aa8e8, 0x6cc860, 0xa77bd6, 0xff8fc8, 0xff9f43];
  const bunch: { grp: THREE.Group; phase: number }[] = [];
  colors.forEach((c, i) => {
    const a = i * 2.39996;
    const r = i === 0 ? 0 : 0.16 + (i % 2) * 0.05;
    const top = v(0.5 + Math.cos(a) * r, y + 0.62 + (i % 3) * 0.1, 0.5 + Math.sin(a) * r);
    const grp = new THREE.Group();
    grp.position.set(0.5, y + 0.05, 0.5);
    g.add(grp);
    const rel = v(top.x - 0.5, top.y - y - 0.05, top.z - 0.5);
    beam(grp, v(0, 0, 0), rel, 0.005, 0xf3ead8, 4);
    ball(grp, 0.12, c, rel.x, rel.y + 0.1, rel.z).scale.set(1, 1.2, 1);
    ball(grp, 0.025, c, rel.x, rel.y - 0.04, rel.z);
    // A soft highlight on each balloon.
    ball(grp, 0.03, 0xffffff, rel.x - 0.04, rel.y + 0.17, rel.z + 0.06).scale.set(1, 1.4, 0.6);
    bunch.push({ grp, phase: i * 1.3 });
  });
  return {
    staff: [anchor(g, 0.5, 0.05, 0.52)],
    update(t) {
      for (const b of bunch) {
        b.grp.rotation.z = Math.sin(t * 1.1 + b.phase) * 0.06;
        b.grp.rotation.x = Math.cos(t * 0.9 + b.phase) * 0.05;
      }
    },
  };
};

let parkMapTexture: THREE.CanvasTexture | null = null;
/** A cartoon park map: cream paper, grass, a lake, winding paths, little rides and red pins. */
function parkMap(): THREE.CanvasTexture {
  if (parkMapTexture) return parkMapTexture;
  const W = 384;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#fbf1d8';
  c.fillRect(0, 0, W, H);
  c.fillStyle = '#9fd67a';
  c.beginPath();
  c.roundRect(14, 14, W - 28, H - 28, 26);
  c.fill();
  c.fillStyle = '#6fc0ea';
  c.beginPath();
  c.ellipse(300, 70, 56, 36, 0.2, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = '#e9c98f';
  c.lineWidth = 16;
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(40, 220);
  c.bezierCurveTo(110, 150, 150, 210, 200, 130);
  c.bezierCurveTo(240, 70, 170, 50, 110, 60);
  c.moveTo(200, 130);
  c.bezierCurveTo(260, 160, 300, 190, 350, 200);
  c.stroke();
  // Little rides: a striped tent, a wheel, a coaster loop.
  c.fillStyle = '#e0457b';
  c.beginPath();
  c.moveTo(80, 120);
  c.lineTo(110, 80);
  c.lineTo(140, 120);
  c.fill();
  c.strokeStyle = '#f2a33c';
  c.lineWidth = 6;
  c.beginPath();
  c.arc(250, 205, 24, 0, Math.PI * 2);
  c.stroke();
  c.strokeStyle = '#d63c2f';
  c.beginPath();
  c.arc(320, 150, 18, 0, Math.PI * 2);
  c.stroke();
  for (const [x, y] of [[110, 60], [200, 130], [350, 200]]) {
    c.fillStyle = '#e8463a';
    c.beginPath();
    c.arc(x, y - 16, 11, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.moveTo(x - 9, y - 12);
    c.lineTo(x, y);
    c.lineTo(x + 9, y - 12);
    c.fill();
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.arc(x, y - 16, 4, 0, Math.PI * 2);
    c.fill();
  }
  c.strokeStyle = 'rgba(120, 90, 50, 0.35)';
  c.lineWidth = 3;
  for (const x of [W / 3, (2 * W) / 3]) {
    c.beginPath();
    c.moveTo(x, 0);
    c.lineTo(x, H);
    c.stroke();
  }
  parkMapTexture = new THREE.CanvasTexture(canvas);
  parkMapTexture.colorSpace = THREE.SRGBColorSpace;
  parkMapTexture.anisotropy = 4;
  return parkMapTexture;
}

/**
 * Info kiosk: blue kiosk with its "product" on the roof — a giant unfolded park map standing up like a folding
 * screen, and a big round "i" badge over it.
 */
const infoKiosk: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  const tex = parkMap();
  // Three panels in a gentle zigzag, each showing its third of the map; paper edges behind.
  for (let i = 0; i < 3; i++) {
    const panel = new THREE.Group();
    panel.position.set(0.5 + (i - 1) * 0.3, y + 0.02, 0.5 + (i === 1 ? -0.04 : 0));
    panel.rotation.y = (i - 1) * -0.3;
    g.add(panel);
    rbox(panel, 0.32, 0.46, 0.025, 0xf3e6c8, 0, 0, 0, 0.01);
    const t = tex.clone();
    t.repeat.set(1 / 3, 1);
    t.offset.set(i / 3, 0);
    t.needsUpdate = true;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.44), toonMaterial(0xffffff, { map: t }));
    face.position.set(0, 0.23, 0.0135);
    panel.add(face);
    // Printed on both sides, so it reads from any camera angle.
    const back = face.clone();
    back.position.z = -0.0135;
    back.rotation.y = Math.PI;
    panel.add(back);
  }
  // Round "i" badge on a short post above the map (blue rim, white letter on both sides).
  capsule(g, 0.025, 0.72, 0x8a8f98, 0.5, y, 0.42);
  const rim = puck(g, 0.2, 0.05, 0x24589a, 0.5, 0, 0.42);
  rim.rotation.x = Math.PI / 2;
  rim.position.set(0.5, y + 0.78, 0.42);
  for (const side of [1, -1]) {
    const badge = new THREE.Mesh(new THREE.CircleGeometry(0.18, 32), signMaterial('i', true));
    badge.position.set(0.5, y + 0.78, 0.42 + side * 0.027);
    if (side < 0) badge.rotation.y = Math.PI;
    g.add(badge);
  }
  return { staff: [anchor(g, 0.5, 0.05, 0.52)] };
};

/**
 * ATM: a real-looking cash machine — a brushed-metal cabinet with a lit blue "ATM" header, a hood over a glowing
 * screen, a sloped keypad, a card slot with a green light and a cash slot; a little blue roof on top.
 */
const atm: Builder = (g) => {
  const METAL = 0xc9d2da;
  const DARK = 0x2a3440;
  const BLUE = 0x2f6fb5;
  rbox(g, 0.74, 0.05, 0.62, 0xc9c2b4, 0.5, 0, 0.5, 0.02);
  rbox(g, 0.62, 0.08, 0.46, DARK, 0.5, 0.04, 0.44, 0.02);
  rbox(g, 0.6, 1.08, 0.44, METAL, 0.5, 0.1, 0.44, 0.05);
  // Side trims in bank blue.
  for (const x of [0.2, 0.8]) rbox(g, 0.03, 1.0, 0.46, BLUE, x, 0.14, 0.44, 0.012);
  // Lit header with "ATM".
  rbox(g, 0.54, 0.18, 0.04, BLUE, 0.5, 0.98, 0.665, 0.015);
  const head = new THREE.Mesh(new THREE.PlaneGeometry(0.48, 0.15), signMaterial('ATM'));
  head.position.set(0.5, 1.07, 0.6865);
  g.add(head);
  // Screen in a dark bezel under a hood.
  rbox(g, 0.46, 0.3, 0.04, DARK, 0.5, 0.6, 0.665, 0.015);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.38, 0.23), new THREE.MeshBasicMaterial({ color: 0x8fe3ff }));
  screen.position.set(0.5, 0.75, 0.6865);
  g.add(screen);
  rbox(g, 0.36, 0.03, 0.01, 0xd8f6ff, 0.5, 0.78, 0.689, 0.004);
  rbox(g, 0.24, 0.03, 0.01, 0xd8f6ff, 0.47, 0.71, 0.689, 0.004);
  const hood = rbox(g, 0.52, 0.03, 0.12, METAL, 0.5, 0.9, 0.71, 0.012);
  hood.rotation.x = -0.25;
  // Sloped keypad shelf with keys, card slot with a green light, cash slot below.
  const shelf = new THREE.Group();
  shelf.position.set(0.5, 0.52, 0.71);
  shelf.rotation.x = 0.45;
  g.add(shelf);
  rbox(shelf, 0.46, 0.04, 0.16, 0xe8eef2, 0, -0.02, 0, 0.012);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) rbox(shelf, 0.045, 0.018, 0.032, 0x55616c, -0.14 + c * 0.055, 0.02, -0.045 + r * 0.042, 0.006);
  for (const [i, col] of [[0, 0xe5483a], [1, 0xffc93c], [2, 0x5cc35a]] as const) rbox(shelf, 0.06, 0.018, 0.032, col, 0.11, 0.02, -0.045 + i * 0.042, 0.006);
  rbox(g, 0.16, 0.05, 0.03, DARK, 0.62, 0.4, 0.67, 0.01);
  ball(g, 0.014, 0x5cff7a, 0.72, 0.425, 0.685);
  rbox(g, 0.3, 0.05, 0.03, DARK, 0.45, 0.28, 0.67, 0.012);
  rbox(g, 0.24, 0.012, 0.01, 0x7fbf7f, 0.45, 0.296, 0.686, 0.004);
  // Little roof over the machine.
  rbox(g, 0.72, 0.06, 0.6, BLUE, 0.5, 1.18, 0.47, 0.03);
  // No attendant; the guest stands at the machine, facing the screen.
  return { gate: anchor(g, 0.5, 0.05, 0.86), staff: [] };
};

/**
 * Souvenir stall: kiosk with a giant park cap on the roof, slowly turning like a shop display (crown in the stall's
 * color, white button, a gold star on the front, a curved brim), and small caps on both ends of the counter.
 */
const souvenirShop: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  const cap =(parent: THREE.Object3D, s: number, color: number, x: number, cy: number, z: number, trim = color) => {
    const c = new THREE.Group();
    c.position.set(x, cy, z);
    c.scale.setScalar(s);
    parent.add(c);
    // Crown: a half sphere, a little flattened.
    const crown = add(c, new THREE.Mesh(new THREE.SphereGeometry(0.3, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat(color)));
    crown.scale.y = 0.85;
    // Brim: a half disc sticking out in front (+z), slightly tipped down.
    const brim = add(c, new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.035, 24, 1, false, -Math.PI / 2, Math.PI), mat(trim)));
    brim.position.set(0, 0.01, 0.16);
    brim.scale.set(0.95, 1, 0.9);
    brim.rotation.x = 0.12;
    ball(c, 0.045, trim === color ? WHITE : trim, 0, 0.255, 0);
    // A star patch on the front of the crown.
    const star = add(c, new THREE.Mesh(new THREE.CircleGeometry(0.075, 5), matDouble(trim === color ? GOLD : WHITE)));
    star.position.set(0, 0.13, 0.262);
    star.rotation.x = -0.5;
    return c;
  };
  // The big cap sits on a little display stand above the roof (so it doesn't melt into the roof of the same color),
  // tipped forward to show its gold brim and star.
  capsule(g, 0.03, 0.2, 0x8a5a36, 0.5, y + 0.03, 0.5);
  puck(g, 0.12, 0.03, GOLD, 0.5, y + 0.2, 0.5);
  const top = new THREE.Group();
  top.position.set(0.5, y + 0.25, 0.5);
  g.add(top);
  cap(top, 1.15, def.color, 0, 0, 0, GOLD).rotation.x = 0.28;
  // Little caps for sale on the counter, at both ends (the vendor stands in the middle).
  cap(g, 0.32, GOLD, 0.24, 0.39, 0.74).rotation.y = 0.5;
  cap(g, 0.32, 0x4aa8e8, 0.76, 0.39, 0.74).rotation.y = -0.5;
  return {
    staff: [anchor(g, 0.5, 0.05, 0.52)],
    update(t) {
      top.rotation.y = t * 0.5;
      top.position.y = y + 0.25 + Math.sin(t * 1.6) * 0.02;
    },
  };
};

/** Umbrella stall: kiosk with a giant open umbrella on the roof — striped panels, a curved handle, gently turning. */
const umbrellaShop: Builder = (g, def) => {
  kiosk(g, def.color);
  const y = ROOF_TOP;
  const top = new THREE.Group();
  top.position.set(0.5, y, 0.5);
  top.rotation.z = 0.12;
  g.add(top);
  // Shaft and a J-shaped handle.
  capsule(top, 0.018, 0.78, 0x5a4636, 0, 0.02, 0);
  const hook = add(top, new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.016, 8, 14, Math.PI), mat(0x5a4636)));
  hook.position.set(0.05, 0.05, 0);
  hook.rotation.z = Math.PI;
  // Canopy: 8 panels in two colors, each a slice of a flattened dome, with little tips at the ribs.
  const canopy = new THREE.Group();
  canopy.position.y = 0.58;
  top.add(canopy);
  for (let i = 0; i < 8; i++) {
    const panel = add(
      canopy,
      new THREE.Mesh(new THREE.SphereGeometry(0.46, 6, 8, (i * Math.PI) / 4, Math.PI / 4, 0, Math.PI * 0.42), matDouble(i % 2 ? WHITE : def.color)),
    );
    panel.scale.y = 0.55;
    const a = (i * Math.PI) / 4;
    ball(canopy, 0.022, 0x5a4636, Math.sin(a) * 0.45 * Math.sin(Math.PI * 0.42), Math.cos(Math.PI * 0.42) * 0.46 * 0.55, Math.cos(a) * 0.45 * Math.sin(Math.PI * 0.42));
  }
  ball(canopy, 0.03, 0x5a4636, 0, 0.26, 0);
  return {
    staff: [anchor(g, 0.5, 0.05, 0.52)],
    update(t) {
      canopy.rotation.y = t * 0.4;
    },
  };
};

/**
 * Teacups: a round platform that turns slowly, a big teapot in the middle, four big cups on saucers around it, each
 * spinning on its own; two riders sit in every cup facing each other. Bulbs around the base for the night.
 */
/** Width of the door in a teacup's wall where riders step in, radians; how far it swings open; open/shut per second. */
const CUP_DOOR = 1.1;
const DOOR_OPEN = 1.7;
const DOOR_SPEED = 2.5;

const teacups: Builder = (g, def) => {
  puck(g, 0.99, 0.12, CREAM, 1, 0, 1);
  ring(g, 0.985, 0.025, GOLD, 1, 0.115, 1);
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2;
    ball(g, 0.028, glow(i % 2 ? 0xffe680 : 0x8fe6ff, (i % 2) as 0 | 1), 1 + Math.cos(a) * 0.99, 0.13, 1 + Math.sin(a) * 0.99);
  }
  const spin = new THREE.Group();
  spin.position.set(1, 0.12, 1);
  g.add(spin);
  puck(spin, 0.9, 0.08, def.color, 0, 0, 0);
  ring(spin, 0.9, 0.022, WHITE, 0, 0.075, 0);
  // Painted rays on the platform, like a saucer's pattern.
  for (let i = 0; i < 8; i++) {
    const ray = rbox(spin, 0.06, 0.012, 0.5, WHITE, 0, 0.08, 0, 0.005);
    ray.position.set(Math.cos((i / 8) * Math.PI * 2) * 0.55, 0.082, Math.sin((i / 8) * Math.PI * 2) * 0.55);
    ray.rotation.y = -(i / 8) * Math.PI * 2 + Math.PI / 2;
  }
  // The teapot in the middle: round body, lid with a knob, spout and handle.
  const pot = new THREE.Group();
  pot.position.y = 0.08;
  spin.add(pot);
  ball(pot, 0.28, WHITE, 0, 0.3, 0).scale.set(1, 0.85, 1);
  ring(pot, 0.27, 0.025, def.color, 0, 0.3, 0);
  dome(pot, 0.17, def.color, 0.5, 0.65).position.set(0, 0.5, 0);
  ball(pot, 0.05, GOLD, 0, 0.62, 0);
  const spout = capsule(pot, 0.05, 0.32, WHITE, 0.3, 0.2, 0);
  spout.rotation.z = -0.9;
  spout.position.set(0.3, 0.32, 0);
  const handle = add(pot, new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.03, 8, 16, Math.PI * 1.2), mat(WHITE)));
  handle.position.set(-0.28, 0.32, 0);
  handle.rotation.z = Math.PI * 0.4;

  // Cup profile for a lathe: a wide bowl with a rolled rim and a foot.
  const profile = [
    new THREE.Vector2(0.0, 0.0), new THREE.Vector2(0.1, 0.0), new THREE.Vector2(0.12, 0.03), new THREE.Vector2(0.16, 0.05),
    new THREE.Vector2(0.21, 0.12), new THREE.Vector2(0.235, 0.22), new THREE.Vector2(0.245, 0.27), new THREE.Vector2(0.225, 0.27),
    new THREE.Vector2(0.21, 0.2), new THREE.Vector2(0.17, 0.09), new THREE.Vector2(0.0, 0.07),
  ];
  const colors = [0xff8fb8, 0x8fd9a8, 0xffd36b, 0xb9a3f0];
  const cups: THREE.Group[] = [];
  const seats: THREE.Object3D[] = [];
  const doors: { door: THREE.Group; sign: number; open: number }[] = [];
  let lastT = 0;
  const perCup = Math.max(1, Math.round(def.capacity / 4));
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    // Saucer on the platform, the cup spins on it.
    const saucer = new THREE.Group();
    saucer.position.set(Math.cos(a) * 0.6, 0.08, Math.sin(a) * 0.6);
    spin.add(saucer);
    puck(saucer, 0.3, 0.035, WHITE, 0, 0, 0);
    ring(saucer, 0.3, 0.012, colors[i], 0, 0.03, 0);
    const cup = new THREE.Group();
    cup.position.y = 0.035;
    saucer.add(cup);
    // The cup wall has a little door facing out, towards the rim where riders come from (lathe angle φ points along
    // atan2(z, x) = π/2 − φ); the handle is on the far side, the floor stays whole.
    const phiMid = Math.PI / 2 - a;
    const body = add(cup, new THREE.Mesh(new THREE.LatheGeometry(profile, 32, phiMid + CUP_DOOR / 2, Math.PI * 2 - CUP_DOOR), matDouble(colors[i])));
    body.castShadow = true;
    puck(cup, 0.2, 0.03, colors[i], 0, 0.045, 0);
    const rim = add(
      cup,
      new THREE.Mesh(
        new THREE.TorusGeometry(0.236, 0.014, 8, 40, Math.PI * 2 - CUP_DOOR).rotateX(Math.PI / 2).rotateY(-(a + CUP_DOOR / 2)),
        mat(WHITE),
      ),
    );
    rim.position.y = 0.27;
    // The door: the missing piece of wall (and of the rim) on a hinge at one side of the opening.
    const hingeA = a + CUP_DOOR / 2;
    const hx = Math.cos(hingeA) * 0.235;
    const hz = Math.sin(hingeA) * 0.235;
    const door = new THREE.Group();
    door.position.set(hx, 0, hz);
    cup.add(door);
    const leaf = add(door, new THREE.Mesh(new THREE.LatheGeometry(profile, 8, phiMid - CUP_DOOR / 2, CUP_DOOR).translate(-hx, 0, -hz), matDouble(colors[i])));
    leaf.castShadow = true;
    add(
      door,
      new THREE.Mesh(
        new THREE.TorusGeometry(0.236, 0.014, 8, 12, CUP_DOOR).rotateX(Math.PI / 2).rotateY(-(a - CUP_DOOR / 2)).translate(-hx, 0.27, -hz),
        mat(WHITE),
      ),
    );
    ball(door, 0.02, GOLD, Math.cos(a - CUP_DOOR / 2 + 0.12) * 0.25 - hx, 0.19, Math.sin(a - CUP_DOOR / 2 + 0.12) * 0.25 - hz);
    // Which way round the door swings out (away from the cup's middle), found once from where its free edge goes.
    const fx = Math.cos(a - CUP_DOOR / 2) * 0.235 - hx;
    const fz = Math.sin(a - CUP_DOOR / 2) * 0.235 - hz;
    const swung = (sign: number) => {
      const r = sign * DOOR_OPEN;
      return Math.hypot(hx + fx * Math.cos(r) + fz * Math.sin(r), hz - fx * Math.sin(r) + fz * Math.cos(r));
    };
    doors.push({ door, sign: swung(1) > swung(-1) ? 1 : -1, open: 0 });
    for (let d = 0; d < 5; d++) {
      const da = a + Math.PI + ((d - 2) / 5) * Math.PI * 1.4;
      ball(cup, 0.025, WHITE, Math.cos(da) * 0.22, 0.17, Math.sin(da) * 0.22).scale.set(1, 1, 0.4);
    }
    const earSide = new THREE.Group();
    earSide.rotation.y = -(a + Math.PI);
    cup.add(earSide);
    const ear = add(earSide, new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.02, 8, 14, Math.PI * 1.3), mat(colors[i])));
    ear.position.set(0.25, 0.15, 0);
    ear.rotation.z = -Math.PI * 0.65;
    // A little table in the middle of the cup, riders on both sides facing it.
    capsule(cup, 0.03, 0.14, GOLD, 0, 0.05, 0);
    // def.capacity / 4 riders round the table, facing it.
    for (let k = 0; k < perCup; k++) {
      const th = Math.PI + (k / perCup) * Math.PI * 2;
      seats.push(anchor(cup, Math.sin(th) * 0.115, 0.09, Math.cos(th) * 0.115, th + Math.PI));
    }
    cups.push(cup);
  }
  return {
    seats,
    sitting: true,
    // In at the front, out at the side; riders walk round the rim of the base to their cup (not through the others).
    gate: anchor(g, 1, 0.12, 1.97),
    exitGate: anchor(g, 1.97, 0.12, 1),
    rim: { center: anchor(g, 1, 0.12, 1), edge: anchor(g, 1.95, 0.12, 1) },
    update(t, p, _turn, { boarding }) {
      // A cup's door is shut; it swings open while one of its two riders is getting in or out, then shuts again.
      const dt = Math.min(0.1, Math.max(0, t - lastT));
      lastT = t;
      doors.forEach((d, i) => {
        const want = p === null && Array.from({ length: perCup }, (_, k) => i * perCup + k).some((s) => boarding.has(s));
        d.open = want ? Math.min(1, d.open + dt * DOOR_SPEED) : Math.max(0, d.open - dt * DOOR_SPEED);
        d.door.rotation.y = d.sign * DOOR_OPEN * d.open * d.open * (3 - 2 * d.open);
      });
      // One slow turn of the platform a session; each cup spins on its saucer twice, neighbours the other way, with
      // a little swing. Whole turns and a swing that is back at zero: the cups stop where riders got in.
      const k = p === null ? 0 : easeRun(p);
      spin.rotation.y = -k * Math.PI * 2;
      cups.forEach((c, i) => (c.rotation.y = p === null ? 0 : k * Math.PI * 2 * 2 * (i % 2 ? 1 : -1) + Math.sin(p * Math.PI * 3 + i) * 0.4 * Math.sin(p * Math.PI)));
    },
  };
};

/**
 * Spiral slide (a helter-skelter): a lift tower in the middle with the chute winding round it. Riders ride the lift
 * up inside the tower, step out onto the round deck on top, sit in the top of the chute by the deck edge and slide
 * round the tower down to the mat by the exit. Timeline in shares of a session: the lift goes up during
 * [0, LIFT_UP]; riders leave it one by one (`def.release`: from `first`, `gap` apart, each taking `time`; the first STEP_OFF
 * of it walking from the lift to the chute); then the empty lift comes down.
 */
const LIFT_UP = 0.21;
const STEP_OFF = 0.2;
const LIFT_DOWN: [number, number] = [0.85, 0.985];
/** Riders in the lift (= the ride's capacity), sitting round a bench in the cage, facing out. */
const LIFT_SEATS = 6;
const BENCH_Y = 0.12;
const BENCH_R = 0.12;
/** Lift tower: centre, half size; round deck on top (floor height, radius); roof above the deck. */
/** The spiral's bottom end lies on the exit line (z 1.5) and its outer edge just inside the footprint (x 0). */
const TOWER = { x: 0.78, z: 0.88 };
const TOWER_HALF = 0.26;
const DECK_Y = 2.5;
const DECK_R = 0.46;
const ROOF_H = 0.95;
/** Lift cage: half size; it stops with its floor level with the deck. */
const CAGE_HALF = 0.2;
const LIFT_TOP = DECK_Y - 0.09;
/**
 * The chute round the tower: centre-line radius, half width of the floor, wall height, turns. It goes down
 * clockwise seen from above (the angle falls) and ends on the +z side heading +x, towards the exit; with 1.75 turns
 * it starts on the +x side of the deck. The lowest turn passes over the lift door half a turn before the end — high
 * enough to walk under. Then a straight run-out to the mat.
 */
const SLIDE_R = 0.62;
const SLIDE_HALF = 0.14;
const SLIDE_WALL = 0.11;
const SLIDE_TURNS = 1.75;
const SLIDE_TOP = DECK_Y - 0.03;
const SLIDE_BOTTOM = 0.12;
const RUNOUT = 0.24;
/** How far ahead (share of the slide) a sliding rider faces: they — and the first-person camera — look down the chute. */
const LOOK_AHEAD = 0.05;

const spiral: Builder = (g, def) => {
  const L = TOWER;
  // The riders' timeline is shared with the simulation, which lets each rider go once they are on the mat.
  const rel = def.release ?? { first: 0.24, gap: 0.115, time: 0.17 };
  /** Floor height of the spiral at k (share of the spiral from the top): level by the deck for a moment, then down. */
  const FLAT = 0.03;
  const spiralY = (k: number) => {
    const d = Math.max(0, k - FLAT) / (1 - FLAT);
    const drop = (d < 0.1 ? (d * d) / 0.2 : d - 0.05) / 0.95; // eases from level into the steady slope
    return SLIDE_TOP - drop * (SLIDE_TOP - SLIDE_BOTTOM);
  };
  // ---- the chute's centre line: round the tower, then the run-out ----
  const endA = Math.PI / 2;
  const startA = endA + SLIDE_TURNS * Math.PI * 2;
  /** Centre point and the horizontal "outer side" direction at each sample along the chute. */
  const path: { p: THREE.Vector3; n: THREE.Vector3 }[] = [];
  const nSpiral = Math.round(SLIDE_TURNS * 96);
  for (let i = 0; i <= nSpiral; i++) {
    const k = i / nSpiral;
    const a = startA - k * (startA - endA);
    path.push({
      p: v(L.x + Math.cos(a) * SLIDE_R, spiralY(k), L.z + Math.sin(a) * SLIDE_R),
      n: v(Math.cos(a), 0, Math.sin(a)),
    });
  }
  const end = path[path.length - 1].p.clone();
  for (let i = 1; i <= 12; i++) {
    const k = i / 12;
    path.push({ p: v(end.x + RUNOUT * k, SLIDE_BOTTOM - 0.03 * k, end.z), n: v(0, 0, 1) });
  }
  const lens = [0];
  for (let i = 1; i < path.length; i++) lens.push(lens[i - 1] + path[i].p.distanceTo(path[i - 1].p));
  const total = lens[lens.length - 1];
  /** Point along the whole chute at e (0 top … 1 end of the run-out), `off` sideways (+ = outer side). */
  const slideAt = (e: number, off = 0) => {
    const d = Math.min(1, Math.max(0, e)) * total;
    let i = 1;
    while (i < lens.length - 1 && lens[i] < d) i++;
    const k = (d - lens[i - 1]) / Math.max(1e-6, lens[i] - lens[i - 1]);
    const a = path[i - 1];
    const b = path[i];
    const n = a.n.clone().lerp(b.n, k).normalize();
    return a.p.clone().lerp(b.p, k).addScaledVector(n, off);
  };

  // ---- lift tower: four corner posts, a frame every level, braces on the back face, a door frame at the front ----
  rbox(g, TOWER_HALF * 2 + 0.12, 0.05, TOWER_HALF * 2 + 0.12, CREAM, L.x, 0, L.z, 0.02);
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [kx, kz] of corners) capsule(g, 0.032, DECK_Y - 0.05, def.color, L.x + kx * TOWER_HALF, 0, L.z + kz * TOWER_HALF);
  const corner = (k: number, y: number) => v(L.x + corners[k % 4][0] * TOWER_HALF, y, L.z + corners[k % 4][1] * TOWER_HALF);
  const levels = 5;
  for (let i = 1; i <= levels; i++) {
    const y = i === levels ? DECK_Y - 0.08 : (i * DECK_Y) / levels;
    for (let k = 0; k < 4; k++) {
      // No bar low across the front face (−z, corners 0–1): that's the door.
      if (k === 0 && i === 1) continue;
      beam(g, corner(k, y), corner(k + 1, y), 0.014, WHITE, 5);
    }
  }
  for (let i = 0; i < levels; i++) {
    const y0 = (i * DECK_Y) / levels;
    const y1 = ((i + 1) * DECK_Y) / levels - (i === levels - 1 ? 0.08 : 0);
    // X braces on the back face (−x, corners 3–0) only: the other sides stay open, for the view from the lift.
    beam(g, corner(3, y0), corner(0, y1), 0.009, WHITE, 4);
    beam(g, corner(0, y0), corner(3, y1), 0.009, WHITE, 4);
  }
  // The whole front face is the doorway: a gold lintel between the corner posts.
  beam(g, v(L.x - TOWER_HALF, 0.62, L.z - TOWER_HALF - 0.01), v(L.x + TOWER_HALF, 0.62, L.z - TOWER_HALF - 0.01), 0.022, GOLD, 6);

  // ---- round deck on top: a floor round the lift shaft on brackets, a railing open only where the chute starts ----
  const hole = CAGE_HALF + 0.02;
  const deckShape = new THREE.Shape();
  deckShape.absarc(0, 0, DECK_R, 0, Math.PI * 2, false);
  const shaft = new THREE.Path();
  shaft.moveTo(-hole, -hole);
  shaft.lineTo(hole, -hole);
  shaft.lineTo(hole, hole);
  shaft.lineTo(-hole, hole);
  shaft.lineTo(-hole, -hole);
  deckShape.holes.push(shaft);
  const deckGeo = new THREE.ExtrudeGeometry(deckShape, { depth: 0.05, bevelEnabled: false, curveSegments: 32 });
  deckGeo.rotateX(Math.PI / 2); // shape x/y → world x/z, extruded downwards from the floor
  const deck = add(g, new THREE.Mesh(deckGeo, mat(CREAM)));
  deck.position.set(L.x, DECK_Y, L.z);
  deck.castShadow = true;
  // A rim band round the deck edge, and brackets from the tower posts out under it.
  const band = add(g, new THREE.Mesh(new THREE.CylinderGeometry(DECK_R + 0.012, DECK_R + 0.012, 0.06, 40, 1, true), matDouble(def.color)));
  band.position.set(L.x, DECK_Y - 0.03, L.z);
  for (const [kx, kz] of corners) {
    const r = DECK_R - 0.03;
    beam(g, corner(0, 0).set(L.x + kx * TOWER_HALF, DECK_Y - 0.38, L.z + kz * TOWER_HALF), v(L.x + kx * r * Math.SQRT1_2, DECK_Y - 0.05, L.z + kz * r * Math.SQRT1_2), 0.014, WHITE, 5);
  }
  // Railing round the deck, open over the top of the chute (+x side, angle 0).
  const railR = DECK_R - 0.03;
  // The chute starts at angle 0 and runs off towards −z, so the gap spans from just past 0 back to GAP_TO.
  const gapFrom = 0.03;
  const gapTo = -0.5;
  const railSeg = 14;
  const railAt = (a: number, y: number) => v(L.x + Math.cos(a) * railR, y, L.z + Math.sin(a) * railR);
  const railSpan = Math.PI * 2 - (gapFrom - gapTo);
  for (let i = 0; i < railSeg; i++) {
    const a0 = gapFrom + (i / railSeg) * railSpan;
    const a1 = gapFrom + ((i + 1) / railSeg) * railSpan;
    for (const h of [0.17, 0.33]) beam(g, railAt(a0, DECK_Y + h), railAt(a1, DECK_Y + h), 0.012, WHITE, 5);
    const p = railAt(a0, DECK_Y);
    capsule(g, 0.013, i === 0 ? 0.4 : 0.35, i === 0 ? GOLD : WHITE, p.x, DECK_Y, p.z);
  }
  const lastPost = railAt(gapTo, DECK_Y);
  capsule(g, 0.013, 0.4, GOLD, lastPost.x, DECK_Y, lastPost.z);
  // Roof: four posts on the diagonals, a striped canopy with bulbs over the deck and the top of the chute.
  for (const [kx, kz] of corners) capsule(g, 0.022, ROOF_H, GOLD, L.x + kx * (DECK_R - 0.06) * Math.SQRT1_2, DECK_Y, L.z + kz * (DECK_R - 0.06) * Math.SQRT1_2);
  const roofR = 0.7;
  canopy(g, roofR, 0.5, [def.color, WHITE], 12, L.x, DECK_Y + ROOF_H, L.z);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ball(g, 0.025, glow(i % 2 ? 0xffe680 : 0xff9a7a, (i % 2) as 0 | 1), L.x + Math.cos(a) * roofR, DECK_Y + ROOF_H + 0.01, L.z + Math.sin(a) * roofR);
  }
  ball(g, 0.05, GOLD, L.x, DECK_Y + ROOF_H + 0.52, L.z);
  pennant(g, 0xffd36b, L.x + 0.006, DECK_Y + ROOF_H + 0.72, L.z, 0.17, 0.11);
  capsule(g, 0.01, 0.22, 0x8a6a50, L.x, DECK_Y + ROOF_H + 0.52, L.z);
  puck(g, 0.07, 0.06, 0x5a6670, L.x, DECK_Y + ROOF_H - 0.08, L.z);

  // ---- lift cage: floor, a round bench, corner posts, a top frame and low rails (open at the front and the +x side) ----
  const cage = new THREE.Group();
  cage.position.set(L.x, 0.05, L.z);
  g.add(cage);
  rbox(cage, CAGE_HALF * 2, 0.04, CAGE_HALF * 2, 0xd9d9e0, 0, 0, 0, 0.01);
  puck(cage, BENCH_R + 0.03, BENCH_Y - 0.04, 0xc98a5a, 0, 0.04, 0);
  const cc = (k: number, y: number) => v(corners[k][0] * (CAGE_HALF - 0.02), y, corners[k][1] * (CAGE_HALF - 0.02));
  for (let k = 0; k < 4; k++) capsule(cage, 0.012, 0.5, GOLD, cc(k, 0).x, 0.04, cc(k, 0).z);
  for (let k = 0; k < 4; k++) {
    beam(cage, cc(k, 0.54), cc((k + 1) % 4, 0.54), 0.012, GOLD, 5);
    // Low rails on the back and the −x side only: in at the front (−z) below, out at the +x side on top.
    if (k === 2 || k === 3) beam(cage, cc(k, 0.28), cc((k + 1) % 4, 0.28), 0.01, WHITE, 5);
  }
  const cable = capsule(g, 0.006, 1, 0x3a3a44, L.x, 0, L.z);

  // ---- the chute: a trough (floor and two walls) with rounded rims along the whole centre line ----
  const strip = (inner: number, outer: number, innerUp: number, outerUp: number, color: number, from = 0) => {
    const pos: number[] = [];
    const idx: number[] = [];
    const pts = path.slice(from);
    pts.forEach(({ p, n }, i) => {
      pos.push(p.x + n.x * inner, p.y + innerUp, p.z + n.z * inner, p.x + n.x * outer, p.y + outerUp, p.z + n.z * outer);
      if (i < pts.length - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const m = add(g, new THREE.Mesh(geo, matDouble(color)));
    m.castShadow = true;
    return m;
  };
  // At the top the inner wall starts a little later: that's where riders get in from the deck.
  const entry = 6;
  strip(-SLIDE_HALF, SLIDE_HALF, 0, 0, 0xffd36b); // floor
  strip(-SLIDE_HALF, -SLIDE_HALF, 0, SLIDE_WALL, def.color, entry); // inner wall
  strip(SLIDE_HALF, SLIDE_HALF, 0, SLIDE_WALL, def.color); // outer wall
  for (const [off, from] of [[-SLIDE_HALF, entry], [SLIDE_HALF, 0]] as const) {
    const pts = path
      .slice(from)
      .filter((_, i, all) => i % 3 === 0 || i === all.length - 1)
      .map(({ p, n }) => p.clone().addScaledVector(n, off).setY(p.y + SLIDE_WALL));
    add(g, new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 240, 0.018, 6), mat(WHITE))).castShadow = true;
  }
  // A back wall across the top end of the chute (it starts heading −z, so the wall lies along x), flush with the
  // walls, with a rim on top; the deck floor reaches out under it.
  const top = path[0].p;
  rbox(g, SLIDE_HALF * 2, SLIDE_WALL, 0.024, def.color, top.x, top.y, top.z + 0.012, 0.008);
  beam(g, v(top.x - SLIDE_HALF, top.y + SLIDE_WALL, top.z + 0.012), v(top.x + SLIDE_HALF, top.y + SLIDE_WALL, top.z + 0.012), 0.018, WHITE, 6);
  puck(g, 0.19, 0.05, 0x4aa8e8, end.x + RUNOUT + 0.12, 0, end.z, 0.02);
  // Brackets from the tower to the inner edge every eighth of a turn, with a strut under the outer edge; none low
  // over the lift door (front, angle −π/2), where guests walk in under the chute.
  const arms = Math.round(SLIDE_TURNS * 8);
  for (let i = 1; i <= arms; i++) {
    const k = i / arms;
    const a = startA - k * (startA - endA);
    const y = spiralY(k);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const toDoor = Math.abs(Math.atan2(Math.sin(a + Math.PI / 2), Math.cos(a + Math.PI / 2)));
    if (y < 1.2 && toDoor < 1.0) continue;
    if (y < 0.3) continue;
    const wall = TOWER_HALF / Math.max(Math.abs(ca), Math.abs(sa)); // where this direction meets the tower side
    const inner = SLIDE_R - SLIDE_HALF;
    const outer = SLIDE_R + SLIDE_HALF;
    beam(g, v(L.x + ca * wall, y - 0.08, L.z + sa * wall), v(L.x + ca * inner, y - 0.02, L.z + sa * inner), 0.016, def.color, 5);
    beam(g, v(L.x + ca * outer, y - 0.02, L.z + sa * outer), v(L.x + ca * wall, y - 0.34, L.z + sa * wall), 0.01, WHITE, 4);
  }
  // Short legs under the low end of the spiral and the run-out.
  for (const e of [0.86, 0.93]) {
    const p = slideAt(e);
    capsule(g, 0.02, p.y - 0.01, 0xe4e4ea, p.x, 0, p.z);
  }

  // ---- riders: one anchor each, placed every frame: in the cage, walking across the deck, sliding, on the mat ----
  const seats: THREE.Object3D[] = [];
  for (let i = 0; i < LIFT_SEATS; i++) {
    const o = new THREE.Object3D();
    g.add(o);
    seats.push(o);
  }
  const benchA = (i: number) => (i * Math.PI * 2) / LIFT_SEATS;
  const inCage = (o: THREE.Object3D, i: number, floor: number) => {
    const a = benchA(i);
    o.position.set(L.x + Math.cos(a) * BENCH_R, floor + 0.04 + BENCH_Y, L.z + Math.sin(a) * BENCH_R);
    o.rotation.set(0, Math.atan2(Math.cos(a), Math.sin(a)), 0);
  };
  const onMat = (o: THREE.Object3D, i: number) => {
    o.position.set(end.x + RUNOUT + 0.06 + (i % 2) * 0.12, 0.06, end.z + (Math.floor(i / 2) - 1) * 0.14);
    o.rotation.set(0, Math.PI / 2, 0); // facing +x, towards the exit
  };
  // From the lift: across the deck to its edge by the top of the chute, then into the chute.
  const gapPoint = v(L.x + Math.cos(-0.12) * (DECK_R - 0.06), DECK_Y, L.z + Math.sin(-0.12) * (DECK_R - 0.06));
  const firstSlide = 0.012;
  const into = slideAt(firstSlide);
  const smooth = (x: number) => x * x * (3 - 2 * x);
  const liftY = (p: number | null) => {
    if (p === null) return 0;
    if (p < LIFT_UP) return smooth(p / LIFT_UP) * LIFT_TOP;
    if (p < LIFT_DOWN[0]) return LIFT_TOP;
    if (p < LIFT_DOWN[1]) return LIFT_TOP * (1 - smooth((p - LIFT_DOWN[0]) / (LIFT_DOWN[1] - LIFT_DOWN[0])));
    return 0;
  };
  const tmp = new THREE.Vector3();
  seats.forEach((o, i) => inCage(o, i, 0.05));
  return {
    seats,
    sitting: true,
    // In straight from the entrance cell (x 0.5) under the low turn to the open front of the tower; out along the
    // exit line from the mat.
    walkEnd: anchor(g, 0.5, 0, 0.36),
    exitWalkEnd: anchor(g, end.x + RUNOUT + 0.3, 0, end.z),
    staff: [anchor(g, 0.1, 0, 0.2, Math.PI / 2)],
    update(_t, p, _turn, { phase }) {
      const y = liftY(p);
      cage.position.y = 0.05 + y;
      // The cable from the drum down to the top frame of the cage.
      const top = DECK_Y + ROOF_H - 0.08;
      const bottom = 0.05 + y + 0.54;
      cable.scale.y = Math.max(0.01, top - bottom);
      cable.position.y = bottom + (top - bottom) / 2;
      seats.forEach((o, i) => {
        if (p === null) return phase === 'unloading' ? onMat(o, i) : inCage(o, i, 0.05);
        const u = (p - rel.first - i * rel.gap) / rel.time;
        if (u <= 0) return inCage(o, i, 0.05 + y);
        if (u >= 1) return onMat(o, i);
        if (u < STEP_OFF) {
          // Up from the bench, across the deck to the gap in the railing, then into the chute.
          const k = u / STEP_OFF;
          inCage(o, i, 0.05 + y);
          if (k < 0.6) {
            const w = smooth(k / 0.6);
            o.position.lerp(tmp.copy(gapPoint).setY(DECK_Y + 0.02), w);
            o.rotation.set(0, Math.atan2(gapPoint.x - o.position.x, gapPoint.z - o.position.z) || o.rotation.y, 0);
          } else {
            const w = smooth((k - 0.6) / 0.4);
            o.position.copy(gapPoint).setY(DECK_Y + 0.02).lerp(tmp.copy(into).setY(into.y + 0.05), w);
            o.rotation.set(0, Math.atan2(into.x - gapPoint.x, into.z - gapPoint.z), 0);
          }
          return;
        }
        const sNow = (u - STEP_OFF) / (1 - STEP_OFF);
        const e = firstSlide + (1 - firstSlide) * (smooth(sNow) * 0.15 + sNow * 0.85); // a gentle push off, then sliding
        const here = slideAt(e);
        const ahead = slideAt(Math.min(1, e + LOOK_AHEAD));
        if (e + LOOK_AHEAD > 1) ahead.x += 0.3;
        o.position.set(here.x, here.y + 0.05, here.z);
        o.rotation.set(0, Math.atan2(ahead.x - here.x, ahead.z - here.z), 0);
      });
    },
  };
};

/**
 * Drop tower: a ring of seats round a tall mast. Timeline in shares of a session: riders sit at the bottom, the ring
 * goes up slowly making one whole turn (everyone sees the whole park), waits at the top, falls freely, is caught by
 * the brake fins low on the mast (the speed carries on smoothly into the braking), waits a moment and settles down.
 */
const DROP = {
  c: 1.5,
  mastR: 0.15,
  mastH: 5.6,
  /** Seat height of the ring: at rest (legs dangle over the platform), the top, where braking starts, after the brakes. */
  rest: 0.32,
  top: 5.0,
  low: 0.62,
  seatR: 0.43,
  seats: 8,
  lift: [0.06, 0.5] as [number, number],
  fallAt: 0.64,
  fall: 0.075,
  brake: 0.06,
  settle: [0.85, 0.97] as [number, number],
};
/** Braking starts where the falling speed equals the starting speed of an ease-out down to `low`. */
const DROP_BRAKE_Y = (DROP.fall * DROP.low + DROP.brake * DROP.top) / (DROP.fall + DROP.brake);

const dropTower: Builder = (g, def) => {
  const C = DROP.c;
  const smooth = (x: number) => x * x * (3 - 2 * x);
  // ---- base: round platform, the foot of the mast ----
  puck(g, 1.38, 0.07, CREAM, C, 0, C, 0.02);
  ring(g, 1.375, 0.022, def.color, C, 0.065, C);
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    ball(g, 0.026, glow(i % 2 ? 0xffe680 : 0x7ff0d8, (i % 2) as 0 | 1), C + Math.cos(a) * 1.38, 0.08, C + Math.sin(a) * 1.38);
  }
  puck(g, 0.34, 0.1, 0x8d8d9b, C, 0.06, C, 0.03);
  // ---- mast: stripes, a column of chasing bulbs on two sides, brake fins low down, a crown at the top ----
  capsule(g, DROP.mastR, DROP.mastH, 0xe9e6f0, C, 0, C);
  for (let y = 0.9; y < DROP.mastH - 0.3; y += 0.8) ring(g, DROP.mastR + 0.004, 0.02, def.color, C, y, C);
  for (const side of [0, 2]) {
    const a = (side * Math.PI) / 2 + Math.PI / 4;
    for (let k = 0, y = 0.5; y < DROP.mastH - 0.2; y += 0.32, k++) {
      ball(g, 0.022, glow(k % 2 ? 0xffe680 : 0x7ff0d8, (k % 2) as 0 | 1), C + Math.cos(a) * (DROP.mastR + 0.01), y, C + Math.sin(a) * (DROP.mastR + 0.01));
    }
  }
  // Brake fins (copper) on four sides from just above the resting ring to where braking starts.
  const finFrom = DROP.rest + 0.2;
  const finTo = DROP_BRAKE_Y + 0.3;
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    const fin = rbox(g, 0.04, finTo - finFrom, 0.07, 0xc98a5a, 0, finFrom, 0, 0.01);
    fin.position.x = C + Math.cos(a) * (DROP.mastR + 0.012);
    fin.position.z = C + Math.sin(a) * (DROP.mastR + 0.012);
    fin.rotation.y = -a;
  }
  // Crown: the motor house, a ring of bulbs, a ball and a flag.
  puck(g, 0.3, 0.2, def.color, C, DROP.mastH - 0.12, C, 0.05);
  ring(g, 0.3, 0.025, WHITE, C, DROP.mastH - 0.02, C);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ball(g, 0.028, glow(i % 2 ? 0xffe680 : 0xff9a7a, (i % 2) as 0 | 1), C + Math.cos(a) * 0.31, DROP.mastH + 0.02, C + Math.sin(a) * 0.31);
  }
  ball(g, 0.07, GOLD, C, DROP.mastH + 0.16, C);
  capsule(g, 0.01, 0.26, 0x8a6a50, C, DROP.mastH + 0.18, C);
  pennant(g, 0xffd36b, C + 0.008, DROP.mastH + 0.42, C);

  // ---- the ring: a collar round the mast, arms out to eight outward-facing seats with shoulder bars ----
  const ringG = new THREE.Group();
  ringG.position.set(C, DROP.rest, C);
  g.add(ringG);
  puck(ringG, 0.25, 0.34, def.color, 0, -0.14, 0, 0.05);
  ring(ringG, 0.252, 0.02, WHITE, 0, 0.2, 0);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    ball(ringG, 0.022, glow(i % 2 ? 0xffe680 : 0x7ff0d8, (i % 2) as 0 | 1), Math.cos(a) * 0.255, 0.1, Math.sin(a) * 0.255);
  }
  const seats: THREE.Object3D[] = [];
  for (let i = 0; i < def.capacity; i++) {
    const a = (i / def.capacity) * Math.PI * 2;
    const s = new THREE.Object3D();
    s.position.set(Math.cos(a) * DROP.seatR, 0, Math.sin(a) * DROP.seatR);
    s.rotation.y = Math.atan2(Math.cos(a), Math.sin(a)); // local +z points out, away from the mast
    ringG.add(s);
    beam(ringG, v(Math.cos(a) * 0.22, 0.02, Math.sin(a) * 0.22), v(Math.cos(a) * (DROP.seatR - 0.1), 0.02, Math.sin(a) * (DROP.seatR - 0.1)), 0.022, 0x8d8d9b, 6);
    rbox(s, 0.19, 0.04, 0.16, 0x3a3f4a, 0, -0.04, 0, 0.015); // seat pan
    rbox(s, 0.19, 0.36, 0.045, def.color, 0, -0.04, -0.1, 0.02); // back
    // Shoulder bars: down from the top of the back over the shoulders, a bar across the front.
    for (const x of [-0.065, 0.065]) beam(s, v(x, 0.3, -0.08), v(x, 0.12, 0.08), 0.016, GOLD, 6);
    beam(s, v(-0.065, 0.12, 0.08), v(0.065, 0.12, 0.08), 0.016, GOLD, 6);
    seats.push(anchor(s, 0, 0.0, 0.0, 0));
  }

  /** Height of the ring and its turn at p (null: standing). */
  const heightAt = (p: number) => {
    const [l0, l1] = DROP.lift;
    if (p < l0) return DROP.rest;
    if (p < l1) return DROP.rest + (DROP.top - DROP.rest) * smooth((p - l0) / (l1 - l0));
    if (p < DROP.fallAt) return DROP.top;
    const f = (p - DROP.fallAt) / DROP.fall;
    if (f < 1) return DROP.top - (DROP.top - DROP_BRAKE_Y) * f * f; // free fall: speeding up
    const b = (p - DROP.fallAt - DROP.fall) / DROP.brake;
    if (b < 1) return DROP_BRAKE_Y - (DROP_BRAKE_Y - DROP.low) * (1 - (1 - b) * (1 - b)); // brakes: slowing down
    const [s0, s1] = DROP.settle;
    if (p < s0) return DROP.low;
    if (p < s1) return DROP.low - (DROP.low - DROP.rest) * smooth((p - s0) / (s1 - s0));
    return DROP.rest;
  };
  return {
    seats,
    sitting: true,
    // Riders walk round the edge of the platform to their seat (not through the mast and the others).
    walkEnd: anchor(g, C, 0, 2.82),
    exitWalkEnd: anchor(g, 2.82, 0, C),
    rim: { center: anchor(g, C, 0.07, C), edge: anchor(g, C + 0.95, 0.07, C) },
    update(_t, p) {
      if (p === null) {
        ringG.position.y = DROP.rest;
        ringG.rotation.y = 0;
        return;
      }
      ringG.position.y = heightAt(p);
      // One whole turn on the way up (back where everyone got in).
      const [l0, l1] = DROP.lift;
      ringG.rotation.y = -Math.PI * 2 * smooth(Math.min(1, Math.max(0, (p - l0) / (l1 - l0))));
      // A small shiver at the top just before the drop.
      if (p > DROP.fallAt - 0.03 && p < DROP.fallAt) ringG.position.y += Math.sin(p * 900) * 0.008;
    },
  };
};

/**
 * The player's own coaster (track.ts): rails along the track's shape, sleepers, white supports down to the ground,
 * a station with a platform on the gate side under a striped roof, and the train — cars of two rows, four riders
 * each, that run the lap timed by the test run. Local coordinates: the box round the track starts at (0, 0).
 */
const customTrack: Builder = (g, def) => {
  const d = def.track as TrackDesign;
  const { laid } = layOut(d);
  let x0 = Infinity;
  let z0 = Infinity;
  for (const p of laid) for (const [x, z] of p.tiles) {
    x0 = Math.min(x0, x);
    z0 = Math.min(z0, z);
  }
  const sh = trackShape(d);
  const stats = testRun(d, sh);
  const pt = { x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0 };
  const local = (x: number, y: number, z: number) => v(x - x0, y, z - z0);
  // Rails, a spine under them, sleepers, supports.
  const center: THREE.Vector3[] = [];
  const left: THREE.Vector3[] = [];
  const right: THREE.Vector3[] = [];
  const side = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const N = Math.max(60, Math.round(sh.length * 6));
  for (let i = 0; i < N; i++) {
    pointAt(sh, (i / N) * sh.length, pt);
    const c = local(pt.x, pt.y, pt.z);
    tan.set(pt.dx, pt.dy, pt.dz);
    side.crossVectors(tan, UP).normalize().multiplyScalar(0.09);
    center.push(c);
    left.push(c.clone().add(side));
    right.push(c.clone().sub(side));
  }
  for (const rail of [left, right]) {
    add(g, new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rail, true), N, 0.028, 8, true), mat(def.color)));
  }
  add(g, new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(center, true), N, 0.04, 8, true), mat(0xa8412f))).position.y = -0.06;
  const nS = stationLength(d);
  for (let i = 0; i < N; i += 2) {
    const c = center[i];
    const n = center[(i + 1) % N];
    const tie = rbox(g, 0.24, 0.028, 0.045, 0x9a6638, 0, 0, 0, 0.01);
    tie.position.copy(c);
    tie.position.y -= 0.02;
    tie.lookAt(n.x, n.y - 0.02, n.z);
    // A support every few sleepers where the track is up in the air (not on the station).
    if (i % 4 === 0 && c.y > 0.5) beam(g, v(c.x, 0, c.z), v(c.x, c.y - 0.07, c.z), 0.026, WHITE, 8);
    if (i % 4 === 0 && c.y > 0.5) puck(g, 0.05, 0.035, 0xd8cdb8, c.x, 0, c.z);
  }
  // Station: a platform beside the track on the gate side, a striped roof over both.
  const sideDir = d.side ? (d.dir + 1) % 4 : (d.dir + 3) % 4;
  const sx = DX[sideDir];
  const sz = DZ[sideDir];
  const along = d.dir % 2 === 0;
  for (let k = 0; k < nS; k++) {
    const tx = d.x + DX[d.dir] * k - x0 + 0.5;
    const tz = d.z + DZ[d.dir] * k - z0 + 0.5;
    rbox(g, along ? 1 : 0.4, 0.28, along ? 0.4 : 1, wood(0xd9b98a), tx + sx * 0.62, 0, tz + sz * 0.62, 0.03);
    for (const off of [-0.45, 0.45]) {
      const px = tx + (along ? off : 0) + sx * 0.8;
      const pz = tz + (along ? 0 : off) + sz * 0.8;
      capsule(g, 0.03, 1.05, WHITE, px, 0.28, pz);
      capsule(g, 0.03, 1.33, WHITE, tx + (along ? off : 0) - sx * 0.3, 0, tz + (along ? 0 : off) - sz * 0.3);
    }
    for (let j = 0; j < 4; j++) {
      const o = -0.375 + j * 0.25;
      rbox(g, along ? 0.25 : 1.3, 0.06, along ? 1.3 : 0.25, j % 2 ? WHITE : def.color, tx + (along ? o : 0) + sx * 0.25, 1.32, tz + (along ? 0 : o) + sz * 0.25, 0.02);
    }
  }
  // Gates: arches between the entrance / exit tiles and the station, a short walkway onto the platform.
  const gt = gates(d);
  const parts: Parts = {};
  const gateAt = (cell: { x: number; z: number }, out: boolean) => {
    const gp = { x: cell.x - x0 + 0.5 - sx * 0.5, z: cell.z - z0 + 0.5 - sz * 0.5, nx: sx, nz: sz };
    arch(g, def, gp, out);
    const a = anchor(g, gp.x + sx * 0.05, 0, gp.z + sz * 0.05, Math.atan2(-sx, -sz));
    const end = anchor(g, gp.x - sx * 0.2, 0, gp.z - sz * 0.2);
    walkway(g, a.position, end.position.clone());
    return { a, end };
  };
  const inG = gateAt(gt.entrance, false);
  const outG = gateAt(gt.exit, true);
  parts.gate = inG.a;
  parts.walkEnd = inG.end;
  parts.exitGate = outG.a;
  parts.exitWalkEnd = outG.end;
  // The train: cars of two rows of two, the first one gold with a lamp.
  const nCars = trainCars(d);
  const CAR_GAP = 0.9;
  const ROW = [0.17, -0.17];
  const cars: THREE.Group[] = [];
  const seats: THREE.Object3D[] = [];
  for (let i = 0; i < nCars; i++) {
    const car = new THREE.Group();
    const c = i === 0 ? GOLD : PALETTE[(i + 2) % PALETTE.length];
    rbox(car, 0.3, 0.09, 0.74, c, 0, -0.01, 0, 0.035);
    rbox(car, 0.3, 0.12, 0.05, c, 0, 0.04, 0.35, 0.022);
    for (const z of ROW) rbox(car, 0.28, 0.13, 0.04, 0x4a3a5a, 0, 0.04, z - 0.13, 0.018);
    if (i === 0) ball(car, 0.03, glow(0xfff2b0), 0, 0.06, 0.39);
    g.add(car);
    cars.push(car);
    for (const z of ROW) for (let k = 0; k < SEATS_PER_CAR / ROW.length; k++) seats.push(anchor(car, k ? 0.07 : -0.07, 0.09, z));
  }
  // At rest the front car stands at the end of the station.
  const rest = nS - 0.45;
  const FORWARD = new THREE.Vector3(0, 0, 1);
  const dir = new THREE.Vector3();
  const place = (front: number) => {
    cars.forEach((car, i) => {
      pointAt(sh, front - i * CAR_GAP, pt);
      car.position.copy(local(pt.x, pt.y + 0.05, pt.z));
      dir.set(pt.dx, pt.dy, pt.dz);
      car.quaternion.setFromUnitVectors(FORWARD, dir);
    });
  };
  place(rest);
  // Where riders step in from: on the platform beside their row.
  const approach = seats.map((_, i) => {
    const car = Math.floor(i / SEATS_PER_CAR);
    const row = Math.floor((i % SEATS_PER_CAR) / 2);
    pointAt(sh, rest - car * CAR_GAP + ROW[row], pt);
    return anchor(g, pt.x - x0 + sx * 0.6, 0.28, pt.z - z0 + sz * 0.6);
  });
  // The lap as timed by the test run: distance along the track at each TIME_STEP.
  const lapAt = (time: number) => {
    const k = time / TIME_STEP;
    const i = Math.min(stats.at.length - 1, Math.floor(k));
    const j = Math.min(stats.at.length - 1, i + 1);
    return stats.at[i] + (stats.at[j] - stats.at[i]) * (k - i);
  };
  return {
    ...parts,
    seats,
    approach,
    sitting: true,
    update: (_t, prog) => place(rest + (prog === null ? 0 : lapAt(prog * stats.time))),
  };
};

Object.assign(builders, {
  track: customTrack,
  burger: burgerShop,
  drop: dropTower,
  teacups,
  spiral,
  umbrellas: umbrellaShop,
  souvenirs: souvenirShop,
  balloons: balloonShop,
  info: infoKiosk,
  atm,
  icecream: iceCreamShop,
  drinks: drinksShop,
  coffee: coffeeShop,
  hotdog: hotdogShop,
  popcorn: popcornShop,
  cottoncandy: cottonCandyShop,
});

/** 1x1 food stall, cozy style: painted-wood booth, chunky counter, striped awning with scallops, big product sign. */
const stall: Builder = (g, def) => {
  // Open booth: back wall and side walls of painted boards, a rounded counter at the front; the vendor stands
  // inside, visible above the counter. Parts overlap slightly instead of sharing faces (no z-fighting).
  rbox(g, 0.82, 0.05, 0.68, 0xc9b28a, 0.5, 0, 0.46, 0.02);
  rbox(g, 0.8, 0.92, 0.08, wood(0xfff0dc), 0.5, 0.03, 0.15, 0.03);
  for (const x of [0.13, 0.87]) rbox(g, 0.08, 0.5, 0.52, wood(0xfff0dc), x, 0.03, 0.42, 0.03);
  rbox(g, 0.78, 0.42, 0.12, wood(def.color), 0.5, 0.03, 0.71, 0.03);
  rbox(g, 0.86, 0.06, 0.18, WHITE, 0.5, 0.44, 0.71, 0.025);
  for (const x of [0.15, 0.85]) capsule(g, 0.025, 0.46, 0x8a5a36, x, 0.48, 0.74);
  // Awning: rounded stripes leaning forward, scallops along the front edge.
  const aw = new THREE.Group();
  aw.position.set(0.5, 0.92, 0.48);
  aw.rotation.x = 0.32;
  g.add(aw);
  for (let i = 0; i < 6; i++) rbox(aw, 0.145, 0.035, 0.6, i % 2 ? WHITE : def.color, -0.36 + i * 0.144, 0, 0, 0.015);
  for (let i = 0; i < 6; i++) {
    const f = ball(aw, 0.07, i % 2 ? WHITE : def.color, -0.36 + i * 0.144, -0.005, 0.3);
    f.scale.set(1, 0.6, 0.35);
  }
  // Sign board on the roof with the product on top.
  rbox(g, 0.7, 0.2, 0.08, wood(def.color), 0.5, 0.95, 0.19, 0.03);
  rbox(g, 0.6, 0.12, 0.09, WHITE, 0.5, 0.99, 0.19, 0.03);
  const top = 1.15;
  if (def.id === 'burger') {
    puck(g, 0.14, 0.06, 0xe0a85c, 0.5, top, 0.2);
    puck(g, 0.15, 0.045, 0x6b3d1f, 0.5, top + 0.055, 0.2);
    puck(g, 0.155, 0.02, 0x6cc860, 0.5, top + 0.095, 0.2);
    puck(g, 0.15, 0.02, 0xffc93c, 0.5, top + 0.11, 0.2);
    const bun = ball(g, 0.145, 0xe0a85c, 0.5, top + 0.13, 0.2);
    bun.scale.set(1, 0.55, 1);
    for (const [dx, dz] of [[-0.05, 0.08], [0.04, 0.1], [0.0, 0.05]]) ball(g, 0.012, WHITE, 0.5 + dx, top + 0.2, 0.2 + dz * 0.6);
  } else if (def.id === 'drinks') {
    puck(g, 0.1, 0.24, WHITE, 0.5, top, 0.2, 0.02);
    puck(g, 0.103, 0.08, def.color, 0.5, top + 0.08, 0.2, 0.01);
    puck(g, 0.11, 0.04, def.color, 0.5, top + 0.24, 0.2, 0.015);
    beam(g, v(0.5, top + 0.26, 0.2), v(0.56, top + 0.44, 0.22), 0.016, 0xef5a4f, 8);
  } else if (def.id === 'icecream') {
    const c = cone(g, 0.085, 0.22, 0xe0a85c, 0.5, top, 0.2, 16);
    c.rotation.x = Math.PI;
    ball(g, 0.1, def.color, 0.5, top + 0.27, 0.2);
    ball(g, 0.08, 0xfff3e0, 0.5, top + 0.39, 0.2);
    ball(g, 0.03, 0xef5a4f, 0.5, top + 0.48, 0.2);
  }
  return { staff: [anchor(g, 0.5, 0.05, 0.42)] };
};

const fallback: Builder = (g, def) => {
  box(g, def.model.w - 0.1, 0.6, def.model.h - 0.1, def.color, def.model.w / 2, 0, def.model.h / 2);
};

export function createModel(def: BuildingDef): Model {
  const object = new THREE.Group();
  // The builder draws in its own w×h area; the body scales it up and centers it in the footprint.
  const { w, h, scale, ox = 0, oz = 0 } = def.model;
  const body = new THREE.Group();
  body.scale.setScalar(scale);
  body.position.set((def.w - w * scale) / 2 + ox, 0, (def.h - h * scale) / 2 + oz);
  object.add(body);
  const build = builders[def.id] ?? (def.category === 'shop' ? stall : fallback);
  const parts = build(body, def) ?? {};
  object.updateMatrixWorld(true);
  addEntrance(object, def, parts);
  return { object, ...parts };
}

const PAVER = 0xe6d2a8;
const PAVER_EDGE = 0xb49b77;

interface GatePoint {
  /** Point on the footprint edge next to the cell, and the outward normal. */
  x: number;
  z: number;
  nx: number;
  nz: number;
}

/** Where a gate for an outside cell (entrance/exit, unrotated local coords) meets the footprint edge. */
function gatePoint(cell: [number, number], w: number, h: number): GatePoint {
  const [cx, cz] = cell;
  if (cz >= h) return { x: cx + 0.5, z: h, nx: 0, nz: 1 };
  if (cz < 0) return { x: cx + 0.5, z: 0, nx: 0, nz: -1 };
  if (cx >= w) return { x: w, z: cz + 0.5, nx: 1, nz: 0 };
  return { x: 0, z: cz + 0.5, nx: -1, nz: 0 };
}

/** Paved walkway between two points on the ground (gate → inside). */
function walkway(g: THREE.Group, a: THREE.Vector3, b: THREE.Vector3): void {
  const len = Math.hypot(b.x - a.x, b.z - a.z) + 0.1;
  const walk = new THREE.Group();
  walk.position.set((a.x + b.x) / 2, 0, (a.z + b.z) / 2);
  walk.rotation.y = Math.atan2(b.x - a.x, b.z - a.z);
  g.add(walk);
  // Each layer a little smaller than the one under it: faces in the same plane flicker (z-fighting).
  rbox(walk, 0.58, 0.035, len, PAVER_EDGE, 0, 0, 0, 0.015);
  rbox(walk, 0.48, 0.045, len - 0.06, PAVER, 0, 0, 0, 0.02);
  for (let i = 0; i < Math.floor(len / 0.18); i++) rbox(walk, 0.46, 0.048, 0.02, PAVER_EDGE, 0, 0, -len / 2 + 0.09 + i * 0.18, 0.008);
}

/** Arch over a gate: green "in" arrow pointing inside, or red "out" arrow pointing to the path. */
function arch(g: THREE.Group, def: BuildingDef, p: GatePoint, out: boolean): void {
  const a = new THREE.Group();
  a.position.set(p.x, 0, p.z);
  a.rotation.y = Math.atan2(p.nx, p.nz); // local +z points out to the path
  g.add(a);
  const color = out ? 0xe74c3c : 0x2ecc71;
  const post = out ? 0x8d8d9b : def.color;
  for (const x of [-0.32, 0.32]) {
    capsule(a, 0.045, 0.82, post, x, 0, -0.05);
    puck(a, 0.07, 0.05, 0xd8cdb8, x, 0, -0.05);
    ball(a, 0.06, out ? WHITE : GOLD, x, 0.86, -0.05);
  }
  rbox(a, 0.76, 0.1, 0.09, post, 0, 0.72, -0.05, 0.04);
  rbox(a, 0.4, 0.22, 0.04, WHITE, 0, 0.84, -0.02, 0.018);
  // Flat arrow painted on both faces of the sign: down into the entrance, up and out of the exit.
  for (const side of [1, -1]) {
    // Own geometry copy: disposeModel disposes every mesh geometry of a removed building.
    const arrow = new THREE.Mesh(SIGN_ARROW.clone(), mat(color));
    // The sign box spans y 0.84–1.06 (box() takes the bottom), so its middle is 0.95.
    arrow.position.set(0, 0.95, -0.02 + side * 0.021);
    arrow.rotation.set(0, side < 0 ? Math.PI : 0, out ? 0 : Math.PI);
    arrow.scale.setScalar(0.9);
    a.add(arrow);
  }
}

/** Flat arrow pointing up (z = 0), centered on the origin: a stem and a triangular head. */
const SIGN_ARROW = (() => {
  const s = new THREE.Shape();
  s.moveTo(-0.025, -0.1);
  s.lineTo(0.025, -0.1);
  s.lineTo(0.025, 0.0);
  s.lineTo(0.07, 0.0);
  s.lineTo(0, 0.09);
  s.lineTo(-0.07, 0.0);
  s.lineTo(-0.025, 0.0);
  s.closePath();
  return new THREE.ShapeGeometry(s);
})();

/**
 * Makes entrances and exits readable: an arch with a green "in" arrow (rides and big buildings) or a mat (small
 * shops), a red "out" arch at a ride's exit, paved walkways inside from each gate, a low fence around rides with
 * gaps at the gates, and an operator by the entrance.
 */
function addEntrance(g: THREE.Group, def: BuildingDef, parts: Parts): void {
  // A coaster the player built has its gates by its station, inside or outside the box round it (customTrack).
  if (!def.entrance || def.track) return;
  const { w, h } = def;
  const big = def.category === 'ride' || def.w * def.h > 2;
  // Bigger rides get a longer walkway in.
  const depth = big ? Math.min(1.2, 0.25 * Math.min(w, h) + 0.2) : 0.12;

  const inGate = gatePoint(def.entrance, w, h);
  parts.gate = anchor(g, inGate.x - inGate.nx * 0.05, 0, inGate.z - inGate.nz * 0.05, Math.atan2(-inGate.nx, -inGate.nz));
  parts.walkEnd ??= anchor(g, inGate.x - inGate.nx * depth, 0, inGate.z - inGate.nz * depth);
  const gates = [inGate];

  if (big) {
    walkway(g, parts.gate.position, parts.walkEnd.getWorldPosition(new THREE.Vector3()));
    arch(g, def, inGate, false);
  } else {
    const mat = new THREE.Group();
    mat.position.set(inGate.x, 0, inGate.z);
    mat.rotation.y = Math.atan2(inGate.nx, inGate.nz);
    g.add(mat);
    box(mat, 0.5, 0.02, 0.16, def.color, 0, 0, -0.09);
    box(mat, 0.46, 0.022, 0.04, WHITE, 0, 0, -0.09);
  }

  if (def.exit) {
    const outGate = gatePoint(def.exit, w, h);
    parts.exitGate = anchor(g, outGate.x - outGate.nx * 0.05, 0, outGate.z - outGate.nz * 0.05);
    parts.exitWalkEnd ??= anchor(g, outGate.x - outGate.nx * depth, 0, outGate.z - outGate.nz * depth);
    walkway(g, parts.exitGate.position, parts.exitWalkEnd.getWorldPosition(new THREE.Vector3()));
    arch(g, def, outGate, true);
    gates.push(outGate);
  }

  // Low fence around rides (except where the ride has its own walls), open at the gates.
  if (def.category === 'ride' && def.id !== 'bumper') {
    const edges: [number, number, number, number][] = [[0, 0, w, 0], [0, h, w, h], [0, 0, 0, h], [w, 0, w, h]];
    for (const [x1, z1, x2, z2] of edges) {
      const horizontal = z1 === z2;
      const from = horizontal ? x1 : z1;
      const to = horizontal ? x2 : z2;
      // Gaps where a gate sits on this edge.
      const gaps = gates
        .filter((p) => (horizontal ? p.nz !== 0 && p.z === z1 : p.nx !== 0 && p.x === x1))
        .map((p) => (horizontal ? p.x : p.z))
        .sort((a, b) => a - b);
      const spans: [number, number][] = [];
      let at = from;
      for (const c of gaps) {
        spans.push([at, c - 0.34]);
        at = c + 0.34;
      }
      spans.push([at, to]);
      for (const [s0, s1] of spans) {
        if (s1 - s0 < 0.05) continue;
        const mid = (s0 + s1) / 2;
        const inset = 0.04;
        const fx = horizontal ? mid : x1 === 0 ? inset : w - inset;
        const fz = horizontal ? (z1 === 0 ? inset : h - inset) : mid;
        rbox(g, horizontal ? s1 - s0 : 0.035, 0.035, horizontal ? 0.035 : s1 - s0, WHITE, fx, 0.19, fz, 0.016);
        for (let k = s0; k <= s1 + 1e-6; k += 0.5) {
          capsule(g, 0.024, 0.27, def.color, horizontal ? k : fx, 0, horizontal ? fz : k);
          ball(g, 0.03, WHITE, horizontal ? k : fx, 0.28, horizontal ? fz : k);
        }
      }
    }
  }

  // An operator by the entrance (inside, beside the walkway) unless the model placed its own staff.
  if (!parts.staff) {
    const { x: gx, z: gz, nx, nz } = inGate;
    const side = -0.42; // left of the walkway, seen from the path
    const sx = gx - nx * 0.18 - nz * side;
    const sz = gz - nz * 0.18 + nx * side;
    // A small control desk beside the operator.
    if (big) rbox(g, 0.15, 0.32, 0.13, wood(0x9a6638), sx + nz * 0.13, 0, sz - nx * 0.13, 0.03);
    parts.staff = [anchor(g, sx, 0, sz, Math.atan2(-nz, nx))];
  }
}

/** Frees the model's geometries (materials are shared and stay). */
/**
 * The coaster being built (TrackBuilder): its rails so far with supports, the station's platform tiles, and a marker
 * where the next piece goes (green). World coordinates (grid cells).
 */
export function trackPreview(d: TrackDesign, next: Cursor | null): THREE.Group {
  const g = new THREE.Group();
  const pts = previewPoints(d).map((p) => v(p.x, p.y, p.z));
  if (pts.length >= 2) {
    const curve = new THREE.CatmullRomCurve3(pts, false);
    add(g, new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(8, pts.length * 2), 0.06, 8, false), mat(0xd63c2f)));
    for (let i = 0; i < pts.length; i += 5) {
      const c = pts[i];
      if (c.y > 0.5) beam(g, v(c.x, 0, c.z), v(c.x, c.y - 0.05, c.z), 0.025, WHITE, 6);
    }
  }
  const nS = stationLength(d);
  const side = d.side ? (d.dir + 1) % 4 : (d.dir + 3) % 4;
  for (let k = 0; k < nS; k++) {
    const tx = d.x + DX[d.dir] * k + 0.5 + DX[side] * 0.62;
    const tz = d.z + DZ[d.dir] * k + 0.5 + DZ[side] * 0.62;
    rbox(g, d.dir % 2 === 0 ? 1 : 0.4, 0.28, d.dir % 2 === 0 ? 0.4 : 1, wood(0xd9b98a), tx, 0, tz, 0.03);
  }
  // The gates' tiles (entrance green, exit red) and where the next piece goes.
  const gt = gates(d);
  rbox(g, 0.8, 0.04, 0.8, 0x2ecc71, gt.entrance.x + 0.5, 0, gt.entrance.z + 0.5, 0.02);
  rbox(g, 0.8, 0.04, 0.8, 0xe74c3c, gt.exit.x + 0.5, 0, gt.exit.z + 0.5, 0.02);
  if (next) {
    const y = TRACK_BASE + next.lvl * LEVEL;
    rbox(g, 0.9, 0.05, 0.9, 0x6cc860, next.x + 0.5, 0, next.z + 0.5, 0.03);
    const arrow = new THREE.Group();
    arrow.position.set(next.x + 0.5, y + 0.15, next.z + 0.5);
    arrow.rotation.y = Math.atan2(DX[next.dir], DZ[next.dir]);
    g.add(arrow);
    const cone = add(arrow, new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.36, 12), mat(0x6cc860)));
    cone.rotation.x = Math.PI / 2;
    if (y > 0.5) beam(g, v(next.x + 0.5, 0, next.z + 0.5), v(next.x + 0.5, y, next.z + 0.5), 0.02, 0x6cc860, 6);
  }
  return g;
}

export function disposeModel(model: Model): void {
  model.object.traverse((o) => {
    if (o instanceof THREE.Mesh) o.geometry.dispose();
  });
}
