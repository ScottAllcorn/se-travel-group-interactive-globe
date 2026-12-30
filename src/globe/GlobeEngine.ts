import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import {
  buildCountryOutlineGeometry,
  buildGraticuleGeometry,
  GLOBE_RADIUS,
  lonLatToVector3,
  type CountryCollection,
} from "./geo";

function samePoint(a: LonLat, b: LonLat): boolean {
  return Math.abs(a[0] - b[0]) < 1e-5 && Math.abs(a[1] - b[1]) < 1e-5;
}

function splitRouteAroundScenic(
  route: LonLat[],
  scenic: { coordinates: LonLat[] }[],
): LonLat[][] {
  if (route.length < 2) return [];
  const scenicKeys = new Set<string>();
  for (const segment of scenic) {
    for (let i = 0; i < segment.coordinates.length - 1; i += 1) {
      const a = segment.coordinates[i];
      const b = segment.coordinates[i + 1];
      scenicKeys.add(`${a[0]},${a[1]}|${b[0]},${b[1]}`);
    }
  }

  const pieces: LonLat[][] = [];
  let current: LonLat[] = [route[0]];
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i];
    const b = route[i + 1];
    const scenicEdge = scenicKeys.has(`${a[0]},${a[1]}|${b[0]},${b[1]}`);
    if (scenicEdge) {
      if (current.length >= 2) pieces.push(current);
      current = [b];
      continue;
    }
    if (!samePoint(current[current.length - 1], a)) current.push(a);
    current.push(b);
  }
  if (current.length >= 2) pieces.push(current);
  return pieces;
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
    const steps = Math.max(1, Math.ceil(angle / 0.008));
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

const VIEW_DIRECTION = new THREE.Vector3(1.18, 0.52, 4.92).normalize();
const MIN_DISTANCE = 1.14;
const MAX_DISTANCE = 7.4;
const FRAME_MARGIN = 1.34;
const ROUTE_RADIUS = 1.006;
const SCENIC_RADIUS = 1.009;

export type LonLat = [number, number];

export type TripOverlay = {
  route: LonLat[];
  segments: { style: string; coordinates: LonLat[] }[];
  stops: { id: string; lon: number; lat: number }[];
};

export type ProjectedMarker = {
  id: string;
  x: number;
  y: number;
  visible: boolean;
  showLabels: boolean;
};

export type GlobeEngineHandlers = {
  onReady?: () => void;
  onError?: (message: string) => void;
  onMarkers?: (markers: ProjectedMarker[]) => void;
};

export class GlobeEngine {
  readonly overlays = new THREE.Group();

  private readonly canvas: HTMLCanvasElement;
  private readonly handlers: GlobeEngineHandlers;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private resizeObserver: ResizeObserver | null = null;
  private frameId = 0;
  private disposed = false;
  private autoRotate = false;
  private fittedDistance = 5;
  private tripStops: { id: string; lon: number; lat: number }[] = [];
  private tripRoute: LonLat[] = [];
  private framedDirection: THREE.Vector3 | null = null;
  private framedDistance = 0;
  private readonly lineMaterials: LineMaterial[] = [];
  private readonly projected = new THREE.Vector3();
  private readonly world = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement, handlers: GlobeEngineHandlers = {}) {
    this.canvas = canvas;
    this.handlers = handlers;

    const context = canvas.getContext("webgl2", { antialias: true, alpha: false })
      ?? canvas.getContext("webgl", { antialias: true, alpha: false });
    if (!context) {
      throw new Error("WebGL is unavailable in this browser.");
    }

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      context,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(0x080808, 1);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x080808);

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.05, 40);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.058;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = 0.52;
    this.controls.zoomSpeed = 0.72;
    this.controls.minDistance = MIN_DISTANCE;
    this.controls.maxDistance = MAX_DISTANCE;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 0.38;
    this.controls.target.set(0, 0, 0);
    this.controls.update();

    this.overlays.name = "phase-overlays";
    this.scene.add(this.overlays);

    this.buildGlobeBody();
    this.resize();
    this.resetView();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas.parentElement ?? this.canvas);

    this.canvas.addEventListener("webglcontextlost", this.handleContextLost);
  }

  async start(): Promise<void> {
    try {
      const response = await fetch("/geo/countries-50m.geojson");
      if (!response.ok) {
        throw new Error(`Country outlines failed to load (${response.status}).`);
      }
      const collection = (await response.json()) as CountryCollection;
      if (this.disposed) return;
      this.addLinework(collection);
      this.handlers.onReady?.();
      this.animate();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "The globe could not be drawn.";
      this.handlers.onError?.(message);
    }
  }

  setAutoRotate(enabled: boolean): void {
    this.autoRotate = enabled;
    this.controls.autoRotate = enabled;
  }

  isAutoRotate(): boolean {
    return this.autoRotate;
  }

  resetView(): void {
    if (this.tripRoute.length >= 2) {
      this.focusOnRoute(this.tripRoute);
      return;
    }
    const distance = this.frameDistance();
    this.fittedDistance = distance;
    this.controls.maxDistance = Math.max(MAX_DISTANCE, distance * 1.18);
    this.camera.position.copy(VIEW_DIRECTION).multiplyScalar(distance);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  setTripOverlay(trip: TripOverlay | null): void {
    this.clearTripOverlay();
    this.tripStops = trip?.stops ?? [];
    this.tripRoute = trip?.route ?? [];
    if (!trip) {
      this.framedDirection = null;
      this.framedDistance = 0;
      this.emitMarkers();
      return;
    }

    const scenic = trip.segments.filter(
      (segment) => segment.style === "scenic" && segment.coordinates.length >= 2,
    );
    const cruisePieces = splitRouteAroundScenic(trip.route, scenic);
    for (const piece of cruisePieces) {
      if (piece.length >= 2) {
        this.addRouteStroke(piece, 0xf3a84f, ROUTE_RADIUS, false, 7.5, 16);
      }
    }

    for (const segment of scenic) {
      this.addRouteStroke(segment.coordinates, 0xffd27a, SCENIC_RADIUS, true, 6.5, 14);
    }

    if (trip.route.length >= 2) {
      this.focusOnRoute(trip.route);
    }
    this.emitMarkers();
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
  }

  private addRouteStroke(
    coordinates: LonLat[],
    color: number,
    radius: number,
    dashed: boolean,
    coreWidth: number,
    glowWidth: number,
  ): void {
    this.overlays.add(
      this.buildFatLine(coordinates, color, radius, dashed, glowWidth, 0.28, dashed ? 5 : 4),
    );
    this.overlays.add(
      this.buildFatLine(coordinates, color, radius, dashed, coreWidth, 0.98, dashed ? 7 : 6),
    );
  }

  private buildFatLine(
    coordinates: LonLat[],
    color: number,
    radius: number,
    dashed: boolean,
    linewidth: number,
    opacity: number,
    renderOrder: number,
  ): Line2 {
    const points = densifyOnSphere(coordinates, radius);
    const geometry = new LineGeometry();
    geometry.setFromPoints(points);
    const material = new LineMaterial({
      color,
      linewidth,
      transparent: true,
      opacity,
      depthWrite: false,
      dashed,
      dashScale: 1,
      dashSize: 0.045,
      gapSize: 0.028,
    });
    material.resolution.set(this.canvas.clientWidth || 1, this.canvas.clientHeight || 1);
    material.userData.baseWidth = linewidth;
    this.lineMaterials.push(material);
    const line = new Line2(geometry, material);
    line.computeLineDistances();
    line.renderOrder = renderOrder;
    return line;
  }

  private focusOnRoute(coordinates: LonLat[]): void {
    const center = new THREE.Vector3();
    for (const [lon, lat] of coordinates) {
      center.add(lonLatToVector3(lon, lat, 1));
    }
    if (center.lengthSq() === 0) return;
    center.normalize();

    const previousPosition = this.camera.position.clone();
    const previousQuaternion = this.camera.quaternion.clone();
    let low = MIN_DISTANCE;
    let high = Math.max(MAX_DISTANCE, this.frameDistance());
    let best = high;

    for (let step = 0; step < 18; step += 1) {
      const mid = (low + high) / 2;
      this.camera.position.copy(center).multiplyScalar(mid);
      this.camera.lookAt(0, 0, 0);
      this.camera.updateMatrixWorld();
      let fits = true;
      const padX = this.camera.aspect < 1 ? 0.7 : 0.8;
      const padY = this.camera.aspect < 1 ? 0.62 : 0.68;
      for (const [lon, lat] of coordinates) {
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
    this.framedDirection = center.clone();
    this.framedDistance = Math.max(MIN_DISTANCE + 0.08, best);
    this.controls.maxDistance = Math.max(MAX_DISTANCE, this.frameDistance() * 1.18);
    this.camera.position.copy(center).multiplyScalar(this.framedDistance);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  private emitMarkers(): void {
    if (!this.handlers.onMarkers) return;
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    const cameraDir = this.camera.position.clone().normalize();
    const cameraDistance = this.camera.position.length();
    const showLabels =
      this.framedDistance > 0
        ? cameraDistance <= this.framedDistance * 1.28
        : cameraDistance <= 2.4;
    const markers = this.tripStops.map((stop) => {
      lonLatToVector3(stop.lon, stop.lat, ROUTE_RADIUS, this.world);
      const facing = this.world.clone().normalize().dot(cameraDir) > 0.12;
      this.projected.copy(this.world).project(this.camera);
      const visible =
        facing &&
        this.projected.z < 1 &&
        this.projected.x >= -1.15 &&
        this.projected.x <= 1.15 &&
        this.projected.y >= -1.15 &&
        this.projected.y <= 1.15;
      return {
        id: stop.id,
        x: (this.projected.x * 0.5 + 0.5) * width,
        y: (-this.projected.y * 0.5 + 0.5) * height,
        visible,
        showLabels,
      };
    });
    this.handlers.onMarkers(markers);
  }

  private updateRouteStyle(): void {
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    const distance = Math.max(this.camera.position.length(), 0.1);
    const framed = this.framedDistance || 2;
    const scale = THREE.MathUtils.clamp(framed / distance, 0.72, 1.55);
    for (const material of this.lineMaterials) {
      material.resolution.set(width, height);
      const base = material.userData.baseWidth as number | undefined;
      if (base) material.linewidth = base * scale;
    }
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    this.resizeObserver?.disconnect();
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost);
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

  private addLinework(collection: CountryCollection): void {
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
    this.scene.add(graticule);

    const countries = new THREE.LineSegments(
      buildCountryOutlineGeometry(collection),
      new THREE.LineBasicMaterial({
        color: 0xf4f1ea,
        transparent: true,
        opacity: 0.74,
        depthWrite: false,
      }),
    );
    countries.name = "globe-countries";
    countries.renderOrder = 1;
    this.scene.add(countries);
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
    const fitHeight = FRAME_MARGIN / Math.tan(vFov / 2);
    const fitWidth = FRAME_MARGIN / (Math.tan(vFov / 2) * aspect);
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
    this.renderer.setSize(width, height, false);

    const nextFit = this.frameDistance();
    this.controls.maxDistance = Math.max(MAX_DISTANCE, nextFit * 1.18);
    if (this.tripRoute.length >= 2 && this.framedDirection) {
      if (Math.abs(currentDistance - this.framedDistance) < 0.12) {
        this.focusOnRoute(this.tripRoute);
      }
    } else if (Math.abs(currentDistance - previousFit) < 0.12) {
      this.camera.position.copy(VIEW_DIRECTION).multiplyScalar(nextFit);
      this.controls.update();
    }
    this.fittedDistance = nextFit;
    this.updateRouteStyle();
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.frameId = requestAnimationFrame(this.animate);
    this.controls.update();
    this.updateRouteStyle();
    this.emitMarkers();
    this.renderer.render(this.scene, this.camera);
  };

  private handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.handlers.onError?.("The WebGL context was lost.");
  };
}
