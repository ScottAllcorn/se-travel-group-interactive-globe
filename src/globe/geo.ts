import * as THREE from "three";

export const GLOBE_RADIUS = 1;
export const LINE_RADIUS = 1.0035;
const MAX_LON_JUMP = 40;

type Position = [number, number] | [number, number, number];

type PolygonGeometry = {
  type: "Polygon";
  coordinates: Position[][];
};

type MultiPolygonGeometry = {
  type: "MultiPolygon";
  coordinates: Position[][][];
};

type CountryFeature = {
  type: "Feature";
  geometry: PolygonGeometry | MultiPolygonGeometry | null;
};

export type CountryCollection = {
  type: "FeatureCollection";
  features: CountryFeature[];
};

export function vectorToLonLat(point: THREE.Vector3): { lon: number; lat: number } {
  const radius = point.length() || 1;
  const lat = 90 - THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(point.y / radius, -1, 1)));
  const theta = Math.atan2(point.z, -point.x);
  let lon = THREE.MathUtils.radToDeg(theta) - 180;
  if (lon < -180) lon += 360;
  if (lon > 180) lon -= 360;
  return { lon, lat };
}

export function lonLatToVector3(
  lon: number,
  lat: number,
  radius: number,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - lat);
  const theta = THREE.MathUtils.degToRad(lon + 180);
  const sinPhi = Math.sin(phi);
  target.set(
    -radius * sinPhi * Math.cos(theta),
    radius * Math.cos(phi),
    radius * sinPhi * Math.sin(theta),
  );
  return target;
}

function pushSegment(
  positions: number[],
  a: THREE.Vector3,
  b: THREE.Vector3,
): void {
  positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
}

function appendRing(positions: number[], ring: Position[], radius: number): void {
  if (ring.length < 2) return;

  const point = new THREE.Vector3();
  const previous = new THREE.Vector3();
  let hasPrevious = false;
  let previousLon = 0;

  for (let i = 0; i < ring.length; i += 1) {
    const coord = ring[i];
    const lon = coord[0];
    const lat = coord[1];
    lonLatToVector3(lon, lat, radius, point);

    if (hasPrevious) {
      const lonJump = Math.abs(lon - previousLon);
      if (lonJump <= MAX_LON_JUMP && lonJump <= 180) {
        pushSegment(positions, previous, point);
      }
    }

    previous.copy(point);
    previousLon = lon;
    hasPrevious = true;
  }
}

function appendGeometry(
  positions: number[],
  geometry: PolygonGeometry | MultiPolygonGeometry,
  radius: number,
): void {
  if (geometry.type === "Polygon") {
    for (const ring of geometry.coordinates) {
      appendRing(positions, ring, radius);
    }
    return;
  }

  for (const polygon of geometry.coordinates) {
    for (const ring of polygon) {
      appendRing(positions, ring, radius);
    }
  }
}

export function buildCountryOutlineGeometry(
  collection: CountryCollection,
  radius = LINE_RADIUS,
): THREE.BufferGeometry {
  const positions: number[] = [];

  for (const feature of collection.features) {
    if (!feature.geometry) continue;
    appendGeometry(positions, feature.geometry, radius);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  return geometry;
}

export type LonLat = [number, number];

export type RiverCollection = {
  lines: LonLat[][];
};

export type DetailTile = {
  bbox: [number, number, number, number];
  coastlines: LonLat[][];
  borders: LonLat[][];
  rivers: LonLat[][];
  riverExtensions?: {
    west: LonLat[];
    south: LonLat[];
  };
};

export function outlinePositionsFromLines(
  lines: LonLat[][],
  radius = LINE_RADIUS,
): number[] {
  const positions: number[] = [];
  for (const line of lines) {
    appendRing(positions, line, radius);
  }
  return positions;
}

export function densifyPolylinePositions(
  lines: LonLat[][],
  radius: number,
  maxAngle = 0.0035,
): number[] {
  const positions: number[] = [];
  const start = new THREE.Vector3();
  const end = new THREE.Vector3();
  const point = new THREE.Vector3();
  const previous = new THREE.Vector3();

  // Each part is a separate strip. The last point of one part is never joined
  // to the first point of the next.
  for (const line of lines) {
    if (line.length < 2) continue;
    for (let i = 0; i < line.length - 1; i += 1) {
      const [lonA, latA] = line[i];
      const [lonB, latB] = line[i + 1];
      if (Math.abs(lonB - lonA) > MAX_LON_JUMP) continue;
      lonLatToVector3(lonA, latA, radius, start);
      lonLatToVector3(lonB, latB, radius, end);
      const angle = start.angleTo(end);
      const steps = Number.isFinite(angle) ? Math.min(2048, Math.max(1, Math.ceil(angle / maxAngle))) : 1;
      previous.copy(start);
      for (let step = 1; step <= steps; step += 1) {
        point.copy(start).lerp(end, step / steps).normalize().multiplyScalar(radius);
        pushSegment(positions, previous, point);
        previous.copy(point);
      }
    }
  }

  return positions;
}

export function segmentPositionsFromGeometry(geometry: THREE.BufferGeometry): number[] {
  const attribute = geometry.getAttribute("position");
  const positions: number[] = [];
  for (let i = 0; i < attribute.count; i += 1) {
    positions.push(attribute.getX(i), attribute.getY(i), attribute.getZ(i));
  }
  return positions;
}

export function buildGraticuleGeometry(
  radius = LINE_RADIUS - 0.0008,
  stepDegrees = 15,
  samples = 128,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const point = new THREE.Vector3();
  const previous = new THREE.Vector3();

  for (let lon = -180; lon < 180; lon += stepDegrees) {
    let hasPrevious = false;
    for (let i = 0; i <= samples; i += 1) {
      const lat = -90 + (180 * i) / samples;
      lonLatToVector3(lon, lat, radius, point);
      if (hasPrevious) pushSegment(positions, previous, point);
      previous.copy(point);
      hasPrevious = true;
    }
  }

  for (let lat = -75; lat <= 75; lat += stepDegrees) {
    let hasPrevious = false;
    let previousLon = 0;
    for (let i = 0; i <= samples; i += 1) {
      const lon = -180 + (360 * i) / samples;
      lonLatToVector3(lon, lat, radius, point);
      if (hasPrevious && Math.abs(lon - previousLon) <= MAX_LON_JUMP) {
        pushSegment(positions, previous, point);
      }
      previous.copy(point);
      previousLon = lon;
      hasPrevious = true;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  return geometry;
}
