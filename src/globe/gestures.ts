import * as THREE from "three";

const TAP_PX = 6;
const VELOCITY_WINDOW_MS = 90;
const GLOBE_RADIUS = 1;
const WHEEL_NOTCH_PX = 100;
const WHEEL_LINE_PX = 16;
const ZOOM_EASE_MS = 160;
const FAR_NOTCH_DROP = 0.252;
const CRUISE_NOTCH_DROP = 0.122;
const CRUISE_END_DROP = 0.116;
const CLOSE_NOTCH_DROP = 0.05;
const OVERVIEW_ALTITUDE = 0.087;
const CRUISE_ALTITUDE = 0.068;
const FULL_IMAGERY_ALTITUDE = 0.0195;
const FAR_PINCH_EXPONENT = 1;
const CLOSE_PINCH_EXPONENT = 0.42;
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
  camera.updateMatrixWorld();
  const view = point.clone().applyMatrix4(camera.matrixWorldInverse);
  // Camera looks down -Z. Points on or behind the near plane divide by w <= 0
  // and can project tens of thousands of pixels away.
  if (!Number.isFinite(view.z) || view.z >= -camera.near) return null;
  const projected = point.clone().project(camera);
  if (
    !Number.isFinite(projected.x) ||
    !Number.isFinite(projected.y) ||
    !Number.isFinite(projected.z) ||
    projected.z > 1
  ) {
    return null;
  }
  const rect = canvas.getBoundingClientRect();
  const x = rect.left + ((projected.x + 1) / 2) * rect.width;
  const y = rect.top + ((1 - projected.y) / 2) * rect.height;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

export class GlobeGestures {
  private readonly host: GestureHost;
  private readonly eventRoot: HTMLElement;
  private readonly pointers = new Map<number, ActivePointer>();
  private readonly samples: PointerSample[] = [];
  private mode: "idle" | "pending" | "drag" | "pinch" = "idle";
  private grab: THREE.Vector3 | null = null;
  private startX = 0;
  private startY = 0;
  private pinchDistance = 0;
  private pinchAltitude = 0;
  private pinchExponent = FAR_PINCH_EXPONENT;
  private pinchMid: { x: number; y: number } | null = null;
  private pinchGrab: THREE.Vector3 | null = null;
  private zoomTargetDistance: number | null = null;
  private zoomFromDistance = 0;
  private zoomStartedAt = 0;
  private zoomGrab: THREE.Vector3 | null = null;
  private zoomAnchor: { x: number; y: number } | null = null;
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
    // Flags and labels sit above the canvas, so wheel and pinch have to be
    // heard on the stage. Clicks still land on the flag buttons.
    this.eventRoot = canvas.parentElement ?? canvas;
    canvas.style.touchAction = "none";
    this.eventRoot.style.touchAction = "none";
    this.eventRoot.addEventListener("pointerdown", this.onPointerDown);
    this.eventRoot.addEventListener("pointermove", this.onPointerMove);
    this.eventRoot.addEventListener("pointerup", this.onPointerUp);
    this.eventRoot.addEventListener("pointercancel", this.onPointerUp);
    this.eventRoot.addEventListener("click", this.onClickCapture, true);
    this.eventRoot.addEventListener("wheel", this.onWheel, { passive: false });
    this.eventRoot.addEventListener("touchstart", this.preventTouch, { passive: false });
    this.eventRoot.addEventListener("touchmove", this.preventTouch, { passive: false });
    this.eventRoot.addEventListener("contextmenu", this.preventTouch);
  }

  get busy(): boolean {
    return this.mode !== "idle" || this.inertiaActive || this.zoomTargetDistance != null;
  }

  get inertiaActive(): boolean {
    return Math.hypot(this.inertiaX, this.inertiaY) > INERTIA_STOP_PX_MS;
  }

  stopInertia(): void {
    this.inertiaX = 0;
    this.inertiaY = 0;
    this.inertiaGrab = null;
  }

  cancelMotion(): void {
    this.stopInertia();
    this.stopZoomEase();
  }

  update(now: number): void {
    this.easeWheelZoom(now);
    if (this.mode === "pinch" && this.pinchGrab && this.pinchMid) {
      this.alignGrab(this.pinchGrab, this.pinchMid.x, this.pinchMid.y);
    }
    if (this.mode !== "pinch") {
      this.pinchMid = null;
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
    const root = this.eventRoot;
    root.removeEventListener("pointerdown", this.onPointerDown);
    root.removeEventListener("pointermove", this.onPointerMove);
    root.removeEventListener("pointerup", this.onPointerUp);
    root.removeEventListener("pointercancel", this.onPointerUp);
    root.removeEventListener("click", this.onClickCapture, true);
    root.removeEventListener("wheel", this.onWheel);
    root.removeEventListener("touchstart", this.preventTouch);
    root.removeEventListener("touchmove", this.preventTouch);
    root.removeEventListener("contextmenu", this.preventTouch);
    this.pointers.clear();
    this.stopInertia();
    this.stopZoomEase();
  }

  private stopZoomEase(): void {
    this.zoomTargetDistance = null;
    this.zoomGrab = null;
    this.zoomAnchor = null;
  }

  private easeWheelZoom(now: number): void {
    if (this.zoomTargetDistance == null) return;
    const elapsed = Math.max(0, now - this.zoomStartedAt);
    const t = Math.min(1, elapsed / ZOOM_EASE_MS);
    const eased = t * t * (3 - 2 * t);
    const fromAltitude = altitudeOf(this.zoomFromDistance);
    const toAltitude = altitudeOf(this.zoomTargetDistance);
    const altitude = Math.exp(
      Math.log(fromAltitude) + (Math.log(toAltitude) - Math.log(fromAltitude)) * eased,
    );
    this.setDistance(GLOBE_RADIUS + altitude);
    if (this.zoomGrab && this.zoomAnchor) {
      this.alignGrab(this.zoomGrab, this.zoomAnchor.x, this.zoomAnchor.y);
    }
    this.host.onCameraChange();
    if (t >= 1) this.stopZoomEase();
  }

  private onClickCapture = (event: MouseEvent): void => {
    if (!this.moved) return;
    event.preventDefault();
    event.stopPropagation();
    this.moved = false;
  };

  private capturePointer(pointerId: number): void {
    if (!this.eventRoot.hasPointerCapture(pointerId)) {
      this.eventRoot.setPointerCapture(pointerId);
    }
  }

  private preventTouch = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, select, input, label")) return;
    event.preventDefault();
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, select, input, label")) {
      // Let the flag or label receive the click. Drag and pinch still start
      // here so a gesture that begins on a stop flag keeps controlling the globe.
    } else {
      event.preventDefault();
    }
    this.stopInertia();
    this.pinchMid = null;
    this.stopZoomEase();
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
      this.capturePointer(event.pointerId);
      this.updatePinch();
      return;
    }
    const travel = Math.hypot(event.clientX - this.startX, event.clientY - this.startY);
    if (this.mode === "pending" && travel < TAP_PX) return;
    this.capturePointer(event.pointerId);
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
    if (this.eventRoot.hasPointerCapture(event.pointerId)) {
      this.eventRoot.releasePointerCapture(event.pointerId);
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
    const pixels = wheelDeltaPixels(event);
    if (pixels === 0) return;
    const current = this.host.camera.position.length();
    const baseDistance = this.zoomTargetDistance ?? current;
    const minAltitude = Math.max(this.host.minDistance() - GLOBE_RADIUS, 1e-4);
    const maxAltitude = Math.max(this.host.maxDistance() - GLOBE_RADIUS, minAltitude);
    const altitude = altitudeOf(baseDistance);
    const drop = notchDrop(altitude, minAltitude);
    const nextAltitude = altitude * Math.pow(1 - drop, -pixels / WHEEL_NOTCH_PX);
    const limited = softLimitAltitude(altitude, nextAltitude, minAltitude, maxAltitude);
    this.zoomFromDistance = current;
    this.zoomTargetDistance = GLOBE_RADIUS + limited;
    this.zoomStartedAt = performance.now();
    this.zoomGrab = this.pick(event.clientX, event.clientY);
    this.zoomAnchor = { x: event.clientX, y: event.clientY };
  };

  private beginPinch(): void {
    const points = [...this.pointers.values()];
    if (points.length < 2) return;
    const mid = midpoint(points[0], points[1]);
    this.mode = "pinch";
    this.moved = true;
    this.stopInertia();
    this.pinchDistance = Math.max(1, distance(points[0], points[1]));
    this.pinchAltitude = altitudeOf(this.host.camera.position.length());
    const minAltitude = Math.max(this.host.minDistance() - GLOBE_RADIUS, 1e-4);
    this.pinchExponent = pinchExponent(this.pinchAltitude, minAltitude);
    this.stopZoomEase();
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
    const minAltitude = Math.max(this.host.minDistance() - GLOBE_RADIUS, 1e-4);
    const maxAltitude = Math.max(this.host.maxDistance() - GLOBE_RADIUS, minAltitude);
    const ratio = this.pinchDistance / fingerDistance;
    const nextAltitude = this.pinchAltitude * Math.pow(ratio, this.pinchExponent);
    const limited = softLimitAltitude(this.pinchAltitude, nextAltitude, minAltitude, maxAltitude);
    this.setDistance(GLOBE_RADIUS + limited);
    if (this.pinchGrab) this.alignGrab(this.pinchGrab, mid.x, mid.y);
    this.host.onCameraChange();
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

function altitudeOf(distance: number): number {
  return Math.max(distance - GLOBE_RADIUS, 1e-4);
}

function notchDrop(altitude: number, minAltitude: number): number {
  const closeAlt = Math.max(minAltitude, 1e-4);
  if (altitude >= OVERVIEW_ALTITUDE) return FAR_NOTCH_DROP;
  if (altitude >= CRUISE_ALTITUDE) {
    const t = (altitude - CRUISE_ALTITUDE) / (OVERVIEW_ALTITUDE - CRUISE_ALTITUDE);
    return CRUISE_NOTCH_DROP + (FAR_NOTCH_DROP - CRUISE_NOTCH_DROP) * t;
  }
  if (altitude >= FULL_IMAGERY_ALTITUDE) {
    const t = (altitude - FULL_IMAGERY_ALTITUDE) / (CRUISE_ALTITUDE - FULL_IMAGERY_ALTITUDE);
    return CRUISE_END_DROP + (CRUISE_NOTCH_DROP - CRUISE_END_DROP) * t;
  }
  const span = Math.max(FULL_IMAGERY_ALTITUDE - closeAlt, 1e-4);
  const t = Math.min(1, Math.max(0, (altitude - closeAlt) / span));
  return CLOSE_NOTCH_DROP + (CRUISE_END_DROP - CLOSE_NOTCH_DROP) * t;
}

function pinchExponent(altitude: number, minAltitude: number): number {
  const close = Math.max(minAltitude, 1e-4);
  const far = Math.max(1, close * 4);
  const t = Math.log(Math.max(altitude, close) / close) / Math.log(far / close);
  const tapered = Math.min(1, Math.max(0, t));
  return CLOSE_PINCH_EXPONENT + (FAR_PINCH_EXPONENT - CLOSE_PINCH_EXPONENT) * tapered;
}

function softLimitAltitude(
  current: number,
  proposed: number,
  minAltitude: number,
  maxAltitude: number,
): number {
  if (proposed < current) {
    const room = Math.max(current - minAltitude, 0);
    if (room <= 1e-8) return minAltitude;
    const wanted = current - proposed;
    return current - room * (1 - Math.exp(-wanted / room));
  }
  if (proposed > current) {
    const room = Math.max(maxAltitude - current, 0);
    if (room <= 1e-8) return maxAltitude;
    const wanted = proposed - current;
    return current + room * (1 - Math.exp(-wanted / room));
  }
  return current;
}

function wheelDeltaPixels(event: WheelEvent): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaY * WHEEL_LINE_PX;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return event.deltaY * (window.innerHeight || 800);
  }
  return event.deltaY;
}

function midpoint(a: ActivePointer, b: ActivePointer): { x: number; y: number } {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distance(a: ActivePointer, b: ActivePointer): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
