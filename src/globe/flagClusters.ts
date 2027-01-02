import type { ProjectedMarker } from "./GlobeEngine";

export const FLAG_CLUSTER_PX = 40;
// Cluster badges are 16px and the hit box is 44px. Merge until centers are
// farther apart than that box, otherwise two clusters can sit on each other.
const CLUSTER_MERGE_PX = 48;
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

  let clusters: FlagCluster[] = [];
  let singles: ProjectedMarker[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      singles.push(group[0]);
      continue;
    }
    clusters.push(clusterFromMarkers(group));
  }

  const markersById = new Map(visible.map((marker) => [marker.id, marker]));
  // Centroids can land within the threshold even when no original pair did.
  // Keep merging displayed markers until every remaining pair is clear.
  for (let pass = 0; pass < 8; pass += 1) {
    const merged = mergeNearbyMarkers(clusters, singles, markersById);
    clusters = merged.clusters;
    singles = merged.singles;
    if (!merged.changed) break;
  }
  return { clusters, singles, cells: buckets.size, overflow };
}

function clusterFromMarkers(group: ProjectedMarker[]): FlagCluster {
  const x = group.reduce((sum, marker) => sum + marker.x, 0) / group.length;
  const y = group.reduce((sum, marker) => sum + marker.y, 0) / group.length;
  const memberIds = group.map((marker) => marker.id).sort();
  return {
    id: `cluster-${memberIds.join("-")}`,
    x,
    y,
    count: group.length,
    memberIds,
  };
}

function mergeNearbyMarkers(
  clusters: FlagCluster[],
  singles: ProjectedMarker[],
  markersById: Map<string, ProjectedMarker>,
): { clusters: FlagCluster[]; singles: ProjectedMarker[]; changed: boolean } {
  type Item = { x: number; y: number; members: ProjectedMarker[] };
  const items: Item[] = [
    ...clusters.map((cluster) => ({
      x: cluster.x,
      y: cluster.y,
      members: cluster.memberIds
        .map((id) => markersById.get(id))
        .filter((marker): marker is ProjectedMarker => Boolean(marker)),
    })),
    ...singles.map((marker) => ({ x: marker.x, y: marker.y, members: [marker] })),
  ];

  const parent = items.map((_, index) => index);
  const find = (index: number): number => {
    let current = index;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]];
      current = parent[current];
    }
    return current;
  };
  let changed = false;
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (Math.hypot(items[i].x - items[j].x, items[i].y - items[j].y) > CLUSTER_MERGE_PX) continue;
      const rootI = find(i);
      const rootJ = find(j);
      if (rootI !== rootJ) {
        parent[rootJ] = rootI;
        changed = true;
      }
    }
  }
  if (!changed) return { clusters, singles, changed: false };

  const grouped = new Map<number, ProjectedMarker[]>();
  for (let i = 0; i < items.length; i += 1) {
    const root = find(i);
    const members = grouped.get(root) ?? [];
    members.push(...items[i].members);
    grouped.set(root, members);
  }
  const nextClusters: FlagCluster[] = [];
  const nextSingles: ProjectedMarker[] = [];
  for (const members of grouped.values()) {
    const unique = [...new Map(members.map((marker) => [marker.id, marker])).values()];
    if (unique.length <= 1) {
      if (unique[0]) nextSingles.push(unique[0]);
      continue;
    }
    nextClusters.push(clusterFromMarkers(unique));
  }
  return { clusters: nextClusters, singles: nextSingles, changed: true };
}

export function clusterTripLabel(title: string | null, count: number): string {
  const raw = (title || "Trip").replace(/^Sample:\s*/i, "").trim();
  const head = raw.split(",")[0]?.trim() || "Trip";
  return `${head} · ${count} Stops`;
}
