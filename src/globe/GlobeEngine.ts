import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  buildCountryOutlineGeometry,
  buildGraticuleGeometry,
  GLOBE_RADIUS,
  type CountryCollection,
} from "./geo";

const VIEW_DIRECTION = new THREE.Vector3(1.18, 0.52, 4.92).normalize();
const MIN_DISTANCE = 1.48;
const MAX_DISTANCE = 7.4;
const FRAME_MARGIN = 1.34;

export type GlobeEngineHandlers = {
  onReady?: () => void;
  onError?: (message: string) => void;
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

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 40);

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
    const distance = this.frameDistance();
    this.fittedDistance = distance;
    this.controls.maxDistance = Math.max(MAX_DISTANCE, distance * 1.18);
    this.camera.position.copy(VIEW_DIRECTION).multiplyScalar(distance);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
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
    if (Math.abs(currentDistance - previousFit) < 0.12) {
      this.camera.position.copy(VIEW_DIRECTION).multiplyScalar(nextFit);
      this.controls.update();
    }
    this.fittedDistance = nextFit;
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.frameId = requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  private handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.handlers.onError?.("The WebGL context was lost.");
  };
}
