import * as THREE from 'three';
import type { BuildingDef } from '../game/buildings';

/**
 * Procedural low-poly models, one per building type. A model's origin is the building's top-left cell corner;
 * one cell = 1 world unit, x = grid column, z = grid row.
 *
 * Guest animation contract (used by Crowd, extend it rather than hard-coding per ride):
 * - `gate`: the entrance on the footprint edge (an arch for rides, a mat for shops), next to the entrance cell.
 * - `walkEnd`: end of the paved walkway inside, from the gate towards the platform/door.
 * - `seats`: one anchor per guest place. The guest walks path cell → gate → walkEnd → seat, stays there during the
 *   session (following the moving anchor), then walks back the same way.
 * - `hidden`: guests disappear at the end of the walkway (toilets, dark rides).
 * - `sitting`: pose on the seat.
 * - `staff`: where workers stand (+z = where they face): ride operators by the gate, vendors behind counters.
 */
export interface Model {
  object: THREE.Group;
  /** `progress`: 0..1 of the running ride session, null while the ride stands (loading/unloading). */
  update?: (time: number, progress: number | null) => void;
  /** One anchor per guest place (ride seats, tables). Anchor +z = where the guest faces. Absent → guests stand at the gate. */
  seats?: THREE.Object3D[];
  /** Guests are not drawn while inside (toilets, dark rides). */
  hidden?: boolean;
  /** Guests sit (legs forward) on the seats. */
  sitting?: boolean;
  gate?: THREE.Object3D;
  walkEnd?: THREE.Object3D;
  /** Ride exit: gate on the edge next to the exit cell and the inner end of its walkway. */
  exitGate?: THREE.Object3D;
  exitWalkEnd?: THREE.Object3D;
  staff?: THREE.Object3D[];
}

type Parts = Omit<Model, 'object'>;
type Builder = (g: THREE.Group, def: BuildingDef) => Parts | void;

// ---------- materials ----------

/** 3-step light ramp: flat bands of shading instead of smooth gradients, the pixel-art look. */
const toonRamp = (() => {
  const t = new THREE.DataTexture(new Uint8Array([110, 190, 255]), 3, 1, THREE.RedFormat);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
})();

export function toonMaterial(color: number, params: THREE.MeshToonMaterialParameters = {}): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({ color, gradientMap: toonRamp, ...params });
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

const lights = new Map<number, THREE.MeshToonMaterial>();
/** Glowing material (bulbs, windows). */
function glow(color: number): THREE.MeshToonMaterial {
  let m = lights.get(color);
  if (!m) {
    m = toonMaterial(color, { emissive: color, emissiveIntensity: 0.9 });
    lights.set(color, m);
  }
  return m;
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

function cyl(p: THREE.Object3D, rTop: number, rBottom: number, h: number, c: Color, x: number, y: number, z: number, seg = 16) {
  const m = add(p, new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, seg), material(c)));
  m.position.set(x, y + h / 2, z);
  return m;
}

function cone(p: THREE.Object3D, r: number, h: number, c: Color, x: number, y: number, z: number, seg = 16) {
  const m = add(p, new THREE.Mesh(new THREE.ConeGeometry(r, h, seg), material(c)));
  m.position.set(x, y + h / 2, z);
  return m;
}

/** Low-poly ball centered at x/y/z (foliage, bulbs). */
function blob(p: THREE.Object3D, r: number, c: Color, x: number, y: number, z: number, detail = 0) {
  const m = add(p, new THREE.Mesh(new THREE.IcosahedronGeometry(r, detail), material(c)));
  m.position.set(x, y, z);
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

/** Cone made of wedges in alternating colors: circus canopies, umbrellas. */
function stripedCone(p: THREE.Object3D, r: number, h: number, colors: number[], seg: number, x: number, y: number, z: number) {
  const g = new THREE.Group();
  g.position.set(x, y + h / 2, z);
  p.add(g);
  const step = (Math.PI * 2) / seg;
  for (let i = 0; i < seg; i++) {
    add(g, new THREE.Mesh(new THREE.ConeGeometry(r, h, 2, 1, false, i * step, step), mat(colors[i % colors.length])));
  }
  return g;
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

const PALETTE = [0xe74c3c, 0x3498db, 0xf1c40f, 0x9b59b6, 0x1abc9c, 0xe67e22, 0xff6fa8, 0x2ecc71];
const WHITE = 0xfaf6ee;
const GOLD = 0xf1c40f;
const STEEL = 0xb8bcc8;

// ---------- rides ----------

const builders: Record<string, Builder> = {
  carousel(g, def) {
    cyl(g, 0.98, 1.0, 0.1, 0xcdb891, 1, 0, 1, 24);
    cyl(g, 0.92, 0.92, 0.03, 0x8c6d4f, 1, 0.1, 1, 24);
    const spin = new THREE.Group();
    spin.position.set(1, 0.13, 1);
    g.add(spin);
    cyl(spin, 0.88, 0.88, 0.07, 0xb03a48, 0, 0, 0, 24);
    cyl(spin, 0.16, 0.16, 1.25, WHITE, 0, 0.07, 0, 12);
    for (const y of [0.3, 0.95]) cyl(spin, 0.18, 0.18, 0.07, GOLD, 0, y, 0, 12);

    const horses: THREE.Group[] = [];
    const seats: THREE.Object3D[] = [];
    const horseColors = [WHITE, 0x6b4428, 0x2b2b2b, 0xd9a05b, WHITE, 0x8d8d8d];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const h = new THREE.Group();
      h.position.set(Math.cos(a) * 0.62, 0.07, Math.sin(a) * 0.62);
      h.rotation.y = -a; // +z along the direction of travel
      spin.add(h);
      cyl(h, 0.018, 0.018, 1.2, GOLD, 0, 0, 0, 6);
      const body = new THREE.Group();
      body.position.y = 0.3;
      h.add(body);
      const c = horseColors[i];
      box(body, 0.09, 0.11, 0.26, c, 0, 0, 0);
      box(body, 0.07, 0.14, 0.07, c, 0, 0.06, 0.13);
      box(body, 0.05, 0.05, 0.09, c, 0, 0.16, 0.16);
      box(body, 0.1, 0.02, 0.1, 0x9b1c1c, 0, 0.11, -0.02);
      for (const [lx, lz] of [[0.03, 0.1], [-0.03, 0.1], [0.03, -0.1], [-0.03, -0.1]]) box(body, 0.025, 0.12, 0.025, c, lx, -0.12, lz);
      horses.push(body);
      seats.push(anchor(body, 0, 0.13, -0.02));
    }
    cyl(spin, 1.05, 1.05, 0.1, GOLD, 0, 1.24, 0, 24);
    stripedCone(spin, 1.06, 0.5, [def.color, WHITE], 12, 0, 1.34, 0);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      box(spin, 0.05, 0.05, 0.05, glow(i % 2 ? 0xffe066 : 0xff8fb8), Math.cos(a) * 1.07, 1.26, Math.sin(a) * 1.07);
    }
    blob(spin, 0.07, GOLD, 0, 1.9, 0);
    cyl(spin, 0.012, 0.012, 0.28, 0x555555, 0, 1.9, 0, 4);
    box(spin, 0.01, 0.08, 0.14, 0xe74c3c, 0, 2.08, 0.07);

    return {
      seats,
      sitting: true,
      update(t, p) {
        spin.rotation.y = p === null ? 0 : easeRun(p) * Math.PI * 2 * 4;
        horses.forEach((hb, i) => (hb.position.y = 0.3 + (p === null ? 0 : Math.sin(t * 4 + i * 1.3) * 0.07)));
      },
    };
  },

  ferris(g, def) {
    const cx = 1.5;
    const cz = 1.5;
    const hubY = 2.05;
    const r = 1.3;
    box(g, 2.8, 0.12, 1.5, 0xb0b0bc, cx, 0, cz);
    box(g, 1.0, 0.05, 0.5, 0x8e8e9c, cx, 0.12, cz + 0.45);
    box(g, 0.35, 0.45, 0.3, def.color, cx + 1.1, 0.12, cz + 0.45);
    box(g, 0.4, 0.05, 0.35, WHITE, cx + 1.1, 0.57, cz + 0.45);
    for (const side of [-0.38, 0.38]) {
      beam(g, v(cx - 1.0, 0.12, cz + side), v(cx, hubY, cz + side * 0.6), 0.045, 0xf0f0f0);
      beam(g, v(cx + 1.0, 0.12, cz + side), v(cx, hubY, cz + side * 0.6), 0.045, 0xf0f0f0);
      beam(g, v(cx - 0.55, 1.1, cz + side * 0.8), v(cx + 0.55, 1.1, cz + side * 0.8), 0.03, 0xf0f0f0);
    }
    const wheel = new THREE.Group();
    wheel.position.set(cx, hubY, cz);
    g.add(wheel);
    beam(wheel, v(0, 0, -0.3), v(0, 0, 0.3), 0.09, 0x6c6c78, 10);
    for (const side of [-0.2, 0.2]) {
      add(wheel, new THREE.Mesh(new THREE.TorusGeometry(r, 0.035, 6, 48), mat(def.color))).position.z = side;
      add(wheel, new THREE.Mesh(new THREE.TorusGeometry(r * 0.45, 0.025, 6, 24), mat(def.color))).position.z = side;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        beam(wheel, v(0, 0, side), v(Math.cos(a) * r, Math.sin(a) * r, side), 0.014, WHITE, 4);
      }
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        box(wheel, 0.05, 0.05, 0.05, glow(i % 2 ? 0xffe066 : 0x7fd6ff), Math.cos(a) * r, Math.sin(a) * r - 0.025, side);
      }
    }
    const cabins: THREE.Group[] = [];
    const seats: THREE.Object3D[] = [];
    const count = 8;
    for (let i = 0; i < count; i++) {
      const c = new THREE.Group();
      const color = PALETTE[i % PALETTE.length];
      beam(c, v(0, 0, 0), v(0, -0.14, 0), 0.015, 0x555555, 4);
      box(c, 0.36, 0.05, 0.32, color, 0, -0.19, 0);
      for (const [px, pz] of [[0.16, 0.14], [-0.16, 0.14], [0.16, -0.14], [-0.16, -0.14]]) cyl(c, 0.012, 0.012, 0.24, 0x555555, px, -0.42, pz, 4);
      box(c, 0.34, 0.04, 0.3, 0x4a4a55, 0, -0.44, 0);
      box(c, 0.34, 0.09, 0.02, color, 0, -0.4, 0.15);
      box(c, 0.34, 0.09, 0.02, color, 0, -0.4, -0.15);
      g.add(c);
      cabins.push(c);
      seats.push(anchor(c, 0, -0.38, 0));
    }
    const place = (rot: number) => {
      wheel.rotation.z = rot;
      cabins.forEach((c, i) => {
        const a = -Math.PI / 2 + (i / count) * Math.PI * 2 + rot;
        c.position.set(cx + Math.cos(a) * r, hubY + Math.sin(a) * r, cz);
      });
    };
    place(0);
    return { seats, sitting: true, update: (_t, p) => place(p === null ? 0 : easeRun(p) * Math.PI * 2) };
  },

  coaster(g, def) {
    const pts = [
      [0.7, 0.5, 0.55], [2.0, 0.5, 0.55], [3.3, 2.2, 0.55], [4.45, 1.6, 1.2], [4.45, 0.6, 2.2],
      [3.2, 1.4, 2.5], [1.8, 0.7, 2.45], [0.55, 1.3, 1.8], [0.5, 0.6, 1.0],
    ].map(([x, y, z]) => v(x, y, z));
    const curve = new THREE.CatmullRomCurve3(pts, true);
    const N = 220;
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
    for (const rail of [left, right]) {
      add(g, new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rail, true), N, 0.022, 5, true), mat(def.color)));
    }
    add(g, new THREE.Mesh(new THREE.TubeGeometry(curve, N, 0.03, 5, true), mat(0x7a1f17))).position.y = -0.05;
    for (let i = 0; i < 90; i++) {
      const u = i / 90;
      const p = curve.getPointAt(u);
      curve.getTangentAt(u, tan);
      const tie = box(g, 0.24, 0.02, 0.04, 0x4a4a4a, 0, 0, 0);
      tie.position.copy(p);
      tie.lookAt(p.clone().add(tan));
    }
    for (let i = 0; i < 32; i++) {
      const p = curve.getPointAt(i / 32);
      if (p.y > 0.3) beam(g, v(p.x, 0, p.z), v(p.x, p.y - 0.06, p.z), 0.022, 0xe6e6e6, 4);
    }
    // Station: platform along the low straight, roof with stripes; steps up from the walkway.
    box(g, 1.5, 0.34, 0.42, 0xc9b28a, 1.35, 0, 0.98);
    for (let i = 0; i < 3; i++) box(g, 0.12, 0.11 * (i + 1), 0.4, 0xb59c72, 0.24 + i * 0.12, 0, 0.98);
    const walkEnd = anchor(g, 0.2, 0, 1.0);
    for (const [x, z] of [[0.65, 0.4], [2.05, 0.4], [0.65, 1.15], [2.05, 1.15]]) cyl(g, 0.025, 0.025, 1.05, WHITE, x, 0, z, 6);
    box(g, 1.6, 0.05, 0.9, def.color, 1.35, 1.05, 0.78);
    for (let i = 0; i < 4; i++) box(g, 0.2, 0.052, 0.9, WHITE, 0.8 + i * 0.37, 1.05, 0.78);

    // Train: 6 cars, one rider each, parked at the station between sessions.
    let station = 0;
    let best = Infinity;
    const stop = v(1.75, 0.5, 0.55);
    for (let i = 0; i < 400; i++) {
      const d = curve.getPointAt(i / 400).distanceToSquared(stop);
      if (d < best) {
        best = d;
        station = i / 400;
      }
    }
    const cars: THREE.Group[] = [];
    const seats: THREE.Object3D[] = [];
    for (let i = 0; i < 6; i++) {
      const car = new THREE.Group();
      const c = i === 0 ? 0xf1c40f : PALETTE[(i + 1) % PALETTE.length];
      box(car, 0.2, 0.07, 0.24, c, 0, 0, 0);
      box(car, 0.2, 0.1, 0.03, c, 0, 0.05, 0.11);
      box(car, 0.2, 0.11, 0.03, 0x2b2b2b, 0, 0.05, -0.11);
      g.add(car);
      cars.push(car);
      seats.push(anchor(car, 0, 0.09, 0));
    }
    const p = new THREE.Vector3();
    const place = (along: number) => {
      cars.forEach((car, i) => {
        const u = (((station + along - i * 0.026) % 1) + 1) % 1;
        curve.getPointAt(u, p);
        curve.getTangentAt(u, tan);
        car.position.set(p.x, p.y + 0.03, p.z);
        car.lookAt(p.x + tan.x, p.y + 0.03 + tan.y, p.z + tan.z);
      });
    };
    place(0);
    return { seats, walkEnd, sitting: true, update: (_t, prog) => place(prog === null ? 0 : easeRun(prog) * 2) };
  },

  bumper(g, def) {
    box(g, 2.86, 0.06, 1.86, 0x343a46, 1.5, 0, 1);
    for (let i = 0; i < 5; i++) box(g, 0.04, 0.062, 1.7, 0x3f4655, 0.5 + i * 0.5, 0, 1);
    // North wall has a gap in the middle for the entrance.
    const walls: [number, number, number, number][] = [
      [1.06, 0.06, 0.6, 0.07], [1.06, 0.06, 2.4, 0.07], [2.86, 0.06, 1.5, 1.93], [0.06, 1.86, 0.07, 1], [0.06, 1.86, 2.93, 1],
    ];
    for (const [w, d, x, z] of walls) {
      box(g, w, 0.16, d, def.color, x, 0.06, z);
      box(g, w, 0.03, d, GOLD, x, 0.22, z);
    }
    for (const [x, z] of [[0.12, 0.12], [2.88, 0.12], [0.12, 1.88], [2.88, 1.88]]) cyl(g, 0.045, 0.045, 1.3, STEEL, x, 0, z, 6);
    beam(g, v(0.12, 1.3, 0.12), v(2.88, 1.3, 0.12), 0.035, def.color);
    beam(g, v(0.12, 1.3, 1.88), v(2.88, 1.3, 1.88), 0.035, def.color);
    beam(g, v(0.12, 1.3, 0.12), v(0.12, 1.3, 1.88), 0.035, def.color);
    beam(g, v(2.88, 1.3, 0.12), v(2.88, 1.3, 1.88), 0.035, def.color);
    for (let i = 0; i < 10; i++) {
      for (const z of [0.12, 1.88]) cone(g, 0.06, 0.12, PALETTE[i % PALETTE.length], 0.35 + i * 0.25, 1.16, z, 3).rotation.x = Math.PI;
    }
    const cars: THREE.Group[] = [];
    const seats: THREE.Object3D[] = [];
    const parking: THREE.Vector3[] = [];
    for (let i = 0; i < 6; i++) {
      const car = new THREE.Group();
      const ring = add(car, new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.03, 4, 12), mat(0x1b1b1b)));
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.04;
      box(car, 0.18, 0.09, 0.26, PALETTE[i], 0, 0.02, 0);
      box(car, 0.18, 0.08, 0.03, 0x1b1b1b, 0, 0.11, -0.1);
      cyl(car, 0.008, 0.008, 0.95, 0x555555, 0, 0.11, -0.12, 4);
      box(car, 0.04, 0.04, 0.04, glow(0xffe066), 0, 1.04, -0.12);
      g.add(car);
      cars.push(car);
      seats.push(anchor(car, 0, 0.11, 0.01));
      parking.push(v(0.45 + i * 0.42, 0.06, 0.45));
    }
    const prev = cars.map(() => new THREE.Vector3());
    const place = (p: number | null) => {
      const run = p === null ? 0 : p * def.duration;
      const w = p === null ? 0 : Math.min(1, p * 8, (1 - p) * 8);
      cars.forEach((car, i) => {
        const a = run * 0.9;
        const fx = 1.5 + 1.05 * Math.sin(a * 0.9 + i * 1.1);
        const fz = 1 + 0.6 * Math.sin(a * 1.3 + i * 2.3);
        const x = parking[i].x + (fx - parking[i].x) * w;
        const z = parking[i].z + (fz - parking[i].z) * w;
        const dx = x - prev[i].x;
        const dz = z - prev[i].z;
        if (dx * dx + dz * dz > 1e-6) car.rotation.y = Math.atan2(dx, dz);
        else if (p === null) car.rotation.y = 0;
        prev[i].set(x, 0, z);
        car.position.set(x, 0.06, z);
      });
    };
    place(null);
    return { seats, sitting: true, update: (_t, p) => place(p) };
  },

  ghost(g) {
    const body = 0x4a3f6b;
    const roof = 0x2b2540;
    box(g, 1.5, 1.0, 1.4, body, 0.9, 0, 1.05);
    box(g, 1.56, 0.06, 1.46, roof, 0.9, 1.0, 1.05);
    cone(g, 1.12, 0.7, roof, 0.9, 1.06, 1.05, 4).rotation.y = Math.PI / 4;
    box(g, 0.45, 1.55, 0.45, 0x3d3359, 1.62, 0, 0.42);
    cone(g, 0.36, 0.6, roof, 1.62, 1.55, 0.42, 4).rotation.y = Math.PI / 4;
    const windowLight = toonMaterial(0xffe066, { emissive: 0xffcc33, emissiveIntensity: 1 });
    for (const x of [0.45, 1.35]) {
      box(g, 0.22, 0.24, 0.02, windowLight, x, 0.55, 1.76);
      box(g, 0.26, 0.03, 0.03, roof, x, 0.53, 1.77);
    }
    box(g, 0.16, 0.2, 0.02, windowLight, 1.62, 1.1, 0.66);
    box(g, 0.34, 0.52, 0.03, 0x15121f, 0.9, 0, 1.76);
    const walkEnd = anchor(g, 0.9, 0, 1.8);
    box(g, 0.42, 0.06, 0.04, roof, 0.9, 0.52, 1.77);
    for (const [x, z] of [[0.15, 1.88], [0.35, 1.92], [1.5, 1.9], [1.75, 1.86]]) box(g, 0.1, 0.14, 0.04, 0x9a9aa0, x, 0, z);
    const bats: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i++) bats.push(box(g, 0.12, 0.02, 0.05, 0x111111, 0, 0, 0));
    return {
      hidden: true,
      walkEnd,
      update(t) {
        windowLight.emissiveIntensity = 0.55 + 0.45 * Math.abs(Math.sin(t * 3.1) * Math.sin(t * 1.7));
        bats.forEach((b, i) => {
          const a = t * (1.2 + i * 0.3) + i * 2;
          b.position.set(0.9 + Math.cos(a) * 0.7, 2.0 + Math.sin(t * 5 + i) * 0.12, 1.0 + Math.sin(a) * 0.6);
          b.scale.x = 0.6 + Math.abs(Math.sin(t * 14 + i)) * 0.6;
          b.rotation.y = -a;
        });
      },
    };
  },

  // ---------- food & facilities ----------

  foodcourt(g, def) {
    box(g, 2.92, 0.05, 1.92, 0xe9dcc3, 1.5, 0, 1);
    for (let x = 0; x < 6; x++) for (let z = 0; z < 4; z++) if ((x + z) % 2) box(g, 0.46, 0.052, 0.46, 0xd8c7a6, 0.27 + x * 0.49, 0, 0.27 + z * 0.49);
    const staff: THREE.Object3D[] = [];
    // Open kiosk: back wall, counter in front, the cook stands between them.
    const kiosk = (x: number, color: number) => {
      box(g, 0.85, 0.85, 0.06, WHITE, x, 0.05, 0.1);
      box(g, 0.06, 0.45, 0.34, WHITE, x - 0.4, 0.05, 0.28);
      box(g, 0.06, 0.45, 0.34, WHITE, x + 0.4, 0.05, 0.28);
      box(g, 0.85, 0.4, 0.1, WHITE, x, 0.05, 0.47);
      box(g, 0.9, 0.05, 0.14, color, x, 0.45, 0.47);
      for (let i = 0; i < 5; i++) box(g, 0.19, 0.03, 0.42, i % 2 ? WHITE : color, x - 0.38 + i * 0.19, 0.92, 0.34).rotation.x = 0.3;
      box(g, 0.6, 0.16, 0.04, color, x, 1.0, 0.1);
      staff.push(anchor(g, x, 0.05, 0.28));
    };
    kiosk(0.62, def.color);
    kiosk(2.38, 0xd94f3d);
    const seats: THREE.Object3D[] = [];
    const umbrellas = [0xe74c3c, 0x3498db, 0xf1c40f, 0x2ecc71];
    [0.55, 1.18, 1.82, 2.45].forEach((x, i) => {
      const z = 1.3;
      cyl(g, 0.03, 0.04, 0.34, 0x777777, x, 0.05, z, 6);
      cyl(g, 0.17, 0.17, 0.03, WHITE, x, 0.36, z, 12);
      cyl(g, 0.012, 0.012, 0.5, 0xdddddd, x, 0.39, z, 4);
      stripedCone(g, 0.3, 0.14, [umbrellas[i], WHITE], 8, x, 0.85, z);
      for (const dz of [-0.28, 0.28]) {
        cyl(g, 0.06, 0.06, 0.2, 0x8b5a2b, x, 0.05, z + dz, 8);
        seats.push(anchor(g, x, 0.25, z + dz, dz > 0 ? Math.PI : 0));
      }
    });
    return { seats, staff, sitting: true };
  },

  toilet(g, def) {
    box(g, 0.8, 0.6, 0.66, 0xe4f0f8, 0.5, 0, 0.48);
    box(g, 0.9, 0.06, 0.78, 0x4f7fae, 0.5, 0.6, 0.48);
    box(g, 0.7, 0.08, 0.5, 0x416d97, 0.5, 0.66, 0.48);
    box(g, 0.22, 0.42, 0.02, 0x3d6fa8, 0.28, 0, 0.82);
    box(g, 0.22, 0.42, 0.02, 0xc0506a, 0.72, 0, 0.82);
    box(g, 0.44, 0.12, 0.02, WHITE, 0.5, 0.45, 0.82);
    box(g, 0.05, 0.08, 0.01, 0x3d6fa8, 0.4, 0.47, 0.835);
    box(g, 0.05, 0.08, 0.01, 0xc0506a, 0.6, 0.47, 0.835);
    box(g, 0.3, 0.2, 0.05, def.color, 0.5, 0.74, 0.48);
    return { hidden: true, staff: [] }; // no attendant at the toilets
  },

  // ---------- decor ----------

  tree(g, def) {
    const t = varied(g);
    cyl(t, 0.06, 0.08, 0.45, 0x7a5230, 0, 0, 0, 6);
    blob(t, 0.32, def.color, 0, 0.68, 0, 1);
    blob(t, 0.22, 0x55a94a, 0.13, 0.86, 0.06, 1);
    blob(t, 0.2, 0x2f7a34, -0.12, 0.78, -0.1, 1);
  },

  pine(g, def) {
    const t = varied(g);
    cyl(t, 0.05, 0.07, 0.3, 0x6b4428, 0, 0, 0, 6);
    cone(t, 0.36, 0.45, def.color, 0, 0.22, 0, 7);
    cone(t, 0.28, 0.4, 0x3b8550, 0, 0.5, 0, 7);
    cone(t, 0.18, 0.34, def.color, 0, 0.78, 0, 7);
  },

  bush(g, def) {
    const t = varied(g);
    blob(t, 0.22, def.color, 0, 0.16, 0, 1);
    blob(t, 0.17, 0x3f9040, 0.15, 0.12, 0.08, 1);
    blob(t, 0.15, 0x5cb84f, -0.13, 0.11, -0.05, 1);
  },

  flowers(g) {
    box(g, 0.84, 0.07, 0.84, 0x9a9488, 0.5, 0, 0.5);
    box(g, 0.74, 0.08, 0.74, 0x6b4a2b, 0.5, 0, 0.5);
    const colors = [0xe74c3c, 0xf1c40f, WHITE, 0xff6fa8, 0x9b59b6];
    for (let i = 0; i < 16; i++) {
      const x = 0.2 + (i % 4) * 0.2 + (Math.random() - 0.5) * 0.06;
      const z = 0.2 + Math.floor(i / 4) * 0.2 + (Math.random() - 0.5) * 0.06;
      box(g, 0.05, 0.06, 0.05, 0x3f8f3a, x, 0.08, z);
      box(g, 0.07, 0.05, 0.07, colors[(Math.random() * colors.length) | 0], x, 0.14, z);
    }
  },

  lamp(g) {
    cyl(g, 0.07, 0.08, 0.08, 0x2d3436, 0.5, 0, 0.5, 8);
    cyl(g, 0.025, 0.025, 1.0, 0x2d3436, 0.5, 0.08, 0.5, 6);
    box(g, 0.15, 0.13, 0.15, glow(0xffe8a0), 0.5, 1.02, 0.5);
    cone(g, 0.13, 0.1, 0x2d3436, 0.5, 1.15, 0.5, 4).rotation.y = Math.PI / 4;
  },

  bench(g) {
    const wood = 0x9c6b3f;
    const iron = 0x2d3436;
    for (const x of [0.2, 0.8]) {
      box(g, 0.05, 0.2, 0.3, iron, x, 0, 0.5);
      box(g, 0.05, 0.25, 0.04, iron, x, 0.2, 0.37);
    }
    for (let i = 0; i < 3; i++) box(g, 0.72, 0.03, 0.08, wood, 0.5, 0.2, 0.42 + i * 0.09);
    for (let i = 0; i < 2; i++) box(g, 0.72, 0.07, 0.03, wood, 0.5, 0.29 + i * 0.1, 0.36);
  },

  fountain(g, def) {
    cyl(g, 0.95, 0.98, 0.22, 0xc8c3b8, 1, 0, 1, 24);
    cyl(g, 0.86, 0.86, 0.02, def.color, 1, 0.2, 1, 24);
    cyl(g, 0.14, 0.2, 0.55, 0xd8d3c8, 1, 0.2, 1, 10);
    cyl(g, 0.36, 0.22, 0.1, 0xc8c3b8, 1, 0.72, 1, 14);
    cyl(g, 0.31, 0.31, 0.02, def.color, 1, 0.8, 1, 14);
    const jet = cone(g, 0.05, 0.3, 0xbfe6ff, 1, 0.8, 1, 6);
    const drops: THREE.Mesh[] = [];
    for (let i = 0; i < 8; i++) drops.push(box(g, 0.05, 0.05, 0.05, 0xbfe6ff, 1, 1, 1));
    return {
      update(t) {
        jet.scale.y = 1 + Math.sin(t * 6) * 0.2;
        drops.forEach((d, i) => {
          const k = (t * 0.8 + i / 8) % 1;
          const a = (i / 8) * Math.PI * 2;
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

/** 1x1 food stall: counter, striped awning, sign with the product on top. */
const stall: Builder = (g, def) => {
  // Open booth: back wall, side walls, counter at the front; the vendor stands inside, visible above the counter.
  box(g, 0.8, 0.04, 0.66, 0xb9a98a, 0.5, 0, 0.45);
  box(g, 0.76, 0.89, 0.06, WHITE, 0.5, 0, 0.15);
  for (const x of [0.13, 0.87]) box(g, 0.06, 0.45, 0.5, WHITE, x, 0, 0.42);
  box(g, 0.76, 0.42, 0.1, WHITE, 0.5, 0, 0.7);
  box(g, 0.8, 0.05, 0.16, def.color, 0.5, 0.42, 0.7);
  for (const x of [0.14, 0.86]) cyl(g, 0.02, 0.02, 0.42, 0x888888, x, 0.47, 0.72, 4);
  for (let i = 0; i < 6; i++) box(g, 0.135, 0.03, 0.56, i % 2 ? WHITE : def.color, 0.16 + i * 0.135, 0.86, 0.5).rotation.x = 0.3;
  box(g, 0.66, 0.16, 0.05, def.color, 0.5, 0.92, 0.2);
  const top = 1.08;
  if (def.id === 'burger') {
    cyl(g, 0.12, 0.12, 0.04, 0xd9a05b, 0.5, top, 0.2, 10);
    cyl(g, 0.13, 0.13, 0.035, 0x5b3a1e, 0.5, top + 0.04, 0.2, 10);
    cyl(g, 0.135, 0.135, 0.015, 0x4caf50, 0.5, top + 0.075, 0.2, 10);
    cyl(g, 0.09, 0.12, 0.06, 0xd9a05b, 0.5, top + 0.09, 0.2, 10);
  } else if (def.id === 'drinks') {
    cyl(g, 0.08, 0.06, 0.2, WHITE, 0.5, top, 0.2, 10);
    cyl(g, 0.085, 0.085, 0.03, def.color, 0.5, top + 0.2, 0.2, 10);
    beam(g, v(0.5, top + 0.2, 0.2), v(0.55, top + 0.34, 0.2), 0.012, 0xe74c3c, 4);
  } else if (def.id === 'icecream') {
    cone(g, 0.07, 0.18, 0xd9a05b, 0.5, top, 0.2, 8).rotation.x = Math.PI;
    blob(g, 0.08, def.color, 0.5, top + 0.22, 0.2, 1);
    blob(g, 0.06, 0xfff3e0, 0.5, top + 0.32, 0.2, 1);
  }
  return { staff: [anchor(g, 0.5, 0.04, 0.42)] };
};

const fallback: Builder = (g, def) => {
  box(g, def.model.w - 0.1, 0.6, def.model.h - 0.1, def.color, def.model.w / 2, 0, def.model.h / 2);
};

export function createModel(def: BuildingDef): Model {
  const object = new THREE.Group();
  // The builder draws in its own w×h area; the body scales it up and centers it in the footprint.
  const { w, h, scale } = def.model;
  const body = new THREE.Group();
  body.scale.setScalar(scale);
  body.position.set((def.w - w * scale) / 2, 0, (def.h - h * scale) / 2);
  object.add(body);
  const build = builders[def.id] ?? (def.category === 'shop' ? stall : fallback);
  const parts = build(body, def) ?? {};
  object.updateMatrixWorld(true);
  addEntrance(object, def, parts);
  return { object, ...parts };
}

const PAVER = 0xd9c49a;
const PAVER_EDGE = 0xb39c72;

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
  box(walk, 0.56, 0.035, len, PAVER_EDGE, 0, 0, 0);
  box(walk, 0.46, 0.04, len, PAVER, 0, 0, 0);
  for (let i = 0; i < Math.floor(len / 0.18); i++) box(walk, 0.46, 0.042, 0.015, PAVER_EDGE, 0, 0, -len / 2 + 0.09 + i * 0.18);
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
    box(a, 0.07, 0.78, 0.07, post, x, 0, -0.05);
    box(a, 0.11, 0.06, 0.11, out ? WHITE : GOLD, x, 0.78, -0.05);
  }
  box(a, 0.74, 0.1, 0.08, post, 0, 0.72, -0.05);
  box(a, 0.38, 0.22, 0.04, WHITE, 0, 0.84, -0.02);
  // Arrow on the sign: down into the entrance, up and out of the exit.
  box(a, 0.05, 0.08, 0.02, color, 0, out ? 0.86 : 0.95, 0.005);
  cone(a, 0.07, 0.08, color, 0, out ? 0.94 : 0.86, 0.005, 3).rotation.z = out ? 0 : Math.PI;
}

/**
 * Makes entrances and exits readable: an arch with a green "in" arrow (rides and big buildings) or a mat (small
 * shops), a red "out" arch at a ride's exit, paved walkways inside from each gate, a low fence around rides with
 * gaps at the gates, and an operator by the entrance.
 */
function addEntrance(g: THREE.Group, def: BuildingDef, parts: Parts): void {
  if (!def.entrance) return;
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
    box(mat, 0.5, 0.022, 0.04, WHITE, 0, 0, -0.09);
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
        box(g, horizontal ? s1 - s0 : 0.03, 0.03, horizontal ? 0.03 : s1 - s0, WHITE, fx, 0.2, fz);
        for (let k = s0; k <= s1 + 1e-6; k += 0.5) box(g, 0.04, 0.24, 0.04, def.color, horizontal ? k : fx, 0, horizontal ? fz : k);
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
    if (big) box(g, 0.14, 0.3, 0.12, 0x6b6b78, sx + nz * 0.13, 0, sz - nx * 0.13);
    parts.staff = [anchor(g, sx, 0, sz, Math.atan2(-nz, nx))];
  }
}

/** Frees the model's geometries (materials are shared and stay). */
export function disposeModel(model: Model): void {
  model.object.traverse((o) => {
    if (o instanceof THREE.Mesh) o.geometry.dispose();
  });
}
