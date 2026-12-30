export type IndexedRoutePoint = {
  x: number;
  y: number;
  gap?: boolean;
};

export type Rect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

const ROUTE_CELL = 36;
const ROUTE_MARGIN = 72;
const MAX_ROUTE_CELLS = 8192;

type RouteIndex = {
  width: number;
  height: number;
  buckets: Map<string, number[]>;
  overflow: boolean;
};

const routeIndexCache = new WeakMap<IndexedRoutePoint[], RouteIndex>();

let clipWidth = 1440;
let clipHeight = 900;

export function setRouteClip(width: number, height: number): void {
  clipWidth = Math.max(1, width);
  clipHeight = Math.max(1, height);
}

function finitePoint(point: IndexedRoutePoint | undefined): point is IndexedRoutePoint {
  return point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function segmentConnects(route: IndexedRoutePoint[], index: number): boolean {
  const a = route[index];
  const b = route[index + 1];
  return finitePoint(a) && finitePoint(b) && !b.gap;
}

function clipSegment(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  xmin: number,
  ymin: number,
  xmax: number,
  ymax: number,
): [number, number, number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const edges: [number, number][] = [
    [-dx, x0 - xmin],
    [dx, xmax - x0],
    [-dy, y0 - ymin],
    [dy, ymax - y0],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

function visitSegmentCells(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  visit: (x: number, y: number) => boolean,
): boolean {
  let cellX = Math.floor(x0 / ROUTE_CELL);
  let cellY = Math.floor(y0 / ROUTE_CELL);
  const endX = Math.floor(x1 / ROUTE_CELL);
  const endY = Math.floor(y1 / ROUTE_CELL);
  const stepX = x1 >= x0 ? 1 : -1;
  const stepY = y1 >= y0 ? 1 : -1;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const tDeltaX = dx < 1e-9 ? Number.POSITIVE_INFINITY : ROUTE_CELL / dx;
  const tDeltaY = dy < 1e-9 ? Number.POSITIVE_INFINITY : ROUTE_CELL / dy;
  const nextBoundaryX = stepX > 0 ? (cellX + 1) * ROUTE_CELL : cellX * ROUTE_CELL;
  const nextBoundaryY = stepY > 0 ? (cellY + 1) * ROUTE_CELL : cellY * ROUTE_CELL;
  let tMaxX = dx < 1e-9 ? Number.POSITIVE_INFINITY : Math.abs(nextBoundaryX - x0) / dx;
  let tMaxY = dy < 1e-9 ? Number.POSITIVE_INFINITY : Math.abs(nextBoundaryY - y0) / dy;
  const limit = Math.abs(endX - cellX) + Math.abs(endY - cellY) + 3;
  for (let step = 0; step < limit; step += 1) {
    if (!visit(cellX, cellY)) return false;
    if (cellX === endX && cellY === endY) return true;
    if (tMaxX < tMaxY) {
      tMaxX += tDeltaX;
      cellX += stepX;
    } else if (tMaxY < tMaxX) {
      tMaxY += tDeltaY;
      cellY += stepY;
    } else {
      // Supercover: a corner crossing touches both side cells as well as the diagonal cell.
      if (!visit(cellX + stepX, cellY)) return false;
      if (!visit(cellX, cellY + stepY)) return false;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
      cellX += stepX;
      cellY += stepY;
    }
  }
  return visit(endX, endY);
}

function buildRouteIndex(route: IndexedRoutePoint[], width: number, height: number): RouteIndex {
  const buckets = new Map<string, number[]>();
  const xmin = -ROUTE_MARGIN;
  const ymin = -ROUTE_MARGIN;
  const xmax = width + ROUTE_MARGIN;
  const ymax = height + ROUTE_MARGIN;
  let overflow = false;
  const add = (key: string, index: number) => {
    const bucket = buckets.get(key);
    if (bucket) {
      if (!bucket.includes(index)) bucket.push(index);
      return true;
    }
    if (buckets.size >= MAX_ROUTE_CELLS) {
      overflow = true;
      return false;
    }
    buckets.set(key, [index]);
    return true;
  };

  for (let i = 0; i < route.length - 1; i += 1) {
    if (!segmentConnects(route, i)) continue;
    const clipped = clipSegment(route[i].x, route[i].y, route[i + 1].x, route[i + 1].y, xmin, ymin, xmax, ymax);
    if (!clipped) continue;
    const finished = visitSegmentCells(clipped[0], clipped[1], clipped[2], clipped[3], (x, y) =>
      add(`${x},${y}`, i),
    );
    if (!finished) break;
  }
  return { width, height, buckets, overflow };
}

export function routeBuckets(
  route: IndexedRoutePoint[],
  width = clipWidth,
  height = clipHeight,
): Map<string, number[]> {
  const cached = routeIndexCache.get(route);
  if (cached && cached.width === width && cached.height === height) return cached.buckets;
  const built = buildRouteIndex(route, width, height);
  routeIndexCache.set(route, built);
  return built.buckets;
}

export function routeIndexOverflow(route: IndexedRoutePoint[], width = clipWidth, height = clipHeight): boolean {
  routeBuckets(route, width, height);
  return routeIndexCache.get(route)?.overflow ?? false;
}

export function nearbyRouteSegments(route: IndexedRoutePoint[], rect: Rect): number[] {
  const index = (() => {
    routeBuckets(route, clipWidth, clipHeight);
    return routeIndexCache.get(route);
  })();
  if (!index || index.overflow) {
    const hits: number[] = [];
    for (let i = 0; i < route.length - 1; i += 1) {
      if (segmentConnects(route, i)) hits.push(i);
    }
    return hits;
  }
  const x0 = Math.floor(rect.x / ROUTE_CELL);
  const x1 = Math.floor((rect.x + rect.w) / ROUTE_CELL);
  const y0 = Math.floor(rect.y / ROUTE_CELL);
  const y1 = Math.floor((rect.y + rect.h) / ROUTE_CELL);
  const seen = new Set<number>();
  const hits: number[] = [];
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      for (const segment of index.buckets.get(`${x},${y}`) ?? []) {
        if (seen.has(segment)) continue;
        seen.add(segment);
        hits.push(segment);
      }
    }
  }
  return hits;
}

export function routeIndexCellCount(route: IndexedRoutePoint[], width: number, height: number): number {
  return routeBuckets(route, width, height).size;
}
