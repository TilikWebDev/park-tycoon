import * as THREE from 'three';
import { footprint, type BuildingDef, type Rotation } from '../game/buildings';
import { BIN_CAPACITY, ENTRANCE_X, GRID_SIZE } from '../game/config';
import { BOOTH_X, BOOTH_Z, LANE_X } from '../game/gate';
import type { Simulation } from '../game/Simulation';
import { BUILDING, PATH, QUEUE, type Building, type World } from '../game/World';
import { CameraRig } from './CameraRig';
import { Crowd } from './Crowd';
import { createModel, disposeModel, mat, type Model } from './models';

const BACKGROUND = 0x3f7a3a;
/**
 * Picture quality = how many physical screen pixels one rendered pixel covers (upscaled without smoothing).
 * 'high' 1 (sharp), 'medium' 2 (pixel art), 'retro' 4 (chunky). Measured in device pixels, so Retina screens get
 * the same look as ordinary ones, just sharper.
 */
export type Quality = 'high' | 'medium' | 'retro';
export const QUALITIES: Quality[] = ['high', 'medium', 'retro'];
const DEVICE_PIXELS: Record<Quality, number> = { high: 1, medium: 2, retro: 4 };
/** Render size cap so huge screens stay fast. */
const MAX_RENDER_PIXELS = 3_000_000;
/** Texels per grid cell in the ground texture. */
const GROUND_TEXELS = 6;

export type GhostState = 'ok' | 'bad' | 'demolish';
export interface Ghost {
  x: number;
  y: number;
  w: number;
  h: number;
  state: GhostState;
  /** Entrance cell of the building being placed; `ok` = it touches a path. */
  entrance?: { x: number; y: number; ok: boolean } | null;
  /** Exit cell of a ride being placed; `ok` = it touches a path. */
  exit?: { x: number; y: number; ok: boolean } | null;
}

/** A building lifted for moving: drawn at x/y/rot instead of its real place. */
export interface MovePreview {
  id: number;
  x: number;
  y: number;
  rot: Rotation;
}

interface Placed {
  /** Rotates around the footprint center; holds the model. Eases towards goal/goalRot/lift every frame. */
  pivot: THREE.Group;
  /** Arrow on the entrance cell, pointing into the building. */
  arrow: THREE.Mesh | null;
  /** Arrow on a ride's exit cell, pointing out to the path. */
  exitArrow: THREE.Mesh | null;
  goal: THREE.Vector3;
  goalRot: number;
  /** Height above the ground (lifted while dragged) and its spring velocity. */
  lift: number;
  liftVel: number;
  liftGoal: number;
}

/** How far a dragged building floats above the ground. */
const LIFT_HEIGHT = 0.45;

const MAX_RAILS = 16_000;
const ARROW_OK = new THREE.MeshBasicMaterial({ color: 0x5be36b, side: THREE.DoubleSide });
const ARROW_BAD = new THREE.MeshBasicMaterial({ color: 0xff4136, side: THREE.DoubleSide });
const ARROW_GEOMETRY = (() => {
  const shape = new THREE.Shape([new THREE.Vector2(0, -0.32), new THREE.Vector2(-0.26, 0.18), new THREE.Vector2(0.26, 0.18)]);
  return new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2); // flat on the ground, tip towards +z
})();

const GHOST_COLORS: Record<GhostState, number> = { ok: 0x4cd964, bad: 0xff3b30, demolish: 0xff9500 };

interface Popup {
  el: HTMLElement;
  pos: THREE.Vector3;
  age: number;
}

/** Three.js scene of the park: ground, paths, building models, guests, placement preview, income popups. */
export class ParkView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig = new CameraRig(GRID_SIZE);

  private readonly paths: THREE.InstancedMesh;
  private readonly queues: THREE.InstancedMesh;
  private readonly rails: THREE.InstancedMesh;
  private readonly posts: THREE.InstancedMesh;
  private readonly litterMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.07, 0.02, 0.09), new THREE.MeshLambertMaterial(), 20_000);
  private readonly vomitMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.2, 0.23, 0.012, 9), mat(0xaebd3a), 5_000);
  private readonly binBodies = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.08, 0.24, 8), mat(0x2e7d32), 5_000);
  private readonly binLids = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.105, 0.105, 0.035, 8), mat(0x1b4d20), 5_000);
  private dirtShown = -1;
  private dirtTimer = 0;
  private readonly models = new Map<number, Model>();
  private readonly placed = new Map<number, Placed>();
  private readonly ghostArrow = new THREE.Mesh(ARROW_GEOMETRY, ARROW_OK);
  private readonly ghostExitArrow = new THREE.Mesh(ARROW_GEOMETRY, ARROW_OK);
  private preview: MovePreview | null = null;
  private lifted = false;
  private buildMode = false;
  private readonly crowd: Crowd;
  private readonly ghost: THREE.Mesh;
  private readonly ghostMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false });
  private readonly sun = new THREE.DirectionalLight(0xffffff, 2.2);
  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndc = new THREE.Vector2();
  private readonly m4 = new THREE.Matrix4();
  private readonly groundMat = new THREE.MeshToonMaterial({ map: makeGroundTexture(), gradientMap: mat(0).gradientMap });
  private readonly grid = new THREE.Mesh(new THREE.PlaneGeometry(GRID_SIZE, GRID_SIZE), gridMaterial());
  private gridFocus = new THREE.Vector2(-1000, -1000);
  private gridRadius = 7;
  private readonly target: THREE.WebGLRenderTarget;
  private readonly post: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly postScene = new THREE.Scene();
  private readonly postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly popupLayer: HTMLElement;
  private readonly popups: Popup[] = [];
  private shadowSize = 0;
  private lastTime = 0;
  private dirty = true;
  private quality: Quality = 'medium';

  constructor(
    private readonly container: HTMLElement,
    private readonly world: World,
    private readonly sim: Simulation,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false });
    this.renderer.setPixelRatio(1);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.BasicShadowMap;
    const c = this.renderer.domElement;
    c.style.width = '100%';
    c.style.height = '100%';
    c.style.imageRendering = 'pixelated';
    c.style.display = 'block';
    container.appendChild(c);

    this.popupLayer = document.createElement('div');
    this.popupLayer.className = 'popups';
    container.appendChild(this.popupLayer);

    this.scene.background = new THREE.Color(BACKGROUND);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x6b8f5a, 1.4));
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0008;
    this.scene.add(this.sun, this.sun.target);

    this.buildGround();
    this.buildGate();
    this.grid.rotation.x = -Math.PI / 2;
    this.grid.position.set(GRID_SIZE / 2, 0.006, GRID_SIZE / 2);
    this.grid.renderOrder = 1;
    this.scene.add(this.grid);

    this.paths = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 0.05, 1),
      new THREE.MeshToonMaterial({ map: makePathTexture(), gradientMap: mat(0).gradientMap }),
      GRID_SIZE * GRID_SIZE,
    );
    this.paths.receiveShadow = true;
    // Queue lines: blue-grey tiles with railings along the sides.
    this.queues = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 0.05, 1),
      new THREE.MeshToonMaterial({ map: makeQueueTexture(), gradientMap: mat(0).gradientMap }),
      GRID_SIZE * GRID_SIZE,
    );
    this.queues.receiveShadow = true;
    this.queues.count = 0;
    this.rails = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.035, 0.035), mat(0x2d6fb3), MAX_RAILS);
    this.rails.castShadow = true;
    this.rails.count = 0;
    this.posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.36, 0.05), mat(0xe6e6e6), MAX_RAILS * 2);
    this.posts.castShadow = true;
    this.posts.count = 0;
    this.scene.add(this.queues, this.rails, this.posts);
    for (const m of [this.litterMesh, this.vomitMesh, this.binBodies, this.binLids]) {
      m.count = 0;
      m.castShadow = m !== this.vomitMesh;
      m.receiveShadow = true;
      this.scene.add(m);
    }
    this.litterMesh.setColorAt(0, new THREE.Color(0xffffff));
    this.paths.count = 0;
    this.scene.add(this.paths);

    this.crowd = new Crowd(this.scene, world, sim, this.models);

    this.ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.ghostMat);
    this.ghost.visible = false;
    this.scene.add(this.ghost);
    this.ghostArrow.visible = false;
    this.ghostExitArrow.visible = false;
    this.scene.add(this.ghostArrow, this.ghostExitArrow);

    // Render target + outline pass: dark 1-px edges where depth jumps, the pixel-art outline.
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      type: THREE.HalfFloatType,
      depthTexture: new THREE.DepthTexture(1, 1),
    });
    this.post = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), outlineMaterial(this.target));
    this.postScene.add(this.post);

    this.rig.target.set(ENTRANCE_X + 0.5, 0, GRID_SIZE - 8);
    world.onChange(() => (this.dirty = true));
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** Point on the ground under the screen position, or null if the ray misses. */
  groundPoint(clientX: number, clientY: number, out = new THREE.Vector3()): THREE.Vector3 | null {
    const r = this.canvas.getBoundingClientRect();
    this.ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.rig.camera);
    return this.raycaster.ray.intersectPlane(this.groundPlane, out);
  }

  /** Grid cell under the screen position (may be outside the grid). */
  pickCell(clientX: number, clientY: number): { x: number; y: number } | null {
    const p = this.groundPoint(clientX, clientY);
    return p ? { x: Math.floor(p.x), y: Math.floor(p.z) } : null;
  }

  setGhost(g: Ghost | null): void {
    this.ghost.visible = !!g;
    this.ghostArrow.visible = !!g?.entrance;
    this.ghostExitArrow.visible = !!g?.exit;
    if (!g) return;
    this.ghost.scale.set(g.w, 0.35, g.h);
    this.ghost.position.set(g.x + g.w / 2, 0.18, g.y + g.h / 2);
    this.ghostMat.color.set(GHOST_COLORS[g.state]);
    if (g.entrance) this.placeArrow(this.ghostArrow, g.entrance.x, g.entrance.y, g, g.entrance.ok);
    if (g.exit) this.placeArrow(this.ghostExitArrow, g.exit.x, g.exit.y, g, g.exit.ok, true);
  }

  /** Lifts a building and draws it at another place/rotation while the player moves it; null puts it back. */
  setMovePreview(p: MovePreview | null): void {
    this.preview = p;
    this.dirty = true;
  }

  setQuality(q: Quality): void {
    this.quality = q;
    this.resize();
  }

  /** The selected building floats up while the finger holds it and drops when released. */
  setLifted(on: boolean): void {
    this.lifted = on;
    this.dirty = true;
  }

  /** Grid lines and all entrance arrows are shown only while building or moving. */
  setBuildMode(on: boolean): void {
    this.buildMode = on;
    this.dirty = true;
  }

  /** Where the build grid is drawn: a soft circle of cells around this point (cursor or lifted building). */
  setGridFocus(x: number, z: number, radius = 7): void {
    this.gridFocus.set(x, z);
    this.gridRadius = radius;
  }

  /** Screen position (px, relative to the game container) of a world point; x/z in cells. */
  project(x: number, y: number, z: number): { x: number; y: number } {
    const v = new THREE.Vector3(x, y, z).project(this.rig.camera);
    return { x: ((v.x + 1) / 2) * this.container.clientWidth, y: ((1 - v.y) / 2) * this.container.clientHeight };
  }

  /** Top-center of a building on screen, for menus next to it. */
  buildingAnchor(b: Building | MovePreview & { def: BuildingDef }): { x: number; y: number } {
    const f = footprint(b.def, b.rot);
    return this.project(b.x + f.w / 2, 1.2, b.y + f.h / 2);
  }

  render(time: number): void {
    const dt = this.lastTime ? Math.min(0.1, time - this.lastTime) : 0;
    this.lastTime = time;
    if (this.dirty) {
      this.dirty = false;
      this.rebuildPaths();
      this.syncModels();
    }
    this.animatePlaced(dt, time);
    for (const [id, m] of this.models) {
      const b = this.world.buildings.get(id);
      if (!b || !m.update) continue;
      m.update(time, this.sim.rideProgress(b));
      if (m.seats) m.object.updateMatrixWorld(true);
    }
    this.crowd.update(time);
    this.dirtTimer -= dt;
    if (this.world.dirtVersion !== this.dirtShown && this.dirtTimer <= 0) {
      this.dirtTimer = 0.25;
      this.dirtShown = this.world.dirtVersion;
      this.rebuildDirt();
    }
    this.rig.update(dt);
    this.followSun();
    this.updateGrid(dt);

    this.renderer.setRenderTarget(this.target);
    this.renderer.render(this.scene, this.rig.camera);
    this.renderer.setRenderTarget(null);
    // Ground depth grows ~1.7 pixel-widths per pixel at a 30° tilt; an outline needs a bigger jump than that.
    const pixelWorld = this.rig.viewSize / this.target.height;
    this.post.material.uniforms.threshold.value = (pixelWorld * 2.6 + 0.06) / (this.rig.camera.far - this.rig.camera.near);
    this.renderer.render(this.postScene, this.postCamera);

    for (const e of this.sim.income.splice(0)) this.addPopup(e.x, e.y, e.amount);
    this.updatePopups(dt);
  }

  private resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    let scale = (window.devicePixelRatio || 1) / DEVICE_PIXELS[this.quality];
    if (w * h * scale * scale > MAX_RENDER_PIXELS) scale = Math.sqrt(MAX_RENDER_PIXELS / (w * h));
    const rw = Math.ceil(w * scale);
    const rh = Math.ceil(h * scale);
    this.renderer.setSize(rw, rh, false);
    this.target.setSize(rw, rh);
    this.post.material.uniforms.texel.value.set(1 / rw, 1 / rh);
    this.rig.aspect = w / h;
    this.rig.update();
  }

  private buildGround(): void {
    const outer = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), mat(0x55924c));
    outer.rotation.x = -Math.PI / 2;
    outer.position.set(GRID_SIZE / 2, -0.02, GRID_SIZE / 2);
    outer.receiveShadow = true;
    this.scene.add(outer);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(GRID_SIZE, GRID_SIZE), this.groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(GRID_SIZE / 2, 0, GRID_SIZE / 2);
    ground.receiveShadow = true;
    this.scene.add(ground);

    // Wooden fence around the park with a gap for the gate.
    const G = GRID_SIZE;
    const rail = mat(0x8a5a35);
    const post = mat(0x6b4428);
    const fence = (x1: number, z1: number, x2: number, z2: number) => {
      const len = Math.hypot(x2 - x1, z2 - z1);
      const horizontal = z1 === z2;
      for (const y of [0.14, 0.3]) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(horizontal ? len : 0.05, 0.05, horizontal ? 0.05 : len), rail);
        m.position.set((x1 + x2) / 2, y, (z1 + z2) / 2);
        m.castShadow = true;
        this.scene.add(m);
      }
      const count = Math.floor(len) + 1;
      const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 0.4, 0.08), post, count);
      for (let i = 0; i < count; i++) {
        const k = i / Math.max(1, count - 1);
        this.m4.makeTranslation(x1 + (x2 - x1) * k, 0.2, z1 + (z2 - z1) * k);
        posts.setMatrixAt(i, this.m4);
      }
      posts.castShadow = true;
      this.scene.add(posts);
    };
    fence(0, 0, G, 0);
    fence(0, 0, 0, G);
    fence(G, 0, G, G);
    fence(0, G, ENTRANCE_X - 1, G);
    fence(ENTRANCE_X + 2, G, G, G);
  }

  private buildGate(): void {
    const g = new THREE.Group();
    g.position.set(ENTRANCE_X + 0.5, 0, GRID_SIZE);
    this.scene.add(g);
    const part = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(geo, mat(color));
      m.position.set(x, y, z);
      m.castShadow = true;
      g.add(m);
      return m;
    };
    for (const x of [-1.4, 1.4]) {
      part(new THREE.BoxGeometry(0.4, 0.2, 0.4), 0xd8cfc0, x, 0.1, 0);
      part(new THREE.BoxGeometry(0.3, 2.2, 0.3), 0xc0392b, x, 1.2, 0);
      part(new THREE.ConeGeometry(0.3, 0.5, 4), 0x2d6fb3, x, 2.55, 0).rotation.y = Math.PI / 4;
      part(new THREE.BoxGeometry(0.06, 0.25, 0.02), 0xf1c40f, x, 2.95, 0);
    }
    part(new THREE.BoxGeometry(3.2, 0.5, 0.25), 0xf1c40f, 0, 2.2, 0);
    part(new THREE.BoxGeometry(3.3, 0.08, 0.3), 0xc0392b, 0, 2.48, 0);
    part(new THREE.BoxGeometry(3.3, 0.08, 0.3), 0xc0392b, 0, 1.94, 0);
    for (let i = 0; i < 7; i++) part(new THREE.BoxGeometry(0.12, 0.12, 0.27), i % 2 ? 0xc0392b : 0x2d6fb3, -1.2 + i * 0.4, 2.2, 0);
    for (const side of [-1, 1] as const) this.buildBooth(side);
    const road = new THREE.Mesh(new THREE.BoxGeometry(3, 0.04, 8), mat(0xc9b285));
    road.position.set(ENTRANCE_X + 0.5, 0.02, GRID_SIZE + 4);
    road.receiveShadow = true;
    this.scene.add(road);
  }

  /** Ticket booth beside the road, window facing the lane; the cashier is drawn by Crowd. */
  private buildBooth(side: -1 | 1): void {
    const g = new THREE.Group();
    g.position.set(LANE_X + side * BOOTH_X, 0, BOOTH_Z);
    g.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2; // local +z = towards the lane
    this.scene.add(g);
    const part = (w: number, h: number, d: number, color: number, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
      m.position.set(x, y + h / 2, z);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
      return m;
    };
    const red = 0xc0392b;
    const white = 0xfaf6ee;
    part(0.8, 0.05, 0.7, 0x9a8f80, 0, 0, 0);
    part(0.8, 0.9, 0.06, white, 0, 0.05, -0.32); // back wall
    part(0.06, 0.9, 0.7, white, -0.37, 0.05, 0);
    part(0.06, 0.9, 0.7, white, 0.37, 0.05, 0);
    part(0.8, 0.42, 0.08, red, 0, 0.05, 0.31); // counter under the window
    part(0.84, 0.04, 0.16, 0xf1c40f, 0, 0.47, 0.33);
    part(0.8, 0.14, 0.06, white, 0, 0.82, 0.32); // above the window
    for (let i = 0; i < 6; i++) {
      part(0.15, 0.05, 0.9, i % 2 ? white : red, -0.375 + i * 0.15, 0.96, 0.05).rotation.x = 0.12;
    }
    part(0.5, 0.18, 0.04, 0xf1c40f, 0, 1.05, 0.4); // sign
    part(0.18, 0.08, 0.02, red, 0, 1.1, 0.425); // ticket on the sign
  }

  private rebuildPaths(): void {
    let n = 0;
    let q = 0;
    let rails = 0;
    let posts = 0;
    const w = this.world;
    const cells = w.cells;
    const rot = new THREE.Matrix4().makeRotationY(Math.PI / 2);
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== PATH && cells[i] !== QUEUE) continue;
      const x = i % GRID_SIZE;
      const y = Math.floor(i / GRID_SIZE);
      this.m4.makeTranslation(x + 0.5, 0.025, y + 0.5);
      if (cells[i] === PATH) {
        this.paths.setMatrixAt(n++, this.m4);
        continue;
      }
      this.queues.setMatrixAt(q++, this.m4);
      // Railings on every side except towards the next queue tile, the ride it leads into, and — at the ends of
      // the line — the path guests join from.
      const neighbors = w.neighbors(i);
      const queueSides = neighbors.filter((nb) => cells[nb] === QUEUE).length;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        let rail = true;
        if (w.inBounds(nx, ny)) {
          const c = cells[w.idx(nx, ny)];
          if (c === QUEUE) rail = false;
          else if (c === PATH) rail = queueSides > 1;
          else if (c === BUILDING) {
            const b = w.buildingAt(nx, ny)!;
            const e = w.entranceAt(b.def, b.x, b.y, b.rot);
            rail = !(e && e.x === x && e.y === y);
          }
        }
        if (!rail || rails >= MAX_RAILS) continue;
        const ex = x + 0.5 + dx * 0.46;
        const ey = y + 0.5 + dy * 0.46;
        this.m4.makeTranslation(ex, 0.32, ey);
        if (dx !== 0) this.m4.multiply(rot);
        this.rails.setMatrixAt(rails++, this.m4);
        for (const s of [-0.46, 0.46]) {
          this.m4.makeTranslation(ex + (dy !== 0 ? s : 0), 0.18, ey + (dx !== 0 ? s : 0));
          this.posts.setMatrixAt(posts++, this.m4);
        }
      }
    }
    this.paths.count = n;
    this.paths.instanceMatrix.needsUpdate = true;
    this.queues.count = q;
    this.queues.instanceMatrix.needsUpdate = true;
    this.rails.count = rails;
    this.rails.instanceMatrix.needsUpdate = true;
    this.posts.count = posts;
    this.posts.instanceMatrix.needsUpdate = true;
    // Bounds are cached for frustum culling: recompute them, or tiles added later outside the old bounds vanish.
    for (const m of [this.paths, this.queues, this.rails, this.posts]) m.computeBoundingSphere();
  }

  /** Litter pieces, vomit puddles and bins (with spilled litter around full ones). */
  private rebuildDirt(): void {
    const w = this.world;
    const colors = [0xffffff, 0xe74c3c, 0xf1c40f, 0x4aa3df, 0x8d6e63];
    const c = new THREE.Color();
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const pos = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    let litter = 0;
    let vomit = 0;
    let bins = 0;
    // Deterministic scatter so pieces don't jump around on every redraw.
    const hash = (i: number, k: number) => {
      const h = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
      return h - Math.floor(h);
    };
    const piece = (x: number, z: number, i: number, k: number) => {
      if (litter >= 20_000) return;
      q.setFromAxisAngle(up, hash(i, k + 7) * Math.PI);
      this.m4.compose(pos.set(x, 0.06, z), q, one);
      this.litterMesh.setMatrixAt(litter, this.m4);
      this.litterMesh.setColorAt(litter, c.set(colors[Math.floor(hash(i, k + 3) * colors.length)]));
      litter++;
    };
    for (let i = 0; i < w.cells.length; i++) {
      if (!w.litter[i] && !w.vomit[i] && !w.bins[i]) continue;
      const x = (i % GRID_SIZE) + 0.5;
      const z = Math.floor(i / GRID_SIZE) + 0.5;
      for (let k = 0; k < w.litter[i]; k++) piece(x + (hash(i, k) - 0.5) * 0.75, z + (hash(i, k + 1) - 0.5) * 0.75, i, k);
      if (w.vomit[i]) {
        this.m4.makeTranslation(x + (hash(i, 9) - 0.5) * 0.3, 0.056, z + (hash(i, 10) - 0.5) * 0.3);
        this.vomitMesh.setMatrixAt(vomit++, this.m4);
      }
      if (w.bins[i]) {
        // Bins stand at the side of the path so guests can pass.
        const bx = x + 0.34;
        const bz = z - 0.34;
        this.m4.makeTranslation(bx, 0.17, bz);
        this.binBodies.setMatrixAt(bins, this.m4);
        this.m4.makeTranslation(bx, 0.3, bz);
        this.binLids.setMatrixAt(bins, this.m4);
        bins++;
        if (w.binFill[i] >= BIN_CAPACITY) for (let k = 0; k < 4; k++) piece(bx + (hash(i, 20 + k) - 0.5) * 0.4, bz + (hash(i, 30 + k) - 0.5) * 0.4, i, 40 + k);
      }
    }
    this.litterMesh.count = litter;
    this.vomitMesh.count = vomit;
    this.binBodies.count = bins;
    this.binLids.count = bins;
    for (const m of [this.litterMesh, this.vomitMesh, this.binBodies, this.binLids]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
    if (this.litterMesh.instanceColor) this.litterMesh.instanceColor.needsUpdate = true;
  }

  private syncModels(): void {
    for (const [id, m] of this.models) {
      if (this.world.buildings.has(id)) continue;
      const p = this.placed.get(id)!;
      this.scene.remove(p.pivot);
      if (p.arrow) this.scene.remove(p.arrow);
      if (p.exitArrow) this.scene.remove(p.exitArrow);
      disposeModel(m);
      this.models.delete(id);
      this.placed.delete(id);
    }
    for (const b of this.world.buildings.values()) {
      let p = this.placed.get(b.id);
      if (!p) {
        const m = createModel(b.def);
        const pivot = new THREE.Group();
        m.object.position.set(-b.def.w / 2, 0, -b.def.h / 2);
        pivot.add(m.object);
        this.scene.add(pivot);
        const arrow = b.def.entrance ? new THREE.Mesh(ARROW_GEOMETRY, ARROW_OK) : null;
        if (arrow) this.scene.add(arrow);
        const exitArrow = b.def.exit ? new THREE.Mesh(ARROW_GEOMETRY, ARROW_OK) : null;
        if (exitArrow) this.scene.add(exitArrow);
        const f0 = footprint(b.def, b.rot);
        pivot.position.set(b.x + f0.w / 2, 0, b.y + f0.h / 2);
        pivot.rotation.y = -b.rot * (Math.PI / 2);
        p = { pivot, arrow, exitArrow, goal: pivot.position.clone(), goalRot: pivot.rotation.y, lift: 0, liftVel: 0, liftGoal: 0 };
        this.models.set(b.id, m);
        this.placed.set(b.id, p);
      }
      const moving = this.preview?.id === b.id ? this.preview : null;
      const at = moving ?? b;
      const f = footprint(b.def, at.rot);
      p.goal.set(at.x + f.w / 2, 0, at.y + f.h / 2);
      // Turn the short way round (3 → 0 is one step, not three back).
      const rot = -at.rot * (Math.PI / 2);
      p.goalRot = p.pivot.rotation.y + Math.atan2(Math.sin(rot - p.pivot.rotation.y), Math.cos(rot - p.pivot.rotation.y));
      p.liftGoal = moving ? (this.lifted ? LIFT_HEIGHT : 0.12) : 0;
      const rect = { x: at.x, y: at.y, w: f.w, h: f.h };
      if (p.arrow) {
        const e = this.world.entranceAt(b.def, at.x, at.y, at.rot)!;
        const ok = this.walkable(e.x, e.y);
        this.placeArrow(p.arrow, e.x, e.y, rect, ok);
        // Broken entrances are always marked; working ones only while building.
        p.arrow.visible = !ok || this.buildMode || !!moving;
      }
      if (p.exitArrow) {
        const e = this.world.exitAt(b.def, at.x, at.y, at.rot)!;
        const ok = this.world.isPath(e.x, e.y);
        this.placeArrow(p.exitArrow, e.x, e.y, rect, ok, true);
        p.exitArrow.visible = !ok || this.buildMode || !!moving;
      }
    }
  }

  private updateGrid(dt: number): void {
    const u = (this.grid.material as THREE.ShaderMaterial).uniforms;
    const target = this.buildMode ? 1 : 0;
    u.opacity.value += (target - u.opacity.value) * (1 - Math.exp(-dt * 10));
    this.grid.visible = u.opacity.value > 0.01;
    // Without a cursor (touch) the grid follows the middle of the screen.
    const f = this.gridFocus.x < -100 ? new THREE.Vector2(this.rig.target.x, this.rig.target.z) : this.gridFocus;
    u.center.value.lerp(f, 1 - Math.exp(-dt * 18));
    u.radius.value = this.gridRadius;
    u.lineWidth.value = (this.rig.viewSize / this.target.height) * 0.75;
  }

  /** Eases buildings to their goals: follows the finger, flies back, bounces when lifted and dropped. */
  private animatePlaced(dt: number, time: number): void {
    const k = 1 - Math.exp(-dt * 20);
    for (const [id, p] of this.placed) {
      const pos = p.pivot.position;
      const settled =
        Math.abs(pos.x - p.goal.x) < 1e-3 && Math.abs(pos.z - p.goal.z) < 1e-3 &&
        Math.abs(p.pivot.rotation.y - p.goalRot) < 1e-3 && Math.abs(p.lift - p.liftGoal) < 1e-3 && Math.abs(p.liftVel) < 1e-3 &&
        this.preview?.id !== id;
      if (settled) continue;
      pos.x += (p.goal.x - pos.x) * k;
      pos.z += (p.goal.z - pos.z) * k;
      p.pivot.rotation.y += (p.goalRot - p.pivot.rotation.y) * k;
      // Under-damped spring: a little bounce when it goes up and when it lands.
      p.liftVel += (p.liftGoal - p.lift) * 260 * dt;
      p.liftVel *= Math.exp(-14 * dt);
      p.lift += p.liftVel * dt;
      if (p.liftGoal === 0 && p.lift < 0) {
        p.lift = 0;
        p.liftVel = -p.liftVel * 0.3;
      }
      const wobble = this.preview?.id === id ? Math.sin(time * 7) * 0.03 : 0;
      pos.y = p.lift + (this.lifted && this.preview?.id === id ? wobble : 0);
      p.pivot.updateMatrixWorld(true);
    }
  }

  /** A path or queue tile: an entrance there can be reached. */
  walkable(x: number, y: number): boolean {
    if (!this.world.inBounds(x, y)) return false;
    const c = this.world.cells[this.world.idx(x, y)];
    return c === PATH || c === QUEUE;
  }

  /** Puts an arrow on an entrance cell pointing into the footprint, or on an exit cell pointing out of it. */
  private placeArrow(
    arrow: THREE.Mesh,
    ex: number,
    ey: number,
    rect: { x: number; y: number; w: number; h: number },
    ok: boolean,
    out = false,
  ): void {
    const cx = ex + 0.5;
    const cz = ey + 0.5;
    const dx = THREE.MathUtils.clamp(cx, rect.x, rect.x + rect.w) - cx;
    const dz = THREE.MathUtils.clamp(cz, rect.y, rect.y + rect.h) - cz;
    arrow.position.set(cx, 0.07, cz);
    arrow.rotation.y = Math.atan2(dx, dz) + (out ? Math.PI : 0);
    arrow.material = ok ? ARROW_OK : ARROW_BAD;
  }

  /** The sun's shadow box follows the camera target so shadows stay sharp at any zoom. */
  private followSun(): void {
    const t = this.rig.target;
    this.sun.position.set(t.x + 25, 45, t.z + 18);
    this.sun.target.position.copy(t);
    const size = THREE.MathUtils.clamp(Math.round(this.rig.viewSize * 0.9), 12, 110);
    if (size !== this.shadowSize) {
      this.shadowSize = size;
      const cam = this.sun.shadow.camera;
      cam.left = -size;
      cam.right = size;
      cam.top = size;
      cam.bottom = -size;
      cam.near = 1;
      cam.far = 150;
      cam.updateProjectionMatrix();
    }
  }

  private addPopup(x: number, z: number, amount: number): void {
    if (this.popups.length > 40) this.popups.shift()?.el.remove();
    const el = document.createElement('div');
    el.className = 'popup';
    el.textContent = `+${amount} 💰`;
    this.popupLayer.appendChild(el);
    this.popups.push({ el, pos: new THREE.Vector3(x, 1.6, z), age: 0 });
  }

  private updatePopups(dt: number): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const v = new THREE.Vector3();
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.age += dt;
      if (p.age > 1.6) {
        p.el.remove();
        this.popups.splice(i, 1);
        continue;
      }
      v.copy(p.pos).project(this.rig.camera);
      const x = Math.round(((v.x + 1) / 2) * w);
      const y = Math.round(((1 - v.y) / 2) * h - p.age * 30);
      p.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
      p.el.style.opacity = String(Math.min(1, (1.6 - p.age) * 2));
    }
  }
}

/** Grass: checkerboard cells with pixel speckles. */
function makeGroundTexture(): THREE.Texture {
  const T = GROUND_TEXELS;
  const size = GRID_SIZE * T;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  let seed = 12345;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let [r, g, b] = (Math.floor(x / T) + Math.floor(y / T)) % 2 ? [118, 190, 96] : [111, 183, 90];
      const n = rnd();
      if (n < 0.08) [r, g, b] = [r + 18, g + 16, b + 8];
      else if (n < 0.14) [r, g, b] = [r - 16, g - 18, b - 10];
      const i = (y * size + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = g;
      img.data[i + 2] = b;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return pixelTexture(canvas);
}

/** Build grid: thin light cell lines with brighter corner dots, fading out around a focus point. */
function gridMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      center: { value: new THREE.Vector2() },
      radius: { value: 7 },
      opacity: { value: 0 },
      lineWidth: { value: 0.03 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec2 center;
      uniform float radius;
      uniform float opacity;
      uniform float lineWidth;
      varying vec2 vWorld;
      void main() {
        vec2 f = abs(fract(vWorld) - 0.5);
        float line = step(0.5 - lineWidth, max(f.x, f.y));
        float corner = step(0.5 - lineWidth * 2.5, min(f.x, f.y));
        float fade = 1.0 - smoothstep(radius * 0.35, radius, distance(vWorld, center));
        float a = max(line * 0.5, corner * 0.8) * fade * opacity;
        if (a < 0.01) discard;
        gl_FragColor = vec4(1.0, 1.0, 0.92, a);
      }`,
  });
}

/** Queue tile: blue-grey paving with a darker border, so lines stand out from paths. */
function makeQueueTexture(): THREE.Texture {
  const S = 16;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#a9b8c8';
  ctx.fillRect(0, 0, S, S);
  ctx.fillStyle = '#bccad8';
  for (let i = 0; i < 12; i++) ctx.fillRect((i * 5) % S, (i * 9) % S, 1, 1);
  ctx.fillStyle = '#8496aa';
  ctx.fillRect(0, 0, S, 1);
  ctx.fillRect(0, 0, 1, S);
  ctx.fillRect(0, 8, S, 1);
  return pixelTexture(canvas);
}

/** Path tile: sandy paving stones in a brick pattern. */
function makePathTexture(): THREE.Texture {
  const S = 16;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#d9c49a';
  ctx.fillRect(0, 0, S, S);
  ctx.fillStyle = '#e6d4ad';
  for (let i = 0; i < 14; i++) ctx.fillRect((i * 7) % S, (i * 11) % S, 1, 1);
  ctx.fillStyle = '#b39c72';
  for (const y of [0, 8]) ctx.fillRect(0, y, S, 1);
  ctx.fillRect(0, 0, 1, 8);
  ctx.fillRect(8, 8, 1, 8);
  return pixelTexture(canvas);
}

function pixelTexture(canvas: HTMLCanvasElement): THREE.Texture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  return tex;
}

function outlineMaterial(target: THREE.WebGLRenderTarget): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tColor: { value: target.texture },
      tDepth: { value: target.depthTexture },
      texel: { value: new THREE.Vector2(1, 1) },
      threshold: { value: 0.001 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tColor;
      uniform sampler2D tDepth;
      uniform vec2 texel;
      uniform float threshold;
      varying vec2 vUv;
      float depthAt(vec2 o) { return texture2D(tDepth, vUv + o * texel).x; }
      void main() {
        vec4 c = texture2D(tColor, vUv);
        float d = depthAt(vec2(0.0));
        // This pixel is the silhouette edge of a nearer object if a neighbour is much farther away.
        float far = max(max(depthAt(vec2(1.0, 0.0)), depthAt(vec2(-1.0, 0.0))),
                        max(depthAt(vec2(0.0, 1.0)), depthAt(vec2(0.0, -1.0))));
        float edge = step(threshold, far - d);
        gl_FragColor = vec4(mix(c.rgb, c.rgb * 0.42, edge), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}
