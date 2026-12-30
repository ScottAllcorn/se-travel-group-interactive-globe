import * as THREE from "three";
import { lonLatToVector3 } from "./geo";

const TILE_PROXY = "/api/tiles/imagery";
// Sit just under the cruise route. A lower shell shifts the river away from the
// route once the camera is close and the view is off the screen center.
const IMAGERY_RADIUS = 1.00235;
const MAX_CONCURRENT = 4;
const MAX_TILES = 80;
const WORLD_TILE_BUDGET = 64;
const MIN_ZOOM = 2;
const MAX_ZOOM = 16;
const SPAN_FULL_KM = 150;
const SPAN_OFF_KM = 300;
const TILE_CACHE = 160;

export type ImageryMode = "auto" | "satellite" | "map";
const EARTH_KM = 6371;

type TileKey = string;

type LoadedTile = {
  mesh: THREE.Mesh;
  texture: THREE.Texture;
};

function tileKey(z: number, x: number, y: number): TileKey {
  return `${z}/${x}/${y}`;
}

function parentTileKey(key: TileKey): TileKey | null {
  const [zRaw, xRaw, yRaw] = key.split("/");
  const z = Number(zRaw);
  if (!Number.isFinite(z) || z <= MIN_ZOOM) return null;
  return `${z - 1}/${Number(xRaw) >> 1}/${Number(yRaw) >> 1}`;
}

function lonToTileX(lon: number, zoom: number): number {
  const n = 2 ** zoom;
  return Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
}

function latToTileY(lat: number, zoom: number): number {
  const n = 2 ** zoom;
  const clamped = Math.min(85.05112878, Math.max(-85.05112878, lat));
  const rad = THREE.MathUtils.degToRad(clamped);
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return Math.min(n - 1, Math.max(0, Math.floor(y)));
}

function mercatorYToLat(y: number): number {
  const n = Math.PI - 2 * Math.PI * y;
  return THREE.MathUtils.radToDeg(Math.atan(Math.sinh(n)));
}

function vectorToLonLat(point: THREE.Vector3): { lon: number; lat: number } {
  const radius = point.length() || 1;
  const lat = 90 - THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(point.y / radius, -1, 1)));
  const theta = Math.atan2(point.z, -point.x);
  let lon = THREE.MathUtils.radToDeg(theta) - 180;
  if (lon < -180) lon += 360;
  if (lon > 180) lon -= 360;
  return { lon, lat };
}

export function viewSpanKm(camera: THREE.PerspectiveCamera): number {
  const altitudeKm = Math.max(camera.position.length() - 1, 0.001) * EARTH_KM;
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  const heightKm = 2 * altitudeKm * Math.tan(halfFov);
  const widthKm = heightKm * Math.max(camera.aspect, 0.1);
  return Math.max(widthKm, heightKm);
}

export function imageryOpacityForSpan(spanKm: number): number {
  if (spanKm >= SPAN_OFF_KM) return 0;
  if (spanKm <= SPAN_FULL_KM) return 1;
  return (SPAN_OFF_KM - spanKm) / (SPAN_OFF_KM - SPAN_FULL_KM);
}

function hitGlobe(
  camera: THREE.PerspectiveCamera,
  ndcX: number,
  ndcY: number,
): THREE.Vector3 | null {
  const origin = camera.position.clone();
  const target = new THREE.Vector3(ndcX, ndcY, 0.5).unproject(camera);
  const direction = target.sub(origin).normalize();
  const b = origin.dot(direction);
  const c = origin.dot(origin) - 1;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < 0) return null;
  return origin.add(direction.multiplyScalar(t));
}

function visibleLonLat(camera: THREE.PerspectiveCamera): {
  west: number;
  east: number;
  south: number;
  north: number;
} | null {
  const samples: { lon: number; lat: number }[] = [];
  const steps = 20;
  for (let iy = 0; iy <= steps; iy += 1) {
    for (let ix = 0; ix <= steps; ix += 1) {
      const hit = hitGlobe(camera, (ix / steps) * 2 - 1, (iy / steps) * 2 - 1);
      if (hit) samples.push(vectorToLonLat(hit));
    }
  }
  if (samples.length < 3) return null;
  let west = 180;
  let east = -180;
  let south = 90;
  let north = -90;
  for (const sample of samples) {
    west = Math.min(west, sample.lon);
    east = Math.max(east, sample.lon);
    south = Math.min(south, sample.lat);
    north = Math.max(north, sample.lat);
  }
  const padLon = Math.max(0.15, (east - west) * 0.08);
  const padLat = Math.max(0.1, (north - south) * 0.08);
  return {
    west: west - padLon,
    east: east + padLon,
    south: south - padLat,
    north: north + padLat,
  };
}

function chooseZoom(spanKm: number, widthPx: number, lat: number): number {
  const metersPerPixel = (spanKm * 1000) / Math.max(widthPx, 1);
  const latScale = Math.max(0.2, Math.cos(THREE.MathUtils.degToRad(lat)));
  const zoom = Math.log2((40075016.686 * latScale) / (256 * Math.max(metersPerPixel, 1)));
  return THREE.MathUtils.clamp(Math.round(zoom), MIN_ZOOM, MAX_ZOOM);
}

function tileRadius(): number {
  // One imagery shell keeps neighbouring tile edges on the same sphere.
  // Parent and child overlap is resolved with polygon offset and render order.
  return IMAGERY_RADIUS;
}

function buildTileMesh(z: number, x: number, y: number, material: THREE.Material): THREE.Mesh {
  const n = 2 ** z;
  // Integer tile edges are shared by neighbours, so adjacent meshes meet on
  // the same sphere vertices instead of overlapping and leaving a seam.
  const mercWest = x / n;
  const mercEast = (x + 1) / n;
  const mercNorth = y / n;
  const mercSouth = (y + 1) / n;
  const divisions = z <= 7 ? 16 : z <= 10 ? 12 : 8;
  const radius = tileRadius();
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let row = 0; row <= divisions; row += 1) {
    const mercY = mercNorth + (mercSouth - mercNorth) * (row / divisions);
    const lat = mercatorYToLat(mercY);
    for (let col = 0; col <= divisions; col += 1) {
      const mercX = mercWest + (mercEast - mercWest) * (col / divisions);
      const lon = mercX * 360 - 180;
      const point = lonLatToVector3(lon, lat, radius);
      positions.push(point.x, point.y, point.z);
      const u = col / divisions;
      const vTex = row / divisions;
      // Full 0..1 UVs with clamp-to-edge so neighbouring tiles meet on the
      // shared edge texels instead of leaving a filtered gap.
      uvs.push(u, 1 - vTex);
    }
  }
  for (let row = 0; row < divisions; row += 1) {
    for (let col = 0; col < divisions; col += 1) {
      const a = row * (divisions + 1) + col;
      const b = a + 1;
      const c = a + divisions + 1;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 0;
  mesh.frustumCulled = true;
  return mesh;
}

export class SatelliteLayer {
  readonly group = new THREE.Group();
  private readonly tiles = new Map<TileKey, LoadedTile>();
  private readonly pending = new Set<TileKey>();
  private readonly queue: { z: number; x: number; y: number }[] = [];
  private active = 0;
  private enabled = false;
  private opacity = 0;
  private mode: ImageryMode = "auto";
  private wanted = new Set<TileKey>();
  private lastRequest = "";
  tilesRequested = 0;
  tilesLoaded = 0;
  tilesVisible = 0;
  private anisotropy = 4;

  constructor() {
    this.group.name = "satellite-tiles";
  }

  setAnisotropy(value: number): void {
    this.anisotropy = Math.max(1, value);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.opacity = 0;
      this.tilesVisible = 0;
      this.applyOpacity();
      this.group.visible = false;
    }
  }

  setMode(mode: ImageryMode): void {
    this.mode = mode;
    this.lastRequest = "";
    if (mode === "map") {
      this.opacity = 0;
      this.tilesVisible = 0;
      this.applyOpacity();
      this.group.visible = false;
    }
  }

  getMode(): ImageryMode {
    return this.mode;
  }

  getOpacity(): number {
    return this.opacity;
  }

  update(camera: THREE.PerspectiveCamera, widthPx: number): void {
    if (!this.enabled || this.mode === "map") {
      this.opacity = 0;
      this.tilesVisible = 0;
      this.group.visible = false;
      return;
    }
    const span = viewSpanKm(camera);
    this.opacity = this.mode === "satellite" ? 1 : imageryOpacityForSpan(span);
    this.group.visible = this.opacity > 0.01;
    this.applyOpacity();
    if (this.opacity <= 0.01) {
      this.tilesVisible = 0;
      return;
    }

    const bounds = visibleLonLat(camera);
    const midLat = bounds ? (bounds.north + bounds.south) / 2 : 20;
    let zoom = chooseZoom(span, widthPx, midLat);
    if (span > 4000) zoom = Math.min(zoom, 5);
    const budget = span > 8000 ? WORLD_TILE_BUDGET : MAX_TILES;
    // A close view spans only a few degrees. Treating that as "wide" used to
    // enumerate the whole hemisphere, blow the tile budget, and drop to a
    // stretched low-zoom parent. Hemisphere enumeration is only for world and
    // mid views, or when the sampled bounds are missing or cross the date line.
    const lonSpan = bounds ? bounds.east - bounds.west : 360;
    const wide = span > 1200 || !bounds || lonSpan > 180;
    const tileBounds = wide ? null : bounds;
    let tiles = this.tilesForCamera(camera, tileBounds, zoom);
    while (tiles.length > budget && zoom > MIN_ZOOM) {
      zoom -= 1;
      tiles = this.tilesForCamera(camera, tileBounds, zoom);
    }
    let baseZoom = Math.min(zoom, 4);
    let baseTiles = this.tilesForCamera(camera, null, baseZoom);
    while (baseTiles.length > WORLD_TILE_BUDGET && baseZoom > MIN_ZOOM) {
      baseZoom -= 1;
      baseTiles = this.tilesForCamera(camera, null, baseZoom);
    }
    this.tilesVisible = tiles.length;
    const requestId = `${baseZoom}/${zoom}:${tiles.map((tile) => `${tile.x},${tile.y}`).join(";")}`;
    this.wanted = new Set([
      ...baseTiles.map((tile) => tileKey(baseZoom, tile.x, tile.y)),
      ...tiles.map((tile) => tileKey(zoom, tile.x, tile.y)),
    ]);
    this.syncVisibleTiles();
    if (requestId === this.lastRequest) {
      this.pump();
      this.trimCache();
      return;
    }
    this.lastRequest = requestId;
    this.queue.length = 0;
    for (const tile of [...baseTiles.map((entry) => ({ z: baseZoom, ...entry })), ...tiles.map((entry) => ({ z: zoom, ...entry }))]) {
      const key = tileKey(tile.z, tile.x, tile.y);
      if (!this.tiles.has(key) && !this.pending.has(key)) this.queue.push(tile);
    }
    this.pump();
    this.trimCache();
  }

  private syncVisibleTiles(): void {
    const visible = new Set<TileKey>();
    const detailReady = [...this.wanted].every((key) => {
      const zoom = Number(key.split("/")[0]);
      return zoom <= 4 || this.tiles.has(key);
    });
    for (const key of this.wanted) {
      const zoom = Number(key.split("/")[0]);
      // The coarse base stays up until every requested detail tile is loaded.
      if (detailReady && zoom <= 4 && [...this.wanted].some((entry) => Number(entry.split("/")[0]) > 4)) {
        continue;
      }
      if (this.tiles.has(key)) {
        visible.add(key);
        continue;
      }
      let parent = parentTileKey(key);
      while (parent) {
        if (this.tiles.has(parent)) {
          visible.add(parent);
          break;
        }
        parent = parentTileKey(parent);
      }
    }
    // Keep the previous coverage until the replacement tiles have arrived.
    if (visible.size === 0) {
      for (const [key, loaded] of this.tiles) {
        if (loaded.mesh.visible) visible.add(key);
      }
    }
    for (const [key, loaded] of this.tiles) {
      loaded.mesh.visible = visible.has(key);
    }
  }

  dispose(): void {
    for (const loaded of this.tiles.values()) {
      loaded.mesh.geometry.dispose();
      loaded.texture.dispose();
      const material = loaded.mesh.material;
      if (!Array.isArray(material)) material.dispose();
    }
    this.tiles.clear();
    this.queue.length = 0;
    this.pending.clear();
  }

  private tilesForCamera(
    camera: THREE.PerspectiveCamera,
    bounds: { west: number; east: number; south: number; north: number } | null,
    zoom: number,
  ): { x: number; y: number }[] {
    const candidates = bounds ? this.tilesForBounds(bounds, zoom) : this.allTiles(zoom);
    const visible = candidates.filter((tile) => this.tileFacesCamera(camera, zoom, tile.x, tile.y));
    if (visible.length > 0) return visible;
    return this.allTiles(zoom).filter((tile) => this.tileFacesCamera(camera, zoom, tile.x, tile.y));
  }

  private allTiles(zoom: number): { x: number; y: number }[] {
    const n = 2 ** zoom;
    const tiles: { x: number; y: number }[] = [];
    for (let x = 0; x < n; x += 1) {
      for (let y = 0; y < n; y += 1) tiles.push({ x, y });
    }
    return tiles;
  }

  private tileFacesCamera(camera: THREE.PerspectiveCamera, zoom: number, x: number, y: number): boolean {
    const n = 2 ** zoom;
    const cameraDir = camera.position.clone().normalize();
    const samples: [number, number][] = [
      [x + 0.5, y + 0.5],
      [x, y],
      [x + 1, y],
      [x, y + 1],
      [x + 1, y + 1],
    ];
    for (const [tx, ty] of samples) {
      const lon = (tx / n) * 360 - 180;
      const lat = mercatorYToLat(Math.min(0.999, Math.max(0.001, ty / n)));
      const point = lonLatToVector3(lon, lat, 1).normalize();
      if (point.dot(cameraDir) > 0.02) return true;
    }
    return false;
  }

  private tilesForBounds(
    bounds: { west: number; east: number; south: number; north: number },
    zoom: number,
  ): { x: number; y: number }[] {
    const ranges =
      bounds.west <= bounds.east
        ? [[bounds.west, bounds.east]]
        : [
            [bounds.west, 180],
            [-180, bounds.east],
          ];
    const y0 = latToTileY(bounds.north, zoom);
    const y1 = latToTileY(bounds.south, zoom);
    const tiles: { x: number; y: number }[] = [];
    const seen = new Set<string>();
    for (const [west, east] of ranges) {
      const x0 = lonToTileX(west, zoom);
      const x1 = lonToTileX(east, zoom);
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x += 1) {
        for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y += 1) {
          const key = `${x},${y}`;
          if (seen.has(key)) continue;
          seen.add(key);
          tiles.push({ x, y });
        }
      }
    }
    return tiles;
  }

  private pump(): void {
    while (this.active < MAX_CONCURRENT && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) return;
      const key = tileKey(next.z, next.x, next.y);
      if (this.tiles.has(key) || this.pending.has(key)) continue;
      this.pending.add(key);
      this.active += 1;
      this.tilesRequested += 1;
      void this.loadTile(next.z, next.x, next.y).finally(() => {
        this.pending.delete(key);
        this.active -= 1;
        this.syncVisibleTiles();
        this.pump();
      });
    }
  }

  private async loadTile(z: number, x: number, y: number): Promise<void> {
    const url = `${TILE_PROXY}/${z}/${y}/${x}`;
    try {
      const texture = await new Promise<THREE.Texture>((resolve, reject) => {
        const loader = new THREE.TextureLoader();
        loader.load(url, resolve, undefined, reject);
      });
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.anisotropy = this.anisotropy;
      // Tile mipmaps blend across the clamped edge and print a grid. Linear
      // filtering with clamp-to-edge keeps neighbouring tiles matched.
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.premultiplyAlpha = false;
      texture.needsUpdate = true;
      if (!this.enabled) {
        texture.dispose();
        return;
      }
      const material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: this.opacity,
        depthWrite: false,
        premultipliedAlpha: false,
      });
      material.polygonOffset = true;
      material.polygonOffsetFactor = -z;
      material.polygonOffsetUnits = -z;
      const mesh = buildTileMesh(z, x, y, material);
      mesh.renderOrder = z;
      this.syncVisibleTiles();
      mesh.visible = mesh.visible || this.wanted.has(tileKey(z, x, y));
      this.group.add(mesh);
      this.tiles.set(tileKey(z, x, y), { mesh, texture });
      this.tilesLoaded += 1;
      this.syncVisibleTiles();
    } catch {
      // A failed tile stays absent; the wireframe remains visible underneath.
    }
  }

  private trimCache(): void {
    if (this.tiles.size <= TILE_CACHE) return;
    for (const [key, loaded] of this.tiles) {
      if (this.wanted.has(key) || this.pending.has(key) || loaded.mesh.visible) continue;
      this.group.remove(loaded.mesh);
      loaded.mesh.geometry.dispose();
      loaded.texture.dispose();
      const material = loaded.mesh.material;
      if (!Array.isArray(material)) material.dispose();
      this.tiles.delete(key);
      if (this.tiles.size <= TILE_CACHE) break;
    }
  }

  private applyOpacity(): void {
    for (const loaded of this.tiles.values()) {
      const material = loaded.mesh.material;
      if (!Array.isArray(material) && "opacity" in material) {
        material.opacity = this.opacity;
        material.transparent = this.opacity < 0.999;
      }
    }
  }
}
