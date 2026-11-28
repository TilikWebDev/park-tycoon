import * as THREE from 'three';

/** Number of fixed view directions; each rotation turns the park by 360 / VIEW_STEPS degrees. */
export const VIEW_STEPS = 8;
const STEP = (Math.PI * 2) / VIEW_STEPS;
/** Camera tilt: 30° gives the classic 2:1 "isometric" pixel-art look. */
const ELEVATION = Math.PI / 6;

/**
 * Orthographic camera looking at a ground target from a fixed tilt.
 * Rotation snaps to 45° steps (animated); zoom = how many world units fit vertically.
 */
export class CameraRig {
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 600);
  readonly target = new THREE.Vector3();
  /** World units visible vertically. */
  viewSize = 26;
  readonly minViewSize = 8;
  readonly maxViewSize = 120;
  aspect = 1;

  /** 0..VIEW_STEPS-1, the current view direction. */
  direction = 1;
  private azimuth = STEP;
  private targetAzimuth = STEP;

  constructor(private readonly worldSize: number) {}

  /** Advances the rotation animation and updates the camera. */
  update(dt = 0): void {
    const diff = this.targetAzimuth - this.azimuth;
    this.azimuth = Math.abs(diff) < 0.001 ? this.targetAzimuth : this.azimuth + diff * Math.min(1, dt * 14);

    const cosE = Math.cos(ELEVATION);
    const d = 200;
    this.camera.position.set(
      this.target.x + Math.sin(this.azimuth) * cosE * d,
      this.target.y + Math.sin(ELEVATION) * d,
      this.target.z + Math.cos(this.azimuth) * cosE * d,
    );
    this.camera.lookAt(this.target);
    const h = this.viewSize / 2;
    this.camera.left = -h * this.aspect;
    this.camera.right = h * this.aspect;
    this.camera.top = h;
    this.camera.bottom = -h;
    this.camera.updateProjectionMatrix();
  }

  /** Turns the view by 45° (dir = 1 clockwise, -1 counter-clockwise). */
  rotateStep(dir: 1 | -1): void {
    this.direction = (this.direction + dir + VIEW_STEPS) % VIEW_STEPS;
    this.targetAzimuth += dir * STEP;
  }

  zoomBy(factor: number): void {
    this.viewSize = THREE.MathUtils.clamp(this.viewSize * factor, this.minViewSize, this.maxViewSize);
  }

  /** Moves the target in the camera's ground frame: `right` along the screen x, `forward` up the screen. */
  panLocal(right: number, forward: number): void {
    const s = Math.sin(this.azimuth);
    const c = Math.cos(this.azimuth);
    this.target.x += c * right - s * forward;
    this.target.z += -s * right - c * forward;
    this.clamp();
  }

  clamp(): void {
    this.target.x = THREE.MathUtils.clamp(this.target.x, 0, this.worldSize);
    this.target.z = THREE.MathUtils.clamp(this.target.z, 0, this.worldSize);
  }
}
