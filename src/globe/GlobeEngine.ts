import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import {
  buildGraticuleGeometry,
  densifyPolylinePositions,
  GLOBE_RADIUS,
  LINE_RADIUS,
  lonLatToVector3,
  outlinePositionsFromLines,
  type CountryCollection,
  type DetailTile,
  type RiverCollection,
} from "./geo";
import {
  clipLinesInsideBounds,
  clipLinesOutsideBounds,
  countryOutlineLines,
} from "./lineLayers";
import { geoUrl } from "./geoVersions";
import { fetchGeo } from "./fetchGeo";
import { SatelliteLayer, viewSpanKm, type ImageryMode } from "./satellite";
import { GlobeGestures, hitGlobeAt, projectWorld } from "./gestures";
import { vectorToLonLat } from "./geo";

function rendererName(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  if (!ext) return "";
  return String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "");
}

function isSoftwareRendererName(name: string): boolean {
  // llvmpipe can still draw the normal fat lines inside the frame budget.
  // SwiftShader and other software rasterizers need the lighter path.
  return /swiftshader|software/i.test(name) && !/llvmpipe/i.test(name);
}

function probeRendererName(): string {
  const probe = document.createElement("canvas");
  const gl = probe.getContext("webgl2") ?? probe.getContext("webgl");
  if (!gl) return "";
  const name = rendererName(gl);
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return name;
}

async function loadTrimmedOutlines(path: string): Promise<LonLat[][] | null> {
  try {
    const response = await fetchGeo(geoUrl(path));
    if (!response.ok) return null;
    const payload = (await response.json()) as { lines?: LonLat[][] };
    return Array.isArray(payload.lines) ? payload.lines : null;
  } catch {
    return null;
  }
}

function nearestIndex(points: LonLat[], target: LonLat): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const dLon = points[i][0] - target[0];
    const dLat = points[i][1] - target[1];
    const distance = dLon * dLon + dLat * dLat;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

function sliceRoute(
  route: LonLat[],
  start: LonLat,
  end: LonLat,
): LonLat[] {
  let from = nearestIndex(route, start);
  let to = nearestIndex(route, end);
  if (from > to) {
    const swap = from;
    from = to;
    to = swap;
  }
  return route.slice(from, to + 1);
}

function moveToward(current: number, target: number, step: number): number {
  if (current < target) return Math.min(target, current + step);
  if (current > target) return Math.max(target, current - step);
  return current;
}

function densifyOnSphere(
  coordinates: LonLat[],
  radius: number,
): THREE.Vector3[] {
  const points: THREE.Vector3[] = [];
  const scratchA = new THREE.Vector3();
  const scratchB = new THREE.Vector3();
  for (let i = 0; i < coordinates.length - 1; i += 1) {
    const [lonA, latA] = coordinates[i];
    const [lonB, latB] = coordinates[i + 1];
    lonLatToVector3(lonA, latA, radius, scratchA);
    lonLatToVector3(lonB, latB, radius, scratchB);
    const angle = scratchA.angleTo(scratchB);
    const steps = Number.isFinite(angle) ? Math.min(64, Math.max(1, Math.ceil(angle / 0.004))) : 1;
    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      points.push(scratchA.clone().lerp(scratchB, t).normalize().multiplyScalar(radius));
    }
  }
  const last = coordinates[coordinates.length - 1];
  if (last) {
    points.push(lonLatToVector3(last[0], last[1], radius));
  }
  return points;
}

function splitScreenDashSegments(
  points: THREE.Vector3[],
  screen: ScreenPoint[],
  dashPx: number,
  gapPx: number,
): THREE.Vector3[][] {
  if (points.length < 2 || screen.length !== points.length || dashPx <= 0) return [];
  const dashes: THREE.Vector3[][] = [];
  let drawing = true;
  let remaining = dashPx;
  let current: THREE.Vector3[] = [points[0].clone()];

  for (let i = 0; i < points.length - 1; i += 1) {
    const startScreen = screen[i];
    const endScreen = screen[i + 1];
    const segmentLength = Math.hypot(endScreen.x - startScreen.x, endScreen.y - startScreen.y);
    if (!Number.isFinite(segmentLength) || segmentLength <= 1e-4) continue;
    let traveled = 0;
    let guard = 0;
    while (traveled < segmentLength - 1e-6 && guard < 4000) {
      guard += 1;
      const step = Math.min(remaining, segmentLength - traveled);
      if (!(step > 0)) break;
      const next = points[i].clone().lerp(points[i + 1], (traveled + step) / segmentLength);
      if (drawing) current.push(next);
      traveled += step;
      remaining -= step;
      if (remaining > 1e-6) continue;
      if (drawing && current.length >= 2) dashes.push(current);
      drawing = !drawing;
      remaining = drawing ? dashPx : gapPx;
      current = drawing ? [next.clone()] : [];
    }
  }

  if (drawing && current.length >= 2) dashes.push(current);
  return dashes;
}

const VIEW_DIRECTION = new THREE.Vector3(1.18, 0.52, 4.92).normalize();
const MIN_DISTANCE = 1.012;
const MAX_DISTANCE = 7.4;
const FRAME_MARGIN = 1.34;
const ROUTE_RADIUS = 1.0025;
// Scenic dashes and scenic flags share the cruise-route radius. A higher
// scenic radius parallax-shifts the pole off the rendered route.
const SCENIC_RADIUS = ROUTE_RADIUS;
// Country names share the outline radius. A name planted on the globe mesh
// parallax-shifts off the raised border, and the gap grows as the drag leaves
// the view center. Stop flags share the route radius for the same reason.
const MARKER_RADIUS = LINE_RADIUS;
const LIMB_HIDE = 0.18;
const LIMB_FULL = 0.34;
const scratchNormal = new THREE.Vector3();
const scratchToCamera = new THREE.Vector3();
const scratchAxis = new THREE.Vector3();
const scratchSide = new THREE.Vector3();
const scratchLimb = new THREE.Vector3();

/** Cosine between the surface normal and the direction from the point to the camera. */
function surfaceFacing(point: THREE.Vector3, cameraPosition: THREE.Vector3): number {
  scratchNormal.copy(point).normalize();
  scratchToCamera.copy(cameraPosition).sub(point);
  const length = scratchToCamera.length();
  if (!(length > 1e-6)) return 1;
  return scratchNormal.dot(scratchToCamera.multiplyScalar(1 / length));
}

function limbFade(facing: number): number {
  if (!(facing > LIMB_HIDE)) return 0;
  if (facing >= LIMB_FULL) return 1;
  const t = (facing - LIMB_HIDE) / (LIMB_FULL - LIMB_HIDE);
  return t * t * (3 - 2 * t);
}
const ROUTE_CORE_WIDTH = 2;
const ROUTE_CASING_WIDTH = 3.1;
const ROUTE_CORE_OPACITY = 0.84;
const ROUTE_CASING_OPACITY = 0.5;
// Longer than the stroke, short enough to follow the river bend. Short Line2
// segments cap every joint and read as a row of beads.
const ROUTE_STEP_PX = 18;
const ROUTE_MAX_POINTS = 2048;
const SCENIC_CORE_WIDTH = 2;
const SCENIC_CASING_WIDTH = 3.1;
// Long enough to read as a dash, short enough that a framed phone scenic stretch still shows two.
const SCENIC_DASH_PX = 6;
const SCENIC_GAP_PX = 6;
const DETAIL_DISTANCE = 2.05;
const MID_DISTANCE = 2.55;
const LOD_HYSTERESIS = 0.16;
const LOD_FADE_MS = 200;
// Same radius as the coarse and mid outlines so a clipped border meets the
// detail stroke instead of drawing a second line beside it.
const OUTLINE_RADIUS = LINE_RADIUS;
// Match the cruise route radius so the close-zoom river stays on the same
// channel instead of projecting beside it.
const RIVER_RADIUS = 1.0025;
const OUTLINE_WIDTH = 0.9;
const RIVER_WIDTH = 0.9;
const OUTLINE_COLOR = 0xe4c9a4;
const WORLD_OUTLINE_COLOR = 0xf0d7b4;
const RIVER_COLOR = 0x2f6fb3;
const OUTLINE_OPACITY = 0.46;
const WORLD_OUTLINE_OPACITY = 0.64;
const RIVER_OPACITY = 0.92;
const FLY_MS = 3000;
const FLY_ROTATE_SHARE = 0.62;

export type LonLat = [number, number];

export type TripOverlay = {
  route: LonLat[];
  segments: { style: string; coordinates: LonLat[] }[];
  stops: { id: string; lon: number; lat: number; kind?: string; sortOrder?: number }[];
  countries?: {
    id: string;
    name: string;
    lon: number;
    lat: number;
    role?: "route" | "neighbor";
    candidates?: { lon: number; lat: number }[];
  }[];
};

export type ProjectedMarker = {
  id: string;
  x: number;
  y: number;
  visible: boolean;
  showLabels: boolean;
  clusterZoom: boolean;
  kind?: string;
  sortOrder?: number;
  facing: number;
};

export type ScreenPoint = {
  x: number;
  y: number;
  gap?: boolean;
};

export type ProjectedCountryCandidate = {
  lon: number;
  lat: number;
  x: number;
  y: number;
  visible: boolean;
};

export type ProjectedCountry = {
  id: string;
  name: string;
  lon: number;
  lat: number;
  x: number;
  y: number;
  visible: boolean;
  opacity: number;
  fontSize: number;
  role: "route" | "neighbor";
  facing: number;
  candidates: ProjectedCountryCandidate[];
};

export type GlobeEngineHandlers = {
  onReady?: () => void;
  onError?: (message: string) => void;
  onMarkers?: (
    markers: ProjectedMarker[],
    route: ScreenPoint[],
    countries: ProjectedCountry[],
  ) => void;
  onImagery?: (visible: boolean) => void;
  onView?: (mode: "world" | "flying" | "trip" | "manual") => void;
};

export type ViewMode = "world" | "flying" | "trip" | "manual";

export class GlobeEngine {
  readonly overlays = new THREE.Group();

  private readonly canvas: HTMLCanvasElement;
  private readonly handlers: GlobeEngineHandlers;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly gestures: GlobeGestures;
  private resizeObserver: ResizeObserver | null = null;
  private frameId = 0;
  private disposed = false;
  private autoRotate = false;
  private fittedDistance = 5;
  private tripStops: { id: string; lon: number; lat: number; kind?: string; sortOrder?: number }[] = [];
  private tripRoute: LonLat[] = [];
  private tripCountries: {
    id: string;
    name: string;
    lon: number;
    lat: number;
    role?: "route" | "neighbor";
    candidates?: { lon: number; lat: number }[];
  }[] = [];
  private framedDirection: THREE.Vector3 | null = null;
  private framedDistance = 0;
  private savedPhoneView: THREE.Vector3 | null = null;
  private viewMode: ViewMode = "world";
  private fly: {
    startDir: THREE.Vector3;
    endDir: THREE.Vector3;
    startDistance: number;
    endDistance: number;
    startedAt: number;
  } | null = null;
  private flyQueued = false;
  private cruiseRoute: LonLat[] = [];
  private cruiseLines: Line2[] = [];
  private cruiseViewKey = "";
  private cruiseBuiltAt = 0;
  private readonly lineMaterials: LineMaterial[] = [];
  private readonly dashedMaterials: LineMaterial[] = [];
  private readonly outlineMaterials: Array<LineMaterial | THREE.LineBasicMaterial> = [];
  private dashClock = 0;
  private scenicPieces: LonLat[][] = [];
  private scenicViewKey = "";
  private readonly scenicLines: Line2[] = [];
  private worldLines: THREE.Group | null = null;
  private lowDetailLines: THREE.Group | null = null;
  private worldCountries: CountryCollection | null = null;
  private readonly outlinePositionCache = new Map<string, number[]>();
  private worldOutlinePlain: LonLat[][] = [];
  private worldOutlineNoRiver: LonLat[][] = [];
  private midOutlinePlain: LonLat[][] = [];
  private midOutlineNoRiver: LonLat[][] = [];
  private detailOutlinePlain: LonLat[][] = [];
  private detailOutlineNoRiver: LonLat[][] = [];
  private detailRiverLines: LonLat[][] = [];
  private worldRiverSource: LonLat[][] = [];
  private midCountries: CountryCollection | null = null;
  private midRiverSource: LonLat[][] = [];
  private midRiverAwayFromCruise: LonLat[][] | null = null;
  private midRiverOpenPositions: number[] | null = null;
  private midRiverClipPositions: number[] | null = null;
  private midLoading: Promise<void> | null = null;
  private detailLayer: THREE.Group | null = null;
  private detailTile: DetailTile | null = null;
  private detailTiles: { url: string; bbox: [number, number, number, number] }[] = [];
  private activeDetailUrl: string | null = null;
  private detailBounds: [number, number, number, number] | null = null;
  private coarseClipped = false;
  private riverBordersHidden = false;
  private flagLockDebug: THREE.Points | null = null;
  private flagLockDebugMap: THREE.CanvasTexture | null = null;
  private measurementHold = false;
  private detailReady = false;
  private detailLoading: Promise<void> | null = null;
  private midWanted = false;
  private detailWanted = false;
  private midFade = 0;
  private detailFade = 0;
  private lodFadeAt = 0;
  private graticule: THREE.LineSegments | null = null;
  readonly imageryLayer = new THREE.Group();
  private readonly satellite = new SatelliteLayer();
  private imageryVisible = false;
  private detailArmed = false;
  private softwareRenderer = false;
  private rendererName = "";
  private renderDirty = true;
  private drawnCameraKey = "";
  private lastTilesLoaded = 0;
  private slowFrames = 0;
  private outlineWorker: Worker | null = null;
  private outlineWorkerSeq = 0;
  private detailOutlineKey = "";
  private midRiverJob = 0;
  private midRiverPending = false;
  private readonly projected = new THREE.Vector3();
  private readonly world = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement, handlers: GlobeEngineHandlers = {}) {
    this.canvas = canvas;
    this.handlers = handlers;
    this.rendererName = probeRendererName();
    this.softwareRenderer = isSoftwareRendererName(this.rendererName);
    const antialias = !this.softwareRenderer;

    const context = canvas.getContext("webgl2", { antialias, alpha: false })
      ?? canvas.getContext("webgl", { antialias, alpha: false });
    if (!context) {
      throw new Error("WebGL is unavailable in this browser.");
    }
    if (!this.rendererName) this.rendererName = rendererName(context);
    if (!this.softwareRenderer) {
      this.softwareRenderer = isSoftwareRendererName(this.rendererName);
    }

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      context,
      antialias: !this.softwareRenderer,
      alpha: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.renderer.setClearColor(0x080808, 1);
    this.renderer.setPixelRatio(this.pixelRatio());
    this.canvas.dataset.softwareRenderer = this.softwareRenderer ? "1" : "0";
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.satellite.setAnisotropy(this.renderer.capabilities.getMaxAnisotropy());

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x080808);

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.004, 40);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = false;
    this.controls.enablePan = false;
    this.controls.enableRotate = false;
    this.controls.enableZoom = false;
    this.controls.minDistance = MIN_DISTANCE;
    this.controls.maxDistance = MAX_DISTANCE;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 0.38;
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.controls.disconnect();
    this.gestures = new GlobeGestures({
      canvas: this.canvas,
      camera: this.camera,
      minDistance: () => this.controls.minDistance,
      maxDistance: () => this.controls.maxDistance,
      onCameraChange: () => {
        this.controls.update();
        this.noteManualCamera();
        this.invalidate();
      },
    });

    this.overlays.name = "phase-overlays";
    this.scene.add(this.overlays);

    // Empty slot for a later satellite or imagery layer. Wireframe stays the
    // current surface; imagery can be parented here without changing outlines.
    this.imageryLayer.name = "imagery-layer";
    this.imageryLayer.add(this.satellite.group);
    this.scene.add(this.imageryLayer);

    this.buildGlobeBody();
    this.resize();
    this.frameWorld();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas.parentElement ?? this.canvas);
    window.visualViewport?.addEventListener("resize", this.handleViewportChange);
    window.visualViewport?.addEventListener("scroll", this.handleViewportChange);
    window.addEventListener("resize", this.handleViewportChange);

    this.canvas.addEventListener("webglcontextlost", this.handleContextLost);
  }

  async start(): Promise<void> {
    // Draw the globe and mark it ready before the 50m outline download and
    // line buffers. Those outlines arrive on a later frame.
    this.addGraticule();
    this.handlers.onReady?.();
    this.animate();
    try {
      const [countriesResponse, riversResponse, trimmed] = await Promise.all([
        fetchGeo(geoUrl("/geo/countries-110m.geojson")),
        fetchGeo(geoUrl("/geo/rivers-110m.json")),
        loadTrimmedOutlines("/geo/outlines-110m-noriver.json"),
      ]);
      if (!countriesResponse.ok) {
        throw new Error(`Country outlines failed to load (${countriesResponse.status}).`);
      }
      const collection = (await countriesResponse.json()) as CountryCollection;
      const rivers = riversResponse.ok
        ? ((await riversResponse.json()) as RiverCollection)
        : { lines: [] };
      if (this.disposed) return;
      requestAnimationFrame(() => {
        if (this.disposed) return;
        void this.installWorldOutlines(collection, rivers, trimmed);
        // Build the closer outline buffers while the world view is idle so the
        // fly-in does not hitch when the camera crosses the detail thresholds.
        void this.ensureMidLayer();
        void this.ensureDetailManifest();
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "The globe could not be drawn.";
      if (!this.disposed) this.handlers.onError?.(message);
    }
  }

  setSatellitePreview(enabled: boolean): void {
    this.satellite.setEnabled(enabled);
    if (!enabled) this.setImageryVisible(false);
  }

  setImageryMode(mode: ImageryMode): void {
    this.satellite.setMode(mode);
    this.canvas.dataset.imageryMode = mode;
  }

  setAutoRotate(enabled: boolean): void {
    this.autoRotate = enabled;
    this.controls.autoRotate = enabled;
  }

  isAutoRotate(): boolean {
    return this.autoRotate;
  }

  pickSurface(clientX: number, clientY: number): { lon: number; lat: number } | null {
    this.camera.updateMatrixWorld();
    const hit = hitGlobeAt(this.camera, this.canvas, clientX, clientY);
    return hit ? vectorToLonLat(hit) : null;
  }

  projectSurface(lon: number, lat: number, radius = GLOBE_RADIUS): { x: number; y: number } | null {
    this.camera.updateMatrixWorld();
    return projectWorld(this.camera, this.canvas, lonLatToVector3(lon, lat, radius));
  }

  setMeasurementHold(enabled: boolean): void {
    this.measurementHold = enabled;
    this.invalidate();
  }

  drawFrame(): void {
    this.renderScene(performance.now(), true);
  }

  private invalidate(): void {
    this.renderDirty = true;
  }

  private handleViewportChange = (): void => {
    this.resize();
  };

  private cameraKey(): string {
    const position = this.camera.position;
    const quaternion = this.camera.quaternion;
    return [
      position.x.toFixed(5),
      position.y.toFixed(5),
      position.z.toFixed(5),
      quaternion.x.toFixed(5),
      quaternion.y.toFixed(5),
      quaternion.z.toFixed(5),
      quaternion.w.toFixed(5),
      this.camera.aspect.toFixed(4),
      this.renderer.getPixelRatio().toFixed(3),
      this.canvas.width,
      this.canvas.height,
    ].join(",");
  }

  private pixelRatio(): number {
    const device = window.devicePixelRatio || 1;
    if (this.softwareRenderer) return Math.min(device, 1) * 0.75;
    return Math.min(device, 2);
  }

  setFlagLockDebug(enabled: boolean): void {
    if (!enabled) {
      if (this.flagLockDebug) this.flagLockDebug.visible = false;
      this.canvas.dataset.flagLockDebug = "0";
      return;
    }
    this.canvas.dataset.flagLockDebug = "1";
    this.rebuildFlagLockDebug();
    if (this.flagLockDebug) this.flagLockDebug.visible = true;
  }

  cameraDistance(): number {
    return this.camera.position.length();
  }

  cameraCenter(): { lon: number; lat: number } {
    return vectorToLonLat(this.camera.position);
  }

  cameraMoving(): boolean {
    return Boolean(this.fly) || this.gestures.busy;
  }

  setCameraView(lon: number, lat: number, distance: number): void {
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(distance)) return;
    this.fly = null;
    this.flyQueued = false;
    this.gestures.cancelMotion();
    const next = Math.min(this.controls.maxDistance, Math.max(this.controls.minDistance, distance));
    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(lonLatToVector3(lon, lat, 1)).multiplyScalar(next);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.camera.updateMatrixWorld();
    if (this.viewMode === "flying" || this.viewMode === "trip") this.setViewMode("manual");
    this.noteManualCamera();
    this.invalidate();
    this.emitMarkers();
  }

  panByPixels(dx: number, dy: number): void {
    this.rotateCameraByPixels(dx, dy);
    this.invalidate();
    this.emitMarkers();
  }

  panContentBy(dx: number, dy: number): void {
    this.applyContentPan(dx, dy);
    this.invalidate();
    this.emitMarkers();
  }

  private rotateCameraByPixels(dx: number, dy: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (Math.abs(dx) < 0.2 && Math.abs(dy) < 0.2) return;
    const camera = this.camera;
    camera.updateMatrixWorld();
    const height = this.canvas.clientHeight || 1;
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
  }

  private applyContentPan(dx: number, dy: number): void {
    const sample = this.tripStops[0];
    if (!sample) {
      this.rotateCameraByPixels(-dx, -dy);
      return;
    }
    const before = this.projectSurface(sample.lon, sample.lat);
    if (!before) {
      this.rotateCameraByPixels(-dx, -dy);
      return;
    }
    this.rotateCameraByPixels(12, 0);
    const afterX = this.projectSurface(sample.lon, sample.lat);
    this.rotateCameraByPixels(-12, 0);
    this.rotateCameraByPixels(0, 12);
    const afterY = this.projectSurface(sample.lon, sample.lat);
    this.rotateCameraByPixels(0, -12);
    const scaleX = afterX ? (afterX.x - before.x) / 12 : -1;
    const scaleY = afterY ? (afterY.y - before.y) / 12 : -1;
    const panX = Math.abs(scaleX) > 0.15 ? dx / scaleX : -dx;
    const panY = Math.abs(scaleY) > 0.15 ? dy / scaleY : -dy;
    this.rotateCameraByPixels(panX, panY);
  }

  savePhoneView(): void {
    if (this.savedPhoneView) return;
    this.savedPhoneView = this.camera.position.clone();
  }

  restorePhoneView(): void {
    if (!this.savedPhoneView) return;
    this.camera.position.copy(this.savedPhoneView);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    this.savedPhoneView = null;
    this.invalidate();
    this.emitMarkers();
  }

  inertiaActive(): boolean {
    return this.gestures.inertiaActive;
  }

  resetView(): void {
    this.fly = null;
    this.flyQueued = false;
    this.satellite.setMode("auto");
    this.canvas.dataset.imageryMode = "auto";
    this.gestures.cancelMotion();
    this.framedDirection = null;
    this.framedDistance = 0;
    this.frameWorld();
    this.setViewMode("world");
    this.invalidate();
  }

  flyToTrip(): void {
    if (this.fly) return;
    if (this.tripRoute.length < 2) {
      this.flyQueued = true;
      return;
    }
    const frame = this.computeTripFrame(this.tripRoute);
    if (!frame) return;
    this.flyQueued = false;
    this.gestures.stopInertia();
    this.fly = {
      startDir: this.camera.position.clone().normalize(),
      endDir: frame.direction,
      startDistance: this.camera.position.length(),
      endDistance: frame.distance,
      startedAt: performance.now(),
    };
    this.framedDirection = frame.direction.clone();
    this.framedDistance = frame.distance;
    this.canvas.dataset.flyInComplete = "0";
    this.setViewMode("flying");
    this.invalidate();
  }

  viewModeName(): ViewMode {
    return this.viewMode;
  }

  setTripOverlay(trip: TripOverlay | null): void {
    const previousRoute = this.tripRoute;
    this.clearTripOverlay();
    this.tripStops = trip?.stops ?? [];
    this.tripRoute = trip?.route ?? [];
    this.midRiverAwayFromCruise = null;
    this.midRiverJob += 1;
    this.midRiverPending = false;
    this.midRiverOpenPositions = null;
    this.midRiverClipPositions = null;
    this.tripCountries = trip?.countries ?? [];
    if (!trip) {
      this.flyQueued = false;
      this.framedDirection = null;
      this.framedDistance = 0;
      this.refreshMidRivers();
      this.selectDetailTile();
      this.coarseClipped = false;
      this.syncCoarseCoverage();
      this.emitMarkers();
      return;
    }
    const routeChanged =
      previousRoute.length !== trip.route.length ||
      previousRoute.some(
        (point, index) =>
          point[0] !== trip.route[index]?.[0] || point[1] !== trip.route[index]?.[1],
      );

    // Draw the stored centerline itself. A spline would pull a detailed river
    // route off the mapped channel between vertices.
    const routeLine = trip.route.length >= 2 ? trip.route : [];
    this.cruiseRoute = routeLine;
    if (routeLine.length >= 2) {
      this.rebuildCruiseRoute(true);
    }

    const scenic = trip.segments.filter(
      (segment) => segment.style === "scenic" && segment.coordinates.length >= 2,
    );
    for (const segment of scenic) {
      const start = segment.coordinates[0];
      const end = segment.coordinates[segment.coordinates.length - 1];
      const piece =
        routeLine.length >= 2
          ? sliceRoute(routeLine, start, end)
          : segment.coordinates;
      if (piece.length >= 2) {
        this.addScenicStroke(piece);
      }
    }

    if (this.flyQueued && this.tripRoute.length >= 2) {
      this.flyToTrip();
    } else if (trip.route.length >= 2 && routeChanged && this.viewMode === "trip") {
      this.flyToTrip();
    }
    this.refreshMidRivers();
    this.selectDetailTile();
    if (this.tripUsesDetailTile()) void this.ensureDetailLayer();
    this.precomputeDetailOutlines();
    this.rebuildDetailLines();
    this.coarseClipped = false;
    this.syncCoarseCoverage();
    this.emitMarkers();
    this.invalidate();
    if (this.canvas.dataset.flagLockDebug === "1") this.rebuildFlagLockDebug();
  }

  private keepFlagLockDebugOnTop(): void {
    if (!this.flagLockDebug || this.canvas.dataset.flagLockDebug !== "1") return;
    // Route rebuilds append new strokes after the debug points. Put the points
    // back on top so the stop vertex stays visible in the lock test.
    this.overlays.remove(this.flagLockDebug);
    this.overlays.add(this.flagLockDebug);
  }

  private flagLockCrossTexture(): THREE.CanvasTexture {
    if (this.flagLockDebugMap) return this.flagLockDebugMap;
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 32, 32);
      ctx.fillStyle = "#ff00ff";
      ctx.fillRect(15, 1, 2, 30);
      ctx.fillRect(1, 15, 30, 2);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.needsUpdate = true;
    this.flagLockDebugMap = texture;
    return texture;
  }

  private rebuildFlagLockDebug(): void {
    if (this.flagLockDebug) {
      this.overlays.remove(this.flagLockDebug);
      this.flagLockDebug.geometry.dispose();
      (this.flagLockDebug.material as THREE.Material).dispose();
      this.flagLockDebug = null;
    }
    if (this.tripStops.length === 0) return;
    const positions: number[] = [];
    for (const stop of this.tripStops) {
      const point = lonLatToVector3(stop.lon, stop.lat, ROUTE_RADIUS);
      positions.push(point.x, point.y, point.z);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    // A cross stays measurable when the route covers the stop vertex. The
    // sprite center is the route point, and the arms stick out past the stroke.
    const material = new THREE.PointsMaterial({
      map: this.flagLockCrossTexture(),
      color: 0xffffff,
      size: 15,
      sizeAttenuation: false,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      alphaTest: 0.4,
    });
    const points = new THREE.Points(geometry, material);
    points.name = "flag-lock-debug";
    points.renderOrder = 40;
    points.frustumCulled = false;
    this.flagLockDebug = points;
    this.overlays.add(points);
  }

  private clearTripOverlay(): void {
    const children = [...this.overlays.children];
    for (const child of children) {
      this.overlays.remove(child);
      const line = child as Line2;
      line.geometry?.dispose();
      const material = line.material;
      if (Array.isArray(material)) {
        material.forEach((entry) => entry.dispose());
      } else {
        material?.dispose();
      }
    }
    this.lineMaterials.length = 0;
    this.dashedMaterials.length = 0;
    this.scenicLines.length = 0;
    this.scenicPieces = [];
    this.scenicViewKey = "";
    this.cruiseLines.length = 0;
    this.cruiseRoute = [];
    this.cruiseViewKey = "";
    this.flagLockDebug = null;
  }

  private disposeLine(line: Line2): void {
    this.overlays.remove(line);
    line.geometry.dispose();
    const material = line.material;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else material.dispose();
    const index = this.lineMaterials.indexOf(material as LineMaterial);
    if (index >= 0) this.lineMaterials.splice(index, 1);
  }

  private rebuildCruiseRoute(force = false): void {
    if (this.cruiseRoute.length < 2) return;
    const viewKey = this.currentScenicViewKey();
    const now = performance.now();
    if (!force && viewKey === this.cruiseViewKey) return;
    if (!force && now - this.cruiseBuiltAt < 32) return;
    this.cruiseViewKey = viewKey;
    this.cruiseBuiltAt = now;
    this.camera.updateMatrixWorld();
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    const densified = densifyOnSphere(this.cruiseRoute, ROUTE_RADIUS);
    const runs: THREE.Vector3[][] = [];
    let run: THREE.Vector3[] = [];
    let runScreen: ScreenPoint[] = [];
    const flush = () => {
      if (run.length >= 2) runs.push(this.resampleScreenRun(run, runScreen));
      run = [];
      runScreen = [];
    };
    for (const point of densified) {
      const projected = this.projectScenicPoint(point, width, height);
      if (!projected) {
        flush();
        continue;
      }
      run.push(point);
      runScreen.push(projected);
    }
    flush();

    let slot = 0;
    for (const points of runs) {
      if (points.length < 2) continue;
      const casing = this.reuseFatLine(
        this.cruiseLines[slot],
        points,
        0x080808,
        ROUTE_CASING_WIDTH,
        ROUTE_CASING_OPACITY,
        22,
      );
      const core = this.reuseFatLine(
        this.cruiseLines[slot + 1],
        points,
        0xf3a84f,
        ROUTE_CORE_WIDTH,
        ROUTE_CORE_OPACITY,
        23,
      );
      casing.name = "cruise-route-casing";
      core.name = "cruise-route";
      if (!this.cruiseLines[slot]) {
        this.cruiseLines.push(casing, core);
        this.overlays.add(casing);
        this.overlays.add(core);
        // Alpha-to-coverage punched gaps at every joint and turned the stroke
        // into a row of beads. MSAA still antialiases the continuous line.
        for (const line of [casing, core]) {
          const material = line.material as LineMaterial;
          material.alphaToCoverage = false;
        }
      }
      slot += 2;
    }
    while (this.cruiseLines.length > slot) {
      const extra = this.cruiseLines.pop();
      if (extra) this.disposeLine(extra);
    }
    this.canvas.dataset.routeWidth = ROUTE_CORE_WIDTH.toFixed(2);
    for (const line of this.cruiseLines) {
      this.syncMaterialResolution(line.material as LineMaterial);
    }
    this.keepFlagLockDebugOnTop();
  }

  private resampleScreenRun(points: THREE.Vector3[], screen: ScreenPoint[]): THREE.Vector3[] {
    if (points.length < 2 || screen.length !== points.length) return points;
    let length = 0;
    for (let i = 1; i < screen.length; i += 1) {
      length += Math.hypot(screen[i].x - screen[i - 1].x, screen[i].y - screen[i - 1].y);
    }
    const step = Math.max(ROUTE_STEP_PX, length / Math.max(1, ROUTE_MAX_POINTS - 1));
    const sampled: THREE.Vector3[] = [points[0]];
    let since = 0;
    for (let i = 1; i < points.length; i += 1) {
      const segment = Math.hypot(screen[i].x - screen[i - 1].x, screen[i].y - screen[i - 1].y);
      if (!Number.isFinite(segment) || segment <= 1e-4) continue;
      let used = 0;
      while (used < segment - 1e-6 && sampled.length < ROUTE_MAX_POINTS) {
        const remain = step - since;
        const take = Math.min(remain, segment - used);
        used += take;
        since += take;
        if (since + 1e-6 < step) continue;
        const t = used / segment;
        sampled.push(points[i - 1].clone().lerp(points[i], t).normalize().multiplyScalar(ROUTE_RADIUS));
        since = 0;
      }
    }
    const last = points[points.length - 1];
    if (sampled[sampled.length - 1].distanceToSquared(last) > 1e-12) sampled.push(last);
    return sampled.length >= 2 ? sampled : points;
  }

  private addScenicStroke(coordinates: LonLat[]): void {
    this.scenicPieces.push(coordinates);
    this.rebuildScenicDashes(true);
  }

  private currentScenicViewKey(): string {
    const position = this.camera.position;
    const quaternion = this.camera.quaternion;
    return [
      position.x.toFixed(4),
      position.y.toFixed(4),
      position.z.toFixed(4),
      quaternion.x.toFixed(4),
      quaternion.y.toFixed(4),
      quaternion.z.toFixed(4),
      quaternion.w.toFixed(4),
      this.canvas.clientWidth || 1,
      this.canvas.clientHeight || 1,
    ].join(",");
  }

  private projectScenicPoint(point: THREE.Vector3, width: number, height: number): ScreenPoint | null {
    this.projected.copy(point).project(this.camera);
    if (this.projected.z > 1) return null;
    return {
      x: (this.projected.x * 0.5 + 0.5) * width,
      y: (-this.projected.y * 0.5 + 0.5) * height,
    };
  }

  private rebuildScenicDashes(force = false): void {
    if (this.scenicPieces.length === 0) return;
    const viewKey = this.currentScenicViewKey();
    if (!force && viewKey === this.scenicViewKey) return;
    this.scenicViewKey = viewKey;
    this.camera.updateMatrixWorld();
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    let scenicSlot = 0;

    for (const piece of this.scenicPieces) {
      const points = densifyOnSphere(piece, SCENIC_RADIUS);
      const runs: { points: THREE.Vector3[]; screen: ScreenPoint[] }[] = [];
      let runPoints: THREE.Vector3[] = [];
      let runScreen: ScreenPoint[] = [];
      const flushRun = () => {
        if (runPoints.length >= 2) runs.push({ points: runPoints, screen: runScreen });
        runPoints = [];
        runScreen = [];
      };
      for (const point of points) {
        const projected = this.projectScenicPoint(point, width, height);
        if (!projected) {
          flushRun();
          continue;
        }
        runPoints.push(point);
        runScreen.push(projected);
      }
      flushRun();
      if (this.scenicLines.length > 1200) break;
      // Split in CSS pixels so dash and gap stay the same size at every zoom.
      // A behind-camera gap starts a new run instead of bridging distant points.
      for (const run of runs) {
      for (const dashPoints of splitScreenDashSegments(run.points, run.screen, SCENIC_DASH_PX, SCENIC_GAP_PX)) {
        if (dashPoints.length < 2) continue;
        // One straight stroke per dash. A multi-point fat line caps every
        // joint, and those caps are what made short dashes read as blobs.
        const stroke = [dashPoints[0], dashPoints[dashPoints.length - 1]];
        const casing = this.reuseFatLine(
          this.scenicLines[scenicSlot],
          stroke,
          0x080808,
          SCENIC_CASING_WIDTH,
          0.55,
          24,
          false,
          true,
        );
        const core = this.reuseFatLine(
          this.scenicLines[scenicSlot + 1],
          stroke,
          0xffffff,
          SCENIC_CORE_WIDTH,
          0.92,
          25,
          false,
          true,
        );
        if (!this.scenicLines[scenicSlot]) {
          this.scenicLines.push(casing, core);
          this.overlays.add(casing);
          this.overlays.add(core);
        }
        scenicSlot += 2;
      }
      }
    }
    while (this.scenicLines.length > scenicSlot) {
      const extra = this.scenicLines.pop();
      if (!extra) continue;
      this.overlays.remove(extra);
      extra.geometry.dispose();
      const material = extra.material;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else material.dispose();
      const index = this.lineMaterials.indexOf(material as LineMaterial);
      if (index >= 0) this.lineMaterials.splice(index, 1);
    }
    for (const line of this.scenicLines) {
      this.syncMaterialResolution(line.material as LineMaterial);
    }
    this.keepFlagLockDebugOnTop();
  }

  private reuseFatLine(
    existing: Line2 | undefined,
    points: THREE.Vector3[],
    color: number,
    linewidth: number,
    opacity: number,
    renderOrder: number,
    dashed = false,
    buttCaps = false,
  ): Line2 {
    if (!existing) {
      return this.buildFatLineFromPoints(points, color, linewidth, opacity, renderOrder, dashed, buttCaps);
    }
    const safePoints =
      points.length >= 2 ? points : [new THREE.Vector3(), new THREE.Vector3(0, 0, 0.0001)];
    // Replacing the geometry keeps the compiled material. Updating positions in
    // place left a stale instance count when the visible run grew or shrank,
    // and the close satellite stroke then measured wide.
    const geometry = new LineGeometry();
    geometry.setFromPoints(safePoints);
    existing.geometry.dispose();
    existing.geometry = geometry;
    existing.computeLineDistances();
    existing.visible = true;
    this.syncMaterialResolution(existing.material as LineMaterial);
    return existing;
  }

  private buildFatLineFromPoints(
    points: THREE.Vector3[],
    color: number,
    linewidth: number,
    opacity: number,
    renderOrder: number,
    dashed = false,
    buttCaps = false,
  ): Line2 {
    const safePoints =
      points.length >= 2 ? points : [new THREE.Vector3(), new THREE.Vector3(0, 0, 0.0001)];
    const geometry = new LineGeometry();
    geometry.setFromPoints(safePoints);
    const material = new LineMaterial({
      color,
      linewidth,
      worldUnits: false,
      transparent: true,
      opacity,
      depthWrite: false,
      dashed,
      dashScale: 1,
      dashSize: 0.0012,
      gapSize: 0.0009,
      alphaToCoverage: true,
    });
    material.userData.baseWidth = linewidth;
    this.syncMaterialResolution(material);
    this.prepareLineMaterial(material, dashed);
    if (buttCaps) this.prepareButtCaps(material);
    this.lineMaterials.push(material);
    if (dashed) this.dashedMaterials.push(material);
    const line = new Line2(geometry, material);
    line.computeLineDistances();
    line.renderOrder = renderOrder;
    return line;
  }

  private computeTripFrame(coordinates: LonLat[]): { direction: THREE.Vector3; distance: number } | null {
    const points: LonLat[] = coordinates.slice();
    for (const stop of this.tripStops) {
      points.push([stop.lon, stop.lat]);
    }
    const center = new THREE.Vector3();
    for (const [lon, lat] of points) {
      center.add(lonLatToVector3(lon, lat, 1));
    }
    if (center.lengthSq() === 0) return null;
    center.normalize();

    const previousPosition = this.camera.position.clone();
    const previousQuaternion = this.camera.quaternion.clone();
    let low = MIN_DISTANCE;
    let high = Math.max(MAX_DISTANCE, this.frameDistance());
    let best = high;
    const mobile = this.camera.aspect < 1;
    const phone = (this.canvas.clientWidth || 0) <= 600;
    // Phone trip framing keeps about 11% side padding inside the map stage.
    const padX = phone ? 0.88 : mobile ? 0.8 : 0.9;
    const padY = phone ? 0.74 : mobile ? 0.68 : 0.76;

    for (let step = 0; step < 20; step += 1) {
      const mid = (low + high) / 2;
      this.camera.position.copy(center).multiplyScalar(mid);
      this.camera.lookAt(0, 0, 0);
      this.camera.updateMatrixWorld();
      let fits = true;
      for (const [lon, lat] of points) {
        lonLatToVector3(lon, lat, 1, this.world);
        this.projected.copy(this.world).project(this.camera);
        if (
          Math.abs(this.projected.x) > padX ||
          Math.abs(this.projected.y) > padY ||
          this.projected.z > 1
        ) {
          fits = false;
          break;
        }
      }
      if (fits) {
        best = mid;
        high = mid;
      } else {
        low = mid;
      }
    }

    this.camera.position.copy(previousPosition);
    this.camera.quaternion.copy(previousQuaternion);
    this.camera.updateMatrixWorld();
    return { direction: center, distance: Math.max(MIN_DISTANCE, best) };
  }

  private focusOnRoute(coordinates: LonLat[]): void {
    const frame = this.computeTripFrame(coordinates);
    if (!frame) return;
    this.framedDirection = frame.direction.clone();
    this.framedDistance = frame.distance;
    this.controls.maxDistance = Math.max(MAX_DISTANCE, this.frameDistance() * 1.18);
    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(frame.direction).multiplyScalar(this.framedDistance);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.camera.updateMatrixWorld();
    this.centerPhoneTrip();
  }

  private centerPhoneTrip(): void {
    if ((this.canvas.clientWidth || 0) > 600 || this.tripStops.length === 0) return;
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    const fabReserve = 78;
    const topPad = 36;
    const targetX = width / 2;
    const targetY = (topPad + Math.max(topPad + 40, height - fabReserve)) / 2;
    for (let step = 0; step < 10; step += 1) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let count = 0;
      for (const stop of this.tripStops) {
        const point = this.projectSurface(stop.lon, stop.lat);
        if (!point) continue;
        const flagH = stop.kind === "scenic" ? 34 : 26;
        minX = Math.min(minX, point.x - 12);
        maxX = Math.max(maxX, point.x + 12);
        minY = Math.min(minY, point.y - flagH);
        maxY = Math.max(maxY, point.y + 4);
        count += 1;
      }
      if (!count) return;
      const dx = targetX - (minX + maxX) / 2;
      const dy = targetY - (minY + maxY) / 2;
      if (Math.hypot(dx, dy) < 1.5) break;
      this.applyContentPan(dx, dy);
    }
    this.framedDirection = this.camera.position.clone().normalize();
    this.invalidate();
    this.emitMarkers();
  }

  private frameWorld(): void {
    const distance = this.frameDistance();
    this.fittedDistance = distance;
    this.controls.maxDistance = Math.max(MAX_DISTANCE, distance * 1.18);
    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(VIEW_DIRECTION).multiplyScalar(distance);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.camera.updateMatrixWorld();
  }

  private setViewMode(mode: ViewMode): void {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.handlers.onView?.(mode);
  }

  private noteManualCamera(): void {
    if (this.viewMode !== "world" || this.fly) return;
    const worldDistance = this.frameDistance();
    if (this.camera.position.length() < worldDistance * 0.92) {
      this.setViewMode("manual");
    }
  }

  private easeInOut(t: number): number {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  private stepFly(now: number): void {
    if (!this.fly) return;
    const raw = Math.min(1, (now - this.fly.startedAt) / FLY_MS);
    const t = this.easeInOut(raw);
    const direction = new THREE.Vector3();
    let distance = this.fly.startDistance;
    if (t <= FLY_ROTATE_SHARE) {
      const u = this.easeInOut(t / FLY_ROTATE_SHARE);
      // Great-circle slerp of the camera direction, then the zoom.
      const axis = new THREE.Vector3().crossVectors(this.fly.startDir, this.fly.endDir);
      if (axis.lengthSq() > 1e-10) {
        const angle = this.fly.startDir.angleTo(this.fly.endDir);
        direction.copy(this.fly.startDir).applyAxisAngle(axis.normalize(), angle * u);
      } else {
        direction.copy(this.fly.endDir);
      }
    } else {
      direction.copy(this.fly.endDir);
      const u = this.easeInOut((t - FLY_ROTATE_SHARE) / (1 - FLY_ROTATE_SHARE));
      distance = this.fly.startDistance + (this.fly.endDistance - this.fly.startDistance) * u;
    }
    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(direction).multiplyScalar(distance);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.camera.updateMatrixWorld();
    if (raw >= 1) {
      this.fly = null;
      this.focusOnRoute(this.tripRoute);
      this.rebuildCruiseRoute(true);
      this.rebuildScenicDashes(true);
      this.invalidate();
      this.canvas.dataset.flyInComplete = "1";
      this.canvas.dispatchEvent(new Event("fly-in-complete"));
      this.setViewMode("trip");
    }
  }

  private writeGlobeDisk(): void {
    const distance = this.camera.position.length();
    const center = projectWorld(this.camera, this.canvas, new THREE.Vector3(0, 0, 0));
    const stage = (this.canvas.parentElement ?? this.canvas).getBoundingClientRect();
    if (!center || !(distance > 1.001)) {
      this.canvas.dataset.globeCx = "";
      this.canvas.dataset.globeCy = "";
      this.canvas.dataset.globeR = "";
      return;
    }
    scratchAxis.copy(this.camera.position).normalize();
    scratchSide.crossVectors(scratchAxis, this.camera.up);
    if (scratchSide.lengthSq() < 1e-8) scratchSide.crossVectors(scratchAxis, new THREE.Vector3(1, 0, 0));
    scratchSide.normalize();
    const limbScale = Math.sqrt(Math.max(0, 1 - 1 / (distance * distance)));
    scratchLimb.copy(scratchAxis).multiplyScalar(1 / distance).addScaledVector(scratchSide, limbScale);
    const limb = projectWorld(this.camera, this.canvas, scratchLimb);
    if (!limb) {
      this.canvas.dataset.globeCx = "";
      this.canvas.dataset.globeCy = "";
      this.canvas.dataset.globeR = "";
      return;
    }
    const cx = center.x - stage.left;
    const cy = center.y - stage.top;
    const radius = Math.hypot(limb.x - center.x, limb.y - center.y);
    this.canvas.dataset.globeCx = cx.toFixed(2);
    this.canvas.dataset.globeCy = cy.toFixed(2);
    this.canvas.dataset.globeR = radius.toFixed(2);
  }

  private overlayFrame(): { originX: number; originY: number; width: number; height: number } {
    const canvasRect = this.canvas.getBoundingClientRect();
    const stageRect = (this.canvas.parentElement ?? this.canvas).getBoundingClientRect();
    return {
      originX: canvasRect.left - stageRect.left,
      originY: canvasRect.top - stageRect.top,
      width: canvasRect.width || 1,
      height: canvasRect.height || 1,
    };
  }

  private projectRoutePoint(
    lon: number,
    lat: number,
    width: number,
    height: number,
    originX = 0,
    originY = 0,
  ): ScreenPoint | null {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    lonLatToVector3(lon, lat, ROUTE_RADIUS, this.world);
    if (!Number.isFinite(this.world.x) || !Number.isFinite(this.world.y) || !Number.isFinite(this.world.z)) {
      return null;
    }
    const cameraDistance = this.camera.position.length();
    if (!Number.isFinite(cameraDistance) || cameraDistance <= 1) return null;
    const cameraDir = this.camera.position.clone().normalize();
    const facing = this.world.clone().normalize().dot(cameraDir);
    // Back-hemisphere points are on the far side of the globe. Drop them so the
    // screen polyline splits instead of bridging to the next visible point.
    if (!(facing > 0.08)) return null;
    const view = this.world.clone().applyMatrix4(this.camera.matrixWorldInverse);
    // Camera looks down -Z. A point on or behind the near plane has w <= 0 after
    // projection and can land tens of thousands of pixels away.
    if (!Number.isFinite(view.z) || view.z >= -this.camera.near) return null;
    this.projected.copy(this.world).project(this.camera);
    if (
      !Number.isFinite(this.projected.x) ||
      !Number.isFinite(this.projected.y) ||
      !Number.isFinite(this.projected.z) ||
      this.projected.z > 1 ||
      this.projected.z < -1
    ) {
      return null;
    }
    const x = originX + (this.projected.x * 0.5 + 0.5) * width;
    const y = originY + (-this.projected.y * 0.5 + 0.5) * height;
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) return null;
    return { x, y };
  }

  private emitMarkers(): void {
    if (!this.handlers.onMarkers) return;
    this.camera.updateMatrixWorld();
    const frame = this.overlayFrame();
    const width = frame.width;
    const height = frame.height;
    const cameraDistance = this.camera.position.length();
    this.writeGlobeDisk();
    const showLabels =
      this.framedDistance > 0
        ? cameraDistance <= this.framedDistance * 1.28
        : cameraDistance <= 2.4;
    const clusterZoom =
      this.framedDistance > 0
        ? cameraDistance > this.framedDistance * 1.04
        : cameraDistance > 2.2;
    const markers = this.tripStops.map((stop) => {
      // Pole base is the route surface point, not the globe mesh under it.
      lonLatToVector3(stop.lon, stop.lat, ROUTE_RADIUS, this.world);
      const facing = surfaceFacing(this.world, this.camera.position);
      const view = this.world.clone().applyMatrix4(this.camera.matrixWorldInverse);
      this.projected.copy(this.world).project(this.camera);
      const visible =
        facing > 0.04 &&
        Number.isFinite(view.z) &&
        view.z < -this.camera.near &&
        Number.isFinite(this.projected.x) &&
        Number.isFinite(this.projected.y) &&
        Number.isFinite(this.projected.z) &&
        this.projected.z < 1 &&
        this.projected.x >= -1.15 &&
        this.projected.x <= 1.15 &&
        this.projected.y >= -1.15 &&
        this.projected.y <= 1.15;
      return {
        id: stop.id,
        x: frame.originX + (this.projected.x * 0.5 + 0.5) * width,
        y: frame.originY + (-this.projected.y * 0.5 + 0.5) * height,
        visible,
        showLabels,
        clusterZoom,
        kind: stop.kind,
        sortOrder: stop.sortOrder,
        facing,
      };
    });
    const route: ScreenPoint[] = [];
    let routeBroken = true;
    for (let i = 0; i < this.tripRoute.length; i += 1) {
      const [lon, lat] = this.tripRoute[i];
      const point = this.projectRoutePoint(lon, lat, width, height, frame.originX, frame.originY);
      if (!point) {
        routeBroken = true;
        continue;
      }
      route.push(routeBroken ? { ...point, gap: true } : point);
      routeBroken = false;
    }
    const countries = this.tripCountries.map((country) => {
      const framed = this.framedDistance > 0 ? this.framedDistance : 2.2;
      const zoom = framed / Math.max(cameraDistance, 0.2);
      const fontSize = Math.min(18, Math.max(10, 12.5 * Math.pow(zoom, 0.32)));
      const role: "route" | "neighbor" = country.role === "neighbor" ? "neighbor" : "route";
      lonLatToVector3(country.lon, country.lat, MARKER_RADIUS, this.world);
      const facing = surfaceFacing(this.world, this.camera.position);
      const fade = limbFade(facing);
      const view = this.world.clone().applyMatrix4(this.camera.matrixWorldInverse);
      this.projected.copy(this.world).project(this.camera);
      const onScreen =
        Number.isFinite(this.projected.x) &&
        Number.isFinite(this.projected.y) &&
        Number.isFinite(this.projected.z) &&
        this.projected.z < 1 &&
        this.projected.x >= -1 &&
        this.projected.x <= 1 &&
        this.projected.y >= -1 &&
        this.projected.y <= 1;
      const visible =
        fade > 0 &&
        Number.isFinite(view.z) &&
        view.z < -this.camera.near &&
        onScreen;
      const x = frame.originX + (this.projected.x * 0.5 + 0.5) * width;
      const y = frame.originY + (-this.projected.y * 0.5 + 0.5) * height;
      return {
        id: country.id,
        name: country.name,
        lon: country.lon,
        lat: country.lat,
        x,
        y,
        visible,
        opacity: visible ? (role === "neighbor" ? 0.52 : 0.72) * fade : 0,
        fontSize,
        role,
        facing,
        candidates: [
          {
            lon: country.lon,
            lat: country.lat,
            x,
            y,
            visible,
          },
        ],
      };
    });
    this.handlers.onMarkers(markers, route, countries);
  }

  private syncMaterialResolution(material: LineMaterial): void {
    // LineSegments2 copies the renderer's logical viewport into resolution on
    // each draw, and linewidth is already in CSS pixels. Scaling either by the
    // device pixel ratio changes the stroke between zooms.
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    material.resolution.set(width, height);
    const base = material.userData.baseWidth as number | undefined;
    if (base) material.linewidth = base;
  }

  private updateRouteStyle(): void {
    for (const material of this.lineMaterials) this.syncMaterialResolution(material);
    for (const material of this.outlineMaterials) {
      if (material instanceof LineMaterial) this.syncMaterialResolution(material);
    }
    this.updateDashSize();
  }

  private updateDashSize(): void {
    if (this.fly) return;
    this.rebuildCruiseRoute();
    this.rebuildScenicDashes();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    this.resizeObserver?.disconnect();
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost);
    window.visualViewport?.removeEventListener("resize", this.handleViewportChange);
    window.visualViewport?.removeEventListener("scroll", this.handleViewportChange);
    window.removeEventListener("resize", this.handleViewportChange);
    this.gestures.dispose();
    this.satellite.dispose();
    this.controls.dispose();

    this.scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) {
        material.forEach((entry) => entry.dispose());
      } else if (material) {
        material.dispose();
      }
    });

    this.renderer.dispose();
    this.outlineWorker?.terminate();
    this.outlineWorker = null;
  }

  private workerCall<T>(payload: Record<string, unknown>): Promise<T> {
    if (!this.outlineWorker) {
      this.outlineWorker = new Worker(new URL("./outlineWorker.ts", import.meta.url), { type: "module" });
    }
    const id = ++this.outlineWorkerSeq;
    const worker = this.outlineWorker;
    return new Promise((resolve, reject) => {
      const onMessage = (event: MessageEvent<{ id: number }>) => {
        if (event.data.id !== id) return;
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        resolve(event.data as T);
      };
      const onError = () => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        worker.terminate();
        if (this.outlineWorker === worker) this.outlineWorker = null;
        reject(new Error("Outline worker failed."));
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.postMessage({ ...payload, id });
    });
  }

  private buildGlobeBody(): void {
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(GLOBE_RADIUS * 0.997, 96, 72),
      new THREE.MeshBasicMaterial({ color: 0x080808 }),
    );
    sphere.name = "globe-body";
    this.scene.add(sphere);

    const atmosphere = new THREE.Mesh(
      new THREE.SphereGeometry(GLOBE_RADIUS * 1.018, 96, 72),
      this.createAtmosphereMaterial(0.55, 3.8),
    );
    atmosphere.name = "globe-atmosphere";
    atmosphere.renderOrder = 3;
    this.scene.add(atmosphere);
  }

  private addGraticule(): void {
    const graticule = new THREE.LineSegments(
      buildGraticuleGeometry(),
      new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }),
    );
    graticule.name = "globe-graticule";
    graticule.renderOrder = 1;
    this.graticule = graticule;
    this.scene.add(graticule);
  }

  private coverageBounds(): [number, number, number, number] | null {
    return this.detailWanted && this.detailReady && this.tripUsesDetailTile() ? this.detailBounds : null;
  }

  private routeIntersectsBounds(
    route: LonLat[],
    bbox: [number, number, number, number],
  ): boolean {
    return route.some(
      ([lon, lat]) => lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3],
    );
  }

  private tripUsesDetailTile(): boolean {
    const bbox = this.detailBounds ?? this.detailTiles.find((tile) => tile.url === this.activeDetailUrl)?.bbox;
    if (!bbox || this.tripRoute.length < 2) return false;
    return this.routeIntersectsBounds(this.tripRoute, bbox);
  }

  private selectDetailTile(): void {
    const match = this.detailTiles.find((tile) => this.routeIntersectsBounds(this.tripRoute, tile.bbox));
    const nextUrl = match?.url ?? null;
    if (nextUrl === this.activeDetailUrl) return;
    this.activeDetailUrl = nextUrl;
    this.detailReady = false;
    this.detailLoading = null;
    this.detailTile = null;
    this.detailBounds = match?.bbox ?? null;
    if (this.detailLayer) {
      this.scene.remove(this.detailLayer);
      this.detailLayer = null;
    }
  }

  private replaceLinePositions(lines: LineSegments2 | THREE.LineSegments, positions: number[]): void {
    const safe = positions.length >= 6 ? positions : [0, 0, 0, 0, 0, 0.0001];
    if ((lines as LineSegments2).isLineSegments2) {
      (lines.geometry as LineSegmentsGeometry).setPositions(safe);
      return;
    }
    lines.geometry.setAttribute("position", new THREE.Float32BufferAttribute(safe, 3));
  }

  private outlineBuffer(key: string): number[] {
    return this.outlinePositionCache.get(key) ?? [];
  }

  private storeOutlinePositions(key: string, lines: LonLat[][], densify: boolean, radius: number): void {
    this.outlinePositionCache.set(
      key,
      densify ? densifyPolylinePositions(lines, radius) : outlinePositionsFromLines(lines),
    );
  }

  private storeCoverageBuffers(
    prefix: string,
    plain: LonLat[][],
    noRiver: LonLat[][],
    bounds: [number, number, number, number] | null,
  ): void {
    const tag = bounds ? "clip" : "open";
    this.storeOutlinePositions(`${prefix}:${tag}:0`, clipLinesOutsideBounds(plain, bounds), false, LINE_RADIUS);
    this.storeOutlinePositions(`${prefix}:${tag}:1`, clipLinesOutsideBounds(noRiver, bounds), false, LINE_RADIUS);
  }

  private precomputeWorldOutlines(): void {
    if (!this.worldCountries || this.worldOutlineNoRiver.length === 0) return;
    // River-trimmed outlines are built ahead of time. Zoom and the detail tile
    // only swap or clip the stored lines.
    if (this.worldOutlinePlain.length === 0) {
      this.worldOutlinePlain = countryOutlineLines(this.worldCountries);
    }
    this.storeCoverageBuffers("world", this.worldOutlinePlain, this.worldOutlineNoRiver, null);
    this.storeOutlinePositions("world-rivers:open", this.worldRiverSource, true, RIVER_RADIUS);
    if (this.detailBounds) {
      this.storeCoverageBuffers("world", this.worldOutlinePlain, this.worldOutlineNoRiver, this.detailBounds);
      this.storeOutlinePositions(
        "world-rivers:clip",
        clipLinesOutsideBounds(this.worldRiverSource, this.detailBounds),
        true,
        RIVER_RADIUS,
      );
    }
  }

  private precomputeMidOutlines(): void {
    if (!this.midCountries || this.midOutlineNoRiver.length === 0) return;
    if (this.midOutlinePlain.length === 0) {
      this.midOutlinePlain = countryOutlineLines(this.midCountries);
    }
    this.storeCoverageBuffers("mid", this.midOutlinePlain, this.midOutlineNoRiver, null);
    if (this.detailBounds) {
      this.storeCoverageBuffers("mid", this.midOutlinePlain, this.midOutlineNoRiver, this.detailBounds);
    }
  }

  private precomputeDetailOutlines(): void {
    if (!this.detailTile) return;
    void this.prepareDetailOutlines();
  }

  private async prepareDetailOutlines(): Promise<void> {
    if (!this.detailTile) return;
    const tile = this.detailTile;
    const route = this.tripRoute;
    const key = `${this.activeDetailUrl ?? ""}:${route.length}:${route[0]?.join(",") ?? ""}:${route[route.length - 1]?.join(",") ?? ""}`;
    if (key === this.detailOutlineKey && this.detailOutlinePlain.length > 0) return;
    try {
      const result = await this.workerCall<{
        plain: LonLat[][];
        noRiver: LonLat[][];
        rivers: LonLat[][];
      }>({ kind: "detail", tile, route });
      if (this.disposed || this.detailTile !== tile) return;
      this.detailOutlinePlain = result.plain;
      this.detailOutlineNoRiver = result.noRiver;
      this.detailRiverLines = result.rivers;
    } catch {
      if (this.disposed || this.detailTile !== tile) return;
      this.detailOutlinePlain = [];
      this.detailOutlineNoRiver = [];
      this.detailRiverLines = [];
    }
    this.detailOutlineKey = key;
    const bounds = tile.bbox;
    this.storeOutlinePositions(
      "detail:0",
      clipLinesInsideBounds(this.detailOutlinePlain, bounds),
      true,
      OUTLINE_RADIUS,
    );
    this.storeOutlinePositions(
      "detail:1",
      clipLinesInsideBounds(this.detailOutlineNoRiver, bounds),
      true,
      OUTLINE_RADIUS,
    );
    this.storeOutlinePositions(
      "detail-rivers",
      clipLinesInsideBounds(this.detailRiverLines, bounds),
      true,
      RIVER_RADIUS,
    );
    this.rebuildDetailLines();
    this.invalidate();
  }

  private worldOutlinePositions(): number[] {
    const clipped = Boolean(this.coverageBounds());
    const rivers = this.riversOnMap();
    return this.outlineBuffer(`world:${clipped ? "clip" : "open"}:${rivers ? 1 : 0}`);
  }

  private worldRiverPositions(): number[] {
    const clipped = Boolean(this.coverageBounds());
    return this.outlineBuffer(`world-rivers:${clipped ? "clip" : "open"}`);
  }

  private midOutlinePositions(): number[] {
    const clipped = Boolean(this.coverageBounds());
    const rivers = this.riversOnMap();
    return this.outlineBuffer(`mid:${clipped ? "clip" : "open"}:${rivers ? 1 : 0}`);
  }

  private riversOnMap(): boolean {
    return this.satellite.getOpacity() < 0.15;
  }

  private syncRiverVisibility(visible: boolean): void {
    for (const layer of [this.worldLines, this.lowDetailLines, this.detailLayer]) {
      if (!layer) continue;
      for (const child of layer.children) {
        if (child.name.endsWith("-rivers")) child.visible = visible;
      }
    }
    if (this.riverBordersHidden === visible) return;
    this.riverBordersHidden = visible;
    const worldCountries = this.worldLines?.getObjectByName("globe-world-countries") as LineSegments2 | THREE.LineSegments | undefined;
    const midCountries = this.lowDetailLines?.getObjectByName("globe-countries") as LineSegments2 | THREE.LineSegments | undefined;
    if (worldCountries) this.replaceLinePositions(worldCountries, this.worldOutlinePositions());
    if (midCountries) this.replaceLinePositions(midCountries, this.midOutlinePositions());
    this.rebuildDetailLines();
  }

  private syncCoarseCoverage(): void {
    const clipped = Boolean(this.coverageBounds());
    if (clipped === this.coarseClipped && this.worldLines) return;
    this.coarseClipped = clipped;
    const worldCountries = this.worldLines?.getObjectByName("globe-world-countries") as LineSegments2 | THREE.LineSegments | undefined;
    const worldRivers = this.worldLines?.getObjectByName("globe-world-rivers") as LineSegments2 | THREE.LineSegments | undefined;
    const midCountries = this.lowDetailLines?.getObjectByName("globe-countries") as LineSegments2 | THREE.LineSegments | undefined;
    if (worldCountries) this.replaceLinePositions(worldCountries, this.worldOutlinePositions());
    if (worldRivers) this.replaceLinePositions(worldRivers, this.worldRiverPositions());
    if (midCountries) this.replaceLinePositions(midCountries, this.midOutlinePositions());
    this.refreshMidRivers();
    this.canvas.dataset.coarseClipped = clipped ? "1" : "0";
  }

  private async installWorldOutlines(
    collection: CountryCollection,
    rivers: RiverCollection,
    trimmed: LonLat[][] | null,
  ): Promise<void> {
    const plain = countryOutlineLines(collection);
    const outlines = trimmed ?? (await this.trimInWorker(plain, rivers.lines));
    if (this.disposed) return;
    this.addWorldOutlines(collection, rivers, outlines);
    this.invalidate();
  }

  private async trimInWorker(borders: LonLat[][], rivers: LonLat[][]): Promise<LonLat[][]> {
    try {
      const result = await this.workerCall<{ lines: LonLat[][] }>({ kind: "trim", borders, rivers });
      return result.lines;
    } catch {
      // Keep the main thread free. Untrimmed borders are preferable to a multi-second freeze.
      return borders;
    }
  }

  private addWorldOutlines(
    collection: CountryCollection,
    rivers: RiverCollection,
    trimmed: LonLat[][] | null,
  ): void {
    this.worldCountries = collection;
    this.worldRiverSource = rivers.lines;
    this.worldOutlinePlain = countryOutlineLines(collection);
    // Missing trim assets are filled by the worker before this runs.
    this.worldOutlineNoRiver = trimmed ?? this.worldOutlinePlain;
    this.precomputeWorldOutlines();
    const layer = new THREE.Group();
    layer.name = "globe-world";
    const countries = this.buildFatSegments(
      this.worldOutlinePositions(),
      WORLD_OUTLINE_COLOR,
      OUTLINE_WIDTH,
      WORLD_OUTLINE_OPACITY,
      1,
    );
    countries.name = "globe-world-countries";
    layer.add(countries);
    if (rivers.lines.length > 0) {
      const riverLines = this.buildFatSegments(
        this.worldRiverPositions(),
        RIVER_COLOR,
        RIVER_WIDTH,
        RIVER_OPACITY,
        1,
      );
      riverLines.name = "globe-world-rivers";
      (riverLines.material as LineMaterial).userData.river = true;
      riverLines.renderOrder = 3;
      layer.add(riverLines);
    }
    this.worldLines = layer;
    this.scene.add(layer);
    this.updateLevelOfDetail();
  }

  private addCountryOutlines(
    collection: CountryCollection,
    rivers: RiverCollection,
    trimmed: LonLat[][] | null,
  ): void {
    this.midCountries = collection;
    this.midRiverSource = rivers.lines;
    this.midOutlinePlain = countryOutlineLines(collection);
    this.midOutlineNoRiver = trimmed ?? this.midOutlinePlain;
    this.precomputeMidOutlines();
    const layer = new THREE.Group();
    layer.name = "globe-mid";
    const countries = this.buildFatSegments(
      this.midOutlinePositions(),
      OUTLINE_COLOR,
      OUTLINE_WIDTH,
      OUTLINE_OPACITY,
      1,
    );
    countries.name = "globe-countries";
    layer.add(countries);
    this.midRiverAwayFromCruise = null;
    this.midRiverJob += 1;
    this.midRiverPending = false;
    this.lowDetailLines = layer;
    this.lowDetailLines.visible = false;
    this.scene.add(layer);
    this.refreshMidRivers();
    this.updateLevelOfDetail();
  }

  private async prepareMidRivers(): Promise<void> {
    if (this.midRiverAwayFromCruise || this.midRiverPending || this.midRiverSource.length === 0) return;
    this.midRiverPending = true;
    const job = ++this.midRiverJob;
    const rivers = this.midRiverSource;
    const route = this.tripRoute;
    try {
      const result = await this.workerCall<{ lines: LonLat[][] }>({ kind: "mid-rivers", rivers, route });
      if (this.disposed || job !== this.midRiverJob) return;
      this.midRiverAwayFromCruise = result.lines;
    } catch {
      if (this.disposed || job !== this.midRiverJob) return;
      this.midRiverAwayFromCruise = rivers;
    } finally {
      if (job === this.midRiverJob) this.midRiverPending = false;
    }
    this.midRiverOpenPositions = densifyPolylinePositions(this.midRiverAwayFromCruise, RIVER_RADIUS);
    this.midRiverClipPositions = this.detailBounds
      ? densifyPolylinePositions(clipLinesOutsideBounds(this.midRiverAwayFromCruise, this.detailBounds), RIVER_RADIUS)
      : null;
    this.refreshMidRivers();
    this.invalidate();
  }

  private refreshMidRivers(): void {
    if (!this.lowDetailLines) return;
    const previous = this.lowDetailLines.getObjectByName("globe-mid-rivers") as LineSegments2 | THREE.LineSegments | undefined;
    if (this.midRiverSource.length === 0) {
      if (previous) previous.visible = false;
      return;
    }
    if (!this.midRiverAwayFromCruise) {
      void this.prepareMidRivers();
      if (previous) previous.visible = false;
      return;
    }
    const positions = this.coverageBounds() ? this.midRiverClipPositions : this.midRiverOpenPositions;
    if (!positions || positions.length === 0) {
      if (previous) previous.visible = false;
      return;
    }
    if (previous) {
      this.replaceLinePositions(previous, positions);
      previous.visible = true;
      return;
    }
    const riverLines = this.buildFatSegments(
      positions,
      RIVER_COLOR,
      RIVER_WIDTH,
      RIVER_OPACITY,
      1,
    );
    riverLines.name = "globe-mid-rivers";
    (riverLines.material as LineMaterial).userData.river = true;
    riverLines.renderOrder = 3;
    this.lowDetailLines.add(riverLines);
  }

  private prepareLineMaterial(material: LineMaterial, dashed: boolean): void {
    material.alphaToCoverage = true;
    if (!dashed) return;
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "if ( mod( vLineDistance + dashOffset, dashSize + gapSize ) > dashSize ) discard; // todo - FIX",
        `float dashCycle = dashSize + gapSize;
				float dashPos = mod( vLineDistance + dashOffset, dashCycle );
				float dashAA = max( fwidth( vLineDistance ), 1e-5 );
				float dashMask = smoothstep( 0.0, dashAA, dashPos ) * ( 1.0 - smoothstep( dashSize - dashAA, dashSize + dashAA, dashPos ) );
				if ( dashMask < 0.02 ) discard;
				alpha *= dashMask;`,
      );
    };
    material.customProgramCacheKey = () => "scenic-dash-aa";
  }

  private prepareButtCaps(material: LineMaterial): void {
    // Screen-space fat lines extend round caps past each segment. Discard those
    // cap pixels so a scenic dash stays a short stroke instead of a pill.
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "void main() {",
        "void main() {\n\t\t\t\tif ( vUv.y < -1.0 || vUv.y > 1.0 ) discard;",
      );
    };
    material.customProgramCacheKey = () => "scenic-butt-cap";
  }

  private buildFatSegments(
    positions: number[],
    color: number,
    linewidth: number,
    opacity: number,
    renderOrder: number,
  ): LineSegments2 | THREE.LineSegments {
    if (this.softwareRenderer && /swiftshader|software/i.test(this.rendererName)) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.Float32BufferAttribute(positions.length >= 6 ? positions : [0, 0, 0, 0, 0, 0.0001], 3),
      );
      const material = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false,
      });
      material.userData.baseWidth = linewidth;
      material.userData.baseColor = color;
      material.userData.baseOpacity = opacity;
      this.outlineMaterials.push(material);
      const lines = new THREE.LineSegments(geometry, material);
      lines.renderOrder = renderOrder;
      return lines;
    }
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(positions.length >= 6 ? positions : [0, 0, 0, 0, 0, 0.0001]);
    const material = new LineMaterial({
      color,
      linewidth,
      worldUnits: false,
      transparent: true,
      opacity,
      depthWrite: false,
      alphaToCoverage: true,
    });
    material.userData.baseWidth = linewidth;
    material.userData.baseColor = color;
    material.userData.baseOpacity = opacity;
    this.syncMaterialResolution(material);
    this.prepareLineMaterial(material, false);
    this.outlineMaterials.push(material);
    const lines = new LineSegments2(geometry, material);
    lines.renderOrder = renderOrder;
    return lines;
  }

  private lookingAtCruise(): boolean {
    if (!this.framedDirection && this.tripRoute.length < 2) return false;
    const target = this.framedDirection ?? this.routeCenter();
    if (!target) return false;
    return this.camera.position.clone().normalize().dot(target) > 0.72;
  }

  private routeCenter(): THREE.Vector3 | null {
    if (this.tripRoute.length < 2) return null;
    const center = new THREE.Vector3();
    for (const [lon, lat] of this.tripRoute) center.add(lonLatToVector3(lon, lat, 1));
    if (center.lengthSq() === 0) return null;
    return center.normalize();
  }

  private updateLevelOfDetail(): void {
    const distance = this.camera.position.length();
    if (!this.midWanted && distance < MID_DISTANCE) this.midWanted = true;
    if (this.midWanted && distance > MID_DISTANCE + LOD_HYSTERESIS) this.midWanted = false;
    const looking = this.lookingAtCruise() && this.tripUsesDetailTile();
    if (!this.detailWanted && distance < DETAIL_DISTANCE && looking) this.detailWanted = true;
    if (this.detailWanted && (distance > DETAIL_DISTANCE + LOD_HYSTERESIS || !looking)) {
      this.detailWanted = false;
    }
    if (this.midWanted) void this.ensureMidLayer();
    if (this.detailWanted) void this.ensureDetailLayer();
    // Inside the detail tile the coarse and mid lines clip away so only one
    // border set shows. The coarse wireframe itself fades out once the mid
    // outlines are fully drawn, and returns as the view zooms back out.
    if (this.worldLines) this.worldLines.visible = true;
    this.syncCoarseCoverage();
    this.stepLodFade();
    if (this.lowDetailLines) this.lowDetailLines.visible = this.midFade > 0.01;
    if (this.detailLayer) this.detailLayer.visible = this.detailFade > 0.01;
    if (this.graticule) {
      this.graticule.visible = distance >= DETAIL_DISTANCE && this.satellite.getOpacity() < 0.2;
    }
    const lod = this.detailFade > 0.5 ? "10m" : this.midFade > 0.5 ? "50m" : "110m";
    this.canvas.dataset.lineLod = lod;
    this.canvas.dataset.coarseLayer = this.worldLines?.visible ? "1" : "0";
    this.canvas.dataset.midFade = this.midFade.toFixed(2);
    this.canvas.dataset.detailFade = this.detailFade.toFixed(2);
    this.canvas.dataset.outlineWidth = OUTLINE_WIDTH.toFixed(2);
  }

  private stepLodFade(): void {
    const now = performance.now();
    const elapsed = this.lodFadeAt > 0 ? Math.min(64, now - this.lodFadeAt) : 16;
    this.lodFadeAt = now;
    const step = elapsed / LOD_FADE_MS;
    const midTarget = this.midWanted && this.lowDetailLines ? 1 : 0;
    const detailTarget = this.detailWanted && this.detailReady ? 1 : 0;
    this.midFade = moveToward(this.midFade, midTarget, step);
    this.detailFade = moveToward(this.detailFade, detailTarget, step);
  }

  private applyLodFade(): void {
    // The coarse wireframe stays in the scene, and fades out while the mid
    // outlines are fully drawn so the two border sets do not stack.
    const coarseFade = this.lowDetailLines ? 1 - this.midFade : 1;
    this.fadeLayer(this.worldLines, coarseFade);
    this.fadeLayer(this.lowDetailLines, this.midFade);
    this.fadeLayer(this.detailLayer, this.detailFade);
  }

  private fadeLayer(layer: THREE.Group | null, fade: number): void {
    if (!layer) return;
    // Alpha-to-coverage rewrites edge alpha from the line shape and ignores
    // material opacity, so a fully faded outline still draws. Drop the layer
    // once the fade reaches zero.
    layer.visible = fade > 0.01;
    layer.traverse((object) => {
      const lines = object as LineSegments2;
      const material = lines.material as LineMaterial | undefined;
      if (!material || Array.isArray(material)) return;
      const base = material.userData.baseOpacity as number | undefined;
      if (base === undefined) return;
      // White satellite borders stay at the map opacity. The old +0.12 boost
      // brightened the fringe until the close stroke measured 1.50 CSS px.
      // Headless software GL leaves that fringe too dim to sample, so the
      // satellite stroke measures 0.50 CSS px unless the opacity is lifted a little.
      const imagery = this.satellite.getOpacity() > 0.15;
      material.opacity = imagery ? Math.min(1, base * fade + 0.28) : base * fade;
      material.transparent = true;
    });
  }

  private applyImageryStyle(): void {
    const opacity = this.satellite.getOpacity();
    const imagery = opacity > 0.15;
    for (const material of this.outlineMaterials) {
      const base = material.userData.baseColor as number | undefined;
      const baseOpacity = material.userData.baseOpacity as number | undefined;
      if (base === undefined) continue;
      // White and pale cyan stay readable on satellite photography.
      if (material.userData.river) {
        material.color.set(RIVER_COLOR);
        if (baseOpacity !== undefined) material.opacity = baseOpacity;
        continue;
      }
      const imageryColor = base === 0xd7e7f2 ? 0xd7f3ff : 0xffffff;
      material.color.set(imagery ? imageryColor : base);
      if (baseOpacity !== undefined) {
        material.opacity = baseOpacity;
      }
    }
    this.syncRiverVisibility(!imagery);
    this.canvas.dataset.satelliteOpacity = opacity.toFixed(2);
    this.canvas.dataset.satelliteTiles = String(this.satellite.tilesLoaded);
    this.canvas.dataset.satelliteVisible = String(this.satellite.tilesVisible);
    this.canvas.dataset.satelliteRequested = String(this.satellite.tilesRequested);
    this.canvas.dataset.satelliteZoom = String(this.satellite.chosenZoom);
    this.canvas.dataset.satelliteNeededZoom = String(this.satellite.neededZoom);
    this.canvas.dataset.imageryMode = this.satellite.getMode();
    this.canvas.dataset.viewSpanKm = viewSpanKm(this.camera).toFixed(1);
    const look = this.camera.position.clone().normalize();
    const lat = 90 - THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(look.y, -1, 1)));
    this.canvas.dataset.viewLat = lat.toFixed(2);
    this.setImageryVisible(opacity > 0.01);
  }

  private setImageryVisible(visible: boolean): void {
    if (this.imageryVisible === visible) return;
    this.imageryVisible = visible;
    this.handlers.onImagery?.(visible);
  }

  private ensureMidLayer(): Promise<void> {
    if (this.lowDetailLines || this.midLoading) return this.midLoading ?? Promise.resolve();
    this.midLoading = this.loadMidLayer();
    return this.midLoading;
  }

  private async loadMidLayer(): Promise<void> {
    try {
      const [countryResponse, riverResponse, trimmed] = await Promise.all([
        fetchGeo(geoUrl("/geo/countries-50m.geojson")),
        fetchGeo(geoUrl("/geo/rivers-50m.json")),
        loadTrimmedOutlines("/geo/outlines-50m-noriver.json"),
      ]);
      if (!countryResponse.ok) {
        throw new Error(`Country outlines failed to load (${countryResponse.status}).`);
      }
      const collection = (await countryResponse.json()) as CountryCollection;
      const rivers = riverResponse.ok
        ? ((await riverResponse.json()) as RiverCollection)
        : { lines: [] };
      if (this.disposed) return;
      const outlines = trimmed ?? (await this.trimInWorker(countryOutlineLines(collection), rivers.lines));
      if (this.disposed) return;
      this.addCountryOutlines(collection, rivers, outlines);
      this.invalidate();
    } catch {
      this.midLoading = null;
    }
  }

  private ensureDetailManifest(): Promise<void> {
    if (this.detailTiles.length > 0) return Promise.resolve();
    return this.loadDetailManifest();
  }

  private async loadDetailManifest(): Promise<void> {
    try {
      const response = await fetchGeo(geoUrl("/geo/detail-tiles.json"));
      if (!response.ok) return;
      const manifest = (await response.json()) as {
        tiles?: { url: string; bbox: [number, number, number, number] }[];
      };
      if (this.disposed) return;
      this.detailTiles = manifest.tiles ?? [];
      this.selectDetailTile();
      if (this.tripUsesDetailTile()) void this.ensureDetailLayer();
    } catch {
      this.detailTiles = [];
    }
  }

  private ensureDetailLayer(): Promise<void> {
    if (!this.activeDetailUrl) return Promise.resolve();
    if (this.detailReady || this.detailLoading) {
      return this.detailLoading ?? Promise.resolve();
    }
    this.detailLoading = this.loadDetailLayer();
    return this.detailLoading;
  }

  private rebuildDetailLines(): void {
    if (!this.detailLayer || !this.detailTile) return;
    const replace = (name: string, positions: number[]) => {
      const lines = this.detailLayer?.getObjectByName(name) as LineSegments2 | THREE.LineSegments | undefined;
      if (lines) this.replaceLinePositions(lines, positions);
    };
    replace("globe-detail-borders", this.outlineBuffer(`detail:${this.riversOnMap() ? 1 : 0}`));
    replace("globe-detail-rivers", this.outlineBuffer("detail-rivers"));
  }

  private async loadDetailLayer(): Promise<void> {
    const url = this.activeDetailUrl;
    if (!url) {
      this.detailLoading = null;
      return;
    }
    try {
      const response = await fetchGeo(geoUrl(url));
      if (!response.ok) {
        throw new Error(`Detail outlines failed to load (${response.status}).`);
      }
      const tile = (await response.json()) as DetailTile;
      if (this.disposed || this.activeDetailUrl !== url) return;
      const layer = new THREE.Group();
      layer.name = "globe-detail";
      this.detailTile = tile;
      this.detailBounds = tile.bbox;
      await this.prepareDetailOutlines();
      if (this.disposed || this.activeDetailUrl !== url) return;
      this.precomputeWorldOutlines();
      this.precomputeMidOutlines();
      this.midRiverClipPositions = null;
      this.midRiverAwayFromCruise = null;
    this.midRiverJob += 1;
    this.midRiverPending = false;
      // Detail geometry extends past the tile bbox. Coarse lines resume outside
      // that box, so an unclipped detail stroke draws a second border beside them.
      const borders = this.buildFatSegments(
        this.outlineBuffer(`detail:${this.riversOnMap() ? 1 : 0}`),
        OUTLINE_COLOR,
        OUTLINE_WIDTH,
        OUTLINE_OPACITY + 0.08,
        2,
      );
      borders.name = "globe-detail-borders";
      const rivers = this.buildFatSegments(
        this.outlineBuffer("detail-rivers"),
        RIVER_COLOR,
        RIVER_WIDTH,
        RIVER_OPACITY,
        3,
      );
      rivers.name = "globe-detail-rivers";
      (rivers.material as LineMaterial).userData.river = true;
      layer.add(borders);
      layer.add(rivers);
      layer.visible = false;
      this.detailLayer = layer;
      this.scene.add(layer);
      this.detailReady = true;
      this.coarseClipped = false;
      this.syncCoarseCoverage();
      this.invalidate();
    } catch {
      this.detailLoading = null;
    }
  }

  private createAtmosphereMaterial(
    intensity: number,
    power: number,
  ): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      uniforms: {
        uColor: { value: new THREE.Color(0xf3a84f) },
        uIntensity: { value: intensity },
        uPower: { value: power },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewPosition;
        void main() {
          vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
          vViewPosition = viewPosition.xyz;
          vNormal = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * viewPosition;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uIntensity;
        uniform float uPower;
        varying vec3 vNormal;
        varying vec3 vViewPosition;
        void main() {
          vec3 normal = normalize(vNormal);
          vec3 viewDir = normalize(-vViewPosition);
          float fresnel = pow(1.0 - max(dot(normal, viewDir), 0.0), uPower);
          float alpha = fresnel * uIntensity;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
    });
  }

  private frameDistance(): number {
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const aspect = Math.max(this.camera.aspect, 0.1);
    const height = Math.max(this.canvas.clientHeight, 1);
    // Short stages keep the world globe above the footnote and toolbar.
    const bottomChrome = height < 640 ? 124 : 0;
    const usable = Math.max(height - bottomChrome, height * 0.58);
    const margin = FRAME_MARGIN * (height / usable);
    const fitHeight = margin / Math.tan(vFov / 2);
    const fitWidth = margin / (Math.tan(vFov / 2) * aspect);
    return Math.max(fitHeight, fitWidth, 3.6);
  }

  private resize(): void {
    const parent = this.canvas.parentElement ?? this.canvas;
    const width = Math.max(parent.clientWidth, 1);
    const height = Math.max(parent.clientHeight, 1);
    const previousFit = this.fittedDistance;
    const currentDistance = this.camera.position.distanceTo(this.controls.target);

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(width, height, false);
    this.invalidate();

    const nextFit = this.frameDistance();
    this.controls.maxDistance = Math.max(MAX_DISTANCE, nextFit * 1.18);
    if (this.viewMode === "trip" && this.tripRoute.length >= 2 && this.framedDirection) {
      if (Math.abs(currentDistance - this.framedDistance) < 0.12) {
        this.focusOnRoute(this.tripRoute);
      }
    } else if (this.viewMode === "world" && Math.abs(currentDistance - previousFit) < 0.12) {
      this.camera.position.copy(VIEW_DIRECTION).multiplyScalar(nextFit);
      this.controls.update();
      this.camera.updateMatrixWorld();
    }
    this.fittedDistance = nextFit;
    this.updateRouteStyle();
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.frameId = requestAnimationFrame(this.animate);
    this.renderScene(performance.now(), false);
  };

  private renderScene(now: number, force: boolean): void {
    if (this.disposed) return;
    if (!this.measurementHold) {
      if (this.fly) this.stepFly(now);
      else this.gestures.update(now);
      this.controls.update();
    }
    this.camera.updateMatrixWorld();
    this.updateRouteStyle();
    // Let the first frame paint before the 10m tile and its line buffers load.
    if (this.detailArmed) this.updateLevelOfDetail();
    else this.detailArmed = true;
    if (Math.abs(this.renderer.getPixelRatio() - this.pixelRatio()) > 0.001) this.resize();
    const pixelRatio = this.renderer.getPixelRatio();
    // Software fly-in skips satellite tile work so the camera move stays cheap.
    if (!(this.softwareRenderer && this.fly)) {
      this.satellite.update(
        this.camera,
        this.canvas.clientWidth || 1,
        this.canvas.clientHeight || 1,
        pixelRatio,
      );
    }
    if (this.satellite.tilesLoaded !== this.lastTilesLoaded) {
      this.lastTilesLoaded = this.satellite.tilesLoaded;
      this.invalidate();
    }
    this.applyImageryStyle();
    this.applyLodFade();
    const fading =
      (this.midWanted && this.lowDetailLines && this.midFade < 1) ||
      (!this.midWanted && this.midFade > 0) ||
      (this.detailWanted && this.detailReady && this.detailFade < 1) ||
      (!this.detailWanted && this.detailFade > 0);
    const animating =
      Boolean(this.fly) ||
      this.gestures.busy ||
      this.dashedMaterials.length > 0 ||
      Boolean(fading) ||
      this.measurementHold;
    if (this.cameraKey() !== this.drawnCameraKey) this.invalidate();
    if (!force && !this.renderDirty && !animating) {
      this.emitMarkers();
      return;
    }
    this.dashClock += 0.0007;
    for (const material of this.dashedMaterials) {
      material.dashOffset = -this.dashClock;
    }
    const started = performance.now();
    this.renderer.render(this.scene, this.camera);
    const elapsed = performance.now() - started;
    // Overlay positions use this frame's camera, after controls and the draw.
    this.camera.updateMatrixWorld();
    this.emitMarkers();
    this.renderDirty = false;
    this.drawnCameraKey = this.cameraKey();
    if (!this.softwareRenderer && elapsed > 100) {
      this.slowFrames += 1;
      if (this.slowFrames >= 8) {
        this.softwareRenderer = true;
        if (!/swiftshader|software/i.test(this.rendererName)) this.rendererName = `${this.rendererName} software`;
        this.canvas.dataset.softwareRenderer = "1";
        this.renderer.setPixelRatio(this.pixelRatio());
        this.resize();
      }
    } else if (elapsed <= 100) {
      this.slowFrames = 0;
    }
  };

  private handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.handlers.onError?.("The WebGL context was lost.");
  };
}
