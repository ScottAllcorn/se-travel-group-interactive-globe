import * as THREE from "three";

const TAP_PX = 6;
const MAX_PINCH_STEP = 0.14;
const VELOCITY_WINDOW_MS = 90;
const MAX_SPEED_PX_MS = 1.6;
const INERTIA_DECAY_MS = 110;
const INERTIA_STOP_PX_MS = 0.015;
const ALIGN_STEPS = 5;

type PointerSample = {
  x: number;
  y: number;
  t: number;
};

type ActivePointer = {
  id: number;
  x: number;
  y: number;
};

export type GestureHost = {
  canvas: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera;
  minDistance: () => number;
  maxDistance: () => number;
  onCameraChange: () => void;
};

function clientToNdc(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const width = rect.width || 1;
  const height = rect.height || 1;
  return {
    x: ((clientX - rect.left) / width) * 2 - 1,
    y: -((clientY - rect.top) / height) * 2 + 1,
  };
}

export function hitGlobeAt(
  camera: THREE.PerspectiveCamera,
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): THREE.Vector3 | null {
  const ndc = clientToNdc(canvas, clientX, clientY);
  const origin = camera.position.clone();
  const target = new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(camera);
  const direction = target.sub(origin).normalize();
  const b = origin.dot(direction);
  const c = origin.dot(origin) - 1;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < 0) return null;
  return origin.add(direction.multiplyScalar(t));
}

export function projectWorld(
  camera: THREE.PerspectiveCamera,
  canvas: HTMLCanvasElement,
  point: THREE.Vector3,
): { x: number; y: number } | null {
  const projected = point.clone().project(camera);
  if (projected.z > 1) return null;
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.left + ((projected.x + 1) / 2) * rect.width,
    y: rect.top + ((1 - projected.y) / 2) * rect.height,
  };
}

export class GlobeGestures {
  private readonly host: GestureHost;
  private readonly pointers = new Map<number, ActivePointer>();
  private readonly samples: PointerSample[] = [];
  private mode: "idle" | "pending" | "drag" | "pinch" = "idle";
  private grab: THREE.Vector3 | null = null;
  private startX = 0;
  private startY = 0;
  private pinchDistance = 0;
  private pinchCameraDistance = 0;
  private pinchTarget: number | null = null;
  private pinchMid: { x: number; y: number } | null = null;
  private pinchGrab: THREE.Vector3 | null = null;
  private inertiaX = 0;
  private inertiaY = 0;
  private inertiaGrab: THREE.Vector3 | null = null;
  private lastInertiaAt = 0;
  private lastX = 0;
  private lastY = 0;
  private moved = false;

  constructor(host: GestureHost) {
    this.host = host;
    const canvas = host.canvas;
    canvas.style.touchAction = "none";
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("touchstart", this.preventTouch, { passive: false });
    canvas.addEventListener("touchmove", this.preventTouch, { passive: false });
    canvas.addEventListener("contextmenu", this.preventTouch);
  }

  get busy(): boolean {
    return this.mode !== "idle" || this.inertiaActive;
  }

  get inertiaActive(): boolean {
    return Math.hypot(this.inertiaX, this.inertiaY) > INERTIA_STOP_PX_MS;
  }

  stopInertia(): void {
    this.inertiaX = 0;
    this.inertiaY = 0;
    this.inertiaGrab = null;
  }

  update(now: number): void {
    if (this.pinchTarget != null) {
      this.easePinch();
      if (this.mode === "pinch" && this.pinchGrab && this.pinchMid) {
        this.alignGrab(this.pinchGrab, this.pinchMid.x, this.pinchMid.y);
      }
      if (
        this.mode !== "pinch" &&
        Math.abs(this.host.camera.position.length() - this.pinchTarget) < 0.0004
      ) {
        this.pinchTarget = null;
        this.pinchMid = null;
      }
    }
    if (!this.inertiaActive || this.mode !== "idle") return;
    const dt = Math.min(32, Math.max(0, now - this.lastInertiaAt));
    this.lastInertiaAt = now;
    if (dt <= 0) return;
    const dx = this.inertiaX * dt;
    const dy = this.inertiaY * dt;
    this.dragBy(dx, dy, this.inertiaGrab);
    const decay = Math.exp(-dt / INERTIA_DECAY_MS);
    this.inertiaX *= decay;
    this.inertiaY *= decay;
    if (!this.inertiaActive) this.stopInertia();
  }

  dispose(): void {
    const canvas = this.host.canvas;
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointercancel", this.onPointerUp);
    canvas.removeEventListener("wheel", this.onWheel);
    canvas.removeEventListener("touchstart", this.preventTouch);
    canvas.removeEventListener("touchmove", this.preventTouch);
    canvas.removeEventListener("contextmenu", this.preventTouch);
    this.pointers.clear();
    this.stopInertia();
  }

  private preventTouch = (event: Event): void => {
    event.preventDefault();
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    this.stopInertia();
    this.pinchTarget = null;
    this.pinchMid = null;
    this.host.canvas.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    });
    if (this.pointers.size >= 2) {
      this.beginPinch();
      return;
    }
    this.mode = "pending";
    this.moved = false;
    this.startX = event.clientX;
    this.startY = event.clientY;
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    this.grab = this.pick(event.clientX, event.clientY);
    this.samples.length = 0;
    this.samples.push({ x: event.clientX, y: event.clientY, t: event.timeStamp });
  };

  private onPointerMove = (event: PointerEvent): void => {
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer) return;
    event.preventDefault();
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (this.pointers.size >= 2 || this.mode === "pinch") {
      this.updatePinch();
      return;
    }
    const travel = Math.hypot(event.clientX - this.startX, event.clientY - this.startY);
    if (this.mode === "pending" && travel < TAP_PX) return;
    this.mode = "drag";
    this.moved = true;
    this.alignGrab(this.grab, event.clientX, event.clientY);
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    this.samples.push({ x: event.clientX, y: event.clientY, t: event.timeStamp });
    this.trimSamples(event.timeStamp);
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.delete(event.pointerId);
    if (this.host.canvas.hasPointerCapture(event.pointerId)) {
      this.host.canvas.releasePointerCapture(event.pointerId);
    }
    if (this.pointers.size >= 2) {
      this.beginPinch();
      return;
    }
    if (this.pointers.size === 1) {
      const remaining = [...this.pointers.values()][0];
      this.mode = "drag";
      this.moved = true;
      this.startX = remaining.x;
      this.startY = remaining.y;
      this.lastX = remaining.x;
      this.lastY = remaining.y;
      this.grab = this.pick(remaining.x, remaining.y);
      this.samples.length = 0;
      this.samples.push({ x: remaining.x, y: remaining.y, t: event.timeStamp });
      this.pinchGrab = null;
      this.pinchTarget = null;
      this.pinchMid = null;
      return;
    }
    const wasDrag = this.mode === "drag" && this.moved;
    this.mode = "idle";
    this.pinchGrab = null;
    this.pinchMid = null;
    if (!wasDrag) {
      this.grab = null;
      this.samples.length = 0;
      return;
    }
    this.beginInertia(event.timeStamp);
    this.grab = null;
  };

  private onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.stopInertia();
    this.pinchTarget = null;
    const grab = this.pick(event.clientX, event.clientY);
    const factor = Math.exp(event.deltaY * 0.0015);
    this.setDistance(this.host.camera.position.length() * factor);
    if (grab) this.alignGrab(grab, event.clientX, event.clientY);
    this.host.onCameraChange();
  };

  private beginPinch(): void {
    const points = [...this.pointers.values()];
    if (points.length < 2) return;
    const mid = midpoint(points[0], points[1]);
    this.mode = "pinch";
    this.moved = true;
    this.stopInertia();
    this.pinchDistance = Math.max(1, distance(points[0], points[1]));
    this.pinchCameraDistance = this.host.camera.position.length();
    this.pinchTarget = this.pinchCameraDistance;
    this.pinchMid = mid;
    this.pinchGrab = this.pick(mid.x, mid.y);
    this.grab = null;
    this.samples.length = 0;
  }

  private updatePinch(): void {
    const points = [...this.pointers.values()];
    if (points.length < 2) return;
    if (this.mode !== "pinch" || this.pinchDistance <= 0) this.beginPinch();
    const mid = midpoint(points[0], points[1]);
    const fingerDistance = Math.max(1, distance(points[0], points[1]));
    this.pinchMid = mid;
    this.pinchTarget = this.clampDistance(
      this.pinchCameraDistance * (this.pinchDistance / fingerDistance),
    );
    this.easePinch();
    if (this.pinchGrab) this.alignGrab(this.pinchGrab, mid.x, mid.y);
    this.host.onCameraChange();
  }

  private easePinch(): void {
    if (this.pinchTarget == null) return;
    const current = this.host.camera.position.length();
    const min = current * (1 - MAX_PINCH_STEP);
    const max = current * (1 + MAX_PINCH_STEP);
    const next = Math.min(max, Math.max(min, this.pinchTarget));
    if (Math.abs(next - current) < 1e-6) return;
    this.setDistance(next);
    this.host.onCameraChange();
  }

  private clampDistance(distance: number): number {
    return Math.min(this.host.maxDistance(), Math.max(this.host.minDistance(), distance));
  }

  private beginInertia(now: number): void {
    this.trimSamples(now);
    if (this.samples.length < 2) {
      this.stopInertia();
      return;
    }
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const dt = last.t - first.t;
    if (dt < 16) {
      this.stopInertia();
      return;
    }
    let vx = (last.x - first.x) / dt;
    let vy = (last.y - first.y) / dt;
    const speed = Math.hypot(vx, vy);
    if (speed > MAX_SPEED_PX_MS) {
      vx *= MAX_SPEED_PX_MS / speed;
      vy *= MAX_SPEED_PX_MS / speed;
    }
    this.inertiaX = vx;
    this.inertiaY = vy;
    this.inertiaGrab = this.pick(last.x, last.y);
    this.lastInertiaAt = performance.now();
    this.samples.length = 0;
  }

  private trimSamples(now: number): void {
    while (this.samples.length > 2 && now - this.samples[0].t > VELOCITY_WINDOW_MS) {
      this.samples.shift();
    }
  }

  private dragBy(dx: number, dy: number, grab: THREE.Vector3 | null): void {
    if (grab) {
      const projected = projectWorld(this.host.camera, this.host.canvas, grab);
      if (projected) {
        this.alignGrab(grab, projected.x + dx, projected.y + dy);
        return;
      }
    }
    this.rotateByPixels(dx, dy);
  }

  private alignGrab(grab: THREE.Vector3 | null, clientX: number, clientY: number): void {
    if (!grab) {
      this.rotateToward(clientX, clientY);
      return;
    }
    const camera = this.host.camera;
    for (let step = 0; step < ALIGN_STEPS; step += 1) {
      camera.updateMatrixWorld();
      const hit = this.pick(clientX, clientY);
      if (!hit) {
        this.rotateToward(clientX, clientY);
        return;
      }
      if (hit.distanceToSquared(grab) < 1e-10) break;
      const rotation = new THREE.Quaternion().setFromUnitVectors(hit.clone().normalize(), grab.clone().normalize());
      camera.position.applyQuaternion(rotation);
      camera.up.set(0, 1, 0);
      camera.lookAt(0, 0, 0);
    }
    camera.updateMatrixWorld();
    this.host.onCameraChange();
  }

  private rotateToward(clientX: number, clientY: number): void {
    this.rotateByPixels(clientX - this.lastX, clientY - this.lastY);
    this.lastX = clientX;
    this.lastY = clientY;
  }

  private rotateByPixels(dx: number, dy: number): void {
    const camera = this.host.camera;
    const canvas = this.host.canvas;
    const height = canvas.clientHeight || 1;
    const distance = camera.position.length();
    const altitude = Math.max(distance - 1, 0.012);
    const fov = THREE.MathUtils.degToRad(camera.fov);
    const worldPerPixel = (2 * altitude * Math.tan(fov / 2)) / height;
    const yaw = Math.atan2(dx * worldPerPixel, Math.max(altitude, 0.012));
    const pitch = Math.atan2(dy * worldPerPixel, Math.max(altitude, 0.012));
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
    const rotation = new THREE.Quaternion()
      .setFromAxisAngle(up, yaw)
      .multiply(new THREE.Quaternion().setFromAxisAngle(right, pitch));
    camera.position.applyQuaternion(rotation);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    this.host.onCameraChange();
  }

  private setDistance(distance: number): void {
    const camera = this.host.camera;
    const next = Math.min(this.host.maxDistance(), Math.max(this.host.minDistance(), distance));
    if (camera.position.lengthSq() === 0) return;
    camera.position.setLength(next);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
  }

  private pick(clientX: number, clientY: number): THREE.Vector3 | null {
    this.host.camera.updateMatrixWorld();
    return hitGlobeAt(this.host.camera, this.host.canvas, clientX, clientY);
  }
}

function midpoint(a: ActivePointer, b: ActivePointer): { x: number; y: number } {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distance(a: ActivePointer, b: ActivePointer): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
