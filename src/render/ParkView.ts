import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { footprint, type BuildingDef, type Rotation } from '../game/buildings';
import { BIN_CAPACITY, ENTRANCE_X, GRID_SIZE, RIDE_LIGHT_REACH } from '../game/config';
import {
  BOOTH_SIDE,
  BOOTH_X,
  BOOTH_Z,
  GATE_Z,
  LANE_X,
  SQUARE_END_Z,
  STAIR_BOTTOM_Z,
  STAIR_DEPTH,
  STAIR_HALF_W,
  STAIR_TOP_Z,
} from '../game/gate';
import { REPAIR_TIME } from '../game/maintenance';
import { DARK, darkness } from '../game/daynight';
import { BENCH_OFFSET, BENCH_SEAT_Y, type Emote, type Guest, type Simulation, type Worker } from '../game/Simulation';
import { BUILDING, PATH, QUEUE, turnOffset, type Building, type PathItem, type World } from '../game/World';
import { t } from '../i18n';
import { CameraRig } from './CameraRig';
import { Crowd } from './Crowd';
import {
  createModel,
  disposeModel,
  LIGHT_TEXELS,
  mat,
  NIGHT_LIGHT,
  nightLit,
  setGlowLevel,
  toonMaterial,
  wood,
  type Model,
  trackPreview,
} from './models';
import type { Cursor, TrackDesign } from '../game/track';

const BACKGROUND = 0x3f7a3a;
/** Day / dusk / night light colors (see updateDaylight). */
const DAY_SUN = new THREE.Color(0xfff2dc);
const DUSK_SUN = new THREE.Color(0xff9a55);
const MOON = new THREE.Color(0x7f95d6);
const DAY_SKY = new THREE.Color(0xffffff);
const NIGHT_SKY = new THREE.Color(0x5a68a8);
const DAY_GROUND = new THREE.Color(0x6b8f5a);
const NIGHT_GROUND = new THREE.Color(0x26324a);
const DAY_BACKGROUND = new THREE.Color(BACKGROUND);
/** Grey, cool light under clouds and rain; `GLOOM` = how much of it (0 sunny). */
const GLOOM_SKY = new THREE.Color(0x8e9bb0);
const GLOOM_BACKGROUND = new THREE.Color(0x4a5a52);
const GLOOM: Record<string, number> = { sunny: 0, cloudy: 0.3, rain: 0.55 };
/** Grass tint per season (multiplies the painted grass). */
const SEASON_GRASS: Record<string, THREE.Color> = {
  spring: new THREE.Color(0.97, 1.02, 0.95),
  summer: new THREE.Color(1, 1, 1),
  autumn: new THREE.Color(1.1, 0.97, 0.72),
  winter: new THREE.Color(0.88, 0.94, 0.98),
};
/** Raindrops: how many streaks, how long, how fast they fall (world units). */
/** First person: how fast the camera turns after the guest (per second) walking and on a ride. */
const FP_WALK_TURN = 4;
const FP_RIDE_TURN = 14;
const RAIN_DROPS = 1600;
const RAIN_LEN = 0.4;
const RAIN_SPEED = 9;
const NIGHT_BACKGROUND = new THREE.Color(0x0f1a2a);
/** First-person sky: soft blue by day (not too saturated — big areas stay calm), grey under clouds, deep blue at night. */
const FP_SKY_DAY = new THREE.Color(0xa9d3ea);
const FP_SKY_GLOOM = new THREE.Color(0x9aa5ab);
const FP_SKY_NIGHT = new THREE.Color(0x121c33);
/** Where a lamp stands in its path cell (the far corner; bins and benches use other sides). */
const LAMP_OFFSET = 0.38;
/** Where an unturned bin stands in its cell (a corner), from the cell center. */
const BIN_OFFSET: [number, number] = [0.34, -0.34];
/** How strong the night light map is at full night (multiplies the surface color). */
const NIGHT_LIGHT_STRENGTH = 1.1;
/** Light colors: lamps (and shops) nearly white with a touch of warmth; each ride its own festive color. */
const LAMP_LIGHT = 0xffeed2;
const RIDE_LIGHT: Record<string, number> = {
  carousel: 0xff8fc8,
  teacups: 0x8fe6ff,
  spiral: 0xffd36b,
  ferris: 0x7fd0ff,
  bumper: 0x8f7dff,
  ghost: 0x9a6bff,
  drop: 0x7ff0d8,
  coaster: 0xff6a50,
};
/** How far (cells) a lamp's light visibly reaches; gameplay "lit" reach is LAMP_REACH. */
const LAMP_LIGHT_RADIUS = 3.2;
/** Render at the screen's resolution (up to 2× on Retina), capped so huge screens stay fast. */
const MAX_PIXEL_RATIO = 2;
const MAX_RENDER_PIXELS = 4_000_000;
/** The grass texture is a painted tile covering GRASS_TILE × GRASS_TILE cells, repeated over the island. */
const GRASS_TILE = 4;
const GRASS_TILE_PX = 512;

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
/** A lifted path tile or bin / lamp / bench: the cell it came from and the cell it is carried over now. */
export interface CellCarry {
  kind: 'tile' | 'bin' | 'lamp' | 'bench';
  from: number;
  x: number;
  y: number;
}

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
  /** Rides: height of the model top, where the breakdown badge hangs; -1 for other buildings. */
  top: number;
  /** DOM badge over a broken ride (🔧 waiting for a mechanic / being repaired), created on the first breakdown. */
  badge: HTMLElement | null;
  goal: THREE.Vector3;
  goalRot: number;
  /** 0..1 "pop" of a freshly built building (it springs up from the ground); 1 = done. */
  pop: number;
  /** Height above the ground (lifted while dragged) and its spring velocity. */
  lift: number;
  liftVel: number;
  liftGoal: number;
}

/** How far a dragged building floats above the ground. */
const LIFT_HEIGHT = 0.45;

const MAX_RAILS = 16_000;
const MAX_CURBS = 40_000;
/** A tap within this many pixels of a guest selects them. */
const PICK_RADIUS = 22;
/** Island: water level, how deep the sandy sides go, beach width around the grass and the square; square width. */
const WATER_Y = -0.22;
const ISLAND_BOTTOM = -0.6;
const BEACH = 0.8;
const SQUARE_W = 4.6;
/** Gate: pillars stand this far from the lane center; the hanging name board size. */
const GATE_HALF = 1.5;
const GOLD_TRIM = 0xe2b04a;
const SIGN_W = 2.3;
const SIGN_H = 0.55;
/** Emote bubbles: seconds on screen, how many at once, icon and color (good / bad / neutral) per emote. */
const EMOTE_LIFE = 2;
const MAX_EMOTES = 30;
const EMOTE_ICON: Record<Emote, string> = {
  angry: '😠', vandalism: '🏚️', calmed: '😌',
  thrilled: '🤩', happy: '😊', bored: '🥱', scared: '😱', queasy: '🥴', sick: '🤮', yum: '😋', relief: '😌',
  expensive: '💸', waitTooLong: '⌛', lineFull: '😤', broken: '🔧', dirty: '🗑️', hungry: '🍔', thirsty: '🥤', toilet: '🚻',
  nothingToDo: '😐', leaving: '😞', scenery: '😍', tired: '😩', dark: '😨', picky: '🤷',
  lost: '😵‍💫', noCash: '💳', balloonGone: '🎈', wet: '🌧️',
};
const EMOTE_MOOD: Record<Emote, 'good' | 'bad' | 'meh'> = {
  angry: 'bad', vandalism: 'meh', calmed: 'good',
  thrilled: 'good', happy: 'good', yum: 'good', relief: 'good', scenery: 'good',
  bored: 'meh', tired: 'meh', dark: 'meh', picky: 'meh', hungry: 'meh', thirsty: 'meh', toilet: 'meh', nothingToDo: 'meh', queasy: 'meh',
  lost: 'bad', noCash: 'bad', balloonGone: 'meh', wet: 'bad',
  scared: 'bad', sick: 'bad', expensive: 'bad', waitTooLong: 'bad', lineFull: 'bad', broken: 'bad', dirty: 'bad', leaving: 'bad',
};
/**
 * Thoughts shown over heads in the default mode: problems the player can fix (sick, leaving, broken ride, too
 * expensive, long wait, lost, out of cash). Everyday ones ("fun!", "yummy") stay in the guest window only.
 */
/** Smash / repair effects started in one frame at most. */
const MAX_BURSTS = 4;
const IMPORTANT_EMOTES = new Set<Emote>(['sick', 'leaving', 'broken', 'expensive', 'waitTooLong', 'lost', 'noCash', 'angry', 'calmed']);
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

  /** Path tiles, one mesh per surface (`PathSurface`): cobblestones, asphalt, bricks. */
  private readonly pathMeshes: THREE.InstancedMesh[];
  private readonly paths: THREE.InstancedMesh;
  private readonly queues: THREE.InstancedMesh;
  private readonly rails: THREE.InstancedMesh;
  private readonly posts: THREE.InstancedMesh;
  /** Light edge lines painted on the asphalt where it meets grass or a building (flat, no height). */
  private readonly curbs: THREE.InstancedMesh;
  // Path items in the cozy style: rounded litter, painted green bins with lids, wooden benches, round lanterns.
  private readonly litterMesh = new THREE.InstancedMesh(new RoundedBoxGeometry(0.07, 0.025, 0.09, 2, 0.01), toonMaterial(0xffffff), 20_000);
  private readonly vomitMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.2, 0.23, 0.012, 18), mat(0xb5c24a), 5_000);
  private readonly binBodies = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.08, 0.24, 18), wood(0x5aa765), 5_000);
  /** Benches on path sides: wooden seat and backrest on dark iron legs. */
  private readonly benchSeats = new THREE.InstancedMesh(new RoundedBoxGeometry(0.17, 0.04, 0.52, 2, 0.015), wood(0xc98e57), 5_000);
  private readonly benchBacks = new THREE.InstancedMesh(new RoundedBoxGeometry(0.035, 0.14, 0.52, 2, 0.014), wood(0xb87d4a), 5_000);
  private readonly benchLegs = new THREE.InstancedMesh(new RoundedBoxGeometry(0.15, 0.12, 0.44, 2, 0.03), mat(0x4f4a44), 5_000);
  private readonly binLids = new THREE.InstancedMesh(new THREE.SphereGeometry(0.105, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.45, 1), mat(0x3a7a46), 5_000);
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
  /** Rain streaks around the camera target; `gloom` / `rainAmount` ease towards the weather. */
  private readonly rain: THREE.InstancedMesh;
  /** x, y, z of each drop (the bottom of its streak). */
  private readonly rainDrops = new Float32Array(RAIN_DROPS * 3);
  private readonly rainMatrix = new THREE.Matrix4();
  private gloom = 0;
  /** Seats whose guest is getting in or out (passed to the ride model each frame, reused). */
  private readonly boarding = new Set<number>();
  private readonly rideState = { phase: '', boarding: this.boarding as ReadonlySet<number> };
  private rainAmount = 0;
  private readonly hemi = new THREE.HemisphereLight(0xffffff, 0x6b8f5a, 1.4);
  /** Path lamps: pole, glowing head, cap. Their light is in the night light map (see rebuildLamps). */
  private readonly lampHeadMat = toonMaterial(0xffe8a0, { emissive: 0xffd27a, emissiveIntensity: 0.4 });
  private readonly lampPoles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.022, 0.03, 0.78, 12), mat(0x2f4a3a), 5_000);
  private readonly lampHeads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.075, 18, 12), this.lampHeadMat, 5_000);
  private readonly lampCaps = new THREE.InstancedMesh(new THREE.ConeGeometry(0.11, 0.09, 18), mat(0x2f4a3a), 5_000);

  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndc = new THREE.Vector2();
  private readonly m4 = new THREE.Matrix4();
  private readonly groundMat = nightLit(new THREE.MeshToonMaterial({ map: makeGroundTexture(), gradientMap: mat(0).gradientMap }));
  private readonly grid = new THREE.Mesh(new THREE.PlaneGeometry(GRID_SIZE, GRID_SIZE), gridMaterial());
  private gridFocus = new THREE.Vector2(-1000, -1000);
  private gridRadius = 7;
  private readonly popupLayer: HTMLElement;
  private readonly waterTex = makeWaterTexture();
  private readonly popups: Popup[] = [];
  private shadowSize = 0;
  private lastTime = 0;
  private dirty = true;

  constructor(
    private readonly container: HTMLElement,
    private readonly world: World,
    private readonly sim: Simulation,
  ) {
    // Crisp, smooth picture: screen resolution, antialiasing, soft shadows (no pixel-art rendering any more).
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const c = this.renderer.domElement;
    c.style.width = '100%';
    c.style.height = '100%';
    c.style.display = 'block';
    container.appendChild(c);

    this.popupLayer = document.createElement('div');
    this.popupLayer.className = 'popups';
    container.appendChild(this.popupLayer);

    this.scene.background = this.mapBackground;
    this.scene.add(this.hemi);
    {
      // A thin streak (visible at any screen density, unlike 1-pixel lines), leaning a little with the wind.
      const geo = new THREE.BoxGeometry(0.012, RAIN_LEN, 0.012).translate(0, RAIN_LEN / 2, 0);
      geo.applyMatrix4(new THREE.Matrix4().makeRotationZ(0.2));
      this.rain = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: 0xe6f0ff, transparent: true, opacity: 0, depthWrite: false }), RAIN_DROPS);
      this.rain.frustumCulled = false;
      this.rain.visible = false;
      this.scene.add(this.rain);
    }
    for (const m of [this.lampPoles, this.lampHeads, this.lampCaps]) {
      m.count = 0;
      m.castShadow = true;
      this.scene.add(m);
    }
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 3;
    this.scene.add(this.sun, this.sun.target);

    this.buildGround();
    this.buildGate();
    this.grid.rotation.x = -Math.PI / 2;
    this.grid.position.set(GRID_SIZE / 2, 0.006, GRID_SIZE / 2);
    this.grid.renderOrder = 1;
    this.scene.add(this.grid);

    const tileGeo = new THREE.BoxGeometry(1, 0.05, 1);
    this.pathMeshes = [makePathTexture(), makeAsphaltTexture(), makeBricksTexture()].map((map) => {
      const m = new THREE.InstancedMesh(tileGeo, nightLit(new THREE.MeshToonMaterial({ map, gradientMap: mat(0).gradientMap })), GRID_SIZE * GRID_SIZE);
      m.receiveShadow = true;
      m.count = 0;
      return m;
    });
    this.paths = this.pathMeshes[0];
    // Queue lines: blue-grey tiles with railings along the sides.
    this.queues = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 0.05, 1),
      nightLit(new THREE.MeshToonMaterial({ map: makeQueueTexture(), gradientMap: mat(0).gradientMap })),
      GRID_SIZE * GRID_SIZE,
    );
    this.queues.receiveShadow = true;
    this.queues.count = 0;
    // Queue barriers like in real parks: brass posts with soft red ropes sagging between them.
    const rope = new THREE.QuadraticBezierCurve3(new THREE.Vector3(-0.46, 0.01, 0), new THREE.Vector3(0, -0.07, 0), new THREE.Vector3(0.46, 0.01, 0));
    this.rails = new THREE.InstancedMesh(new THREE.TubeGeometry(rope, 12, 0.016, 8), mat(0xd2453f), MAX_RAILS);
    this.rails.castShadow = true;
    this.rails.count = 0;
    this.posts = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.028, 0.3, 4, 12), mat(0xe2b04a), MAX_RAILS * 2);
    this.posts.castShadow = true;
    this.posts.count = 0;
    this.curbs = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.004, 0.1), mat(0xb4b7bc), MAX_CURBS);
    this.curbs.receiveShadow = true;
    this.curbs.count = 0;
    this.scene.add(this.queues, this.rails, this.posts, this.curbs);
    for (const m of [this.litterMesh, this.vomitMesh, this.binBodies, this.binLids, this.benchSeats, this.benchBacks, this.benchLegs]) {
      m.count = 0;
      m.castShadow = m !== this.vomitMesh;
      m.receiveShadow = true;
      this.scene.add(m);
    }
    this.litterMesh.setColorAt(0, new THREE.Color(0xffffff));
    this.scene.add(...this.pathMeshes);

    this.crowd = new Crowd(this.scene, world, sim, this.models);

    this.ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.ghostMat);
    this.ghost.visible = false;
    this.scene.add(this.ghost);
    this.ghostArrow.visible = false;
    this.ghostExitArrow.visible = false;
    this.scene.add(this.ghostArrow, this.ghostExitArrow);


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

  /** Whether the ticket booth in front of the gate is under the screen position (a little padding for fingers). */
  pickBooth(clientX: number, clientY: number): boolean {
    if (!this.booth) return false;
    const r = this.canvas.getBoundingClientRect();
    for (const [dx, dy] of [[0, 0], [-10, 0], [10, 0], [0, -10], [0, 10]]) {
      this.ndc.set(((clientX + dx - r.left) / r.width) * 2 - 1, -((clientY + dy - r.top) / r.height) * 2 + 1);
      this.raycaster.setFromCamera(this.ndc, this.rig.camera);
      if (this.raycaster.intersectObject(this.booth, true).length) return true;
    }
    return false;
  }

  /** Cell of each drawn bin / bench / lamp instance (instance index → cell), to know what a tap hit. */
  private readonly itemCells: Record<'bin' | 'bench' | 'lamp', number[]> = { bin: [], bench: [], lamp: [] };

  /**
   * The bin / bench / lamp drawn under the screen position (a ray against their shapes, a few px of slack for
   * fingers — a lamp is thin and tall, its head is far from its cell on screen), nearest first; or null.
   */
  pickItem(clientX: number, clientY: number): { kind: 'bin' | 'bench' | 'lamp'; cell: number } | null {
    const r = this.canvas.getBoundingClientRect();
    const meshes: [THREE.InstancedMesh, 'bin' | 'bench' | 'lamp'][] = [
      [this.binBodies, 'bin'], [this.binLids, 'bin'],
      [this.benchSeats, 'bench'], [this.benchBacks, 'bench'], [this.benchLegs, 'bench'],
      [this.lampPoles, 'lamp'], [this.lampHeads, 'lamp'], [this.lampCaps, 'lamp'],
    ];
    for (const [dx, dy] of [[0, 0], [-6, 0], [6, 0], [0, -6], [0, 6], [-12, 0], [12, 0]]) {
      this.ndc.set(((clientX + dx - r.left) / r.width) * 2 - 1, -((clientY + dy - r.top) / r.height) * 2 + 1);
      this.raycaster.setFromCamera(this.ndc, this.rig.camera);
      let best: { kind: 'bin' | 'bench' | 'lamp'; cell: number; d: number } | null = null;
      for (const [mesh, kind] of meshes) {
        if (!mesh.count) continue;
        for (const hit of this.raycaster.intersectObject(mesh, false)) {
          const cell = hit.instanceId !== undefined ? this.itemCells[kind][hit.instanceId] : undefined;
          if (cell !== undefined && (!best || hit.distance < best.d)) best = { kind, cell, d: hit.distance };
        }
      }
      if (best) return { kind: best.kind, cell: best.cell };
    }
    return null;
  }

  /** Grid cell under the screen position (may be outside the grid). */
  pickCell(clientX: number, clientY: number): { x: number; y: number } | null {
    const p = this.groundPoint(clientX, clientY);
    return p ? { x: Math.floor(p.x), y: Math.floor(p.z) } : null;
  }

  private trackGroup: THREE.Group | null = null;

  /** The coaster being built (TrackBuilder), or null to clear it. */
  setTrackPreview(d: TrackDesign | null, next: Cursor | null): void {
    if (this.trackGroup) {
      this.scene.remove(this.trackGroup);
      this.trackGroup.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      this.trackGroup = null;
    }
    if (!d) return;
    this.trackGroup = trackPreview(d, next);
    this.scene.add(this.trackGroup);
    this.dirty = true;
  }

  setGhost(g: Ghost | null): void {
    this.ghost.visible = !!g;
    this.ghostArrow.visible = !!g?.entrance;
    this.ghostExitArrow.visible = !!g?.exit;
    if (!g) return;
    // Under a see-through model the box is only a thin colored pad, so the model stays visible.
    const hy = this.placeModel ? 0.06 : 0.35;
    this.ghost.scale.set(g.w, hy, g.h);
    this.ghost.position.set(g.x + g.w / 2, hy / 2 + 0.01, g.y + g.h / 2);
    this.ghostMat.color.set(GHOST_COLORS[g.state]);
    if (g.entrance) this.placeArrow(this.ghostArrow, g.entrance.x, g.entrance.y, g, g.entrance.ok);
    if (g.exit) this.placeArrow(this.ghostExitArrow, g.exit.x, g.exit.y, g, g.exit.ok, true);
  }

  /** Work zones: a see-through colored tile over each of their cells. */
  private zoneMesh: THREE.InstancedMesh | null = null;

  /** Shows work zones on the map (bright ones in their color, the others paler); null hides them. */
  setZones(zones: { cells: number[]; color: number; strong: boolean }[] | null): void {
    const total = (zones ?? []).reduce((n, z) => n + z.cells.length, 0);
    if (!this.zoneMesh || this.zoneMesh.instanceMatrix.count < total) {
      if (this.zoneMesh) {
        this.scene.remove(this.zoneMesh);
        this.zoneMesh.dispose();
      }
      const geo = new THREE.PlaneGeometry(0.96, 0.96);
      geo.rotateX(-Math.PI / 2);
      const material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.42, depthWrite: false });
      this.zoneMesh = new THREE.InstancedMesh(geo, material, Math.max(1024, total * 2));
      this.zoneMesh.renderOrder = 2;
      this.zoneMesh.frustumCulled = false;
      this.scene.add(this.zoneMesh);
    }
    const m = this.zoneMesh;
    const mat4 = new THREE.Matrix4();
    const color = new THREE.Color();
    const white = new THREE.Color(0xffffff);
    let i = 0;
    for (const z of zones ?? []) {
      color.set(z.color);
      if (!z.strong) color.lerp(white, 0.55);
      for (const c of z.cells) {
        m.setMatrixAt(i, mat4.makeTranslation((c % GRID_SIZE) + 0.5, 0.09, Math.floor(c / GRID_SIZE) + 0.5));
        m.setColorAt(i, color);
        i++;
      }
    }
    m.count = i;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.visible = !!zones;
  }

  /** See-through copy of the building being bought, drawn where it would stand. */
  private placeModel: { id: string; model: Model; pivot: THREE.Group; mats: THREE.Material[] } | null = null;

  /** Shows the building the player is about to buy at (x, y, rot); `ok` = it fits there. Null hides it. */
  setPlaceModel(p: { def: BuildingDef; x: number; y: number; rot: Rotation; ok: boolean } | null): void {
    if (this.placeModel && (!p || this.placeModel.id !== p.def.id)) {
      this.scene.remove(this.placeModel.pivot);
      disposeModel(this.placeModel.model);
      for (const m of this.placeModel.mats) m.dispose();
      this.placeModel = null;
    }
    if (!p) return;
    if (!this.placeModel) {
      const model = createModel(p.def);
      const pivot = new THREE.Group();
      model.object.position.set(-p.def.w / 2, 0, -p.def.h / 2);
      pivot.add(model.object);
      // Own see-through copies of the materials (the originals are shared with built buildings).
      const copies = new Map<THREE.Material, THREE.Material>();
      const copy = (m: THREE.Material) => {
        let c = copies.get(m);
        if (!c) {
          c = m.clone();
          c.transparent = true;
          copies.set(m, c);
        }
        return c;
      };
      model.object.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.castShadow = false;
        o.material = Array.isArray(o.material) ? o.material.map(copy) : copy(o.material);
      });
      this.scene.add(pivot);
      this.placeModel = { id: p.def.id, model, pivot, mats: [...copies.values()] };
    }
    const f = footprint(p.def, p.rot);
    this.placeModel.pivot.position.set(p.x + f.w / 2, 0.02, p.y + f.h / 2);
    this.placeModel.pivot.rotation.y = -p.rot * (Math.PI / 2);
    for (const m of this.placeModel.mats) m.opacity = p.ok ? 0.8 : 0.45;
  }

  /** Lifts a building and draws it at another place/rotation while the player moves it; null puts it back. */
  setMovePreview(p: MovePreview | null): void {
    this.preview = p;
    this.dirty = true;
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
  // ---------- a lifted path tile / bin / lamp / bench, carried under the finger ----------

  /** What is lifted, from which cell, and the cell it is drawn over now; null — nothing. */
  private carry: CellCarry | null = null;
  /** Copy of the lifted thing, built from the same shapes and materials as the instanced ones. */
  private carryGroup: THREE.Group | null = null;
  private carrySig = '';

  /** Lifts a tile / item off its cell (it is hidden there) and draws it over (x, y); null puts it back. */
  setCellCarry(c: CellCarry | null): void {
    const w = this.world;
    // Rebuilt when what is carried changes: another cell or kind, or a turn of something on it.
    const sig = c ? `${c.kind}:${c.from}:${w.itemTurn('bin', c.from)}${w.itemTurn('lamp', c.from)}${w.itemTurn('bench', c.from)}` : '';
    const same = !!c && sig === this.carrySig;
    this.carry = c ? { ...c } : null;
    this.carrySig = sig;
    if (same) return;
    // The thing disappears from (or comes back to) its cell: redraw tiles, items and lamps now.
    this.dirty = true;
    this.dirtShown = -1;
    this.dirtTimer = 0;
    if (this.carryGroup) {
      this.scene.remove(this.carryGroup);
      this.carryGroup = null;
    }
    if (!c) return;
    const g = new THREE.Group();
    // Each item in its own group turned like the item (see placePart), parts at their unturned places inside.
    const part = (kind: 'bin' | 'lamp' | 'bench' | null) => {
      const sub = new THREE.Group();
      if (kind) sub.rotation.y = -w.itemTurn(kind, c.from) * (Math.PI / 2);
      g.add(sub);
      return (src: THREE.InstancedMesh, x: number, y: number, z: number) => {
        const m = new THREE.Mesh(src.geometry, src.material);
        m.position.set(x, y, z);
        m.castShadow = true;
        sub.add(m);
      };
    };
    const has = (kind: 'bin' | 'lamp' | 'bench') => c.kind === kind || (c.kind === 'tile' && (kind === 'bin' ? w.bins : kind === 'lamp' ? w.lamps : w.benches)[c.from]);
    if (c.kind === 'tile') part(null)(w.cells[c.from] === QUEUE ? this.queues : (this.pathMeshes[w.surface[c.from]] ?? this.paths), 0, 0.025, 0);
    if (has('bin')) {
      const add = part('bin');
      add(this.binBodies, BIN_OFFSET[0], 0.17, BIN_OFFSET[1]);
      add(this.binLids, BIN_OFFSET[0], 0.3, BIN_OFFSET[1]);
    }
    if (has('bench')) {
      const add = part('bench');
      add(this.benchLegs, BENCH_OFFSET, 0.11, 0);
      add(this.benchSeats, BENCH_OFFSET, BENCH_SEAT_Y - 0.0175, 0);
      add(this.benchBacks, BENCH_OFFSET - 0.085, BENCH_SEAT_Y + 0.065, 0);
    }
    if (has('lamp')) {
      const add = part('lamp');
      add(this.lampPoles, LAMP_OFFSET, 0.05 + 0.39, LAMP_OFFSET);
      add(this.lampHeads, LAMP_OFFSET, 0.05 + 0.84, LAMP_OFFSET);
      add(this.lampCaps, LAMP_OFFSET, 0.05 + 0.94, LAMP_OFFSET);
    }
    // Starts where it stood and floats from there.
    g.position.set((c.from % GRID_SIZE) + 0.5, 0, Math.floor(c.from / GRID_SIZE) + 0.5);
    this.scene.add(g);
    this.carryGroup = g;
  }

  /** Whether the floating copy of a lifted tile / item is under the screen position (a little slack for fingers). */
  pickCarry(clientX: number, clientY: number): boolean {
    if (!this.carryGroup) return false;
    const r = this.canvas.getBoundingClientRect();
    for (const [dx, dy] of [[0, 0], [-8, 0], [8, 0], [0, -8], [0, 8]]) {
      this.ndc.set(((clientX + dx - r.left) / r.width) * 2 - 1, -((clientY + dy - r.top) / r.height) * 2 + 1);
      this.raycaster.setFromCamera(this.ndc, this.rig.camera);
      if (this.raycaster.intersectObject(this.carryGroup, true).length) return true;
    }
    return false;
  }

  /** Per frame: the carried copy glides after the finger, floats higher while held, wobbles a little. */
  private updateCarry(dt: number, time: number): void {
    const g = this.carryGroup;
    const c = this.carry;
    if (!g || !c) return;
    const k = 1 - Math.exp(-dt * 18);
    g.position.x += (c.x + 0.5 - g.position.x) * k;
    g.position.z += (c.y + 0.5 - g.position.z) * k;
    const lift = (this.lifted ? 0.45 : 0.18) + Math.sin(time * 6) * 0.03;
    g.position.y += (lift - g.position.y) * k;
    g.rotation.z = this.lifted ? Math.sin(time * 7) * 0.04 : 0;
  }

  /** Cell whose things are being carried (hidden at their place), or -1. */
  private carriedFrom(kind: 'tile' | 'bin' | 'lamp' | 'bench'): number {
    const c = this.carry;
    if (!c) return -1;
    return c.kind === kind || c.kind === 'tile' ? c.from : -1;
  }

  buildingAnchor(b: Building | MovePreview & { def: BuildingDef }): { x: number; y: number } {
    const f = footprint(b.def, b.rot);
    return this.project(b.x + f.w / 2, 1.2, b.y + f.h / 2);
  }

  render(time: number): void {
    // Never negative (a clock that jumps back would run animations backwards).
    const dt = this.lastTime ? Math.max(0, Math.min(0.1, time - this.lastTime)) : 0;
    this.lastTime = time;
    if (this.dirty) {
      this.dirty = false;
      this.rebuildPaths();
      this.syncModels();
      this.rebuildLamps();
    }
    this.modelsReady = true;
    this.animatePlaced(dt, time);
    this.updatePuffs(dt);
    this.updateBadges();
    for (const [id, m] of this.models) {
      const b = this.world.buildings.get(id);
      // A broken ride stands still; one stopped by an emergency is held where it stopped (frozen progress).
      if (!b || !m.update || (b.phase === 'broken' && b.breakdown !== 'stop')) continue;
      this.boarding.clear();
      b.slots.forEach((id, i) => {
        const g = id ? this.sim.guest(id) : undefined;
        if (g && (g.state === 'entering' || g.state === 'exiting')) this.boarding.add(i);
      });
      this.rideState.phase = b.phase;
      m.update(time, this.sim.rideProgress(b), b.turn, this.rideState);
      if (m.seats) m.object.updateMatrixWorld(true);
    }
    this.crowd.update(time);
    this.updateCarry(dt, time);
    const firstPerson = this.updateFirstPerson(dt, time);
    this.dirtTimer -= dt;
    if (this.world.dirtVersion !== this.dirtShown && this.dirtTimer <= 0) {
      this.dirtTimer = 0.25;
      this.dirtShown = this.world.dirtVersion;
      this.rebuildDirt();
      this.rebuildLamps();
    }
    this.rig.update(dt);
    // Gentle current: the water texture drifts.
    this.waterTex.offset.set((time * 0.05) % 1, (time * 0.02) % 1);
    this.followSun();
    this.updateWeather(dt);
    this.updateDaylight();
    // Glowing bulbs: brighter at night, and chasing like fairground lights.
    const dark = darkness(this.world.time);
    setGlowLevel(0.5 + 1.3 * dark, time, Math.min(1, dark / DARK));
    this.updateGrid(dt);

    // First person: a sky and a far haze instead of the flat top-down backdrop.
    this.scene.background = firstPerson ? this.fpSky : this.mapBackground;
    this.scene.fog = firstPerson ? this.fpFog : null;
    this.renderer.render(this.scene, firstPerson ? this.fpCam : this.rig.camera);

    for (const e of this.sim.income.splice(0)) this.addPopup(e.x, e.y, e.amount);
    // At most a few at once (after a pause many may have piled up).
    for (const e of this.sim.vandalEvents.splice(0).slice(-MAX_BURSTS)) this.addShards(e.kind, e.cell);
    for (const e of this.sim.repairEvents.splice(0).slice(-MAX_BURSTS)) this.addSparkles(e.cell);
    this.updateShards(dt);
    for (const id of this.sim.refurbished.splice(0)) {
      const b = this.world.buildings.get(id);
      if (!b) continue;
      const f = footprint(b.def, b.rot);
      const cx = b.x + f.w / 2;
      const cz = b.y + f.h / 2;
      this.addPuff(cx, cz, Math.max(f.w, f.h));
      for (const [dx, dz] of [[0, 0], [-1, -1], [1, 1], [-1, 1], [1, -1]]) this.addSparkles(this.world.idx(Math.floor(cx + dx), Math.floor(cz + dz)));
    }
    for (const e of this.sim.levelUps.splice(0)) {
      const w = this.sim.workers.find((o) => o.id === e.worker);
      if (w) {
        const p = this.sim.workerPosition(w, { x: 0, y: 0 });
        this.addTextPop(p.x, p.y, `⭐ ${e.level}`, 'popup pop-level', 1.3);
        this.addSparkles(w.cell);
      }
    }
    this.updatePopups(dt);
    for (const e of this.sim.emotes.splice(0)) this.addEmote(e.guest, e.emote);
    this.updateEmotes(dt, time);
    this.updateGuestMarker(dt, time);
  }

  private resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    let ratio = Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio || 1);
    if (w * h * ratio * ratio > MAX_RENDER_PIXELS) ratio = Math.sqrt(MAX_RENDER_PIXELS / (w * h));
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.rig.aspect = w / h;
    this.rig.update();
    this.fpCam.aspect = w / h;
    this.fpCam.updateProjectionMatrix();
  }

  // ---------- first person: the view from a guest's eyes ----------

  /** Guest whose eyes the view looks through, or null (the usual top-down camera). */
  private firstPerson: number | null = null;
  /** Background of the top-down view, and the sky + far haze of the first-person view (colors set by daylight). */
  private readonly mapBackground = new THREE.Color(BACKGROUND);
  private readonly fpSky = new THREE.Color(FP_SKY_DAY);
  private readonly fpFog = new THREE.Fog(this.fpSky, 30, 90);
  /** Called when first person ends on its own (the guest left the park). */
  onFirstPersonEnd: () => void = () => {};
  private readonly fpCam = new THREE.PerspectiveCamera(72, 1, 0.03, 160);
  /** Where the eyes are drawn now, the smoothed camera point that glides after them, and its velocity. */
  private readonly fpTarget = new THREE.Vector3();
  private readonly fpEye = new THREE.Vector3();
  private readonly fpPrev = new THREE.Vector3();
  private readonly fpVel = new THREE.Vector3();
  private readonly fpStep = new THREE.Vector3();
  private readonly fpDir = new THREE.Vector3();
  private fpStarted = false;
  private fpYaw = 0;
  private fpPitch = 0;
  /** Looking around by dragging: added to where the guest faces; eases back once the finger lets go. */
  private lookYaw = 0;
  private lookPitch = 0;
  private looking = false;

  get inFirstPerson(): boolean {
    return this.firstPerson !== null;
  }

  setFirstPerson(id: number | null): void {
    if (id === this.firstPerson) return;
    this.firstPerson = id;
    this.crowd.hiddenGuest = id;
    this.fpStarted = false;
    this.lookYaw = this.lookPitch = 0;
    // Bubbles, coins and badges are placed for the top-down camera: hidden meanwhile.
    this.popupLayer.style.visibility = id === null ? '' : 'hidden';
  }

  /** Dragging in first person turns the head (px of finger movement); `held` false when the finger lets go. */
  lookAround(dx: number, dy: number, held: boolean): void {
    this.looking = held;
    this.lookYaw = THREE.MathUtils.clamp(this.lookYaw - dx * 0.006, -Math.PI, Math.PI);
    this.lookPitch = THREE.MathUtils.clamp(this.lookPitch - dy * 0.005, -1, 1);
  }

  /**
   * Puts the first-person camera at the guest's eyes, looking where the body faces; on a moving ride the view also
   * tilts with the motion (up a lift hill, down a drop). Returns false when not in first person.
   */
  private updateFirstPerson(dt: number, time: number): boolean {
    const id = this.firstPerson;
    if (id === null) return false;
    const g = this.sim.guest(id);
    if (!g || g.state === 'gone' || g.state === 'departing') {
      this.setFirstPerson(null);
      this.onFirstPersonEnd();
      return false;
    }
    // Not drawn (inside the haunted house): the camera stays where it was.
    const yaw = this.crowd.eyeOf(g, time, this.fpTarget);
    // Riding: a little higher, to see over the head of the rider in front.
    if (yaw !== null && g.state === 'inside') this.fpTarget.y += 0.2;
    if (yaw !== null) {
      if (!this.fpStarted) {
        this.fpStarted = true;
        this.fpYaw = yaw;
        this.fpPitch = -0.08;
        this.fpEye.copy(this.fpTarget);
        this.fpPrev.copy(this.fpTarget);
        this.fpVel.set(0, 0, 0);
      }
      // No shaking: the camera glides after the eyes instead of jumping with every step and frame.
      this.fpEye.lerp(this.fpTarget, 1 - Math.exp(-dt * 10));
      // Turn smoothly (guests turn sharply at path corners); on a ride keep up with it — a spiral slide turns fast and
      // a lagging camera would look out of the curve at the grass instead of down the chute.
      const turn = Math.atan2(Math.sin(yaw - this.fpYaw), Math.cos(yaw - this.fpYaw));
      this.fpYaw += turn * (1 - Math.exp(-dt * (g.state === 'inside' ? FP_RIDE_TURN : FP_WALK_TURN)));
      // Tilt with the motion (up a lift hill, down a drop), from a smoothed velocity so uneven frames don't jerk it;
      // standing or walking — a little down.
      if (dt > 0) {
        this.fpStep.subVectors(this.fpEye, this.fpPrev).divideScalar(dt);
        this.fpVel.lerp(this.fpStep, 1 - Math.exp(-dt * 4));
      }
      this.fpPrev.copy(this.fpEye);
      const flat = Math.hypot(this.fpVel.x, this.fpVel.z);
      const fast = flat + Math.abs(this.fpVel.y) > 1.2;
      const pitch = fast ? THREE.MathUtils.clamp(Math.atan2(this.fpVel.y, Math.max(flat, 1e-3)), -0.8, 0.8) * 0.7 : -0.08;
      this.fpPitch += (pitch - this.fpPitch) * (1 - Math.exp(-dt * 3));
    }
    if (!this.looking) {
      const k = Math.exp(-dt * 2.5);
      this.lookYaw *= k;
      this.lookPitch *= k;
    }
    const a = this.fpYaw + this.lookYaw;
    const p = THREE.MathUtils.clamp(this.fpPitch + this.lookPitch, -1.2, 1.2);
    this.fpDir.set(Math.sin(a) * Math.cos(p), Math.sin(p), Math.cos(a) * Math.cos(p));
    // At the eyes, a touch forward (the guest's own figure isn't drawn meanwhile, see Crowd.hiddenGuest).
    this.fpCam.position.set(this.fpEye.x + Math.sin(this.fpYaw) * 0.06, this.fpEye.y, this.fpEye.z + Math.cos(this.fpYaw) * 0.06);
    this.fpCam.lookAt(this.fpCam.position.x + this.fpDir.x, this.fpCam.position.y + this.fpDir.y, this.fpCam.position.z + this.fpDir.z);
    // Sun, shadows and the top-down camera stay around the guest (back to it when first person ends).
    this.rig.target.x = this.fpEye.x;
    this.rig.target.z = this.fpEye.z;
    return true;
  }

  /**
   * The park is an island: grass on top, a sandy beach and steep sandy sides down into the water all around,
   * and a paved square in front of the gate with the stairs down to the underground passage guests come from.
   */
  private buildGround(): void {
    const G = GRID_SIZE;
    // The sea, with a hole under the gate square: the stairwell there goes below the water level and must not show
    // a water surface inside. Shape coordinates are world x and −z, so the texture tiles in world units.
    const sea = new THREE.Shape([
      new THREE.Vector2(-600, 600),
      new THREE.Vector2(-600, -700),
      new THREE.Vector2(700, -700),
      new THREE.Vector2(700, 600),
    ]);
    const half = SQUARE_W / 2 + BEACH;
    sea.holes.push(
      new THREE.Path([
        new THREE.Vector2(LANE_X - half, -GATE_Z),
        new THREE.Vector2(LANE_X + half, -GATE_Z),
        new THREE.Vector2(LANE_X + half, -(SQUARE_END_Z + BEACH)),
        new THREE.Vector2(LANE_X - half, -(SQUARE_END_Z + BEACH)),
      ]),
    );
    const water = new THREE.Mesh(
      new THREE.ShapeGeometry(sea),
      nightLit(new THREE.MeshToonMaterial({ map: this.waterTex, gradientMap: mat(0).gradientMap })),
    );
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, WATER_Y, 0);
    water.receiveShadow = true;
    this.scene.add(water);

    const sand = mat(0xe6cf98);
    const block = (w: number, d: number, top: number, x: number, z: number, m: THREE.Material) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, top - ISLAND_BOTTOM, d), m);
      b.position.set(x, (top + ISLAND_BOTTOM) / 2, z);
      b.receiveShadow = true;
      this.scene.add(b);
      return b;
    };
    // Beach: a sandy rim around the grass, and the island's sides down into the water.
    block(G + 2 * BEACH, G + 2 * BEACH, -0.004, G / 2, G / 2, sand);
    this.buildSquare(sand);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(GRID_SIZE, GRID_SIZE), this.groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(GRID_SIZE / 2, 0, GRID_SIZE / 2);
    ground.receiveShadow = true;
    this.scene.add(ground);

    // Wooden fence around the park with a gap for the gate.
    const rail = wood(0xb27a46);
    const post = wood(0x9a6638);
    const fence = (x1: number, z1: number, x2: number, z2: number) => {
      const len = Math.hypot(x2 - x1, z2 - z1);
      const horizontal = z1 === z2;
      for (const y of [0.14, 0.3]) {
        const m = new THREE.Mesh(new RoundedBoxGeometry(horizontal ? len : 0.055, 0.055, horizontal ? 0.055 : len, 2, 0.022), rail);
        m.position.set((x1 + x2) / 2, y, (z1 + z2) / 2);
        m.castShadow = true;
        this.scene.add(m);
      }
      const count = Math.floor(len) + 1;
      const posts = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.045, 0.34, 4, 12), post, count);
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

  /**
   * The square in front of the gate, with the same beach width all round, and the stairs down to the underground
   * passage guests come from: steps, concrete walls, railings on three sides, the dark tunnel mouth and a sign.
   * The sand and the paving are built as frames around the stairwell so it is a real hole.
   */
  private buildSquare(sand: THREE.Material): void {
    const hx0 = LANE_X - STAIR_HALF_W;
    const hx1 = LANE_X + STAIR_HALF_W;
    const hole = { x0: hx0, x1: hx1, z0: STAIR_TOP_Z, z1: STAIR_BOTTOM_Z };
    // Four boxes around the hole fill the rectangle (x0..x1, z0..z1) between heights y0 and y1.
    const frame = (x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, m: (w: number, d: number) => THREE.Material) => {
      const piece = (a: number, b: number, c: number, d: number) => {
        if (b - a < 1e-3 || d - c < 1e-3) return;
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(b - a, y1 - y0, d - c), m(b - a, d - c));
        mesh.position.set((a + b) / 2, (y0 + y1) / 2, (c + d) / 2);
        mesh.receiveShadow = true;
        this.scene.add(mesh);
      };
      piece(x0, x1, z0, hole.z0); // towards the gate
      piece(x0, x1, hole.z1, z1); // beyond the stairs (over the tunnel)
      piece(x0, hole.x0, hole.z0, hole.z1);
      piece(hole.x1, x1, hole.z0, hole.z1);
    };
    const half = SQUARE_W / 2;
    // Beach: BEACH wide on the left, right and far side, like around the island.
    frame(LANE_X - half - BEACH, LANE_X + half + BEACH, GATE_Z, SQUARE_END_Z + BEACH, ISLAND_BOTTOM, -0.004, () => sand);
    const paving = (w: number, d: number) => nightLit(new THREE.MeshToonMaterial({ map: makePathTexture(w, d), gradientMap: mat(0).gradientMap }));
    frame(LANE_X - half, LANE_X + half, GATE_Z, SQUARE_END_Z, 0, 0.04, paving);

    const D = STAIR_DEPTH;
    const concrete = mat(0x9a968c);
    const part = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      return mesh;
    };
    // Steps from the top edge down to the foot of the stairs.
    const steps = 8;
    const run = (STAIR_BOTTOM_Z - STAIR_TOP_Z) / steps;
    for (let k = 0; k < steps; k++) {
      const top = -((k + 0.5) / steps) * D;
      part(hx1 - hx0, top + D + 0.05, run, k % 2 ? mat(0xb3aea3) : concrete, LANE_X, (top - D - 0.05) / 2, STAIR_TOP_Z + (k + 0.5) * run);
    }
    // Walls lining the stairwell, and the tunnel mouth at its far end.
    const wall = 0.05;
    for (const x of [hx0 + wall / 2, hx1 - wall / 2]) part(wall, D + 0.04, STAIR_BOTTOM_Z - STAIR_TOP_Z, concrete, x, (0.04 - D) / 2, (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2);
    part(hx1 - hx0, D + 0.04, wall, concrete, LANE_X, (0.04 - D) / 2, STAIR_BOTTOM_Z - wall / 2);
    // Tunnel mouth: dark, almost the full depth, so guests walk into it upright.
    const mouthH = D - 0.06;
    part(hx1 - hx0 - 0.16, mouthH, 0.02, new THREE.MeshBasicMaterial({ color: 0x14181c }), LANE_X, -D + mouthH / 2, STAIR_BOTTOM_Z - wall - 0.011);
    // Railings on the left, right and far side (the near side is open: guests come up towards the gate).
    const metal = mat(0x56616b);
    const railY = 0.42;
    const len = STAIR_BOTTOM_Z - STAIR_TOP_Z;
    for (const x of [hx0, hx1]) {
      part(0.035, 0.035, len, metal, x, railY, (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2);
      for (const z of [STAIR_TOP_Z, STAIR_TOP_Z + len / 2, STAIR_BOTTOM_Z]) part(0.04, railY, 0.04, metal, x, railY / 2 + 0.02, z);
    }
    part(hx1 - hx0, 0.035, 0.035, metal, LANE_X, railY, STAIR_BOTTOM_Z);
    // Sign on a post at the top left corner (away from the camera, so it doesn't hide the stairs): a blue plate with
    // a white "stairs" mark.
    const sx = hx0 - 0.15;
    const sz = STAIR_TOP_Z - 0.15;
    part(0.05, 0.9, 0.05, metal, sx, 0.47, sz);
    const plate = part(0.36, 0.26, 0.04, mat(0x39689e), sx, 0.95, sz);
    plate.rotation.y = Math.PI / 4;
    for (let k = 0; k < 3; k++) {
      const s = part(0.07, 0.05 + k * 0.05, 0.045, mat(0xf3f0e4), 0, 0, 0);
      plate.add(s);
      s.position.set(-0.08 + k * 0.08, -0.06 + k * 0.025, 0);
    }
  }

  private buildGate(): void {
    const g = new THREE.Group();
    g.position.set(ENTRANCE_X + 0.5, 0, GRID_SIZE);
    this.scene.add(g);
    // Cozy style: everything rounded and chunky.
    const roundBox = (w: number, h: number, d: number) => new RoundedBoxGeometry(w, h, d, 3, Math.min(w, h, d) * 0.3);
    const part = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(geo, mat(color));
      m.position.set(x, y, z);
      m.castShadow = true;
      g.add(m);
      return m;
    };
    // Two stone pillars with masonry bands and a lantern on top; a planter with a bush in front of each.
    const STONE = 0xe2d6c0;
    const STONE_DARK = 0xc2b49a;
    const lamp = nightLit(new THREE.MeshToonMaterial({ color: 0xf2d27a, emissive: 0x6b5520, gradientMap: mat(0).gradientMap }));
    for (const x of [-GATE_HALF, GATE_HALF]) {
      part(roundBox(0.62, 0.18, 0.62), STONE_DARK, x, 0.09, 0);
      part(roundBox(0.48, 2.0, 0.48), STONE, x, 1.18, 0);
      for (const y of [0.75, 1.45]) part(roundBox(0.5, 0.04, 0.5), STONE_DARK, x, y, 0);
      part(roundBox(0.6, 0.12, 0.6), STONE_DARK, x, 2.24, 0);
      part(roundBox(0.06, 0.16, 0.06), 0x3b3a36, x, 2.38, 0);
      const light = new THREE.Mesh(new THREE.SphereGeometry(0.13, 18, 12), lamp);
      light.position.set(x, 2.58, 0);
      g.add(light);
      part(new THREE.ConeGeometry(0.19, 0.18, 18), 0x2f4a3a, x, 2.8, 0);
      part(roundBox(0.44, 0.28, 0.44), 0xc98e57, x, 0.14, 0.62);
      part(new THREE.SphereGeometry(0.25, 18, 12), 0x6cb86a, x, 0.44, 0.62);
    }
    // Curved double arch between the pillars. The arches start at the pillars' inner faces, below the caps (so
    // they never run into the lanterns), and each end sits in a gold collar on the stone.
    const inner = GATE_HALF - 0.24;
    const arc = (y0: number, rise: number, r: number) => {
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(-inner, y0, 0),
        new THREE.Vector3(0, y0 + rise * 2, 0),
        new THREE.Vector3(inner, y0, 0),
      );
      part(new THREE.TubeGeometry(curve, 40, r, 14), 0x3f9aa0, 0, 0, 0);
      for (const x of [-inner, inner]) {
        part(new THREE.CylinderGeometry(r + 0.03, r + 0.03, 0.05, 18).rotateZ(Math.PI / 2), GOLD_TRIM, x + Math.sign(x) * -0.02, y0, 0);
      }
      return (x: number) => {
        const k = (x + inner) / (2 * inner);
        return y0 + rise * 2 * 2 * k * (1 - k);
      };
    };
    arc(2.08, 0.78, 0.075);
    const lower = arc(1.9, 0.62, 0.05);
    // Name board hanging from the lower arch on two short chains; the name is painted on both faces.
    const text = nightLit(new THREE.MeshToonMaterial({ map: makeSignTexture(t('park.name')), gradientMap: mat(0).gradientMap }));
    const frame = mat(0x8a5a35);
    const boardTop = 1.9;
    const board = new THREE.Mesh(roundBox(SIGN_W, SIGN_H, 0.08), [frame, frame, frame, frame, text, text]);
    board.position.set(0, boardTop - SIGN_H / 2, 0);
    board.castShadow = true;
    g.add(board);
    for (const x of [-0.8, 0.8]) {
      const h = lower(x) - boardTop;
      part(roundBox(0.025, h, 0.025), 0x3b3a36, x, boardTop + h / 2, 0);
    }
    this.buildBooth(BOOTH_SIDE);
  }

  /** Ticket booth beside the road, window facing the lane; the cashier is drawn by Crowd. */
  private booth: THREE.Group | null = null;

  private buildBooth(side: -1 | 1): void {
    const g = new THREE.Group();
    this.booth = g;
    g.position.set(LANE_X + side * BOOTH_X, 0, BOOTH_Z);
    g.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2; // local +z = towards the lane
    this.scene.add(g);
    const part = (w: number, h: number, d: number, color: number, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(w, h, d) * 0.3), color === white ? wood(color) : mat(color));
      m.position.set(x, y + h / 2, z);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
      return m;
    };
    const red = 0xe05a4a;
    const white = 0xfff0dc;
    // Side walls span the full depth; everything between them is exactly as wide as the gap (0.68), so no two faces
    // lie in the same plane (that flickers as red/white triangles).
    const inner = 0.68;
    part(0.8, 0.05, 0.7, 0x9a8f80, 0, 0, 0);
    part(inner, 0.9, 0.06, white, 0, 0.05, -0.32); // back wall
    part(0.06, 0.9, 0.7, white, -0.37, 0.05, 0);
    part(0.06, 0.9, 0.7, white, 0.37, 0.05, 0);
    part(inner, 0.42, 0.08, red, 0, 0.05, 0.31); // counter under the window
    part(0.84, 0.04, 0.16, 0xffc93c, 0, 0.47, 0.33);
    part(inner, 0.14, 0.06, white, 0, 0.82, 0.32); // above the window
    for (let i = 0; i < 6; i++) {
      part(0.15, 0.05, 0.9, i % 2 ? white : red, -0.375 + i * 0.15, 0.96, 0.05).rotation.x = 0.12;
    }
    part(0.5, 0.18, 0.04, 0xffc93c, 0, 1.05, 0.4); // sign
    part(0.18, 0.08, 0.02, red, 0, 1.1, 0.425); // ticket on the sign
  }

  private rebuildPaths(): void {
    const counts = this.pathMeshes.map(() => 0);
    let q = 0;
    let rails = 0;
    let posts = 0;
    let curbs = 0;
    const w = this.world;
    const cells = w.cells;
    // Openings of each queue line: tile → neighbor cells it is open towards.
    const open = new Map<number, number[]>();
    const link = (a: number, b: number) => {
      if (!open.has(a)) open.set(a, []);
      open.get(a)!.push(b);
    };
    for (const b of w.buildings.values()) {
      const chain = w.queueChain(b);
      if (!chain.length || cells[chain[0]] !== QUEUE) continue;
      const inside = w.neighbors(chain[0]).find((n) => w.owner[n] === b.id);
      if (inside !== undefined) link(chain[0], inside);
      for (let k = 0; k + 1 < chain.length; k++) {
        link(chain[k], chain[k + 1]);
        link(chain[k + 1], chain[k]);
      }
      const join = w.queueJoin(b);
      if (join >= 0) link(chain[chain.length - 1], join);
    }
    const rot = new THREE.Matrix4().makeRotationY(Math.PI / 2);
    // The edge strip is 1 × 0.1; squeezed to 0.1 × 0.1 it fills an inner corner.
    const cornerScale = new THREE.Matrix4().makeScale(0.1, 1, 1);
    const carried = this.carry?.kind === 'tile' ? this.carry.from : -1;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== PATH && cells[i] !== QUEUE) continue;
      // A lifted tile is drawn under the finger instead.
      if (i === carried) continue;
      const x = i % GRID_SIZE;
      const y = Math.floor(i / GRID_SIZE);
      this.m4.makeTranslation(x + 0.5, 0.025, y + 0.5);
      if (cells[i] === PATH) {
        const s = w.surface[i] < this.pathMeshes.length ? w.surface[i] : 0;
        this.pathMeshes[s].setMatrixAt(counts[s]++, this.m4);
        // Edge lines on sides towards grass or a building — not towards other paths/queues or a door onto this cell.
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx;
          const ny = y + dy;
          if (!w.inBounds(nx, ny)) {
            if (i === w.entrance) continue; // the park gate
          } else {
            const c = cells[w.idx(nx, ny)];
            if (c === PATH || c === QUEUE) continue;
            if (c === BUILDING) {
              const b = w.buildingAt(nx, ny)!;
              const e = w.entranceAt(b.def, b.x, b.y, b.rot);
              const ex = w.exitAt(b.def, b.x, b.y, b.rot);
              if ((e && e.x === x && e.y === y) || (ex && ex.x === x && ex.y === y)) continue;
            }
          }
          if (curbs >= MAX_CURBS) continue;
          // Just on top of the tile (top at 0.05): painted, not raised.
          this.m4.makeTranslation(x + 0.5 + dx * 0.45, 0.052, y + 0.5 + dy * 0.45);
          if (dx !== 0) this.m4.multiply(rot);
          this.curbs.setMatrixAt(curbs++, this.m4);
        }
        // Inner corners: where the path turns around a corner of grass, the edge lines of the two neighbouring cells
        // stop short of each other; a small square at this cell's corner joins them.
        for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          const walk = (cx: number, cy: number) => w.inBounds(cx, cy) && (cells[w.idx(cx, cy)] === PATH || cells[w.idx(cx, cy)] === QUEUE);
          if (!walk(x + dx, y) || !walk(x, y + dy) || walk(x + dx, y + dy) || curbs >= MAX_CURBS) continue;
          if (cells[w.idx(x + dx, y)] !== PATH || cells[w.idx(x, y + dy)] !== PATH) continue;
          this.m4.makeTranslation(x + 0.5 + dx * 0.45, 0.052, y + 0.5 + dy * 0.45).multiply(cornerScale);
          this.curbs.setMatrixAt(curbs++, this.m4);
        }
        continue;
      }
      this.queues.setMatrixAt(q++, this.m4);
      // Railings on every side except the openings of the line: between its consecutive tiles, into the ride, and
      // the one path cell where guests join. Queue tiles that belong to no line stay open towards other queue tiles.
      const opens = open.get(i);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        let rail = true;
        if (w.inBounds(nx, ny)) {
          const n = w.idx(nx, ny);
          if (opens) rail = !opens.includes(n);
          else rail = cells[n] !== QUEUE;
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
    this.pathMeshes.forEach((m, k) => {
      m.count = counts[k];
      m.instanceMatrix.needsUpdate = true;
    });
    this.queues.count = q;
    this.queues.instanceMatrix.needsUpdate = true;
    this.rails.count = rails;
    this.rails.instanceMatrix.needsUpdate = true;
    this.posts.count = posts;
    this.posts.instanceMatrix.needsUpdate = true;
    this.curbs.count = curbs;
    this.curbs.instanceMatrix.needsUpdate = true;
    // Bounds are cached for frustum culling: recompute them, or tiles added later outside the old bounds vanish.
    for (const m of [...this.pathMeshes, this.queues, this.rails, this.posts, this.curbs]) m.computeBoundingSphere();
  }

  /**
   * Light for the time of day: bright warm-white sun by day, orange at dusk and dawn, dim blue moonlight at night.
   * Glowing things (bulbs, windows, lamp heads) and the pools of lamp light get brighter as it gets dark.
   */
  /**
   * Clouds and rain: the light turns grey and softer (gloom), raindrops fall around the camera target. Both ease in
   * and out over a few seconds when the weather changes.
   */
  private updateWeather(dt: number): void {
    const kind = this.world.weather.kind;
    const k = Math.min(1, dt * 0.5);
    // The grass takes on the season's tint (fresh in spring, golden in autumn, pale in winter).
    this.groundMat.color.lerp(SEASON_GRASS[this.world.season], k * 0.5);
    this.gloom += ((GLOOM[kind] ?? 0) - this.gloom) * k;
    this.rainAmount += ((kind === 'rain' ? 1 : 0) - this.rainAmount) * k;
    if (Math.abs(this.gloom) < 1e-3) this.gloom = 0;
    const mat = this.rain.material as THREE.MeshBasicMaterial;
    mat.opacity = 0.4 * this.rainAmount;
    this.rain.visible = this.rainAmount > 0.01;
    if (!this.rain.visible) return;
    // The drops live in a box over the visible area; each falls and starts again at the top.
    const t = this.rig.target;
    const half = this.rig.viewSize * 0.9;
    const top = 8;
    const p = this.rainDrops;
    const m = this.rainMatrix;
    for (let i = 0; i < RAIN_DROPS; i++) {
      const o = i * 3;
      let x = p[o];
      let y = p[o + 1] - RAIN_SPEED * dt;
      let z = p[o + 2];
      if (y < 0 || Math.abs(x - t.x) > half || Math.abs(z - t.z) > half) {
        x = t.x + (Math.random() * 2 - 1) * half;
        z = t.z + (Math.random() * 2 - 1) * half;
        y = y < 0 ? top : Math.random() * top;
      }
      p[o] = x;
      p[o + 1] = y;
      p[o + 2] = z;
      // The streak geometry is slanted a little by the wind; only its position changes.
      m.makeTranslation(x, y, z);
      this.rain.setMatrixAt(i, m);
    }
    this.rain.instanceMatrix.needsUpdate = true;
  }

  private updateDaylight(): void {
    const d = darkness(this.world.time);
    const gl = this.gloom;
    if (d === this.shownDarkness && gl === this.shownGloom) return;
    this.shownDarkness = d;
    this.shownGloom = gl;
    const warm = 4 * d * (1 - d) * (1 - gl); // peaks halfway through dusk and dawn; no sunset glow under clouds
    this.sun.color.copy(DAY_SUN).lerp(MOON, d).lerp(DUSK_SUN, warm * 0.7);
    this.sun.intensity = (2.2 + (0.5 - 2.2) * d) * (1 - gl * 0.95);
    this.hemi.intensity = (1.4 + (0.65 - 1.4) * d) * (1 - gl * 0.2);
    this.hemi.color.copy(DAY_SKY).lerp(GLOOM_SKY, gl).lerp(NIGHT_SKY, d);
    this.hemi.groundColor.copy(DAY_GROUND).lerp(NIGHT_GROUND, d);
    this.mapBackground.copy(DAY_BACKGROUND).lerp(GLOOM_BACKGROUND, gl).lerp(NIGHT_BACKGROUND, d);
    // Sky for the first-person view (the haze far away takes its color).
    this.fpSky.copy(FP_SKY_DAY).lerp(FP_SKY_GLOOM, gl).lerp(FP_SKY_NIGHT, d);
    this.lampHeadMat.emissiveIntensity = 0.3 + 1.8 * d;
    // Lamps and lit rides light their surroundings as it gets dark.
    NIGHT_LIGHT.lampStrength.value = NIGHT_LIGHT_STRENGTH * Math.min(1, d / DARK);
  }

  private shownDarkness = -1;
  private shownGloom = -1;

  /**
   * Path lamps at the far corner of their cell, and the night light map: warm light around every lamp (and old lamp
   * decorations), every ride (lit up at night: bulbs, signs) and, softer, every shop and toilet. Light falls off
   * quickly with distance; where lights overlap the brighter one counts (no over-bright smears).
   */
  private rebuildLamps(): void {
    const w = this.world;
    let n = 0;
    const T = LIGHT_TEXELS;
    const size = GRID_SIZE * T;
    const map = NIGHT_LIGHT.lampMap.value;
    const data = map.image.data as Uint8Array;
    const acc = new Float32Array(size * size * 3);
    const tint = new THREE.Color();
    const light = (cx: number, cz: number, radius: number, strength: number, color: number) => {
      tint.setHex(color);
      const r = radius * T;
      const x0 = Math.max(0, Math.floor(cx * T - r));
      const x1 = Math.min(size - 1, Math.ceil(cx * T + r));
      const z0 = Math.max(0, Math.floor(cz * T - r));
      const z1 = Math.min(size - 1, Math.ceil(cz * T + r));
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x + 0.5 - cx * T, z + 0.5 - cz * T) / r;
          // Bright near the light, fading fast: pools of light with darkness between them.
          if (d >= 1) continue;
          const k = strength * (1 - d) ** 3;
          const o = (z * size + x) * 3;
          acc[o] = Math.max(acc[o], k * tint.r);
          acc[o + 1] = Math.max(acc[o + 1], k * tint.g);
          acc[o + 2] = Math.max(acc[o + 2], k * tint.b);
        }
      }
    };
    const carriedLamp = this.carriedFrom('lamp');
    for (let i = 0; i < w.lamps.length && n < 5_000; i++) {
      if (!w.lamps[i]) continue;
      // A lifted lamp is drawn under the finger (and lights nothing until it is put down).
      if (i === carriedLamp) continue;
      // In a corner of the cell; which one — the lamp's turn.
      const turn = w.itemTurn('lamp', i);
      const cx = (i % GRID_SIZE) + 0.5;
      const cz = Math.floor(i / GRID_SIZE) + 0.5;
      const [ox, oz] = turnOffset(LAMP_OFFSET, LAMP_OFFSET, turn);
      const x = cx + ox;
      const z = cz + oz;
      this.itemCells.lamp[n] = i;
      if (w.isBroken('lamp', i)) {
        // Smashed: the pole bent over, the lamp and its cap knocked off (shards flew when it broke); no light.
        const a = 0.42;
        this.placeTilted(this.lampPoles, n, cx, cz, turn, LAMP_OFFSET + Math.sin(a) * 0.44, 0.05 + Math.cos(a) * 0.44, LAMP_OFFSET, 0, -a);
        this.placeTilted(this.lampHeads, n, cx, cz, turn, LAMP_OFFSET - 0.2, 0.07, LAMP_OFFSET - 0.08, 1.3, 0.4);
        this.placePart(this.lampCaps, n, cx, cz, turn, 0, -5, 0);
        n++;
        continue;
      }
      this.placePart(this.lampPoles, n, cx, cz, turn, LAMP_OFFSET, 0.05 + 0.39, LAMP_OFFSET);
      this.placePart(this.lampHeads, n, cx, cz, turn, LAMP_OFFSET, 0.05 + 0.84, LAMP_OFFSET);
      this.placePart(this.lampCaps, n, cx, cz, turn, LAMP_OFFSET, 0.05 + 0.94, LAMP_OFFSET);
      n++;
      light(x, z, LAMP_LIGHT_RADIUS, 1, LAMP_LIGHT);
    }
    for (const b of w.buildings.values()) {
      const f = footprint(b.def, b.rot);
      const cx = b.x + f.w / 2;
      const cz = b.y + f.h / 2;
      if (b.def.id === 'lamp') light(cx, cz, LAMP_LIGHT_RADIUS, 1, LAMP_LIGHT);
      else if (b.def.category === 'ride') light(cx, cz, Math.max(f.w, f.h) / 2 + RIDE_LIGHT_REACH, 1, RIDE_LIGHT[b.def.id] ?? LAMP_LIGHT);
      else if (b.def.category === 'shop' || b.def.category === 'facility') light(cx, cz, Math.max(f.w, f.h) / 2 + 1, 0.55, LAMP_LIGHT);
    }
    for (let i = 0, o = 0; i < size * size; i++, o += 3) {
      data[i * 4] = Math.min(255, Math.round(acc[o] * 255));
      data[i * 4 + 1] = Math.min(255, Math.round(acc[o + 1] * 255));
      data[i * 4 + 2] = Math.min(255, Math.round(acc[o + 2] * 255));
      data[i * 4 + 3] = 255;
    }
    map.needsUpdate = true;
    for (const m of [this.lampPoles, this.lampHeads, this.lampCaps]) {
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
  }

  private readonly turnM4 = new THREE.Matrix4();
  private readonly partM4 = new THREE.Matrix4();

  /**
   * Puts instance `index` of a path item's part: (ox, oy, oz) is the part's place in the unturned item around the
   * cell center (cx, cz); the whole item is turned `turn` quarter turns (same as `turnOffset`: +x towards +z).
   */
  private placePart(mesh: THREE.InstancedMesh, index: number, cx: number, cz: number, turn: number, ox: number, oy: number, oz: number): void {
    this.m4.makeTranslation(cx, 0, cz).multiply(this.turnM4.makeRotationY(-turn * (Math.PI / 2))).multiply(this.partM4.makeTranslation(ox, oy, oz));
    mesh.setMatrixAt(index, this.m4);
  }

  /** Like placePart, the part also turned about its own middle (rx round x, rz round z): smashed things. */
  private placeTilted(mesh: THREE.InstancedMesh, index: number, cx: number, cz: number, turn: number, ox: number, oy: number, oz: number, rx: number, rz: number): void {
    this.m4
      .makeTranslation(cx, 0, cz)
      .multiply(this.turnM4.makeRotationY(-turn * (Math.PI / 2)))
      .multiply(this.partM4.makeTranslation(ox, oy, oz))
      .multiply(this.turnM4.makeRotationFromEuler(this.tiltE.set(rx, 0, rz)));
    mesh.setMatrixAt(index, this.m4);
  }

  private readonly tiltE = new THREE.Euler();

  // ---------- vandalism: shards when something is smashed, sparkles when it is repaired ----------

  private readonly shards: { mesh: THREE.Mesh; v: THREE.Vector3; spin: THREE.Vector3; age: number }[] = [];
  private readonly shardGeo = new THREE.BoxGeometry(0.07, 0.03, 0.05);
  private readonly shardMats = new Map<number, THREE.MeshBasicMaterial>();
  private readonly sparkGeo = new THREE.OctahedronGeometry(0.05, 0);
  private readonly sparkMat = new THREE.MeshBasicMaterial({ color: 0xffe27a, transparent: true });
  private readonly sparks: { mesh: THREE.Mesh; v: THREE.Vector3; age: number }[] = [];

  /** Where on its cell a path item stands (world x, z). */
  private itemSpot(kind: PathItem, cell: number): [number, number] {
    const [ux, uz] = kind === 'bin' ? BIN_OFFSET : kind === 'lamp' ? [LAMP_OFFSET, LAMP_OFFSET] : [BENCH_OFFSET, 0];
    const [ox, oz] = turnOffset(ux, uz, this.world.itemTurn(kind, cell));
    return [(cell % GRID_SIZE) + 0.5 + ox, Math.floor(cell / GRID_SIZE) + 0.5 + oz];
  }

  /** Something smashed: splinters / bits of metal and glass fly up and fall, "💥" pops up. */
  private addShards(kind: PathItem, cell: number): void {
    const [x, z] = this.itemSpot(kind, cell);
    const colors = kind === 'bench' ? [0x9c6b3f, 0xc8955e, 0x6d4a2b] : kind === 'lamp' ? [0x2d3436, 0xffe27a, 0xbfe3f5] : [0x4a7a5a, 0x2d3436, 0xe8e8e8];
    const y = kind === 'lamp' ? 0.8 : 0.25;
    for (let i = 0; i < 16; i++) {
      const color = colors[i % colors.length];
      let mat = this.shardMats.get(color);
      if (!mat) this.shardMats.set(color, (mat = new THREE.MeshBasicMaterial({ color })));
      const mesh = new THREE.Mesh(this.shardGeo, mat);
      mesh.position.set(x, y, z);
      const a = Math.random() * Math.PI * 2;
      const sp = 0.8 + Math.random() * 1.4;
      this.scene.add(mesh);
      this.shards.push({ mesh, v: new THREE.Vector3(Math.cos(a) * sp, 1.6 + Math.random() * 1.8, Math.sin(a) * sp), spin: new THREE.Vector3(Math.random() * 12, Math.random() * 12, Math.random() * 12), age: 0 });
    }
    this.addPuff(x, z, 0.5);
    this.addTextPop(x, z, '💥', 'popup pop-bang');
  }

  /** Repaired: golden sparkles rise and "✨" pops up. */
  private addSparkles(cell: number): void {
    const x = (cell % GRID_SIZE) + 0.5;
    const z = Math.floor(cell / GRID_SIZE) + 0.5;
    for (let i = 0; i < 12; i++) {
      const mesh = new THREE.Mesh(this.sparkGeo, this.sparkMat);
      const a = (i / 12) * Math.PI * 2;
      mesh.position.set(x + Math.cos(a) * 0.3, 0.2, z + Math.sin(a) * 0.3);
      this.scene.add(mesh);
      this.sparks.push({ mesh, v: new THREE.Vector3(Math.cos(a) * 0.3, 0.9 + Math.random() * 0.6, Math.sin(a) * 0.3), age: 0 });
    }
    this.addTextPop(x, z, '✨', 'popup pop-fix');
  }

  private updateShards(dt: number): void {
    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i];
      s.age += dt;
      s.v.y -= 9 * dt;
      s.mesh.position.addScaledVector(s.v, dt);
      if (s.mesh.position.y < 0.06) {
        // Landed: lies there a moment, then fades by shrinking.
        s.mesh.position.y = 0.06;
        s.v.set(0, 0, 0);
      } else {
        s.mesh.rotation.x += s.spin.x * dt;
        s.mesh.rotation.y += s.spin.y * dt;
        s.mesh.rotation.z += s.spin.z * dt;
      }
      if (s.age > 1.2) s.mesh.scale.setScalar(Math.max(0, 1 - (s.age - 1.2) / 0.5));
      if (s.age > 1.7) {
        this.scene.remove(s.mesh);
        this.shards.splice(i, 1);
      }
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.age += dt;
      s.mesh.position.addScaledVector(s.v, dt);
      s.mesh.rotation.y += 6 * dt;
      s.mesh.scale.setScalar(Math.max(0, 1 - s.age / 1.1) * (1 + Math.sin(s.age * 20) * 0.3));
      if (s.age > 1.1) {
        this.scene.remove(s.mesh);
        this.sparks.splice(i, 1);
      }
    }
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
    let benches = 0;
    // Lifted ones are drawn under the finger instead (see setCellCarry).
    const carriedBin = this.carriedFrom('bin');
    const carriedBench = this.carriedFrom('bench');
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
      if (!w.litter[i] && !w.vomit[i] && !w.bins[i] && !w.benches[i]) continue;
      const x = (i % GRID_SIZE) + 0.5;
      const z = Math.floor(i / GRID_SIZE) + 0.5;
      for (let k = 0; k < w.litter[i]; k++) piece(x + (hash(i, k) - 0.5) * 0.75, z + (hash(i, k + 1) - 0.5) * 0.75, i, k);
      if (w.vomit[i]) {
        this.m4.makeTranslation(x + (hash(i, 9) - 0.5) * 0.3, 0.056, z + (hash(i, 10) - 0.5) * 0.3);
        this.vomitMesh.setMatrixAt(vomit++, this.m4);
      }
      if (w.bins[i] && i !== carriedBin) {
        // Bins stand in a corner of the path so guests can pass (which corner — the bin's turn).
        const turn = w.itemTurn('bin', i);
        const [ox, oz] = turnOffset(BIN_OFFSET[0], BIN_OFFSET[1], turn);
        const bx = x + ox;
        const bz = z + oz;
        this.itemCells.bin[bins] = i;
        if (w.isBroken('bin', i)) {
          // Kicked over: lying on its side, the lid off next to it, rubbish spilled out.
          this.placeTilted(this.binBodies, bins, x, z, turn, BIN_OFFSET[0] - 0.05, 0.1, BIN_OFFSET[1], 0, Math.PI / 2);
          this.placeTilted(this.binLids, bins, x, z, turn, BIN_OFFSET[0] - 0.2, 0.02, BIN_OFFSET[1] + 0.18, 0.25, 0.1);
          bins++;
          for (let k = 0; k < 3; k++) piece(bx - 0.15 + (hash(i, 50 + k) - 0.5) * 0.35, bz + (hash(i, 60 + k) - 0.5) * 0.35, i, 70 + k);
        } else {
          this.placePart(this.binBodies, bins, x, z, turn, BIN_OFFSET[0], 0.17, BIN_OFFSET[1]);
          this.placePart(this.binLids, bins, x, z, turn, BIN_OFFSET[0], 0.3, BIN_OFFSET[1]);
          bins++;
        }
        if (w.binFill[i] >= BIN_CAPACITY) for (let k = 0; k < 4; k++) piece(bx + (hash(i, 20 + k) - 0.5) * 0.4, bz + (hash(i, 30 + k) - 0.5) * 0.4, i, 40 + k);
      }
      if (w.benches[i] && i !== carriedBench) {
        // Bench along one side of the cell (unturned: the left one), facing the middle of the path.
        const turn = w.itemTurn('bench', i);
        this.itemCells.bench[benches] = i;
        this.placePart(this.benchLegs, benches, x, z, turn, BENCH_OFFSET, 0.11, 0);
        if (w.isBroken('bench', i)) {
          // Smashed: the seat broken and slanting down to one end, the backrest knocked off onto the ground.
          this.placeTilted(this.benchSeats, benches, x, z, turn, BENCH_OFFSET, BENCH_SEAT_Y - 0.06, 0, 0.32, 0.12);
          this.placeTilted(this.benchBacks, benches, x, z, turn, BENCH_OFFSET - 0.2, 0.03, 0.05, 0.15, -1.45);
        } else {
          this.placePart(this.benchSeats, benches, x, z, turn, BENCH_OFFSET, BENCH_SEAT_Y - 0.0175, 0);
          this.placePart(this.benchBacks, benches, x, z, turn, BENCH_OFFSET - 0.085, BENCH_SEAT_Y + 0.065, 0);
        }
        benches++;
      }
    }
    this.litterMesh.count = litter;
    this.vomitMesh.count = vomit;
    this.binBodies.count = bins;
    this.binLids.count = bins;
    for (const m of [this.benchSeats, this.benchBacks, this.benchLegs]) m.count = benches;
    for (const m of [this.litterMesh, this.vomitMesh, this.binBodies, this.binLids, this.benchSeats, this.benchBacks, this.benchLegs]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
    if (this.litterMesh.instanceColor) this.litterMesh.instanceColor.needsUpdate = true;
  }

  /** Set after the first sync: from then on new models are new buildings (they get the pop animation). */
  private modelsReady = false;
  private readonly puffs: { group: THREE.Group; age: number }[] = [];
  private readonly puffMat = new THREE.MeshBasicMaterial({ color: 0xfff6e6, transparent: true, opacity: 0.85, depthWrite: false });

  /** A ring of soft dust balls around a new building's footprint; they swell, rise and fade (updatePuffs). */
  private addPuff(x: number, z: number, size: number): void {
    const group = new THREE.Group();
    group.position.set(x, 0.1, z);
    const n = 10 + Math.round(size * 2);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.12 + Math.random() * 0.08, 10, 8), this.puffMat);
      ball.position.set(Math.cos(a) * size * 0.5, 0, Math.sin(a) * size * 0.5);
      ball.userData.dir = new THREE.Vector3(Math.cos(a), 0.4 + Math.random() * 0.4, Math.sin(a));
      group.add(ball);
    }
    this.scene.add(group);
    this.puffs.push({ group, age: 0 });
  }

  private updatePuffs(dt: number): void {
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dt;
      const k = p.age / 0.8;
      if (k >= 1) {
        this.scene.remove(p.group);
        for (const c of p.group.children) (c as THREE.Mesh).geometry.dispose();
        this.puffs.splice(i, 1);
        continue;
      }
      for (const c of p.group.children) {
        c.position.addScaledVector(c.userData.dir as THREE.Vector3, dt * 0.9);
        c.scale.setScalar(1 + k * 1.2);
      }
      // All puffs share one material: fade by the youngest one's age is good enough.
      this.puffMat.opacity = 0.85 * (1 - k);
    }
  }

  private syncModels(): void {
    for (const [id, m] of this.models) {
      if (this.world.buildings.has(id)) continue;
      const p = this.placed.get(id)!;
      this.scene.remove(p.pivot);
      if (p.arrow) this.scene.remove(p.arrow);
      if (p.exitArrow) this.scene.remove(p.exitArrow);
      p.badge?.remove();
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
        const top = b.def.category === 'ride' ? new THREE.Box3().setFromObject(m.object).max.y : -1;
        const f0 = footprint(b.def, b.rot);
        pivot.position.set(b.x + f0.w / 2, 0, b.y + f0.h / 2);
        pivot.rotation.y = -b.rot * (Math.PI / 2);
        // Buildings that appear after the park has loaded were just built: they pop up with a puff of dust.
        const pop = this.modelsReady ? 0 : 1;
        if (!pop) {
          pivot.scale.setScalar(0.01);
          this.addPuff(pivot.position.x, pivot.position.z, Math.max(f0.w, f0.h));
        }
        p = { pivot, arrow, exitArrow, top, badge: null, goal: pivot.position.clone(), goalRot: pivot.rotation.y, pop, lift: 0, liftVel: 0, liftGoal: 0 };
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
        const ok = this.world.entranceWorks(b.def, e.x, e.y);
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
    u.lineWidth.value = (this.rig.viewSize / this.renderer.domElement.height) * 1.5;
  }

  /** Eases buildings to their goals: follows the finger, flies back, bounces when lifted and dropped. */
  private animatePlaced(dt: number, time: number): void {
    const k = 1 - Math.exp(-dt * 20);
    for (const [id, p] of this.placed) {
      const pos = p.pivot.position;
      if (p.pop < 1) {
        // Springy pop: overshoots a little and settles (easeOutBack).
        p.pop = Math.min(1, p.pop + dt * 2.2);
        const c = 2.2;
        const x = p.pop - 1;
        p.pivot.scale.setScalar(Math.max(0.01, 1 + (c + 1) * x * x * x + c * x * x));
        p.pivot.updateMatrixWorld(true);
      }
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

  /**
   * A 🔧 badge hangs over every broken ride: red and pulsing while it waits for a mechanic, yellow with a progress
   * bar while a mechanic repairs it.
   */
  private updateBadges(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    for (const [id, p] of this.placed) {
      if (p.top < 0) continue;
      const broken = this.world.buildings.get(id)?.phase === 'broken';
      if (!broken) {
        if (p.badge) p.badge.hidden = true;
        continue;
      }
      if (!p.badge) {
        p.badge = document.createElement('div');
        p.badge.className = 'ride-badge';
        p.badge.innerHTML = '<span class="ride-badge-icon">🔧</span><i class="ride-badge-bar"><b></b></i>';
        this.popupLayer.appendChild(p.badge);
      }
      const mech = this.sim.workers.find((m) => m.kind === 'mechanic' && m.job === id && m.work > 0);
      p.badge.hidden = false;
      p.badge.classList.toggle('repairing', !!mech);
      if (mech) (p.badge.querySelector('b') as HTMLElement).style.width = `${Math.round((1 - mech.work / REPAIR_TIME) * 100)}%`;
      this.badgePos.set(p.pivot.position.x, p.top + p.lift + 0.3, p.pivot.position.z).project(this.rig.camera);
      const x = Math.round(((this.badgePos.x + 1) / 2) * w);
      const y = Math.round(((1 - this.badgePos.y) / 2) * h);
      p.badge.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    }
  }

  private readonly badgePos = new THREE.Vector3();

  // ---------- selected guest: marker over the head, camera follow, picking by tap ----------

  /** Guest shown in the guest window (a marker hangs over them), or null; `followGuest` = the camera follows. */
  selectedGuest: number | null = null;
  followGuest = false;
  /** Worker shown in the worker window (the same marker), or null; the camera may follow them too. */
  selectedWorker: number | null = null;
  private marker: HTMLElement | null = null;

  private updateGuestMarker(dt: number, time: number): void {
    const g = this.selectedGuest !== null ? this.sim.guest(this.selectedGuest) : undefined;
    const w = !g && this.selectedWorker !== null ? this.sim.workers.find((o) => o.id === this.selectedWorker) : undefined;
    let visible = !!g && this.crowd.headOf(g, time, this.headPos);
    if (w) {
      this.crowd.workerHead(w, time, this.headPos);
      visible = true;
    }
    if (!this.marker) {
      this.marker = document.createElement('div');
      this.marker.className = 'guest-marker';
      this.marker.textContent = '▼';
      this.popupLayer.appendChild(this.marker);
    }
    this.marker.hidden = !visible;
    if ((!g && !w) || !visible) return;
    if (this.followGuest) {
      // Ease the camera towards the guest.
      const k = 1 - Math.exp(-dt * 6);
      this.rig.target.x += (this.headPos.x - this.rig.target.x) * k;
      this.rig.target.z += (this.headPos.z - this.rig.target.z) * k;
    }
    this.headPos.y += 0.12 + Math.abs(Math.sin(time * 4)) * 0.08;
    this.headPos.project(this.rig.camera);
    const x = Math.round(((this.headPos.x + 1) / 2) * this.container.clientWidth);
    const y = Math.round(((1 - this.headPos.y) / 2) * this.container.clientHeight);
    this.marker.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
  }

  /** The guest drawn nearest to a screen point (within a finger's reach), or null. */
  /**
   * The building whose model is under the screen position (a ray against the models, nearest hit), or null.
   * Tall buildings stand over cells behind them on screen: picking by the ground cell would miss a tap on a roof.
   */
  pickBuilding(clientX: number, clientY: number): Building | null {
    const r = this.canvas.getBoundingClientRect();
    this.ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.rig.camera);
    let best: Building | null = null;
    let bestD = Infinity;
    for (const [id, m] of this.models) {
      const b = this.world.buildings.get(id);
      if (!b || !m.object.visible) continue;
      const hit = this.raycaster.intersectObject(m.object, true)[0];
      if (hit && hit.distance < bestD) {
        bestD = hit.distance;
        best = b;
      }
    }
    return best;
  }

  /** The worker drawn nearest the screen position, within `radius` px, or null. */
  pickWorker(clientX: number, clientY: number, radius = PICK_RADIUS): Worker | null {
    const rect = this.container.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const p = new THREE.Vector3();
    let best: Worker | null = null;
    let bestD = radius * radius;
    for (const w of this.sim.workers) {
      this.crowd.workerHead(w, this.lastTime, p);
      p.y *= 0.55;
      p.project(this.rig.camera);
      const dx = ((p.x + 1) / 2) * this.container.clientWidth - px;
      const dy = ((1 - p.y) / 2) * this.container.clientHeight - py;
      if (dx * dx + dy * dy < bestD) {
        bestD = dx * dx + dy * dy;
        best = w;
      }
    }
    return best;
  }

  /** The guest drawn nearest the screen position, within `radius` px (a finger's slack), or null. */
  pickGuest(clientX: number, clientY: number, radius = PICK_RADIUS): Guest | null {
    const rect = this.container.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const time = this.lastTime;
    let best: Guest | null = null;
    let bestD = radius * radius;
    const p = new THREE.Vector3();
    for (const g of this.sim.guests) {
      if (g.state === 'departing' || g.state === 'gone' || !this.crowd.headOf(g, time, p)) continue;
      // Aim at the middle of the body: between the head point and the feet.
      p.y *= 0.55;
      p.project(this.rig.camera);
      const dx = ((p.x + 1) / 2) * w - px;
      const dy = ((1 - p.y) / 2) * h - py;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = g;
      }
    }
    return best;
  }

  /** Emote bubbles over guests' heads: pop up, follow the guest, fade out. */
  private readonly emoteBubbles: { el: HTMLElement; guest: number; age: number }[] = [];
  private readonly headPos = new THREE.Vector3();

  private addEmote(guest: number, emote: Emote): void {
    // The setting: none, all, or (default) only the thoughts that ask the player to do something.
    const mode = this.world.bubbles;
    if (mode === 'off' || (mode === 'important' && !IMPORTANT_EMOTES.has(emote))) return;
    // A guest shows one bubble at a time; too many at once would hide the park.
    const same = this.emoteBubbles.findIndex((b) => b.guest === guest);
    if (same >= 0) this.emoteBubbles.splice(same, 1)[0].el.remove();
    if (this.emoteBubbles.length >= MAX_EMOTES) this.emoteBubbles.shift()!.el.remove();
    const el = document.createElement('div');
    el.className = `emote emote-${EMOTE_MOOD[emote]}`;
    el.textContent = EMOTE_ICON[emote];
    this.popupLayer.appendChild(el);
    this.emoteBubbles.push({ el, guest, age: 0 });
  }

  private updateEmotes(dt: number, time: number): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    for (let i = this.emoteBubbles.length - 1; i >= 0; i--) {
      const b = this.emoteBubbles[i];
      b.age += dt;
      const g = this.sim.guest(b.guest);
      if (b.age > EMOTE_LIFE || !g || !this.crowd.headOf(g, time, this.headPos)) {
        b.el.remove();
        this.emoteBubbles.splice(i, 1);
        continue;
      }
      this.headPos.project(this.rig.camera);
      const x = Math.round(((this.headPos.x + 1) / 2) * w);
      const y = Math.round(((1 - this.headPos.y) / 2) * h);
      // Pop in with a small overshoot, fade out at the end.
      const s = b.age < 0.15 ? 0.4 + (b.age / 0.15) * 0.75 : b.age < 0.25 ? 1.15 - ((b.age - 0.15) / 0.1) * 0.15 : 1;
      b.el.style.transform = `translate(${x}px, ${y - b.age * 6}px) translate(-50%, -100%) scale(${s.toFixed(2)})`;
      b.el.style.opacity = String(Math.min(1, (EMOTE_LIFE - b.age) * 3));
    }
  }

  private addPopup(x: number, z: number, amount: number): void {
    this.addTextPop(x, z, `+${amount} $`, 'popup', 1.6);
  }

  /** A floating text over a map point (money, "💥", "✨"). */
  private addTextPop(x: number, z: number, text: string, cls: string, y = 1.0): void {
    if (this.popups.length > 40) this.popups.shift()?.el.remove();
    const el = document.createElement('div');
    el.className = cls;
    el.textContent = text;
    this.popupLayer.appendChild(el);
    this.popups.push({ el, pos: new THREE.Vector3(x, y, z), age: 0 });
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

/** Seeded random for textures: the same picture every time. */
function seeded(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

/**
 * Grass, painted: a juicy but soft green tile (4×4 cells) with gentle light/dark patches, fine little tufts and a few
 * tiny flowers; repeated over the island. No cell pattern — the build grid draws cells when needed.
 */
function makeGroundTexture(): THREE.Texture {
  const size = GRASS_TILE_PX;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rnd = seeded(12345);
  ctx.fillStyle = '#7fb24f';
  ctx.fillRect(0, 0, size, size);
  // Soft patches, drawn wrapped around the edges so the tile repeats without seams.
  const wrapped = (x: number, y: number, r: number, draw: (x: number, y: number) => void) => {
    for (const dx of [-size, 0, size]) for (const dy of [-size, 0, size]) if (x + dx > -r && x + dx < size + r && y + dy > -r && y + dy < size + r) draw(x + dx, y + dy);
  };
  for (let i = 0; i < 60; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 40 + rnd() * 90;
    const light = rnd() < 0.5;
    wrapped(x, y, r, (cx, cy) => {
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, light ? 'rgba(150, 196, 96, 0.16)' : 'rgba(98, 146, 62, 0.14)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    });
  }
  // Fine tufts: short curved blades, darker and lighter.
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const h = 3 + rnd() * 4;
    ctx.strokeStyle = rnd() < 0.55 ? 'rgba(96, 140, 60, 0.28)' : 'rgba(166, 204, 108, 0.28)';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + (rnd() - 0.5) * 3, y - h * 0.6, x + (rnd() - 0.5) * 4, y - h);
    ctx.stroke();
  }
  // A few tiny flowers.
  const flowers = ['#fff7e6', '#ffe27a', '#ffb3c7'];
  for (let i = 0; i < 10; i++) {
    const x = 6 + rnd() * (size - 12);
    const y = 6 + rnd() * (size - 12);
    ctx.fillStyle = flowers[Math.floor(rnd() * flowers.length)];
    for (const [dx, dy] of [[0, -2.2], [2.2, 0], [0, 2.2], [-2.2, 0]]) {
      ctx.beginPath();
      ctx.arc(x + dx, y + dy, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#f2b33d';
    ctx.beginPath();
    ctx.arc(x, y, 1.4, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = paintedTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(GRID_SIZE / GRASS_TILE, GRID_SIZE / GRASS_TILE);
  return tex;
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

/**
 * Queue tile: light grey-blue square paving (cool, so lines stand out from the warm cobbled paths), with soft
 * rounded edges on every slab and a light top highlight.
 */
function makeQueueTexture(): THREE.Texture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const rnd = seeded(99);
  ctx.fillStyle = '#9ea9b4';
  ctx.fillRect(0, 0, S, S);
  const n = 2;
  const t = S / n;
  const tones = ['#d9e0e6', '#d2dae1', '#dfe5ea', '#cdd6de'];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = i * t + 3;
      const y = j * t + 3;
      ctx.fillStyle = 'rgba(80, 95, 110, 0.3)';
      ctx.beginPath();
      ctx.roundRect(x + 1, y + 2, t - 6, t - 6, 8);
      ctx.fill();
      ctx.fillStyle = tones[Math.floor(rnd() * tones.length)];
      ctx.beginPath();
      ctx.roundRect(x, y, t - 6, t - 6, 8);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.beginPath();
      ctx.roundRect(x + 5, y + 4, t - 16, 4, 2);
      ctx.fill();
    }
  }
  return paintedTexture(canvas);
}

/** The park's name on the hanging gate sign: dark teal letters on cream inside a wooden frame, a wave line below. */
function makeSignTexture(name: string): THREE.Texture {
  const W = 512;
  const H = Math.round((W * SIGN_H) / SIGN_W);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#8a5a35';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#efe6cc';
  ctx.fillRect(10, 10, W - 20, H - 20);
  ctx.fillStyle = '#2c5a60';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = 64;
  do ctx.font = `900 ${size--}px "Arial Black", Impact, system-ui, sans-serif`;
  while (ctx.measureText(name).width > W - 60 && size > 20);
  ctx.fillText(name, W / 2, H / 2 - 6);
  // A small wave under the name: it's an island.
  ctx.strokeStyle = '#5b8ea6';
  ctx.lineWidth = 5;
  ctx.beginPath();
  for (let x = 120; x <= W - 120; x += 4) {
    const y = H - 24 + Math.sin((x - 120) / 14) * 4;
    if (x === 120) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Water: friendly blue with soft lighter ripples; tiled over the sea, scrolled slowly every frame. */
function makeWaterTexture(): THREE.Texture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const rnd = seeded(4242);
  ctx.fillStyle = '#58a9cc';
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 40; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 10 + rnd() * 24;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rnd() < 0.5 ? 'rgba(120, 196, 226, 0.4)' : 'rgba(64, 150, 192, 0.35)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  ctx.strokeStyle = 'rgba(214, 240, 250, 0.4)';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  for (let i = 0; i < 7; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const w = 8 + rnd() * 14;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + w / 2, y - 3, x + w, y);
    ctx.stroke();
  }
  const tex = paintedTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  // UVs are world units (the sea is a shape in world coordinates): one tile per 4 units.
  tex.repeat.set(0.25, 0.25);
  return tex;
}

/**
 * Path tile: warm cobblestones — rounded stones with a light top edge and soft shadow, in sandy mortar. Stones line
 * up across tile borders, so neighbouring tiles read as one street. `repeat` tiles it over a bigger surface.
 */
function makePathTexture(repeatX = 1, repeatY = 1): THREE.Texture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const rnd = seeded(7);
  ctx.fillStyle = '#b49b77';
  ctx.fillRect(0, 0, S, S);
  const rows = 4;
  const rh = S / rows;
  const tones = ['#e6d2a8', '#dcc59a', '#eddcb6', '#d6bd91', '#e2c9a0'];
  for (let r = 0; r < rows; r++) {
    const offset = r % 2 ? rh / 2 : 0;
    for (let c = -1; c < rows; c++) {
      const x = c * rh + offset + 2;
      const y = r * rh + 2;
      const w = rh - 4;
      const h = rh - 4;
      ctx.fillStyle = 'rgba(90, 70, 45, 0.35)';
      ctx.beginPath();
      ctx.roundRect(x + 1, y + 2, w, h, 9);
      ctx.fill();
      ctx.fillStyle = tones[Math.floor(rnd() * tones.length)];
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 9);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 248, 230, 0.45)';
      ctx.beginPath();
      ctx.roundRect(x + 4, y + 3, w - 8, 4, 2);
      ctx.fill();
    }
  }
  const tex = paintedTexture(canvas);
  if (repeatX !== 1 || repeatY !== 1) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
  }
  return tex;
}

/**
 * Asphalt tile: smooth mid grey (darker than the sandy cobbles, still soft — art-style.md) with quiet grit, a few
 * slightly darker patches. No joints, so a stretch of asphalt reads as one road.
 */
function makeAsphaltTexture(): THREE.Texture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const rnd = seeded(31);
  ctx.fillStyle = '#8c8f94';
  ctx.fillRect(0, 0, S, S);
  // Soft patches, wrapped round the edges so tiles join without seams.
  for (let i = 0; i < 10; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 14 + rnd() * 26;
    for (const dx of [-S, 0, S]) {
      for (const dy of [-S, 0, S]) {
        const g = ctx.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
        g.addColorStop(0, rnd() < 0.5 ? 'rgba(120, 123, 129, 0.35)' : 'rgba(156, 159, 164, 0.3)');
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(x + dx - r, y + dy - r, r * 2, r * 2);
      }
    }
  }
  // Fine grit: tiny light and dark specks (a few % off the base, quiet).
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(170, 173, 178, 0.55)' : 'rgba(110, 113, 118, 0.55)';
    ctx.fillRect(Math.floor(rnd() * S), Math.floor(rnd() * S), 1.5, 1.5);
  }
  return paintedTexture(canvas);
}

/**
 * Brick path tile: muted terracotta bricks in running bond with soft mortar, a light top edge on each brick. Rows
 * line up across tile borders.
 */
function makeBricksTexture(): THREE.Texture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const rnd = seeded(57);
  ctx.fillStyle = '#9c7464';
  ctx.fillRect(0, 0, S, S);
  const rows = 6;
  const rh = S / rows;
  const bw = S / 3;
  const tones = ['#c98d73', '#c08268', '#d1987e', '#bb7d64', '#c78a70'];
  for (let r = 0; r < rows; r++) {
    const offset = r % 2 ? bw / 2 : 0;
    for (let c = -1; c < 3; c++) {
      const x = c * bw + offset + 2;
      const y = r * rh + 2;
      const w = bw - 4;
      const h = rh - 4;
      ctx.fillStyle = 'rgba(80, 45, 35, 0.3)';
      ctx.beginPath();
      ctx.roundRect(x + 1, y + 1.5, w, h, 4);
      ctx.fill();
      ctx.fillStyle = tones[Math.floor(rnd() * tones.length)];
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 4);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 232, 215, 0.35)';
      ctx.fillRect(x + 4, y + 2, w - 8, 2.5);
    }
  }
  return paintedTexture(canvas);
}

/** Smooth painted texture: mipmapped and filtered (the game no longer uses pixel-art rendering). */
function paintedTexture(canvas: HTMLCanvasElement): THREE.Texture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

