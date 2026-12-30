import type { ProjectedMarker } from "./GlobeEngine";

export const FLAG_CLUSTER_PX = 40;
const CLUSTER_CELL = 40;
const MAX_CLUSTER_CELLS = 8192;
const CLUSTER_MARGIN = 48;

export type FlagCluster = {
  id: string;
  x: number;
  y: number;
  count: number;
  memberIds: string[];
};

function finiteMarker(marker: ProjectedMarker): boolean {
  return marker.visible && Number.isFinite(marker.x) && Number.isFinite(marker.y);
}

export function clusterFlags(
  markers: ProjectedMarker[],
  width: number,
  height: number,
): { clusters: FlagCluster[]; singles: ProjectedMarker[]; cells: number; overflow: boolean } {
  const visible = markers.filter(finiteMarker);
  const buckets = new Map<string, number[]>();
  let overflow = false;
  const xmin = -CLUSTER_MARGIN;
  const ymin = -CLUSTER_MARGIN;
  const xmax = width + CLUSTER_MARGIN;
  const ymax = height + CLUSTER_MARGIN;

  const add = (key: string, index: number) => {
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(index);
      return true;
    }
    if (buckets.size >= MAX_CLUSTER_CELLS) {
      overflow = true;
      return false;
    }
    buckets.set(key, [index]);
    return true;
  };

  for (let i = 0; i < visible.length; i += 1) {
    const marker = visible[i];
    if (marker.x < xmin || marker.x > xmax || marker.y < ymin || marker.y > ymax) continue;
    const cellX = Math.floor(marker.x / CLUSTER_CELL);
    const cellY = Math.floor(marker.y / CLUSTER_CELL);
    if (!add(`${cellX},${cellY}`, i)) break;
  }

  if (overflow) {
    if (visible.length === 0) return { clusters: [], singles: [], cells: buckets.size, overflow };
    const x = visible.reduce((sum, marker) => sum + marker.x, 0) / visible.length;
    const y = visible.reduce((sum, marker) => sum + marker.y, 0) / visible.length;
    return {
      clusters: [
        {
          id: "cluster-all",
          x,
          y,
          count: visible.length,
          memberIds: visible.map((marker) => marker.id),
        },
      ],
      singles: [],
      cells: buckets.size,
      overflow,
    };
  }

  const parent = visible.map((_, index) => index);
  const find = (index: number): number => {
    let current = index;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]];
      current = parent[current];
    }
    return current;
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };

  for (let i = 0; i < visible.length; i += 1) {
    const marker = visible[i];
    const cellX = Math.floor(marker.x / CLUSTER_CELL);
    const cellY = Math.floor(marker.y / CLUSTER_CELL);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const neighbors = buckets.get(`${cellX + dx},${cellY + dy}`);
        if (!neighbors) continue;
        for (const other of neighbors) {
          if (other <= i) continue;
          const peer = visible[other];
          if (Math.hypot(peer.x - marker.x, peer.y - marker.y) <= FLAG_CLUSTER_PX) union(i, other);
        }
      }
    }
  }

  const groups = new Map<number, ProjectedMarker[]>();
  for (let i = 0; i < visible.length; i += 1) {
    const root = find(i);
    const group = groups.get(root);
    if (group) group.push(visible[i]);
    else groups.set(root, [visible[i]]);
  }

  const clusters: FlagCluster[] = [];
  const singles: ProjectedMarker[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      singles.push(group[0]);
      continue;
    }
    const x = group.reduce((sum, marker) => sum + marker.x, 0) / group.length;
    const y = group.reduce((sum, marker) => sum + marker.y, 0) / group.length;
    const memberIds = group.map((marker) => marker.id).sort();
    clusters.push({
      id: `cluster-${memberIds.join("-")}`,
      x,
      y,
      count: group.length,
      memberIds,
    });
  }
  return { clusters, singles, cells: buckets.size, overflow };
}

export function clusterTripLabel(title: string | null, count: number): string {
  const raw = (title || "Trip").replace(/^Sample:\s*/i, "").trim();
  const head = raw.split(",")[0]?.trim() || "Trip";
  return `${head} · ${count} Stops`;
}
