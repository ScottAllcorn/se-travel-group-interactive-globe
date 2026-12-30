import {
  nearbyRouteSegments,
  routeBuckets,
  routeIndexCellCount,
  routeIndexOverflow,
  setRouteClip,
  type IndexedRoutePoint,
} from "../src/globe/routeIndex.ts";

let failed = false;
function fail(message: string) {
  failed = true;
  console.error(message);
}

const width = 1440;
const height = 900;
setRouteClip(width, height);

const local: IndexedRoutePoint[] = [
  { x: 100, y: 100 },
  { x: 180, y: 140 },
  { x: 260, y: 120 },
];
const localCells = routeIndexCellCount(local, width, height);
console.log(`local segment cells: ${localCells}`);
if (!(localCells > 0) || localCells > 40) fail(`local route indexed ${localCells} cells`);

const huge: IndexedRoutePoint[] = [
  { x: -20000, y: 200 },
  { x: 37500, y: 700 },
];
const hugeCells = routeIndexCellCount(huge, width, height);
console.log(`huge segment cells: ${hugeCells}`);
if (!(hugeCells > 0) || hugeCells > 200) fail(`huge segment indexed ${hugeCells} cells`);
if (routeIndexOverflow(huge, width, height)) fail("huge segment hit the cell cap instead of clipping");

const hugeMiss: IndexedRoutePoint[] = [
  { x: -20000, y: -18000 },
  { x: 37500, y: -12000 },
];
const hugeMissCells = routeIndexCellCount(hugeMiss, width, height);
if (hugeMissCells !== 0) fail(`huge segment outside the viewport indexed ${hugeMissCells} cells`);

const offscreen: IndexedRoutePoint[] = [
  { x: -8000, y: 40 },
  { x: -4000, y: 80 },
];
const offscreenCells = routeIndexCellCount(offscreen, width, height);
console.log(`off-screen segment cells: ${offscreenCells}`);
if (offscreenCells !== 0) fail(`off-screen segment indexed ${offscreenCells} cells`);

const behind: IndexedRoutePoint[] = [
  { x: 120, y: 120 },
  { x: 160, y: 150 },
  { x: 900, y: 700, gap: true },
  { x: 940, y: 720 },
];
const behindBuckets = routeBuckets(behind, width, height);
const bridged = [...behindBuckets.values()].some((bucket) => bucket.includes(1));
console.log(`behind-camera gap bridged: ${bridged}`);
if (bridged) fail("route index bridged a behind-camera gap");

const invalid: IndexedRoutePoint[] = [
  { x: 200, y: 200 },
  { x: Number.NaN, y: 220 },
  { x: 240, y: 260 },
];
const invalidBuckets = routeBuckets(invalid, width, height);
const invalidHit = [...invalidBuckets.values()].some((bucket) => bucket.includes(0) || bucket.includes(1));
if (invalidHit) fail("route index kept a non-finite segment");

const hits = nearbyRouteSegments(local, { x: 140, y: 110, w: 30, h: 30 });
if (!hits.includes(0)) fail("nearby lookup missed the local route segment");

const mixed: IndexedRoutePoint[] = [];
for (let i = 0; i < 2721; i += 1) {
  if (i === 400 || i === 1800) {
    mixed.push({ x: 40000, y: -30000, gap: true });
    continue;
  }
  mixed.push({ x: 80 + (i % 40) * 8, y: 120 + Math.floor(i / 40) % 20 });
}
const mixedCells = routeIndexCellCount(mixed, width, height);
console.log(`mixed 2721-point route cells: ${mixedCells}`);
if (!(mixedCells > 0) || mixedCells > 8192) fail(`mixed route indexed ${mixedCells} cells`);
if (routeIndexOverflow(mixed, width, height)) fail("mixed route hit the cell cap");

if (failed) {
  console.error("Route bucket checks failed.");
  process.exit(1);
}
console.log("Route bucket checks passed.");
