import * as THREE from "three";
import { lonLatToVector3 } from "./geo";

const TILE_HOST = "https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile";
const IMAGERY_RADIUS = 1.0012;
const MAX_CONCURRENT = 4;
const MAX_TILES = 36;
const MIN_ZOOM = 4;
const MAX_ZOOM = 16;
const SPAN_FULL_KM = 150;
const SPAN_OFF_KM = 250;
const TILE_PIXELS = 256;
const TILE_OVERLAP = 0.004;
const TILE_CACHE = 48;
const EARTH_KM = 6371;

type TileKey = string;

type LoadedTile = {
  mesh: THREE.Mesh;
  texture: THREE.Texture;
};

function tileKey(z: number, x: number, y: number): TileKey {
  return `${z}/${x}/${y}`;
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

function tileLonLatBounds(z: number, x: number, y: number): {
  west: number;
  east: number;
  north: number;
  south: number;
} {
  const n = 2 ** z;
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const north = mercatorYToLat(y / n);
  const south = mercatorYToLat((y + 1) / n);
  return { west, east, north, south };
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
  for (let iy = 0; iy <= 4; iy += 1) {
    for (let ix = 0; ix <= 4; ix += 1) {
      const hit = hitGlobe(camera, (ix / 4) * 2 - 1, (iy / 4) * 2 - 1);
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

function buildTileMesh(z: number, x: number, y: number, material: THREE.Material): THREE.Mesh {
  const bounds = tileLonLatBounds(z, x, y);
  const lonPad = (bounds.east - bounds.west) * TILE_OVERLAP;
  const latPad = (bounds.north - bounds.south) * TILE_OVERLAP;
  const west = bounds.west - lonPad;
  const east = bounds.east + lonPad;
  const north = bounds.north + latPad;
  const south = bounds.south - latPad;
  const divisions = 6;
  const inset = 0.5 / TILE_PIXELS;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let row = 0; row <= divisions; row += 1) {
    const v = row / divisions;
    const lat = north + (south - north) * v;
    for (let col = 0; col <= divisions; col += 1) {
      const lon = west + (east - west) * (col / divisions);
      const point = lonLatToVector3(lon, lat, IMAGERY_RADIUS);
      positions.push(point.x, point.y, point.z);
      const u = THREE.MathUtils.clamp(
        (lon - bounds.west) / (bounds.east - bounds.west || 1),
        0,
        1,
      );
      const vTex = THREE.MathUtils.clamp(
        (bounds.north - lat) / (bounds.north - bounds.south || 1),
        0,
        1,
      );
      // Half-texel inset keeps linear filtering on this tile's edge texels.
      uvs.push(inset + u * (1 - 2 * inset), inset + (1 - vTex) * (1 - 2 * inset));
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
  private key: string | null = null;
  private enabled = false;
  private opacity = 0;
  private wanted = new Set<TileKey>();
  private lastRequest = "";
  tilesRequested = 0;
  tilesLoaded = 0;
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
      this.applyOpacity();
      this.group.visible = false;
    }
  }

  setKey(key: string | null): void {
    this.key = key;
  }

  getOpacity(): number {
    return this.opacity;
  }

  update(camera: THREE.PerspectiveCamera, widthPx: number): void {
    if (!this.enabled || !this.key) {
      this.opacity = 0;
      this.group.visible = false;
      return;
    }
    const span = viewSpanKm(camera);
    this.opacity = imageryOpacityForSpan(span);
    this.group.visible = this.opacity > 0.01;
    this.applyOpacity();
    if (this.opacity <= 0.01) return;

    const bounds = visibleLonLat(camera);
    if (!bounds) return;
    const midLat = (bounds.north + bounds.south) / 2;
    let zoom = chooseZoom(span, widthPx, midLat);
    let tiles = this.tilesForBounds(bounds, zoom);
    while (tiles.length > MAX_TILES && zoom > MIN_ZOOM) {
      zoom -= 1;
      tiles = this.tilesForBounds(bounds, zoom);
    }
    const requestId = `${zoom}:${tiles.map((tile) => `${tile.x},${tile.y}`).join(";")}`;
    this.wanted = new Set(tiles.map((tile) => tileKey(zoom, tile.x, tile.y)));
    for (const [key, loaded] of this.tiles) {
      loaded.mesh.visible = this.wanted.has(key);
    }
    if (requestId === this.lastRequest) {
      this.pump();
      this.trimCache();
      return;
    }
    this.lastRequest = requestId;
    this.queue.length = 0;
    for (const tile of tiles) {
      const key = tileKey(zoom, tile.x, tile.y);
      if (!this.tiles.has(key) && !this.pending.has(key)) this.queue.push({ z: zoom, ...tile });
    }
    this.pump();
    this.trimCache();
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

  private tilesForBounds(
    bounds: { west: number; east: number; south: number; north: number },
    zoom: number,
  ): { x: number; y: number }[] {
    const x0 = lonToTileX(bounds.west, zoom);
    const x1 = lonToTileX(bounds.east, zoom);
    const y0 = latToTileY(bounds.north, zoom);
    const y1 = latToTileY(bounds.south, zoom);
    const tiles: { x: number; y: number }[] = [];
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x += 1) {
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y += 1) {
        tiles.push({ x, y });
      }
    }
    return tiles;
  }

  private pump(): void {
    while (this.active < MAX_CONCURRENT && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) return;
      const key = tileKey(next.z, next.x, next.y);
      if (this.tiles.has(key) || this.pending.has(key) || !this.key) continue;
      this.pending.add(key);
      this.active += 1;
      this.tilesRequested += 1;
      void this.loadTile(next.z, next.x, next.y, this.key).finally(() => {
        this.pending.delete(key);
        this.active -= 1;
        this.pump();
      });
    }
  }

  private async loadTile(z: number, x: number, y: number, key: string): Promise<void> {
    const url = `${TILE_HOST}/${z}/${y}/${x}?token=${encodeURIComponent(key)}`;
    try {
      const texture = await new Promise<THREE.Texture>((resolve, reject) => {
        const loader = new THREE.TextureLoader();
        loader.setCrossOrigin("anonymous");
        loader.load(url, resolve, undefined, reject);
      });
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.anisotropy = this.anisotropy;
      texture.generateMipmaps = true;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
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
      });
      const mesh = buildTileMesh(z, x, y, material);
      mesh.visible = this.wanted.has(tileKey(z, x, y));
      this.group.add(mesh);
      this.tiles.set(tileKey(z, x, y), { mesh, texture });
      this.tilesLoaded += 1;
    } catch {
      // A failed tile stays absent; the wireframe remains visible underneath.
    }
  }

  private trimCache(): void {
    if (this.tiles.size <= TILE_CACHE) return;
    for (const [key, loaded] of this.tiles) {
      if (this.wanted.has(key) || this.pending.has(key)) continue;
      this.group.remove(loaded.mesh);
      loaded.mesh.geometry.dispose();
      loaded.texture.dispose();
      const material = loaded.mesh.material;
      if (!Array.isArray(material)) material.dispose();
      this.tiles.delete(key);
      if (this.tiles.size <= MAX_TILES) break;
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
