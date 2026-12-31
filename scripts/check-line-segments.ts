import { readFileSync } from "node:fs";
import {
  clipLinesInsideBounds,
  clipLinesOutsideBounds,
  countryOutlineLines,
  cruiseRiverOverlay,
  detailOutlineLines,
  DETAIL_SEGMENT_LIMIT_KM,
  longestSegment,
  MID_BORDER_SEGMENT_LIMIT_KM,
  MID_RIVER_SEGMENT_LIMIT_KM,
  midRiverLines,
  WORLD_BORDER_SEGMENT_LIMIT_KM,
  WORLD_RIVER_SEGMENT_LIMIT_KM,
} from "../src/globe/lineLayers.ts";
import { densifyPolylinePositions, vectorToLonLat } from "../src/globe/geo.ts";
import * as THREE from "three";
import type { CountryCollection, DetailTile, LonLat, RiverCollection } from "../src/globe/geo.ts";

let failed = false;
function fail(message: string) {
  failed = true;
  console.error(message);
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as T;
}

function assertLimit(name: string, lines: LonLat[][], limitKm: number) {
  const longest = longestSegment(lines);
  if (!longest) {
    fail(`${name}: no segments`);
    return;
  }
  console.log(`${name}: longest ${longest.km.toFixed(1)} km (limit ${limitKm})`);
  if (longest.km > limitKm) {
    fail(
      `${name}: segment ${longest.km.toFixed(1)} km from ${longest.a} to ${longest.b} exceeds ${limitKm} km`,
    );
  }
}

const detail = readJson<DetailTile>("../data/central-europe-10m.json");
const rivers50 = readJson<RiverCollection>("../data/rivers-50m.json");
const rivers110 = readJson<RiverCollection>("../data/rivers-110m.json");
const countries50 = readJson<CountryCollection>("../data/countries-50m.geojson");
const countries110 = readJson<CountryCollection>("../data/countries-110m.geojson");

const cruise = detail.rivers.reduce((best, line) => (line.length > best.length ? line : best), detail.rivers[0]);
const overlay = cruiseRiverOverlay(detail.rivers, detail.riverExtensions, cruise);
const outlines = clipLinesInsideBounds(detailOutlineLines(detail, cruise), detail.bbox);
for (const line of outlines) {
  for (const point of line) {
    if (
      point[0] < detail.bbox[0] - 1e-6 ||
      point[0] > detail.bbox[2] + 1e-6 ||
      point[1] < detail.bbox[1] - 1e-6 ||
      point[1] > detail.bbox[3] + 1e-6
    ) {
      fail(`clipped detail outline still has a point outside the tile at ${point}`);
      break;
    }
  }
}

assertLimit("10m/OSM cruise route", [cruise], DETAIL_SEGMENT_LIMIT_KM);
assertLimit("10m/OSM river extensions", [detail.riverExtensions?.west ?? [], detail.riverExtensions?.south ?? []], DETAIL_SEGMENT_LIMIT_KM);
assertLimit("10m detail outlines", outlines, DETAIL_SEGMENT_LIMIT_KM);
assertLimit("10m/OSM river overlay", overlay, DETAIL_SEGMENT_LIMIT_KM);
assertLimit("50m rivers", midRiverLines(rivers50.lines, cruise, null), MID_RIVER_SEGMENT_LIMIT_KM);
assertLimit("50m borders", countryOutlineLines(countries50), MID_BORDER_SEGMENT_LIMIT_KM);
assertLimit("110m rivers", rivers110.lines, WORLD_RIVER_SEGMENT_LIMIT_KM);
assertLimit("110m borders", countryOutlineLines(countries110), WORLD_BORDER_SEGMENT_LIMIT_KM);

const clippedWorld = clipLinesOutsideBounds(rivers110.lines, detail.bbox);
assertLimit("110m rivers outside the detail tile", clippedWorld, WORLD_RIVER_SEGMENT_LIMIT_KM);
for (const line of clippedWorld) {
  for (const point of line) {
    if (point[0] > detail.bbox[0] + 0.02 && point[0] < detail.bbox[2] - 0.02 && point[1] > detail.bbox[1] + 0.02 && point[1] < detail.bbox[3] - 0.02) {
      fail(`clipped 110m river still has a point inside the detail tile at ${point}`);
      break;
    }
  }
}

// Two distant parts must stay separate after densify. A join would create a
// rendered chord far longer than either part.
const separated = densifyPolylinePositions(
  [
    [
      [19.02, 47.67],
      [19.03, 47.66],
    ],
    [
      [18.93, 47.18],
      [18.94, 47.17],
    ],
  ],
  1,
);
let bridged = false;
for (let i = 0; i < separated.length; i += 6) {
  const a = vectorToLonLat(new THREE.Vector3(separated[i], separated[i + 1], separated[i + 2]));
  const b = vectorToLonLat(new THREE.Vector3(separated[i + 3], separated[i + 4], separated[i + 5]));
  const km = Math.hypot((b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat) * 111.32;
  if (km > 20) bridged = true;
}
if (bridged) fail("densify joined the last point of one part to the first point of the next");
else console.log("merged parts stay discrete");

if (failed) {
  console.error("Line segment checks failed.");
  process.exit(1);
}
console.log("Line segment checks passed.");
