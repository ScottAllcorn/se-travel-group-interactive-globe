import type { CountryCollection, DetailTile, LonLat } from "./geo";

// Natural Earth river approaches can stay offset from a stored trip centerline
// by up to about 0.19 deg, so the clip has to cover that at every zoom.
export const CRUISE_RIVER_CLEAR_DEG = 0.22;
// Tile river extensions stay the drawn river past each route end. Natural Earth
// sits up to about 0.25 deg off those extensions, so a tight clip left a second
// pale line beside the route at mid zoom.
export const EXTENSION_RIVER_CLEAR_DEG = 0.28;
// Natural Earth boundaries can follow a river within about 0.15 deg of the
// stored centerline. Left drawn, that border reads as a second pale river beside the route.
export const BORDER_COVER_CLEAR_DEG = 0.16;
// A border that follows a river stays within this distance of the river line.
// The river is drawn in its place, so the duplicate border stroke is omitted.
export const RIVER_BORDER_CLEAR_DEG = 0.08;
export const CLIP_SAMPLE_DEG = 0.012;
const CRUISE_END_MATCH_DEG = 0.002;
// A trim join may close a short gap at the extension end. A longer jump is a
// bridge between unrelated points and must stay broken.
const MAX_JOIN_DEG = 0.06;

export const DETAIL_SEGMENT_LIMIT_KM = 50;
export const MID_RIVER_SEGMENT_LIMIT_KM = 130;
export const MID_BORDER_SEGMENT_LIMIT_KM = 700;
export const WORLD_RIVER_SEGMENT_LIMIT_KM = 250;
export const WORLD_BORDER_SEGMENT_LIMIT_KM = 700;

function nearestLineDistance(lon: number, lat: number, line: LonLat[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < line.length - 1; i += 1) {
    const [lonA, latA] = line[i];
    const [lonB, latB] = line[i + 1];
    const dx = lonB - lonA;
    const dy = latB - latA;
    const lengthSq = dx * dx + dy * dy || 1e-15;
    const t = Math.min(1, Math.max(0, ((lon - lonA) * dx + (lat - latA) * dy) / lengthSq));
    const distance = Math.hypot(lon - (lonA + dx * t), lat - (latA + dy * t));
    if (distance < min) min = distance;
  }
  if (line.length === 1) {
    return Math.hypot(line[0][0] - lon, line[0][1] - lat);
  }
  return min;
}

function nearPoint(point: LonLat, target: LonLat): boolean {
  return Math.hypot(point[0] - target[0], point[1] - target[1]) <= CRUISE_END_MATCH_DEG;
}

export function coverBounds(line: LonLat[]): [number, number, number, number] {
  let minLon = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const point of line) {
    if (point[0] < minLon) minLon = point[0];
    if (point[1] < minLat) minLat = point[1];
    if (point[0] > maxLon) maxLon = point[0];
    if (point[1] > maxLat) maxLat = point[1];
  }
  return [minLon, minLat, maxLon, maxLat];
}

function nearCover(
  lon: number,
  lat: number,
  covers: LonLat[][],
  bounds: [number, number, number, number][],
  clear: number,
): boolean {
  for (let i = 0; i < covers.length; i += 1) {
    const [minLon, minLat, maxLon, maxLat] = bounds[i];
    if (lon < minLon - clear || lon > maxLon + clear || lat < minLat - clear || lat > maxLat + clear) {
      continue;
    }
    if (nearestLineDistance(lon, lat, covers[i]) <= clear) return true;
  }
  return false;
}

export function clipPolylineAwayFromCover(
  line: LonLat[],
  covers: LonLat[][],
  clear: number,
): LonLat[][] {
  if (line.length < 2 || covers.length === 0) return line.length >= 2 ? [line] : [];
  const bounds = covers.map(coverBounds);
  const pieces: LonLat[][] = [];
  let current: LonLat[] = [];
  const hidden = (lon: number, lat: number) => nearCover(lon, lat, covers, bounds, clear);
  const flush = () => {
    if (current.length >= 2) pieces.push(current);
    current = [];
  };

  if (!hidden(line[0][0], line[0][1])) current.push(line[0]);
  for (let i = 1; i < line.length; i += 1) {
    const [lonA, latA] = line[i - 1];
    const [lonB, latB] = line[i];
    const span = Math.hypot(lonB - lonA, latB - latA);
    const steps = Math.max(1, Math.ceil(span / CLIP_SAMPLE_DEG));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const lon = lonA + (lonB - lonA) * t;
      const lat = latA + (latB - latA) * t;
      if (hidden(lon, lat)) {
        flush();
        continue;
      }
      const point: LonLat = step === steps ? line[i] : [lon, lat];
      const previous = current[current.length - 1];
      if (!previous || previous[0] !== point[0] || previous[1] !== point[1]) current.push(point);
    }
  }
  flush();
  return pieces;
}

function insideBounds(
  lon: number,
  lat: number,
  bbox: [number, number, number, number],
): boolean {
  return lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
}

function boundsOverlap(
  a: [number, number, number, number],
  b: [number, number, number, number],
): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function segmentBounds(a: LonLat, b: LonLat): [number, number, number, number] {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

/** Keep only the stretches that fall outside the detail tile. */
export function clipPolylineOutsideBounds(
  line: LonLat[],
  bbox: [number, number, number, number],
): LonLat[][] {
  if (line.length < 2) return [];
  const lineBox = coverBounds(line);
  // Most world lines never meet the active detail tile. Keep those intact so the
  // coverage swap stays cheap enough for a wheel zoom.
  if (!boundsOverlap(lineBox, bbox)) return [line];
  if (
    lineBox[0] >= bbox[0] &&
    lineBox[2] <= bbox[2] &&
    lineBox[1] >= bbox[1] &&
    lineBox[3] <= bbox[3]
  ) {
    return [];
  }

  const pieces: LonLat[][] = [];
  let current: LonLat[] = [];
  const flush = () => {
    if (current.length >= 2) pieces.push(current);
    current = [];
  };
  const pushOutside = (point: LonLat) => {
    const previous = current[current.length - 1];
    if (!previous || previous[0] !== point[0] || previous[1] !== point[1]) current.push(point);
  };

  if (!insideBounds(line[0][0], line[0][1], bbox)) current.push(line[0]);
  for (let i = 1; i < line.length; i += 1) {
    const start = line[i - 1];
    const end = line[i];
    if (!boundsOverlap(segmentBounds(start, end), bbox)) {
      if (current.length === 0) pushOutside(start);
      pushOutside(end);
      continue;
    }
    const [lonA, latA] = start;
    const [lonB, latB] = end;
    const span = Math.hypot(lonB - lonA, latB - latA);
    const steps = Math.max(1, Math.ceil(span / CLIP_SAMPLE_DEG));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const lon = lonA + (lonB - lonA) * t;
      const lat = latA + (latB - latA) * t;
      if (insideBounds(lon, lat, bbox)) {
        flush();
        continue;
      }
      pushOutside(step === steps ? end : [lon, lat]);
    }
  }
  flush();
  return pieces;
}

export function clipLinesOutsideBounds(
  lines: LonLat[][],
  bbox: [number, number, number, number] | null,
): LonLat[][] {
  if (!bbox) return lines.filter((line) => line.length >= 2);
  return lines.flatMap((line) => clipPolylineOutsideBounds(line, bbox));
}

function boundaryPoint(inside: LonLat, outside: LonLat, bbox: [number, number, number, number]): LonLat {
  let low = 0;
  let high = 1;
  for (let step = 0; step < 18; step += 1) {
    const mid = (low + high) / 2;
    const lon = inside[0] + (outside[0] - inside[0]) * mid;
    const lat = inside[1] + (outside[1] - inside[1]) * mid;
    if (insideBounds(lon, lat, bbox)) low = mid;
    else high = mid;
  }
  return [
    inside[0] + (outside[0] - inside[0]) * low,
    inside[1] + (outside[1] - inside[1]) * low,
  ];
}

/** Keep only the stretches that fall inside the detail tile. */
export function clipPolylineInsideBounds(
  line: LonLat[],
  bbox: [number, number, number, number],
): LonLat[][] {
  if (line.length < 2) return [];
  const pieces: LonLat[][] = [];
  let current: LonLat[] = [];
  const flush = () => {
    if (current.length >= 2) pieces.push(current);
    current = [];
  };
  const pushInside = (point: LonLat) => {
    const previous = current[current.length - 1];
    if (!previous || previous[0] !== point[0] || previous[1] !== point[1]) current.push(point);
  };

  if (insideBounds(line[0][0], line[0][1], bbox)) current.push(line[0]);
  for (let i = 1; i < line.length; i += 1) {
    const start = line[i - 1];
    const end = line[i];
    const startIn = insideBounds(start[0], start[1], bbox);
    const endIn = insideBounds(end[0], end[1], bbox);
    if (startIn && endIn) {
      pushInside(end);
      continue;
    }
    if (startIn && !endIn) {
      pushInside(boundaryPoint(start, end, bbox));
      flush();
      continue;
    }
    if (!startIn && endIn) {
      pushInside(boundaryPoint(end, start, bbox));
      pushInside(end);
      continue;
    }
    // Both ends are outside. A long segment can still cross the tile.
    const span = Math.hypot(end[0] - start[0], end[1] - start[1]);
    const steps = Math.max(1, Math.ceil(span / CLIP_SAMPLE_DEG));
    let previous: LonLat = start;
    let previousIn = false;
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const point: LonLat = [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t];
      const pointIn = insideBounds(point[0], point[1], bbox);
      if (!previousIn && pointIn) pushInside(boundaryPoint(point, previous, bbox));
      if (pointIn) pushInside(step === steps ? end : point);
      if (previousIn && !pointIn) {
        pushInside(boundaryPoint(previous, point, bbox));
        flush();
      }
      previous = point;
      previousIn = pointIn;
    }
  }
  flush();
  return pieces;
}

export function clipLinesInsideBounds(
  lines: LonLat[][],
  bbox: [number, number, number, number],
): LonLat[][] {
  return lines.flatMap((line) => clipPolylineInsideBounds(line, bbox));
}

export function countryOutlineLines(collection: CountryCollection): LonLat[][] {
  const lines: LonLat[][] = [];
  for (const feature of collection.features) {
    const geometry = feature.geometry;
    if (!geometry) continue;
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const polygon of polygons) {
      for (const ring of polygon) {
        if (ring.length < 2) continue;
        lines.push(ring.map((coord) => [coord[0], coord[1]] as LonLat));
      }
    }
  }
  return lines;
}

export function tileCoverLines(
  rivers: LonLat[][],
  extensions: { west: LonLat[]; south: LonLat[] } | undefined,
  route?: LonLat[],
): LonLat[][] {
  const covers: LonLat[][] = [];
  if (route && route.length >= 2) {
    covers.push(route);
  } else if (rivers.length > 0) {
    let cruise = rivers[0];
    for (const line of rivers) {
      if (line.length > cruise.length) cruise = line;
    }
    covers.push(cruise);
  }
  if (extensions?.west && extensions.west.length >= 2) covers.push(extensions.west);
  if (extensions?.south && extensions.south.length >= 2) covers.push(extensions.south);
  return covers;
}

function clipRiverAwayFromCruise(
  line: LonLat[],
  cruise: LonLat[],
  extensions: LonLat[][],
): LonLat[][] {
  const cruiseStart = cruise[0];
  const cruiseEnd = cruise[cruise.length - 1];
  const continuation = nearPoint(line[0], cruiseStart) ||
    nearPoint(line[0], cruiseEnd) ||
    nearPoint(line[line.length - 1], cruiseStart) ||
    nearPoint(line[line.length - 1], cruiseEnd);
  const joinFor = (point: LonLat): LonLat | null => {
    let best: LonLat | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const extension of extensions) {
      if (extension.length < 2) continue;
      const end = extension[extension.length - 1];
      const distance = Math.hypot(point[0] - end[0], point[1] - end[1]);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = end;
      }
    }
    if (!best || bestDistance > MAX_JOIN_DEG) return null;
    return best;
  };

  // Hide Natural Earth wherever the OSM cruise or either OSM extension covers it,
  // including rivers that only run beside an extension.
  const pieces = clipPolylineAwayFromCover(
    line,
    [cruise, ...extensions],
    Math.max(CRUISE_RIVER_CLEAR_DEG, EXTENSION_RIVER_CLEAR_DEG),
  );
  if (!continuation) return pieces;

  const covers = [cruise, ...extensions];
  const bounds = covers.map(coverBounds);
  const cut = (point: LonLat) =>
    nearCover(point[0], point[1], covers, bounds, EXTENSION_RIVER_CLEAR_DEG + CLIP_SAMPLE_DEG);

  return pieces.map((piece) => {
    const next = piece.slice();
    if (cut(next[0])) {
      const join = joinFor(next[0]);
      if (join && !nearPoint(next[0], join)) next.unshift(join);
    }
    if (cut(next[next.length - 1])) {
      const join = joinFor(next[next.length - 1]);
      if (join && !nearPoint(next[next.length - 1], join)) next.push(join);
    }
    return next;
  });
}

export function cruiseRiverOverlay(
  rivers: LonLat[][],
  extensions: { west: LonLat[]; south: LonLat[] } | undefined,
  route?: LonLat[],
): LonLat[][] {
  if (rivers.length === 0) return [];
  let cruise = rivers[0];
  for (const line of rivers) {
    if (line.length > cruise.length) cruise = line;
  }
  const cover = route && route.length >= 2 ? route : cruise;
  const extensionLines = [extensions?.west, extensions?.south].filter(
    (line): line is LonLat[] => Boolean(line && line.length >= 2),
  );
  // The orange trip route already covers this stretch. Drawing the same
  // centerline again as a pale river leaves a parallel line beside the route.
  const overlay: LonLat[][] = [...extensionLines];
  for (const line of rivers) {
    if (!(route && route.length >= 2) && line === cruise) continue;
    overlay.push(...clipRiverAwayFromCruise(line, cover, extensionLines));
  }
  return overlay;
}

function lineNearRivers(
  line: LonLat[],
  rivers: LonLat[][],
  bounds: [number, number, number, number][],
): boolean {
  for (let i = 1; i < line.length; i += 1) {
    const [lonA, latA] = line[i - 1];
    const [lonB, latB] = line[i];
    const span = Math.hypot(lonB - lonA, latB - latA);
    const steps = Math.max(1, Math.ceil(span / CLIP_SAMPLE_DEG));
    for (let step = 0; step <= steps; step += 1) {
      const t = step / steps;
      const lon = lonA + (lonB - lonA) * t;
      const lat = latA + (latB - latA) * t;
      if (nearCover(lon, lat, rivers, bounds, RIVER_BORDER_CLEAR_DEG)) return true;
    }
  }
  return false;
}

function clipBorderAwayFromRivers(
  line: LonLat[],
  rivers: LonLat[][],
  bounds: [number, number, number, number][],
): LonLat[][] {
  if (line.length < 2) return [];
  const pieces: LonLat[][] = [];
  let current: LonLat[] = [];
  let gapped = false;
  const hidden = (lon: number, lat: number) => nearCover(lon, lat, rivers, bounds, RIVER_BORDER_CLEAR_DEG);
  const push = (point: LonLat) => {
    const previous = current[current.length - 1];
    if (!previous || previous[0] !== point[0] || previous[1] !== point[1]) current.push(point);
  };
  const flush = () => {
    if (current.length >= 2) pieces.push(current);
    current = [];
  };

  if (!hidden(line[0][0], line[0][1])) current.push(line[0]);
  else gapped = true;
  for (let i = 1; i < line.length; i += 1) {
    const [lonA, latA] = line[i - 1];
    const [lonB, latB] = line[i];
    const span = Math.hypot(lonB - lonA, latB - latA);
    const steps = Math.max(1, Math.ceil(span / CLIP_SAMPLE_DEG));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const lon = lonA + (lonB - lonA) * t;
      const lat = latA + (latB - latA) * t;
      if (hidden(lon, lat)) {
        flush();
        gapped = true;
        continue;
      }
      // Keep the original border vertices. Extra samples only mark where the
      // stroke leaves a river, so the kept outline stays one 0.9 px stroke.
      if (gapped) {
        push(step === steps ? line[i] : [lon, lat]);
        gapped = false;
      } else if (step === steps) {
        push(line[i]);
      }
    }
  }
  flush();
  return pieces;
}

export function bordersAwayFromRivers(borders: LonLat[][], rivers: LonLat[][]): LonLat[][] {
  if (rivers.length === 0) return borders;
  const bounds = rivers.map(coverBounds);
  return borders.flatMap((line) =>
    lineNearRivers(line, rivers, bounds) ? clipBorderAwayFromRivers(line, rivers, bounds) : [line],
  );
}

export function detailOutlineLines(tile: DetailTile, route?: LonLat[], hideRiverBorders = false): LonLat[][] {
  const cover = tileCoverLines(tile.rivers, tile.riverExtensions, route);
  const outlines = [...tile.coastlines, ...tile.borders].flatMap((line) =>
    clipPolylineAwayFromCover(line, cover, BORDER_COVER_CLEAR_DEG),
  );
  if (!hideRiverBorders) return outlines;
  const rivers = [...tile.rivers, tile.riverExtensions?.west ?? [], tile.riverExtensions?.south ?? []].filter(
    (line) => line.length >= 2,
  );
  return bordersAwayFromRivers(outlines, rivers);
}

export function midRiverLines(
  source: LonLat[][],
  route: LonLat[],
  detailBounds: [number, number, number, number] | null,
): LonLat[][] {
  const routeBounds = route.length >= 2 ? coverBounds(route) : null;
  const clipped =
    route.length >= 2 && routeBounds
      ? source.flatMap((line) => {
          const bounds = coverBounds(line);
          const overlaps =
            bounds[0] <= routeBounds[2] + CRUISE_RIVER_CLEAR_DEG &&
            bounds[2] >= routeBounds[0] - CRUISE_RIVER_CLEAR_DEG &&
            bounds[1] <= routeBounds[3] + CRUISE_RIVER_CLEAR_DEG &&
            bounds[3] >= routeBounds[1] - CRUISE_RIVER_CLEAR_DEG;
          return overlaps
            ? clipPolylineAwayFromCover(line, [route], CRUISE_RIVER_CLEAR_DEG)
            : [line];
        })
      : source;
  return clipLinesOutsideBounds(clipped, detailBounds);
}

export function segmentLengthKm(a: LonLat, b: LonLat): number {
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const lat = ((a[1] + b[1]) / 2) * toRad;
  return Math.hypot(dLon * Math.cos(lat), dLat) * 6371;
}

export function longestSegment(
  lines: LonLat[][],
): { km: number; a: LonLat; b: LonLat } | null {
  let longest: { km: number; a: LonLat; b: LonLat } | null = null;
  for (const line of lines) {
    for (let i = 1; i < line.length; i += 1) {
      const km = segmentLengthKm(line[i - 1], line[i]);
      if (!longest || km > longest.km) longest = { km, a: line[i - 1], b: line[i] };
    }
  }
  return longest;
}
