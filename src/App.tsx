import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { GlobeCanvas } from "./components/GlobeCanvas";
import {
  applyPhoneLabelAnchors,
  countriesAlongTrip,
  displayCountryName,
  loadCountryAtlas,
  type CountryAtlas,
  type CountryLabelAnchor,
} from "./globe/countries";
import type {
  ProjectedCountry,
  ProjectedMarker,
  ScreenPoint,
  TripOverlay,
} from "./globe/GlobeEngine";
import {
  nearbyRouteSegments,
  routeIndexCellCount,
  routeIndexOverflow,
  setRouteClip,
} from "./globe/routeIndex";
import { clusterFlags, clusterTripLabel, type FlagCluster } from "./globe/flagClusters";
import { LINE_RADIUS } from "./globe/geo";
import { greetingFor, msUntilGreetingChange, signedInGreetingName } from "./core/greeting";

type SourceLink = { name: string; url: string };

type StopAbout = {
  population?: string;
  industries?: string | string[];
  industrySource?: string;
  facts?: string[];
  sources?: SourceLink[];
};

type ItineraryDay = {
  day: number;
  heading: string;
  text: string;
};

type TripStop = {
  id: string;
  kind: "port" | "scenic";
  name: string;
  country: string | null;
  daysLabel: string;
  lon: number;
  lat: number;
  itinerary: ItineraryDay[];
  about: StopAbout;
};

type TripSegment = {
  id: string;
  name: string;
  style: "cruise" | "scenic";
  coordinates: [number, number][];
};

type TripRecord = {
  id: string;
  title: string | null;
  isSample: boolean;
  footnote: string | null;
  route: [number, number][];
  stops: TripStop[];
  segments: TripSegment[];
};

type LabelLayout = {
  id: string;
  pinX: number;
  pinY: number;
  flagTop: number;
  labelX: number;
  labelY: number;
  labelW: number;
  labelH: number;
  leaderX: number;
  leaderY: number;
  leaderStartX: number;
  leaderStartY: number;
  visible: boolean;
  showLabels: boolean;
};

type CountryLabelLayout = {
  id: string;
  name: string;
  lon: number;
  lat: number;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  fontSize: number;
  role: "route" | "neighbor";
  facing: number;
};

type LabelSize = { w: number; h: number };

type Rect = { x: number; y: number; w: number; h: number };

function industryItems(industries: string | string[] | undefined): string[] {
  if (!industries) return [];
  return Array.isArray(industries) ? industries : [industries];
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

function overlapArea(a: Rect, b: Rect): number {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const det = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (Math.abs(det) < 1e-6) return false;
  const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / det;
  const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / det;
  return t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98;
}

function lineHitsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rect: Rect,
): boolean {
  const edges: [number, number, number, number][] = [
    [rect.x, rect.y, rect.x + rect.w, rect.y],
    [rect.x + rect.w, rect.y, rect.x + rect.w, rect.y + rect.h],
    [rect.x + rect.w, rect.y + rect.h, rect.x, rect.y + rect.h],
    [rect.x, rect.y + rect.h, rect.x, rect.y],
  ];
  return edges.some(([ax, ay, bx, by]) =>
    segmentsIntersect(x1, y1, x2, y2, ax, ay, bx, by),
  );
}

function nearestOnRect(px: number, py: number, rect: Rect): ScreenPoint {
  return {
    x: clamp(px, rect.x, rect.x + rect.w),
    y: clamp(py, rect.y, rect.y + rect.h),
  };
}

function flagRect(marker: ProjectedMarker): Rect {
  const scenic = marker.kind === "scenic";
  const height = scenic ? 30 : 22;
  return {
    x: marker.x - 12,
    y: marker.y - height - 4,
    w: 24,
    h: height + 8,
  };
}

/** Screen bounds of the cloth, which flips to the other side of the pole. */
function flagClothRect(marker: ProjectedMarker, flipped = false): Rect {
  const height = marker.kind === "scenic" ? 30 : 22;
  const width = 14;
  return {
    x: flipped ? marker.x - width : marker.x,
    y: marker.y - height,
    w: width,
    h: 12,
  };
}

/** Screen bounds of the drawn mast, including the 10 degree lean. */
function flagObstacleRect(marker: ProjectedMarker): Rect {
  const height = marker.kind === "scenic" ? 30 : 22;
  const half = 9;
  const rad = (10 * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corners = [
    [-half, -height],
    [half, -height],
    [half, 0],
    [-half, 0],
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of corners) {
    const rx = x * cos - y * sin;
    const ry = x * sin + y * cos;
    minX = Math.min(minX, rx);
    minY = Math.min(minY, ry);
    maxX = Math.max(maxX, rx);
    maxY = Math.max(maxY, ry);
  }
  return { x: marker.x + minX, y: marker.y + minY, w: maxX - minX, h: maxY - minY };
}

function mastRect(marker: ProjectedMarker): Rect {
  return flagRect(marker);
}

const BORDER_CLEAR_PX = 8;
const PHONE_COUNTRY_LABEL_SPAN_KM = 2500;
const LIMB_HIDE = 0.18;
const LIMB_FULL = 0.34;

function limbFade(facing: number): number {
  if (!(facing > LIMB_HIDE)) return 0;
  if (facing >= LIMB_FULL) return 1;
  const t = (facing - LIMB_HIDE) / (LIMB_FULL - LIMB_HIDE);
  return t * t * (3 - 2 * t);
}

function readGlobeDisk(): { x: number; y: number; r: number } | null {
  const canvas = document.querySelector("canvas");
  const x = Number(canvas?.dataset.globeCx);
  const y = Number(canvas?.dataset.globeCy);
  const r = Number(canvas?.dataset.globeR);
  if (![x, y, r].every((value) => Number.isFinite(value)) || !(r > 1)) return null;
  return { x, y, r };
}

function boxDiskFade(box: Rect, disk: { x: number; y: number; r: number } | null): number {
  if (!disk) return 1;
  let farthest = 0;
  for (const [x, y] of [
    [box.x, box.y],
    [box.x + box.w, box.y],
    [box.x, box.y + box.h],
    [box.x + box.w, box.y + box.h],
  ]) {
    farthest = Math.max(farthest, Math.hypot(x - disk.x, y - disk.y));
  }
  const outer = disk.r - 1;
  const inner = outer - 6;
  if (farthest <= inner) return 1;
  if (farthest >= outer) return 0;
  const t = (outer - farthest) / (outer - inner);
  return t * t * (3 - 2 * t);
}

function projectCountryBorders(
  atlas: CountryAtlas | null,
  name: string,
  stageLeft: number,
  stageTop: number,
): ScreenPoint[][] {
  const canvas = document.querySelector("canvas") as
    | (HTMLCanvasElement & {
        globeSurface?: {
          project: (lon: number, lat: number, radius?: number) => { x: number; y: number } | null;
        };
      })
    | null;
  const project = canvas?.globeSurface?.project;
  const country = atlas?.countries.find((entry) => entry.name === name);
  if (!project || !country) return [];
  const rings: ScreenPoint[][] = [];
  for (const polygon of country.polygons) {
    for (const ring of polygon) {
      let current: ScreenPoint[] = [];
      for (const [lon, lat] of ring) {
        const point = project(lon, lat, LINE_RADIUS);
        if (!point) {
          if (current.length > 1) rings.push(current);
          current = [];
          continue;
        }
        current.push({ x: point.x - stageLeft, y: point.y - stageTop });
      }
      if (current.length > 1) rings.push(current);
    }
  }
  return rings;
}

function rectHitsBorders(rect: Rect, rings: ScreenPoint[][], pad = BORDER_CLEAR_PX): boolean {
  const padded = { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 };
  const right = padded.x + padded.w;
  const bottom = padded.y + padded.h;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i += 1) {
      const a = ring[i - 1];
      const b = ring[i];
      if (lineHitsRect(a.x, a.y, b.x, b.y, padded)) return true;
      if (a.x >= padded.x && a.x <= right && a.y >= padded.y && a.y <= bottom) return true;
    }
  }
  return false;
}

function rectHitsRoute(rect: Rect, route: ScreenPoint[], pad = 10): boolean {
  const padded = { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 };
  const right = padded.x + padded.w;
  const bottom = padded.y + padded.h;
  for (const i of nearbyRouteSegments(route, padded)) {
    const a = route[i];
    const b = route[i + 1];
    if (!a || !b || b.gap) continue;
    if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
      continue;
    }
    if (lineHitsRect(a.x, a.y, b.x, b.y, padded)) return true;
    if (a.x >= padded.x && a.x <= right && a.y >= padded.y && a.y <= bottom) return true;
  }
  return false;
}

function estimateLabelSize(text: string, compact: boolean): LabelSize {
  const font = compact ? 11 : 11;
  const raw = Math.ceil(text.length * font * 0.62 + 16);
  return { w: Math.max(36, raw), h: compact ? 20 : 20 };
}

function pinOnlyLayout(markers: ProjectedMarker[]): Map<string, LabelLayout> {
  const placed = new Map<string, LabelLayout>();
  for (const marker of markers) {
    if (!marker.visible) continue;
    placed.set(marker.id, {
      id: marker.id,
      pinX: marker.x,
      pinY: marker.y,
      flagTop: marker.y - flagHeight(marker),
      labelX: marker.x,
      labelY: marker.y,
      labelW: 0,
      labelH: 0,
      leaderX: marker.x,
      leaderY: marker.y,
      leaderStartX: marker.x,
      leaderStartY: marker.y,
      visible: true,
      showLabels: false,
    });
  }
  return placed;
}

function attachedLabelCandidates(
  marker: ProjectedMarker,
  labelW: number,
  _labelH: number,
): { x: number; y: number }[] {
  const pole = marker.kind === "scenic" ? 25 : 18;
  const clothTop = marker.y - pole - 1;
  // Left or right of the flag only. The label stays on the cloth line.
  return [
    { x: marker.x + 13, y: clothTop },
    { x: marker.x - 2 - labelW, y: clothTop },
  ];
}

function flagHeight(marker: ProjectedMarker): number {
  return marker.kind === "scenic" ? 30 : 22;
}

function titleCaseName(name: string): string {
  return name
    .split(/\s+/)
    .map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : word))
    .join(" ");
}

function leaderOrigin(
  pinX: number,
  pinY: number,
  flagTop: number,
  label: Rect,
): ScreenPoint {
  if (label.y >= pinY - 1) return { x: pinX, y: pinY };
  if (label.y + label.h <= flagTop + 1) return { x: pinX, y: flagTop };
  const mid = label.y + label.h / 2;
  return mid >= (pinY + flagTop) / 2
    ? { x: pinX, y: pinY }
    : { x: pinX, y: flagTop };
}

function layoutLabels(
  markers: ProjectedMarker[],
  route: ScreenPoint[],
  stageWidth: number,
  stageHeight: number,
  sizes: Map<string, LabelSize>,
  texts: Map<string, string>,
): Map<string, LabelLayout> {
  setRouteClip(stageWidth, stageHeight);
  const compact = stageWidth < 760;
  const inset = compact ? 18 : 16;
  const placed: LabelLayout[] = [];
  const visibleMarkers = markers
    .filter((marker) => marker.visible)
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.x - b.x);
  const stage = document.querySelector(".globe-stage")?.getBoundingClientRect();
  const chrome = chromeObstacles(stage?.left ?? 0, stage?.top ?? 0);

  const sizeFor = (id: string) =>
    sizes.get(id) ?? estimateLabelSize(texts.get(id) ?? "", compact);

  const scoreCandidate = (
    marker: ProjectedMarker,
    x: number,
    y: number,
    labelWidth: number,
    labelHeight: number,
    ignoreId?: string,
  ) => {
    const rect = { x, y, w: labelWidth, h: labelHeight };
    const clothY = marker.y - (marker.kind === "scenic" ? 25 : 18);
    const dist = Math.hypot(x + labelWidth / 2 - marker.x, y + labelHeight / 2 - clothY);
    let score = dist * 1.4;
    if (dist > 56) score += 500;
    if (
      rect.x < inset ||
      rect.y < inset ||
      rect.x + rect.w > stageWidth - inset ||
      rect.y + rect.h > stageHeight - inset
    ) {
      score += 5000;
    }
    if (rectsOverlap(rect, mastRect(marker), 2)) score += 900;
    for (const other of visibleMarkers) {
      if (other.id === marker.id) continue;
      if (rectsOverlap(rect, mastRect(other), 3)) score += 700;
    }
    for (const other of placed) {
      if (!other.showLabels || other.id === ignoreId) continue;
      const otherRect = {
        x: other.labelX,
        y: other.labelY,
        w: other.labelW,
        h: other.labelH,
      };
      score += overlapArea(rect, otherRect) * 10;
      if (rectsOverlap(rect, otherRect, 3)) score += 1400;
    }
    if (rectHitsRoute(rect, route, 12)) score += 2400;
    if (hitsChrome(rect, chrome)) score += 2600;
    return score;
  };

  visibleMarkers.forEach((marker) => {
    const height = flagHeight(marker);
    const { w: labelWidth, h: labelHeight } = sizeFor(marker.id);
    let labelX = marker.x + 13;
    let labelY = marker.y - (marker.kind === "scenic" ? 25 : 18) - 1;

    if (marker.showLabels) {
      const candidates = attachedLabelCandidates(marker, labelWidth, labelHeight);
      let best = {
        x: candidates[0].x,
        y: candidates[0].y,
        score: Number.POSITIVE_INFINITY,
      };
      for (const candidate of candidates) {
        const score = scoreCandidate(marker, candidate.x, candidate.y, labelWidth, labelHeight);
        if (score < best.score) best = { x: candidate.x, y: candidate.y, score };
      }
      labelX = best.x;
      labelY = best.y;
    }

    placed.push({
      id: marker.id,
      pinX: marker.x,
      pinY: marker.y,
      flagTop: marker.y - height,
      labelX,
      labelY,
      labelW: labelWidth,
      labelH: labelHeight,
      leaderX: marker.x,
      leaderY: marker.y - height,
      leaderStartX: marker.x,
      leaderStartY: marker.y,
      visible: true,
      showLabels: marker.showLabels,
    });
  });

  const markerById = new Map(visibleMarkers.map((marker) => [marker.id, marker]));
  for (let pass = 0; pass < 4; pass += 1) {
    for (const entry of placed) {
      if (!entry.showLabels) continue;
      const marker = markerById.get(entry.id);
      if (!marker) continue;
      const current = scoreCandidate(
        marker,
        entry.labelX,
        entry.labelY,
        entry.labelW,
        entry.labelH,
        entry.id,
      );
      if (current < 700) continue;
      let best = { x: entry.labelX, y: entry.labelY, score: current };
      for (const candidate of attachedLabelCandidates(marker, entry.labelW, entry.labelH)) {
        const score = scoreCandidate(
          marker,
          candidate.x,
          candidate.y,
          entry.labelW,
          entry.labelH,
          entry.id,
        );
        if (score < best.score) best = { x: candidate.x, y: candidate.y, score };
      }
      entry.labelX = best.x;
      entry.labelY = best.y;
    }
  }

  for (const entry of placed) {
    if (!entry.showLabels) continue;
    const rect = { x: entry.labelX, y: entry.labelY, w: entry.labelW, h: entry.labelH };
    const offstage =
      rect.x < 4 ||
      rect.y < 4 ||
      rect.x + rect.w > stageWidth - 4 ||
      rect.y + rect.h > stageHeight - 4;
    const hitsFlag = visibleMarkers.some(
      (marker) => marker.id !== entry.id && rectsOverlap(rect, mastRect(marker), 2),
    );
    const hitsLabel = placed.some((other) => {
      if (other.id === entry.id || !other.showLabels) return false;
      return rectsOverlap(rect, { x: other.labelX, y: other.labelY, w: other.labelW, h: other.labelH }, 2);
    });
    if (!offstage && !hitsFlag && !hitsLabel && !hitsChrome(rect, chrome)) continue;
    const marker = markerById.get(entry.id);
    if (!marker) {
      entry.showLabels = false;
      continue;
    }
    let moved = false;
    for (const candidate of attachedLabelCandidates(marker, entry.labelW, entry.labelH)) {
      const next = { x: candidate.x, y: candidate.y, w: entry.labelW, h: entry.labelH };
      const nextOffstage =
        next.x < 4 ||
        next.y < 4 ||
        next.x + next.w > stageWidth - 4 ||
        next.y + next.h > stageHeight - 4;
      const nextFlag = visibleMarkers.some(
        (other) => other.id !== entry.id && rectsOverlap(next, mastRect(other), 2),
      );
      const nextLabel = placed.some((other) => {
        if (other.id === entry.id || !other.showLabels) return false;
        return rectsOverlap(next, { x: other.labelX, y: other.labelY, w: other.labelW, h: other.labelH }, 2);
      });
      if (nextOffstage || nextFlag || nextLabel || hitsChrome(next, chrome)) continue;
      entry.labelX = candidate.x;
      entry.labelY = candidate.y;
      moved = true;
      break;
    }
    if (!moved) entry.showLabels = false;
  }

  return new Map(placed.map((entry) => [entry.id, entry]));
}

function inflateRect(rect: Rect, pad: number): Rect {
  return { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 };
}

const CHROME_SELECTORS = [
  ".trip-footnote",
  ".route-legend",
  ".interaction-hint",
  ".control-dock",
  ".map-attribution",
  ".session-user",
];

const PHONE_CHROME_SELECTORS = [
  ".app-header",
  ".phone-fab",
  ".phone-menu",
  ".phone-toast",
  ".map-info-sheet",
  ".map-attribution",
];

const PHONE_LAYOUT_QUERY =
  "(max-width: 600px), ((pointer: coarse) and (max-width: 700px))";

function phoneLayoutMatches(): boolean {
  return typeof window !== "undefined" && window.matchMedia(PHONE_LAYOUT_QUERY).matches;
}

function nearestRoutePoint(point: { x: number; y: number }, route: ScreenPoint[]): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 1; i < route.length; i += 1) {
    if (route[i].gap) continue;
    const a = route[i - 1];
    const b = route[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1e-9;
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2));
    const x = a.x + t * dx;
    const y = a.y + t * dy;
    const dist = Math.hypot(point.x - x, point.y - y);
    if (dist < bestDist) {
      bestDist = dist;
      best = { x, y };
    }
  }
  return best;
}

function chromeObstacles(stageLeft: number, stageTop: number): Rect[] {
  const obstacles: Rect[] = [];
  const phone = document.querySelector(".app-shell")?.classList.contains("is-phone");
  const selectors = phone ? [...CHROME_SELECTORS, ...PHONE_CHROME_SELECTORS] : CHROME_SELECTORS;
  for (const selector of selectors) {
    for (const node of document.querySelectorAll(selector)) {
      const box = node.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) continue;
      obstacles.push(
        inflateRect(
          {
            x: box.left - stageLeft,
            y: box.top - stageTop,
            w: box.width,
            h: box.height,
          },
          6,
        ),
      );
    }
  }
  return obstacles;
}

function stopIdForFlagTap(clientX: number, clientY: number): string | null {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>(".flag-pin-button")];
  let bestLabel: { id: string; distance: number } | null = null;
  let bestFlag: { id: string; distance: number } | null = null;
  for (const button of buttons) {
    const cloth = button.querySelector(".flag-cloth")?.getBoundingClientRect();
    const pole = button.querySelector(".flag-pole")?.getBoundingClientRect();
    const name = button.querySelector(".flag-name")?.getBoundingClientRect();
    const id = button.dataset.stopId;
    if (!cloth || !pole || !id || cloth.width < 1 || pole.height < 1) continue;
    const clothPad = 5;
    const onCloth =
      clientX >= cloth.left - clothPad &&
      clientX <= cloth.right + clothPad &&
      clientY >= cloth.top - clothPad &&
      clientY <= cloth.bottom + clothPad;
    const onPole =
      clientX >= pole.left - 6 &&
      clientX <= pole.right + 6 &&
      clientY >= pole.top - 2 &&
      clientY <= pole.bottom + 4;
    const onName = Boolean(
      name &&
        clientX >= name.left - 2 &&
        clientX <= name.right + 2 &&
        clientY >= name.top - 2 &&
        clientY <= name.bottom + 2,
    );
    if (onName && name) {
      const distance = Math.hypot(
        clientX - (name.left + name.width / 2),
        clientY - (name.top + name.height / 2),
      );
      if (!bestLabel || distance < bestLabel.distance) bestLabel = { id, distance };
    }
    if (!onCloth && !onPole) continue;
    const distance = Math.hypot(
      clientX - (cloth.left + cloth.width / 2),
      clientY - (cloth.top + cloth.height / 2),
    );
    if (!bestFlag || distance < bestFlag.distance) bestFlag = { id, distance };
  }
  return bestFlag?.id ?? bestLabel?.id ?? null;
}

function hitsChrome(rect: Rect, obstacles: Rect[]): boolean {
  return obstacles.some((obstacle) => overlapArea(rect, obstacle) > 0);
}

function countryLabelSize(
  country: ProjectedCountry,
  sizes: Record<string, LabelSize>,
  compact: boolean,
): { w: number; h: number; fontSize: number } {
  const text = displayCountryName(country.name).toUpperCase();
  const fontSize = compact ? Math.min(country.fontSize, 10) : country.fontSize;
  const tracking = compact ? 0.04 : 0.22;
  const measured = sizes[country.name];
  return {
    fontSize,
    w: measured?.w ?? Math.ceil(text.length * fontSize * (0.72 + tracking) + 8),
    h: measured?.h ?? Math.ceil(fontSize + 6),
  };
}

type PhoneAnchor = { lon: number; lat: number };

function projectStagePoint(lon: number, lat: number, stageLeft: number, stageTop: number) {
  const canvas = document.querySelector("canvas") as
    | (HTMLCanvasElement & {
        globeSurface?: {
          project: (lon: number, lat: number, radius?: number) => { x: number; y: number } | null;
        };
      })
    | null;
  const point = canvas?.globeSurface?.project(lon, lat, LINE_RADIUS);
  if (!point) return null;
  return { x: point.x - stageLeft, y: point.y - stageTop };
}

function labelFitsStage(
  x: number,
  y: number,
  w: number,
  h: number,
  stageWidth: number,
  stageHeight: number,
  margin = 8,
) {
  return (
    x - w / 2 >= margin &&
    x + w / 2 <= stageWidth - margin &&
    y - h / 2 >= margin &&
    y + h / 2 <= stageHeight - margin
  );
}

function visiblePhoneAnchor(
  atlas: CountryAtlas | null,
  name: string,
  w: number,
  h: number,
  stageWidth: number,
  stageHeight: number,
  stageLeft: number,
  stageTop: number,
): (PhoneAnchor & { x: number; y: number }) | null {
  const country = atlas?.countries.find((entry) => entry.name === name);
  const canvas = document.querySelector("canvas") as
    | (HTMLCanvasElement & {
        globeSurface?: { pick: (clientX: number, clientY: number) => { lon: number; lat: number } | null };
      })
    | null;
  if (!country || !canvas?.globeSurface?.pick) return null;
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (const polygon of country.polygons) {
    for (const ring of polygon) {
      for (const [lon, lat] of ring) {
        const point = projectStagePoint(lon, lat, stageLeft, stageTop);
        if (!point) continue;
        if (point.x < 0 || point.y < 0 || point.x > stageWidth || point.y > stageHeight) continue;
        sumX += point.x;
        sumY += point.y;
        count += 1;
      }
    }
  }
  if (!count) return null;
  const cx = sumX / count;
  const cy = sumY / count;
  for (let radius = 0; radius <= 48; radius += 8) {
    for (let dy = -radius; dy <= radius; dy += 8) {
      for (let dx = -radius; dx <= radius; dx += 8) {
        if (radius > 0 && Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (!labelFitsStage(x, y, w, h, stageWidth, stageHeight)) continue;
        const hit = canvas.globeSurface.pick(stageLeft + x, stageTop + y);
        if (!hit) continue;
        const projected = projectStagePoint(hit.lon, hit.lat, stageLeft, stageTop);
        if (!projected || !labelFitsStage(projected.x, projected.y, w, h, stageWidth, stageHeight)) continue;
        return { lon: hit.lon, lat: hit.lat, x: projected.x, y: projected.y };
      }
    }
  }
  return null;
}

function placeFixedCountryLabels(
  countries: ProjectedCountry[],
  markers: ProjectedMarker[],
  labels: Map<string, LabelLayout>,
  stageWidth: number,
  sizes: Record<string, LabelSize>,
  route: ScreenPoint[],
  clusters: { x: number; y: number; label: string; showName: boolean }[] = [],
  stageHeight = 0,
  viewSpanKm = 0,
  atlas: CountryAtlas | null = null,
): CountryLabelLayout[] {
  const compact = stageWidth < 760;
  const phone = phoneLayoutMatches();
  const stage = document.querySelector(".globe-stage")?.getBoundingClientRect();
  const stageLeft = stage?.left ?? 0;
  const stageTop = stage?.top ?? 0;
  const chrome = chromeObstacles(stageLeft, stageTop);
  const borderCache = new Map<string, ScreenPoint[][]>();
  const bordersFor = (name: string) => {
    const cached = borderCache.get(name);
    if (cached) return cached;
    const rings = projectCountryBorders(atlas, name, stageLeft, stageTop);
    borderCache.set(name, rings);
    return rings;
  };
  const placed: CountryLabelLayout[] = [];
  const ordered = [...countries].sort((left, right) => {
    const leftRank = left.role === "neighbor" ? 1 : 0;
    const rightRank = right.role === "neighbor" ? 1 : 0;
    return leftRank - rightRank;
  });
  for (const country of ordered) {
    const nearPhone =
      phone &&
      country.x > -48 &&
      country.x < stageWidth + 48 &&
      country.y > -48 &&
      country.y < (stageHeight || 0) + 48;
    if (!country.visible && !nearPhone) continue;
    // Phones keep the route countries. Neighbor names appear only after a closer zoom.
    if (compact && country.role === "neighbor" && !(viewSpanKm > 0 && viewSpanKm <= 900)) continue;
    const { w, h, fontSize } = countryLabelSize(country, sizes, compact);
    // Keep the name on its projected outline anchor. A screen-space nudge or
    // edge clamp would slide the label against the border while the globe moves.
    const x = country.x;
    const y = country.y;
    const borders = bordersFor(country.name);
    const collidesAt = (cx: number, cy: number) => {
      const box = { x: cx - w / 2, y: cy - h / 2, w, h };
      const hitsFlag = markers.some(
        (marker) => marker.visible && overlapArea(box, inflateRect(flagObstacleRect(marker), 3)) > 0,
      );
      const hitsCluster = clusters.some((cluster) => {
        // The 44 px cluster button is a hit target. On desktop the drawn badge
        // is the 16 px disc, and the larger box was hiding Germany on the world view.
        const badge = phone
          ? { x: cluster.x - 22, y: cluster.y - 44, w: 44, h: 44 }
          : { x: cluster.x - 8, y: cluster.y - 38, w: 16, h: 16 };
        return overlapArea(box, inflateRect(badge, phone ? 4 : 0)) > 0;
      });
      const hitsStop = [...labels.values()].some(
        (label) =>
          label.showLabels &&
          overlapArea(box, inflateRect({ x: label.labelX, y: label.labelY, w: label.labelW, h: label.labelH }, 4)) > 0,
      );
      const hitsOther = placed.some(
        (other) => other.opacity > 0.05 && overlapArea(box, { x: other.x - other.w / 2, y: other.y - other.h / 2, w: other.w, h: other.h }) > 0,
      );
      // World-view desktop names are wider than the country, so border hiding
      // stays off there. Around 7,600 km the name fits, and a label that crosses
      // its border is hidden. A pad would hide Germany, whose name clears the
      // border by about 1.5 px at that zoom. Phone labels keep the wider border pad.
      const desktopWorld = !phone && (viewSpanKm === 0 || viewSpanKm >= 12000);
      const desktopMid = !phone && viewSpanKm > 0 && viewSpanKm < 12000;
      const hitsBorder =
        (phone && rectHitsBorders(box, borders, 22)) ||
        (desktopMid && rectHitsBorders(box, borders, 0));
      // On the desktop world view the route and the cluster badge sit inside
      // the route-country names. Those names stay on their anchors and fade
      // only for flags, stop labels, chrome, and other country names.
      const keepWorldRouteName = desktopWorld && country.role !== "neighbor";
      return (
        hitsFlag ||
        (!keepWorldRouteName && hitsCluster) ||
        hitsStop ||
        hitsOther ||
        (!keepWorldRouteName && rectHitsRoute(box, route, 12)) ||
        hitsChrome(box, chrome) ||
        hitsBorder
      );
    };
    const collide = collidesAt(x, y);
    const margin = 8;
    const crossesEdge =
      phone &&
      stageHeight > 0 &&
      (x - w / 2 < margin ||
        x + w / 2 > stageWidth - margin ||
        y - h / 2 < margin ||
        y + h / 2 > stageHeight - margin);
    placed.push({
      id: country.id,
      name: country.name,
      lon: country.lon,
      lat: country.lat,
      x,
      y,
      w,
      h,
      opacity:
        crossesEdge || (!phone && collide) || !(country.facing > 0.18)
          ? 0
          : (country.role === "neighbor" ? 0.52 : 0.72) * limbFade(country.facing),
      fontSize,
      role: country.role === "neighbor" ? "neighbor" : "route",
      facing: country.facing,
    });
  }
  return placed;
}

export function App({
  username,
  displayName,
  role,
  satellite = false,
}: {
  username?: string;
  displayName?: string;
  role?: "customer" | "admin";
  satellite?: boolean;
}) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRotate, setAutoRotate] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const [flyToken, setFlyToken] = useState(0);
  const [viewMode, setViewMode] = useState<"world" | "flying" | "trip" | "manual">("world");
  const [imageryVisible, setImageryVisible] = useState(false);
  const [satelliteHintDismissed, setSatelliteHintDismissed] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(false);
  const [imageryMode, setImageryMode] = useState<"auto" | "satellite" | "map">("auto");
  const [trips, setTrips] = useState<TripRecord[]>([]);
  const [previewCustomers, setPreviewCustomers] = useState<
    { id: string; name: string; tripCount: number }[]
  >([]);
  const [previewCustomerId, setPreviewCustomerId] = useState<string | null>(null);
  const [markers, setMarkers] = useState<ProjectedMarker[]>([]);
  const emptyFlagGroups = {
    clusters: [] as FlagCluster[],
    singles: [] as ProjectedMarker[],
    cells: 0,
    overflow: false,
  };
  const [routeScreen, setRouteScreen] = useState<ScreenPoint[]>([]);
  const [countryPoints, setCountryPoints] = useState<ProjectedCountry[]>([]);
  const phoneAnchors = useRef<Record<string, PhoneAnchor>>({});
  const [atlas, setAtlas] = useState<CountryAtlas | null>(null);
  const [labelSizes, setLabelSizes] = useState<Record<string, LabelSize>>({});
  const [countrySizes, setCountrySizes] = useState<Record<string, LabelSize>>({});
  const [measuredLeaders, setMeasuredLeaders] = useState<
    Record<string, { x1: number; y1: number; x2: number; y2: number }>
  >({});
  const [openStopId, setOpenStopId] = useState<string | null>(null);
  const [stageSize, setStageSize] = useState({ width: 1440, height: 900 });
  const [phoneLayout, setPhoneLayout] = useState(phoneLayoutMatches);
  const [menuOpen, setMenuOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [namedStopId, setNamedStopId] = useState<string | null>(null);
  const [phoneZoomedIn, setPhoneZoomedIn] = useState(false);
  const [greetingNow, setGreetingNow] = useState(() => new Date());
  const framedPhoneDistance = useRef(0);
  const labelNodes = useRef(new Map<string, HTMLElement>());
  const flagTapRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);

  const openStopFromFlag = (stopId: string) => {
    setOpenStopId(stopId);
    if (phoneLayout) setNamedStopId(stopId);
  };

  const handleReady = useCallback(() => {
    setReady(true);
    setError(null);
    if (performance.getEntriesByName("app-ready").length === 0) {
      performance.mark("app-ready");
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (performance.getEntriesByName("app-ready").length === 0) {
      performance.mark("app-ready");
    }
  }, [ready]);

  const handleError = useCallback((message: string) => {
    setError(message);
  }, []);

  const handleMarkers = useCallback(
    (next: ProjectedMarker[], route: ScreenPoint[], countries: ProjectedCountry[]) => {
      const flying = document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "flying";
      const apply = () => {
        setMarkers(next);
        setRouteScreen(route);
        setCountryPoints(countries);
      };
      // Fly-in frames stay cheap. Drag and zoom lock the overlays in the same frame.
      if (flying) apply();
      else flushSync(apply);
    },
    [],
  );

  const handleImagery = useCallback((visible: boolean) => {
    setImageryVisible(visible);
    if (visible) setSatelliteHintDismissed(true);
  }, []);

  const handleView = useCallback((mode: "world" | "flying" | "trip" | "manual") => {
    setViewMode(mode);
    if (mode === "world") {
      setSatelliteHintDismissed(false);
      framedPhoneDistance.current = 0;
      setPhoneZoomedIn(false);
      setNamedStopId(null);
    }
    if (mode === "trip") framedPhoneDistance.current = 0;
  }, []);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    // Country polygons are only needed for labels. Load them after the first
    // usable globe view so the 10m atlas does not sit on the cold-start path.
    const frame = window.requestAnimationFrame(() => {
      void loadCountryAtlas()
        .then((next) => {
          if (!cancelled) setAtlas(next);
        })
        .catch(() => {
          if (!cancelled) setAtlas(null);
        });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [ready]);

  useEffect(() => {
    if (role !== "admin") {
      setPreviewCustomers([]);
      setPreviewCustomerId(null);
      return;
    }
    let cancelled = false;
    void fetch("/api/preview-customers", { cache: "no-store" }).then(async (response) => {
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (!response.ok) return;
      const data = (await response.json()) as {
        customers?: { id: string; name: string; tripCount: number }[];
      };
      if (!cancelled) setPreviewCustomers(data.customers ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [role]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (role === "admin" && previewCustomerId) params.set("customerId", previewCustomerId);
    const query = params.toString();
    void fetch(`/api/trips${query ? `?${query}` : ""}`, { cache: "no-store" }).then(
      async (response) => {
        if (response.status === 401) {
          window.location.href = "/login";
          return;
        }
        if (!response.ok) return;
        const data = (await response.json()) as {
          trips: TripRecord[];
          customerId?: string | null;
        };
        if (cancelled) return;
        setTrips(data.trips ?? []);
        setOpenStopId(null);
        if (role === "admin" && data.customerId && data.customerId !== previewCustomerId) {
          setPreviewCustomerId(data.customerId);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [role, previewCustomerId]);

  const trip = trips[0] ?? null;
  const countryAnchors = useMemo<CountryLabelAnchor[]>(() => {
    if (!trip || !atlas) return [];
    const anchors = countriesAlongTrip(
      atlas,
      trip.route,
      trip.stops.map((stop) => [stop.lon, stop.lat]),
    );
    return applyPhoneLabelAnchors(atlas, anchors);
  }, [trip, atlas, phoneLayout]);
  const overlay = useMemo<TripOverlay | null>(() => {
    if (!trip) return null;
    return {
      route: trip.route,
      segments: trip.segments,
      stops: trip.stops.map((stop, index) => ({
        id: stop.id,
        lon: stop.lon,
        lat: stop.lat,
        kind: stop.kind,
        sortOrder: index + 1,
      })),
      countries: countryAnchors,
    };
  }, [trip, countryAnchors]);

  const openStop = trip?.stops.find((stop) => stop.id === openStopId) ?? null;
  useEffect(() => {
    const stage = document.querySelector(".globe-stage");
    if (!stage) return;
    const update = () => {
      setStageSize({
        width: stage.clientWidth || window.innerWidth,
        height: stage.clientHeight || window.innerHeight,
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const media = window.matchMedia(PHONE_LAYOUT_QUERY);
    const update = () => setPhoneLayout(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    let timer = 0;
    const refresh = () => {
      window.clearTimeout(timer);
      const current = new Date();
      setGreetingNow(current);
      timer = window.setTimeout(refresh, msUntilGreetingChange(current));
    };
    refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    if (!phoneLayout) {
      setMenuOpen(false);
      setInfoOpen(false);
      setPhoneZoomedIn(false);
      return;
    }
    if (viewMode !== "trip" && viewMode !== "manual") {
      setPhoneZoomedIn(false);
      return;
    }
    const canvas = document.querySelector("canvas") as
      | (HTMLCanvasElement & { globeSurface?: { distance: () => number } })
      | null;
    const distance = canvas?.globeSurface?.distance?.() ?? 0;
    if (!(distance > 0)) return;
    if (viewMode === "trip" && framedPhoneDistance.current <= 0) {
      framedPhoneDistance.current = distance;
    }
    const framed = framedPhoneDistance.current;
    setPhoneZoomedIn(framed > 0 && distance < framed * 0.94);
  }, [markers, phoneLayout, viewMode]);

  useEffect(() => {
    if (!phoneLayout) return;
    const canvas = document.querySelector("canvas") as
      | (HTMLCanvasElement & {
          globeSurface?: {
            panContentBy: (dx: number, dy: number) => void;
            savePhoneView: () => void;
            restorePhoneView: () => void;
          };
        })
      | null;
    const surface = canvas?.globeSurface;
    if (!surface) return;
    const sheetOpen = Boolean(openStopId || infoOpen);
    if (!sheetOpen) {
      surface.restorePhoneView();
      return;
    }
    if (!namedStopId) return;
    surface.savePhoneView();
    const frame = window.requestAnimationFrame(() => {
      const flag = document.querySelector(`[data-stop-id="${namedStopId}"]`);
      const cloth = flag?.querySelector(".flag-cloth")?.getBoundingClientRect();
      const name = flag?.querySelector(".flag-name")?.getBoundingClientRect();
      const sheet = document.querySelector(".stop-sheet, .map-info-sheet")?.getBoundingClientRect();
      if (!cloth || !sheet) return;
      const top = Math.min(cloth.top, name?.top ?? cloth.top);
      const bottom = Math.max(cloth.bottom, name?.bottom ?? cloth.bottom);
      const left = Math.min(cloth.left, name?.left ?? cloth.left);
      const right = Math.max(cloth.right, name?.right ?? cloth.right);
      const limit = sheet.top - 10;
      let dy = 0;
      let dx = 0;
      if (bottom > limit) dy = limit - bottom;
      if (top + dy < 8) dy = 8 - top;
      if (left < 8) dx = 8 - left;
      if (right + dx > window.innerWidth - 8) dx = window.innerWidth - 8 - right;
      if (dx || dy) surface.panContentBy(dx, dy);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [phoneLayout, openStopId, infoOpen, namedStopId]);

  useEffect(() => {
    if (!phoneLayout) return;
    const showToast =
      satellite &&
      (viewMode === "trip" || viewMode === "manual") &&
      !imageryVisible &&
      !satelliteHintDismissed;
    if (!showToast) return;
    const timer = window.setTimeout(() => setSatelliteHintDismissed(true), 3000);
    return () => window.clearTimeout(timer);
  }, [phoneLayout, satellite, viewMode, imageryVisible, satelliteHintDismissed]);

  const labelTexts = useMemo(() => {
    const texts = new Map<string, string>();
    for (const stop of trip?.stops ?? []) {
      texts.set(stop.id, titleCaseName(stop.name));
    }
    return texts;
  }, [trip]);

  const clusteredView =
    markers.some((marker) => marker.clusterZoom) ||
    (!phoneLayout &&
      markers.some((marker, index) =>
        marker.visible &&
        markers.some(
          (other, otherIndex) =>
            otherIndex > index &&
            other.visible &&
            Math.hypot(other.x - marker.x, other.y - marker.y) < 18,
        ),
      ));

  const flagGroups = useMemo(() => {
    if (!clusteredView) {
      return {
        ...emptyFlagGroups,
        singles: markers.filter((marker) => marker.visible),
      };
    }
    const grouped = clusterFlags(markers, stageSize.width, stageSize.height);
    return {
      ...grouped,
      clusters: grouped.clusters.map((cluster) => {
        const planted = nearestRoutePoint(cluster, routeScreen);
        return planted ? { ...cluster, x: planted.x, y: planted.y } : cluster;
      }),
    };
  }, [markers, stageSize, clusteredView, routeScreen]);

  const layoutMarkers = useMemo(() => {
    const source = !clusteredView
      ? markers
      : markers.map((marker) => {
          const singleIds = new Set(flagGroups.singles.map((entry) => entry.id));
          return singleIds.has(marker.id) ? marker : { ...marker, visible: false };
        });
    if (!phoneLayout) return source;
    return source.map((marker) => ({
      ...marker,
      showLabels: phoneZoomedIn ? marker.showLabels : marker.id === namedStopId,
    }));
  }, [clusteredView, flagGroups, markers, phoneLayout, phoneZoomedIn, namedStopId]);

  const laidOutMarkers = useMemo(() => {
    if (viewMode === "flying") return pinOnlyLayout(layoutMarkers);
    return layoutLabels(
      layoutMarkers,
      routeScreen,
      stageSize.width,
      stageSize.height,
      new Map(Object.entries(labelSizes)),
      labelTexts,
    );
  }, [layoutMarkers, routeScreen, stageSize, labelSizes, labelTexts, viewMode]);

  useEffect(() => {
    const canvas = document.querySelector("canvas");
    if (!canvas) return;
    setRouteClip(stageSize.width, stageSize.height);
    const overflow = routeIndexOverflow(routeScreen, stageSize.width, stageSize.height);
    const cells = routeIndexCellCount(routeScreen, stageSize.width, stageSize.height);
    canvas.dataset.routeOverflow = overflow ? "1" : "0";
    canvas.dataset.routeCells = String(cells);
    canvas.dataset.routePoints = String(routeScreen.length);
  }, [routeScreen, stageSize]);

  const repairedMarkers = laidOutMarkers;
  const flippedFlagIds = useMemo(() => {
    const flipped = new Set<string>();
    if (!phoneLayout || clusteredView) return flipped;
    const visible = markers.filter((marker) => marker.visible);
    for (let i = 0; i < visible.length; i += 1) {
      for (let j = i + 1; j < visible.length; j += 1) {
        if (overlapArea(flagClothRect(visible[i]), flagClothRect(visible[j])) <= 0) continue;
        const left = visible[i].x <= visible[j].x ? visible[i] : visible[j];
        flipped.add(left.id);
      }
    }
    return flipped;
  }, [phoneLayout, clusteredView, markers]);

  const repairedCountries = useMemo(() => {
    if (viewMode === "flying") return [];
    const clusters = clusteredView
      ? flagGroups.clusters.map((cluster) => {
          const label = clusterTripLabel(trip?.title ?? null, cluster.count);
          const showName =
            cluster.x + 18 + label.length * 7 < stageSize.width - 12 && cluster.y > 28;
          return { x: cluster.x, y: cluster.y, label, showName };
        })
      : [];
    const spanKm = Number(document.querySelector("canvas")?.dataset.viewSpanKm || "0");
    const phoneWorld = phoneLayout && spanKm > PHONE_COUNTRY_LABEL_SPAN_KM;
    const disk = readGlobeDisk();
    const stage = document.querySelector(".globe-stage")?.getBoundingClientRect();
    const stageLeft = stage?.left ?? 0;
    const stageTop = stage?.top ?? 0;
    const canvas = document.querySelector("canvas") as
      | (HTMLCanvasElement & { globeSurface?: { busy?: () => boolean } })
      | null;
    const cameraBusy = Boolean(canvas?.globeSurface?.busy?.());
    const anchoredPoints = !phoneLayout
      ? countryPoints
      : countryPoints.map((country) => {
          const compact = stageSize.width < 760;
          const { w, h } = countryLabelSize(country, countrySizes, compact);
          const cached = phoneAnchors.current[country.name];
          if (cameraBusy && cached) {
            const point = projectStagePoint(cached.lon, cached.lat, stageLeft, stageTop);
            if (!point) return country;
            return { ...country, lon: cached.lon, lat: cached.lat, x: point.x, y: point.y };
          }
          if (labelFitsStage(country.x, country.y, w, h, stageSize.width, stageSize.height)) {
            phoneAnchors.current[country.name] = { lon: country.lon, lat: country.lat };
            return country;
          }
          const visible = visiblePhoneAnchor(
            atlas,
            country.name,
            w,
            h,
            stageSize.width,
            stageSize.height,
            stageLeft,
            stageTop,
          );
          if (!visible) return country;
          phoneAnchors.current[country.name] = { lon: visible.lon, lat: visible.lat };
          return { ...country, lon: visible.lon, lat: visible.lat, x: visible.x, y: visible.y };
        });
    return placeFixedCountryLabels(
      anchoredPoints,
      clusteredView ? layoutMarkers : markers,
      repairedMarkers,
      stageSize.width,
      countrySizes,
      routeScreen,
      clusters,
      stageSize.height,
      spanKm,
      atlas,
    ).map((label) => {
      if (phoneWorld) return { ...label, opacity: 0 };
      const fade = boxDiskFade(
        { x: label.x - label.w / 2, y: label.y - label.h / 2, w: label.w, h: label.h },
        disk,
      );
      return { ...label, opacity: label.opacity * fade };
    });
  }, [
    countryPoints,
    markers,
    layoutMarkers,
    repairedMarkers,
    stageSize,
    countrySizes,
    routeScreen,
    viewMode,
    clusteredView,
    flagGroups,
    trip,
    atlas,
    phoneLayout,
    markers,
  ]);

  useLayoutEffect(() => {
    const stage = document.querySelector(".globe-stage");
    const stageRect = stage?.getBoundingClientRect();
    const nextSizes: Record<string, LabelSize> = {};
    const nextLeaders: Record<string, { x1: number; y1: number; x2: number; y2: number }> = {};
    let sizesChanged = false;
    let leadersChanged = false;
    const nextCountrySizes: Record<string, LabelSize> = {};
    let countrySizesChanged = false;
    for (const node of document.querySelectorAll<HTMLElement>("[data-country-measure]")) {
      const name = node.getAttribute("data-country-measure");
      if (!name) continue;
      const size = { w: node.offsetWidth, h: node.offsetHeight };
      nextCountrySizes[name] = size;
      const previous = countrySizes[name];
      if (!previous || previous.w !== size.w || previous.h !== size.h) countrySizesChanged = true;
    }
    for (const [id, node] of labelNodes.current) {
      const size = { w: node.offsetWidth, h: node.offsetHeight };
      nextSizes[id] = size;
      const previous = labelSizes[id];
      if (!previous || previous.w !== size.w || previous.h !== size.h) sizesChanged = true;
      if (!stageRect) continue;
      const flag = document.querySelector(`[data-stop-id="${id}"]`);
      if (!flag) continue;
      const labelRect = node.getBoundingClientRect();
      const flagRectBox = flag.getBoundingClientRect();
      const flagX = flagRectBox.left + flagRectBox.width / 2 - stageRect.left;
      const flagTop = flagRectBox.top - stageRect.top;
      const flagBase = flagRectBox.bottom - stageRect.top;
      const rect = {
        x: labelRect.left - stageRect.left,
        y: labelRect.top - stageRect.top,
        w: labelRect.width,
        h: labelRect.height,
      };
      const origin = leaderOrigin(flagX, flagBase, flagTop, rect);
      const end = nearestOnRect(origin.x, origin.y, rect);
      nextLeaders[id] = { x1: origin.x, y1: origin.y, x2: end.x, y2: end.y };
      const previousLeader = measuredLeaders[id];
      if (
        !previousLeader ||
        Math.abs(previousLeader.x1 - flagX) > 0.4 ||
        Math.abs(previousLeader.y1 - origin.y) > 0.4 ||
        Math.abs(previousLeader.x2 - end.x) > 0.4 ||
        Math.abs(previousLeader.y2 - end.y) > 0.4
      ) {
        leadersChanged = true;
      }
    }
    if (sizesChanged) setLabelSizes(nextSizes);
    if (countrySizesChanged) setCountrySizes(nextCountrySizes);
    if (leadersChanged) setMeasuredLeaders(nextLeaders);
  }, [repairedMarkers, repairedCountries, trip, stageSize, labelSizes, countrySizes, measuredLeaders]);

  const sampleLoaded = trips.some((entry) => entry.isSample);
  const openIndustries = industryItems(openStop?.about.industries);
  const greeting = greetingFor(
    greetingNow,
    signedInGreetingName({ displayName, username, role }),
  );

  return (
    <div
      className={`app-shell${imageryVisible ? " is-imagery" : ""}${phoneLayout ? " is-phone" : ""}`}
      data-app-ready={ready ? "true" : "false"}
      data-view-mode={viewMode}
      data-phone-layout={phoneLayout ? "true" : "false"}
    >
      <div
        className="globe-stage"
        onPointerDown={(event) => {
          setHintDismissed(true);
          flagTapRef.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            moved: false,
          };
        }}
        onPointerMove={(event) => {
          const start = flagTapRef.current;
          if (!start || start.id !== event.pointerId || start.moved) return;
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) start.moved = true;
        }}
        onPointerUp={(event) => {
          const start = flagTapRef.current;
          flagTapRef.current = start ? { ...start, id: -1 } : null;
          if (!start || start.id !== event.pointerId || start.moved) return;
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
          const target = event.target as HTMLElement;
          if (target.closest(".stop-sheet, a, select, input, label")) return;
          if (target.closest("button") && !target.closest(".flag-pin-button")) return;
          const stopId = stopIdForFlagTap(event.clientX, event.clientY);
          if (stopId) openStopFromFlag(stopId);
        }}
        onClickCapture={(event) => {
          const start = flagTapRef.current;
          flagTapRef.current = null;
          if (start?.moved) return;
          const target = event.target as HTMLElement;
          if (target.closest(".stop-sheet, a, select, input, label")) return;
          if (target.closest("button") && !target.closest(".flag-pin-button")) return;
          const stopId = stopIdForFlagTap(event.clientX, event.clientY);
          if (!stopId) return;
          event.preventDefault();
          event.stopPropagation();
          openStopFromFlag(stopId);
        }}
      >
        <GlobeCanvas
          autoRotate={autoRotate}
          resetToken={resetToken}
          trip={overlay}
          satelliteEnabled={satellite}
          imageryMode={imageryMode}
          flyToken={flyToken}
          onReady={handleReady}
          onError={handleError}
          onMarkers={handleMarkers}
          onImagery={handleImagery}
          onView={handleView}
        />
        <div className="flag-layer">
          <svg className="flag-leaders" aria-hidden="true" />
          <div className="country-measure" aria-hidden="true">
            {countryPoints.map((country) => (
              <span
                key={`measure-${country.id}`}
                data-country-measure={country.name}
                style={{
                  fontSize: stageSize.width < 760 ? Math.min(country.fontSize, 10) : country.fontSize,
                  letterSpacing: stageSize.width < 760 ? "0.04em" : "0.22em",
                }}
              >
                {displayCountryName(country.name)}
              </span>
            ))}
          </div>
          {repairedCountries.map((country) => (
            <div
              key={country.id}
              className={`country-label${country.role === "neighbor" ? " is-neighbor" : ""}`}
              data-country={country.name}
              data-role={country.role}
              data-lon={country.lon}
              data-lat={country.lat}
              data-facing={country.facing.toFixed(3)}
              style={{
                left: country.x,
                top: country.y,
                opacity: country.opacity,
                fontSize: country.fontSize,
              }}
            >
              {displayCountryName(country.name)}
            </div>
          ))}
          {clusteredView
            ? flagGroups.clusters.map((cluster) => {
                const label = clusterTripLabel(trip?.title ?? null, cluster.count);
                const labelFits =
                  cluster.x + 18 + label.length * 7 < stageSize.width - 12 && cluster.y > 28;
                const nameRect = {
                  x: cluster.x + 12,
                  y: cluster.y - 40,
                  w: label.length * 7.2 + 16,
                  h: 22,
                };
                const hitsCountry = repairedCountries.some(
                  (country) =>
                    country.opacity > 0.05 &&
                    overlapArea(inflateRect(nameRect, 8), {
                      x: country.x - country.w / 2,
                      y: country.y - country.h / 2,
                      w: country.w,
                      h: country.h,
                    }) > 0,
                );
                const disk = readGlobeDisk();
                const badgeFade = boxDiskFade(
                  { x: cluster.x - 22, y: cluster.y - 44, w: 44, h: 44 },
                  disk,
                );
                const nameFade = boxDiskFade(nameRect, disk);
                if (badgeFade < 0.05) return null;
                return (
                  <button
                    key={cluster.id}
                    type="button"
                    className="flag-cluster"
                    style={{ left: cluster.x, top: cluster.y, opacity: badgeFade }}
                    aria-label={label}
                    data-cluster-count={cluster.count}
                    onClick={() => setFlyToken((value) => value + 1)}
                  >
                    <span className="flag-cluster-pin" aria-hidden="true" />
                    <span className="flag-cluster-badge">{cluster.count}</span>
                    {labelFits && !hitsCountry && nameFade > 0.05 ? (
                      <span className="flag-cluster-name" style={{ opacity: nameFade }}>
                        {label}
                      </span>
                    ) : null}
                  </button>
                );
              })
            : null}
          {trip?.stops.map((stop) => {
            const marker = repairedMarkers.get(stop.id);
            if (!marker?.visible) return null;
            const projected = markers.find((entry) => entry.id === stop.id);
            const nameFade =
              limbFade(projected?.facing ?? 0) *
              boxDiskFade(
                { x: marker.labelX, y: marker.labelY, w: marker.labelW, h: marker.labelH },
                readGlobeDisk(),
              );
            return (
              <div key={stop.id}>
                <button
                  type="button"
                  className={`flag-pin-button${stop.kind === "scenic" ? " is-scenic" : ""}${flippedFlagIds.has(stop.id) ? " is-flip" : ""}`}
                  style={{ left: marker.pinX, top: marker.pinY }}
                  aria-label={`${stop.name} · ${stop.daysLabel}`}
                  data-stop-id={stop.id}
                  data-lon={stop.lon}
                  data-lat={stop.lat}
                  onClick={() => openStopFromFlag(stop.id)}
                >
                  <span className="flag-mast" aria-hidden="true">
                    <span className="flag-pole" />
                    <span className="flag-cloth" />
                  </span>
                  {(phoneLayout
                    ? (phoneZoomedIn ? marker.showLabels : namedStopId === stop.id)
                    : marker.showLabels) &&
                  viewMode !== "flying" &&
                  !clusteredView &&
                  nameFade > 0.05 ? (
                    <span
                      className={`flag-name flag-label-button${stop.kind === "scenic" ? " is-scenic" : ""}`}
                      data-stop-label={stop.id}
                      style={{
                        left: marker.labelX - marker.pinX,
                        top: marker.labelY - marker.pinY,
                        opacity: nameFade,
                      }}
                      ref={(node) => {
                        if (node) labelNodes.current.set(stop.id, node);
                        else labelNodes.current.delete(stop.id);
                      }}
                    >
                      {titleCaseName(stop.name)}
                    </span>
                  ) : null}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {phoneLayout ? (
        <header className="app-header phone-header">
          <div className="phone-lockup">
            <picture>
              <source
                srcSet="/se-travel-group-page-banner-primary-left-dark-solid.svg"
                type="image/svg+xml"
              />
              <img
                className="page-banner"
                src="/se-travel-group-page-banner-primary-left-dark-solid-2400x300.png"
                alt="SE Travel Group"
                width={2400}
                height={300}
              />
            </picture>
          </div>
          <div className="phone-greeting">
            <p className="phone-greeting-line">{greeting.line1}</p>
            <p className="phone-greeting-sub">{greeting.line2}</p>
          </div>
        </header>
      ) : (
        <header className="app-header">
          <picture>
            <source
              srcSet="/se-travel-group-page-banner-primary-left-dark-solid.svg"
              type="image/svg+xml"
            />
            <img
              className="page-banner"
              src="/se-travel-group-page-banner-primary-left-dark-solid-2400x300.png"
              alt="SE Travel Group"
              width={2400}
              height={300}
            />
          </picture>
          <h1>SE Travel Group Interactive Globe</h1>
        </header>
      )}

      {!phoneLayout && sampleLoaded ? (
        <div className="sample-badge" role="status">
          Sample Data
        </div>
      ) : null}

      {!phoneLayout && trip ? (
        <div className="route-legend" aria-label="Map legend">
          <span className="legend-route">Route</span>
          <span className="legend-scenic">Scenic Sailing</span>
        </div>
      ) : null}

      {!phoneLayout ? (
        <div className="control-dock" role="toolbar" aria-label="Globe controls">
          <button
            type="button"
            className="control-button"
            onClick={() => {
              setImageryMode("auto");
              setResetToken((value) => value + 1);
            }}
          >
            Reset View
          </button>
          {satellite ? (
            <button
              type="button"
              className="control-button view-toggle"
              onClick={() => {
                setSatelliteHintDismissed(true);
                setImageryMode(imageryVisible ? "map" : "satellite");
              }}
            >
              {imageryVisible ? "Map View" : "Satellite View"}
            </button>
          ) : null}
          <button
            type="button"
            className={`control-button${autoRotate ? " is-active" : ""}`}
            aria-pressed={autoRotate}
            onClick={() => setAutoRotate((value) => !value)}
          >
            {autoRotate ? "Auto-Rotate On" : "Auto-Rotate"}
          </button>
          {role === "admin" ? (
            <label className="preview-customer">
              <span>Preview Customer</span>
              <select
                value={previewCustomerId ?? ""}
                onChange={(event) => setPreviewCustomerId(event.target.value || null)}
                aria-label="Preview Customer"
              >
                {previewCustomers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {role === "admin" ? (
            <a className="control-button" href="/admin">
              Admin
            </a>
          ) : null}
          <form method="post" action="/api/auth/logout">
            <button type="submit" className="control-button">
              Sign Out
            </button>
          </form>
        </div>
      ) : null}
      {!phoneLayout && username ? (
        <div className="session-user session-greeting">
          <p className="session-greeting-line">{greeting.line1}</p>
          <p className="session-greeting-tagline">{greeting.line2}</p>
        </div>
      ) : null}

      {trip && viewMode === "world" ? (
        <button
          type="button"
          className="vacation-cta"
          onClick={() => setFlyToken((value) => value + 1)}
        >
          Take Me On Vacation
        </button>
      ) : null}
      {satellite &&
      (viewMode === "trip" || viewMode === "manual") &&
      !imageryVisible &&
      !satelliteHintDismissed ? (
        phoneLayout ? (
          <p className="phone-toast satellite-hint" role="status">
            Use Satellite View For Imagery
          </p>
        ) : (
          <p className="satellite-hint">Use Satellite View For Imagery</p>
        )
      ) : null}
      {!phoneLayout ? (
        <p className={`interaction-hint${hintDismissed ? " is-dismissed" : ""}`}>Drag to rotate · Scroll or pinch to zoom</p>
      ) : null}
      <p className={`map-attribution${phoneLayout ? " is-phone" : ""}`}>
        {phoneLayout ? (
          imageryVisible || imageryMode === "satellite" ? (
            <>
              © OpenStreetMap contributors
              <br />
              Powered by Esri | Esri, Vantor, Earthstar Geographics, and the GIS User Community
            </>
          ) : (
            "© OpenStreetMap contributors"
          )
        ) : (
          <>
            © OpenStreetMap contributors
            {imageryVisible
              ? " · Powered by Esri | Esri, Vantor, Earthstar Geographics, and the GIS User Community"
              : ""}
          </>
        )}
      </p>
      {!phoneLayout && trip?.footnote ? <p className="trip-footnote">{trip.footnote}</p> : null}

      {phoneLayout ? (
        <>
          {!infoOpen ? (
            <>
              <button
                type="button"
                className="phone-fab phone-fab-info"
                aria-label="Map Information"
                aria-expanded={infoOpen}
                onClick={() => {
                  setMenuOpen(false);
                  setInfoOpen(true);
                }}
              >
                i
              </button>
              <button
                type="button"
                className={`phone-fab phone-fab-menu${menuOpen ? " is-open" : ""}`}
                aria-label={menuOpen ? "Close Menu" : "Open Menu"}
                aria-expanded={menuOpen}
                onClick={() => {
                  setInfoOpen(false);
                  setMenuOpen((value) => !value);
                }}
              >
                {menuOpen ? (
                  <span aria-hidden="true">×</span>
                ) : (
                  <svg width="18" height="12" viewBox="0 0 18 12" aria-hidden="true">
                    <line x1="1" y1="1" x2="17" y2="1" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" />
                    <line x1="1" y1="6" x2="17" y2="6" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" />
                    <line x1="1" y1="11" x2="17" y2="11" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" />
                  </svg>
                )}
              </button>
            </>
          ) : null}
          {menuOpen ? (
            <div className="phone-menu" role="menu" aria-label="Globe Controls">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setImageryMode("auto");
                  setResetToken((value) => value + 1);
                  setNamedStopId(null);
                  framedPhoneDistance.current = 0;
                  setMenuOpen(false);
                }}
              >
                Reset View
              </button>
              {satellite ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSatelliteHintDismissed(true);
                    setImageryMode(imageryVisible ? "map" : "satellite");
                    setMenuOpen(false);
                  }}
                >
                  {imageryVisible || imageryMode === "satellite" ? "Map View" : "Satellite View"}
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                aria-pressed={autoRotate}
                onClick={() => setAutoRotate((value) => !value)}
              >
                {autoRotate ? "Auto-Rotate On" : "Auto-Rotate"}
              </button>
              {role === "admin" ? (
                <label className="phone-menu-preview">
                  <span>Preview Customer</span>
                  <select
                    value={previewCustomerId ?? ""}
                    onChange={(event) => setPreviewCustomerId(event.target.value || null)}
                    aria-label="Preview Customer"
                  >
                    {previewCustomers.map((customer) => (
                      <option key={customer.id} value={customer.id}>
                        {customer.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {role === "admin" ? (
                <a role="menuitem" href="/admin">
                  Admin
                </a>
              ) : null}
              <form method="post" action="/api/auth/logout">
                <button type="submit" role="menuitem">
                  Sign Out
                </button>
              </form>
            </div>
          ) : null}
          {infoOpen ? (
            <div
              className="map-info-backdrop"
              onClick={() => setInfoOpen(false)}
            >
              <section
                className="map-info-sheet"
                role="dialog"
                aria-modal="true"
                aria-labelledby="map-info-title"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="map-info-grab" aria-hidden="true" />
                <h2 id="map-info-title">Map Information</h2>
                {sampleLoaded ? <p className="map-info-sample">Sample Data</p> : null}
                {trip ? (
                  <div className="map-info-legend" aria-label="Map legend">
                    <p className="map-info-kicker">Legend</p>
                    <span className="legend-route">Route</span>
                    <span className="legend-scenic">Scenic Sailing</span>
                  </div>
                ) : null}
                {trip?.footnote ? <p className="map-info-disclaimer">{trip.footnote}</p> : null}
                <div className="map-info-credits">
                  <p className="map-info-kicker">Map Credits</p>
                  <p>© OpenStreetMap contributors</p>
                  {imageryVisible || imageryMode === "satellite" ? (
                    <p>Powered by Esri | Esri, Vantor, Earthstar Geographics, and the GIS User Community</p>
                  ) : null}
                </div>
                <button type="button" className="map-info-close" onClick={() => setInfoOpen(false)}>
                  Close
                </button>
              </section>
            </div>
          ) : null}
        </>
      ) : null}

      {openStop ? (
        <div
          className="stop-sheet-backdrop"
          onClick={() => setOpenStopId(null)}
        >
          <article
            className="stop-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="stop-sheet-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="stop-sheet-header">
              <button
                type="button"
                className="stop-sheet-close"
                onClick={() => setOpenStopId(null)}
              >
                Close
              </button>
              <p className="stop-sheet-kicker">
                {openStop.daysLabel}
                {openStop.country ? ` · ${openStop.country}` : ""}
              </p>
              <h2 id="stop-sheet-title">
                {openStop.name}
                {openStop.country ? `, ${openStop.country}` : ""}
              </h2>
            </header>
            <div className="stop-sheet-body">
              <section>
                <h3>About The Area</h3>
                {openStop.about.population ? <p>{openStop.about.population}</p> : null}
                {openIndustries.length ? (
                  <>
                    {openStop.kind === "port" ? <h4>Major Industries</h4> : null}
                    <ul className="industry-list">
                      {openIndustries.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    {openStop.about.industrySource ? (
                      <p className="industry-source">{openStop.about.industrySource}</p>
                    ) : null}
                  </>
                ) : null}
                {openStop.about.facts?.length ? (
                  <ul>
                    {openStop.about.facts.map((fact) => (
                      <li key={fact}>{fact}</li>
                    ))}
                  </ul>
                ) : null}
              </section>
              <section>
                <h3>Itinerary</h3>
                {openStop.itinerary.map((entry) => (
                  <div key={`${openStop.id}-${entry.day}-${entry.heading}`} className="itinerary-day">
                    <h4>{entry.heading}</h4>
                    <p>{entry.text}</p>
                  </div>
                ))}
              </section>
              {openStop.about.sources?.length ? (
                <p className="stop-sources">
                  Sources:{" "}
                  {openStop.about.sources.map((source, index) => (
                    <span key={source.url}>
                      {index > 0 ? " · " : ""}
                      <a href={source.url} target="_blank" rel="noreferrer">
                        {source.name}
                      </a>
                    </span>
                  ))}
                </p>
              ) : null}
            </div>
          </article>
        </div>
      ) : null}

      {!ready && !error ? (
        <div className="status-veil" role="status">
          Drawing the globe
        </div>
      ) : null}

      {error ? (
        <div className="status-veil is-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
