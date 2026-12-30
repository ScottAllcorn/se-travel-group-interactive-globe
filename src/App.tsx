import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GlobeCanvas } from "./components/GlobeCanvas";
import {
  countriesAlongTrip,
  countryContains,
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

function leaderCrossesRoute(
  pinX: number,
  pinY: number,
  endX: number,
  endY: number,
  route: ScreenPoint[],
): boolean {
  const span = {
    x: Math.min(pinX, endX),
    y: Math.min(pinY, endY),
    w: Math.abs(endX - pinX),
    h: Math.abs(endY - pinY),
  };
  for (const i of nearbyRouteSegments(route, span)) {
    const a = route[i];
    const b = route[i + 1];
    if (!segmentsIntersect(pinX, pinY, endX, endY, a.x, a.y, b.x, b.y)) continue;
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const distPin = Math.hypot(midX - pinX, midY - pinY);
    if (distPin < 16) continue;
    return true;
  }
  return false;
}

function flagRect(marker: ProjectedMarker): Rect {
  const scenic = marker.kind === "scenic";
  const height = scenic ? 48 : 36;
  return {
    x: marker.x - 12,
    y: marker.y - height,
    w: 26,
    h: height + 4,
  };
}

const ROUTE_CELL = 36;
const routeIndexCache = new WeakMap<ScreenPoint[], Map<string, number[]>>();

function routeBuckets(route: ScreenPoint[]): Map<string, number[]> {
  const cached = routeIndexCache.get(route);
  if (cached) return cached;
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i];
    const b = route[i + 1];
    const x0 = Math.floor(Math.min(a.x, b.x) / ROUTE_CELL);
    const x1 = Math.floor(Math.max(a.x, b.x) / ROUTE_CELL);
    const y0 = Math.floor(Math.min(a.y, b.y) / ROUTE_CELL);
    const y1 = Math.floor(Math.max(a.y, b.y) / ROUTE_CELL);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        const key = `${x},${y}`;
        const bucket = buckets.get(key);
        if (bucket) bucket.push(i);
        else buckets.set(key, [i]);
      }
    }
  }
  routeIndexCache.set(route, buckets);
  return buckets;
}

function nearbyRouteSegments(route: ScreenPoint[], rect: Rect): number[] {
  const buckets = routeBuckets(route);
  const x0 = Math.floor(rect.x / ROUTE_CELL);
  const x1 = Math.floor((rect.x + rect.w) / ROUTE_CELL);
  const y0 = Math.floor(rect.y / ROUTE_CELL);
  const y1 = Math.floor((rect.y + rect.h) / ROUTE_CELL);
  const seen = new Set<number>();
  const hits: number[] = [];
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      for (const index of buckets.get(`${x},${y}`) ?? []) {
        if (seen.has(index)) continue;
        seen.add(index);
        hits.push(index);
      }
    }
  }
  return hits;
}

function rectHitsRoute(rect: Rect, route: ScreenPoint[], pad = 10): boolean {
  const padded = { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 };
  const right = padded.x + padded.w;
  const bottom = padded.y + padded.h;
  for (const i of nearbyRouteSegments(route, padded)) {
    const a = route[i];
    const b = route[i + 1];
    if (lineHitsRect(a.x, a.y, b.x, b.y, padded)) return true;
    if (a.x >= padded.x && a.x <= right && a.y >= padded.y && a.y <= bottom) return true;
  }
  return false;
}

function estimateLabelSize(text: string, compact: boolean): LabelSize {
  const font = compact ? 11 : 12;
  const maxW = compact ? 148 : 176;
  const raw = Math.ceil(text.length * font * 0.58 + 18);
  const w = Math.min(maxW, Math.max(72, raw));
  const h = compact && raw > maxW ? 38 : compact ? 26 : 26;
  return { w, h };
}

function flagHeight(marker: ProjectedMarker): number {
  return marker.kind === "scenic" ? 48 : 36;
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

  visibleMarkers.forEach((marker, index) => {
    const preferAbove = index % 2 === 0;
    const height = flagHeight(marker);
    const { w: labelWidth, h: labelHeight } = sizeFor(marker.id);
    const aboveY = marker.y - height - labelHeight - 8;
    const belowY = marker.y + 10;
    const nearRight = marker.x > stageWidth - 78;
    const nearLeft = marker.x < 78;
    let labelX = marker.x - labelWidth / 2;
    let labelY = preferAbove ? aboveY : belowY;

    const clampX = (x: number) => clamp(x, inset, stageWidth - labelWidth - inset);
    const clampY = (y: number) => clamp(y, inset, stageHeight - labelHeight - inset);

    if (marker.showLabels) {
      const candidates: { x: number; y: number }[] = [];
      const horizontal = nearRight
        ? [0, -16, -32, -48, -64, -80, 12]
        : nearLeft
          ? [0, 16, 32, 48, 64, 80, -12]
          : [0, -16, 16, -32, 32, -48, 48, -64, 64, -80, 80];
      const vertical = [
        aboveY,
        belowY,
        aboveY - 16,
        belowY + 16,
        aboveY - 32,
        belowY + 32,
        marker.y - height - labelHeight - 22,
        marker.y + 22,
        marker.y - height - labelHeight - 40,
        marker.y + 40,
      ];
      for (const y of vertical) {
        for (const dx of horizontal) {
          candidates.push({ x: marker.x - labelWidth / 2 + dx, y });
        }
      }
      candidates.push(
        { x: marker.x + 14, y: marker.y - height - labelHeight - 4 },
        { x: marker.x - labelWidth - 14, y: marker.y - height - labelHeight - 4 },
        { x: marker.x + 14, y: marker.y + 12 },
        { x: marker.x - labelWidth - 14, y: marker.y + 12 },
        { x: marker.x + 16, y: marker.y - height / 2 - labelHeight / 2 },
        { x: marker.x - labelWidth - 16, y: marker.y - height / 2 - labelHeight / 2 },
      );

      const scoreCandidate = (x: number, y: number) => {
        const rect = { x, y, w: labelWidth, h: labelHeight };
        const origin = leaderOrigin(marker.x, marker.y, marker.y - height, rect);
        const anchor = nearestOnRect(origin.x, origin.y, rect);
        const dist = Math.hypot(
          x + labelWidth / 2 - marker.x,
          y + labelHeight / 2 - (marker.y - height / 2),
        );
        let score = dist * (compact ? 2.4 : 1.6);
        if (dist > (compact ? 78 : 108)) score += compact ? 520 : 360;
        if (preferAbove && y + labelHeight > marker.y - height + 2) score += 18;
        if (!preferAbove && y < marker.y + 2) score += 12;
        if (nearRight && x + labelWidth > marker.x + 8) score += 80;
        if (nearLeft && x < marker.x - 8) score += 80;
        if (rectsOverlap(rect, flagRect(marker), 3)) score += 1200;
        for (const other of visibleMarkers) {
          if (rectsOverlap(rect, flagRect(other), 3)) score += 900;
        }
        for (const other of placed) {
          if (!other.showLabels) continue;
          const otherRect = {
            x: other.labelX,
            y: other.labelY,
            w: other.labelW,
            h: other.labelH,
          };
          score += overlapArea(rect, otherRect) * 8;
          if (rectsOverlap(rect, otherRect, 3)) score += 500;
          if (
            segmentsIntersect(
              origin.x,
              origin.y,
              anchor.x,
              anchor.y,
              other.leaderStartX,
              other.leaderStartY,
              other.leaderX,
              other.leaderY,
            )
          ) {
            score += 180;
          }
          if (lineHitsRect(origin.x, origin.y, anchor.x, anchor.y, otherRect)) {
            score += 220;
          }
          if (
            lineHitsRect(
              other.leaderStartX,
              other.leaderStartY,
              other.leaderX,
              other.leaderY,
              rect,
            )
          ) {
            score += 220;
          }
        }
        if (rectHitsRoute(rect, route, 12)) score += 2400;
        if (hitsChrome(rect, chrome)) score += 2600;
        if (leaderCrossesRoute(origin.x, origin.y, anchor.x, anchor.y, route)) {
          score += 50;
        }
        return score;
      };

      let best = {
        x: clampX(candidates[0].x),
        y: clampY(candidates[0].y),
        score: Number.POSITIVE_INFINITY,
      };
      for (const candidate of candidates) {
        const x = clampX(candidate.x);
        const y = clampY(candidate.y);
        const score = scoreCandidate(x, y);
        if (score < best.score) best = { x, y, score };
      }
      labelX = best.x;
      labelY = best.y;
    } else {
      labelX = clampX(labelX);
      labelY = clampY(labelY);
    }

    const rect = { x: labelX, y: labelY, w: labelWidth, h: labelHeight };
    const origin = leaderOrigin(marker.x, marker.y, marker.y - height, rect);
    const anchor = nearestOnRect(origin.x, origin.y, rect);
    placed.push({
      id: marker.id,
      pinX: marker.x,
      pinY: marker.y,
      flagTop: marker.y - height,
      labelX,
      labelY,
      labelW: labelWidth,
      labelH: labelHeight,
      leaderX: anchor.x,
      leaderY: anchor.y,
      leaderStartX: origin.x,
      leaderStartY: origin.y,
      visible: true,
      showLabels: marker.showLabels,
    });
  });

  const markerById = new Map(visibleMarkers.map((marker) => [marker.id, marker]));
  for (let pass = 0; pass < 3; pass += 1) {
    for (const entry of placed) {
      if (!entry.showLabels) continue;
      const marker = markerById.get(entry.id);
      if (!marker) continue;
      const collides = () => {
        const rect = { x: entry.labelX, y: entry.labelY, w: entry.labelW, h: entry.labelH };
        if (visibleMarkers.some((other) => rectsOverlap(rect, flagRect(other), 2))) return true;
        if (rectHitsRoute(rect, route, 12)) return true;
        if (hitsChrome(rect, chrome)) return true;
        if (
          rect.x < inset ||
          rect.y < inset ||
          rect.x + rect.w > stageWidth - inset ||
          rect.y + rect.h > stageHeight - inset
        ) {
          return true;
        }
        return placed.some((other) => {
          if (other.id === entry.id || !other.showLabels) return false;
          return rectsOverlap(
            rect,
            { x: other.labelX, y: other.labelY, w: other.labelW, h: other.labelH },
            3,
          );
        });
      };
      if (!collides()) continue;
      let best = { x: entry.labelX, y: entry.labelY, score: Number.POSITIVE_INFINITY };
      const maxShift = compact ? 72 : 96;
      for (let dy = -maxShift; dy <= maxShift; dy += 8) {
        for (let dx = -maxShift; dx <= maxShift; dx += 8) {
          const x = clamp(marker.x - entry.labelW / 2 + dx, inset, stageWidth - entry.labelW - inset);
          const y = clamp(
            marker.y - flagHeight(marker) - entry.labelH - 8 + dy,
            inset,
            stageHeight - entry.labelH - inset,
          );
          const rect = { x, y, w: entry.labelW, h: entry.labelH };
          let score = Math.hypot(
            x + entry.labelW / 2 - marker.x,
            y + entry.labelH / 2 - marker.y,
          );
          if (visibleMarkers.some((other) => rectsOverlap(rect, flagRect(other), 2))) score += 1000;
          for (const other of placed) {
            if (other.id === entry.id || !other.showLabels) continue;
            score +=
              overlapArea(rect, {
                x: other.labelX,
                y: other.labelY,
                w: other.labelW,
                h: other.labelH,
              }) * 6;
          }
          if (rectHitsRoute(rect, route, 12)) score += 2400;
          if (hitsChrome(rect, chrome)) score += 2600;
          if (score < best.score) best = { x, y, score };
        }
      }
      entry.labelX = best.x;
      entry.labelY = best.y;
      const rect = {
        x: entry.labelX,
        y: entry.labelY,
        w: entry.labelW,
        h: entry.labelH,
      };
      const origin = leaderOrigin(
        marker.x,
        marker.y,
        marker.y - flagHeight(marker),
        rect,
      );
      const anchor = nearestOnRect(origin.x, origin.y, rect);
      entry.leaderX = anchor.x;
      entry.leaderY = anchor.y;
      entry.leaderStartX = origin.x;
      entry.leaderStartY = origin.y;
    }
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
];

function chromeObstacles(stageLeft: number, stageTop: number): Rect[] {
  const obstacles: Rect[] = [];
  for (const selector of CHROME_SELECTORS) {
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
  let best: { id: string; distance: number } | null = null;
  for (const button of buttons) {
    const cloth = button.querySelector(".flag-cloth")?.getBoundingClientRect();
    const pole = button.querySelector(".flag-pole")?.getBoundingClientRect();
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
    if (!onCloth && !onPole) continue;
    const distance = Math.hypot(
      clientX - (cloth.left + cloth.width / 2),
      clientY - (cloth.top + cloth.height / 2),
    );
    if (!best || distance < best.distance) best = { id, distance };
  }
  return best?.id ?? null;
}

function hitsChrome(rect: Rect, obstacles: Rect[]): boolean {
  return obstacles.some((obstacle) => overlapArea(rect, obstacle) > 0);
}

function boxInsideCountry(
  atlas: CountryAtlas,
  name: string,
  rect: Rect,
  stageLeft: number,
  stageTop: number,
): boolean {
  const canvas = document.querySelector("canvas") as
    | (HTMLCanvasElement & {
        globeSurface?: {
          pick: (clientX: number, clientY: number) => { lon: number; lat: number } | null;
        };
      })
    | null;
  const pick = canvas?.globeSurface?.pick;
  if (!pick) return false;
  const samples: [number, number][] = [
    [rect.x + rect.w / 2, rect.y + rect.h / 2],
    [rect.x, rect.y],
    [rect.x + rect.w, rect.y],
    [rect.x, rect.y + rect.h],
    [rect.x + rect.w, rect.y + rect.h],
    [rect.x + rect.w / 2, rect.y],
    [rect.x + rect.w / 2, rect.y + rect.h],
    [rect.x, rect.y + rect.h / 2],
    [rect.x + rect.w, rect.y + rect.h / 2],
  ];
  for (const [x, y] of samples) {
    const hit = pick(stageLeft + x, stageTop + y);
    if (!hit || !countryContains(atlas, name, hit.lon, hit.lat)) return false;
  }
  return true;
}

function globeCanvas():
  | (HTMLCanvasElement & {
      globeSurface?: {
        pick: (clientX: number, clientY: number) => { lon: number; lat: number } | null;
        project: (lon: number, lat: number, radius?: number) => { x: number; y: number } | null;
      };
    })
  | null {
  return document.querySelector("canvas");
}

function countryLabelSize(
  country: ProjectedCountry,
  sizes: Record<string, LabelSize>,
  compact: boolean,
): { w: number; h: number; fontSize: number } {
  const text = country.name.toUpperCase();
  const fontSize = compact ? Math.min(country.fontSize, 10) : country.fontSize;
  const tracking = compact ? 0.04 : 0.22;
  const measured = sizes[country.name];
  return {
    fontSize,
    w: measured?.w ?? Math.ceil(text.length * fontSize * (0.72 + tracking) + 8),
    h: measured?.h ?? Math.ceil(fontSize + 6),
  };
}

function reuseCountryLabels(
  cached: CountryLabelLayout[],
  countries: ProjectedCountry[],
  markers: ProjectedMarker[],
  labels: Map<string, LabelLayout>,
  stageWidth: number,
  stageHeight: number,
  atlas: CountryAtlas | null,
  sizes: Record<string, LabelSize>,
  route: ScreenPoint[],
): CountryLabelLayout[] | null {
  if (!atlas || cached.length === 0) return null;
  const canvas = globeCanvas();
  const project = canvas?.globeSurface?.project;
  const stage = document.querySelector(".globe-stage")?.getBoundingClientRect();
  if (!project || !stage) return null;
  const compact = stageWidth < 760;
  const edge = compact ? 16 : 18;
  const bottomReserve = compact ? 92 : 64;
  const visible = countries.filter((country) => country.opacity >= 0.05);
  if (visible.length === 0) return [];
  const cachedNames = new Set(cached.map((label) => label.name));
  if (visible.some((country) => !cachedNames.has(country.name))) return null;

  const occupied: Rect[] = [];
  for (const marker of markers) {
    if (marker.visible) occupied.push(inflateRect(flagRect(marker), 4));
  }
  for (const label of labels.values()) {
    if (label.visible && label.showLabels) {
      occupied.push(
        inflateRect({ x: label.labelX, y: label.labelY, w: label.labelW, h: label.labelH }, 4),
      );
    }
  }
  occupied.push(...chromeObstacles(stage.left, stage.top));

  const next: CountryLabelLayout[] = [];
  for (const cachedLabel of cached) {
    const country = visible.find((entry) => entry.name === cachedLabel.name);
    if (!country) continue;
    const size = countryLabelSize(country, sizes, compact);
    if (Math.abs(size.w - cachedLabel.w) > 1 || Math.abs(size.h - cachedLabel.h) > 1) return null;
    const point = project(cachedLabel.lon, cachedLabel.lat);
    if (!point) return null;
    const x = point.x - stage.left;
    const y = point.y - stage.top;
    const rect = { x: x - size.w / 2, y: y - size.h / 2, w: size.w, h: size.h };
    if (
      rect.x < edge ||
      rect.y < edge ||
      rect.x + rect.w > stageWidth - edge ||
      rect.y + rect.h > stageHeight - bottomReserve
    ) {
      return null;
    }
    if (rectHitsRoute(rect, route, 12)) return null;
    if (!boxInsideCountry(atlas, country.name, rect, stage.left, stage.top)) return null;
    if (occupied.some((other) => overlapArea(rect, other) > 0)) return null;
    if (
      next.some((other) =>
        overlapArea(
          rect,
          inflateRect(
            { x: other.x - other.w / 2, y: other.y - other.h / 2, w: other.w, h: other.h },
            4,
          ),
        ) > 0,
      )
    ) {
      return null;
    }
    next.push({
      ...cachedLabel,
      x,
      y,
      w: size.w,
      h: size.h,
      opacity: country.opacity,
      fontSize: size.fontSize,
    });
    occupied.push(rect);
  }
  return next;
}

function layoutCountryLabels(
  countries: ProjectedCountry[],
  markers: ProjectedMarker[],
  labels: Map<string, LabelLayout>,
  stageWidth: number,
  stageHeight: number,
  atlas: CountryAtlas | null,
  sizes: Record<string, LabelSize>,
  route: ScreenPoint[],
): CountryLabelLayout[] {
  if (!atlas) return [];
  const compact = stageWidth < 760;
  const placed: CountryLabelLayout[] = [];
  const occupied: Rect[] = [];
  const stage = document.querySelector(".globe-stage")?.getBoundingClientRect();
  const stageLeft = stage?.left ?? 0;
  const stageTop = stage?.top ?? 0;
  for (const marker of markers) {
    if (marker.visible) occupied.push(inflateRect(flagRect(marker), 4));
  }
  for (const label of labels.values()) {
    if (label.visible && label.showLabels) {
      occupied.push(
        inflateRect({ x: label.labelX, y: label.labelY, w: label.labelW, h: label.labelH }, 4),
      );
    }
  }
  occupied.push(...chromeObstacles(stageLeft, stageTop));

  for (const country of countries) {
    if (country.opacity < 0.05) continue;
    const { w, h, fontSize } = countryLabelSize(country, sizes, compact);
    const edge = compact ? 16 : 18;
    const bottomReserve = compact ? 92 : 64;
    let best: CountryLabelLayout | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    const tryPlace = (candidate: ProjectedCountry["candidates"][number], dx: number, dy: number) => {
      if (!candidate.visible) return;
      if (!countryContains(atlas, country.name, candidate.lon, candidate.lat)) return;
      const x = candidate.x + dx;
      const y = candidate.y + dy;
      const rect = { x: x - w / 2, y: y - h / 2, w, h };
      if (
        rect.x < edge ||
        rect.y < edge ||
        rect.x + rect.w > stageWidth - edge ||
        rect.y + rect.h > stageHeight - bottomReserve
      ) {
        return;
      }
      if (rectHitsRoute(rect, route, 12)) return;
      if (occupied.some((other) => overlapArea(rect, other) > 0)) return;
      if (
        placed.some((other) =>
          overlapArea(
            rect,
            inflateRect(
              {
                x: other.x - other.w / 2,
                y: other.y - other.h / 2,
                w: other.w,
                h: other.h,
              },
              4,
            ),
          ) > 0,
        )
      ) {
        return;
      }
      if (!boxInsideCountry(atlas, country.name, rect, stageLeft, stageTop)) return;
      const canvas = document.querySelector("canvas") as
        | (HTMLCanvasElement & {
            globeSurface?: {
              pick: (clientX: number, clientY: number) => { lon: number; lat: number } | null;
            };
          })
        | null;
      const hit = canvas?.globeSurface?.pick(stageLeft + x, stageTop + y);
      if (!hit || !countryContains(atlas, country.name, hit.lon, hit.lat)) return;
      const score = Math.hypot(x - country.x, y - country.y) + Math.hypot(dx, dy) * 0.35;
      if (score < bestScore) {
        bestScore = score;
        best = {
          id: country.id,
          name: country.name,
          lon: hit.lon,
          lat: hit.lat,
          x,
          y,
          w,
          h,
          opacity: country.opacity,
          fontSize,
        };
      }
    };
    for (const candidate of country.candidates) tryPlace(candidate, 0, 0);
    let chosen = best as CountryLabelLayout | null;
    if (!chosen) {
      const canvas = document.querySelector("canvas") as
        | (HTMLCanvasElement & {
            globeSurface?: {
              pick: (clientX: number, clientY: number) => { lon: number; lat: number } | null;
            };
          })
        | null;
      const pick = canvas?.globeSurface?.pick;
      if (pick) {
        for (let y = edge + h / 2; y <= stageHeight - bottomReserve - h / 2; y += 6) {
          for (let x = edge + w / 2; x <= stageWidth - edge - w / 2; x += 6) {
            const center = pick(stageLeft + x, stageTop + y);
            if (!center || !countryContains(atlas, country.name, center.lon, center.lat)) continue;
            tryPlace(
              {
                lon: center.lon,
                lat: center.lat,
                x,
                y,
                visible: true,
              },
              0,
              0,
            );
          }
        }
      }
      chosen = best as CountryLabelLayout | null;
    }
    if (!chosen) continue;
    placed.push(chosen);
    occupied.push({
      x: chosen.x - chosen.w / 2,
      y: chosen.y - chosen.h / 2,
      w: chosen.w,
      h: chosen.h,
    });
  }
  return placed;
}

function stopLabelClear(
  rect: Rect,
  id: string,
  markers: ProjectedMarker[],
  labels: Map<string, LabelLayout>,
  route: ScreenPoint[],
  stageWidth: number,
  stageHeight: number,
  inset: number,
  chrome: Rect[],
): boolean {
  if (
    rect.x < inset ||
    rect.y < inset ||
    rect.x + rect.w > stageWidth - inset ||
    rect.y + rect.h > stageHeight - inset
  ) {
    return false;
  }
  if (rectHitsRoute(rect, route, 12)) return false;
  if (hitsChrome(rect, chrome)) return false;
  if (markers.some((marker) => marker.visible && rectsOverlap(rect, flagRect(marker), 2))) {
    return false;
  }
  for (const other of labels.values()) {
    if (other.id === id || !other.showLabels) continue;
    if (
      rectsOverlap(rect, { x: other.labelX, y: other.labelY, w: other.labelW, h: other.labelH }, 3)
    ) {
      return false;
    }
  }
  return true;
}

function nudgeStopLabelsForCountries(
  countries: ProjectedCountry[],
  markers: ProjectedMarker[],
  labels: Map<string, LabelLayout>,
  placedCountries: CountryLabelLayout[],
  stageWidth: number,
  stageHeight: number,
  atlas: CountryAtlas | null,
  sizes: Record<string, LabelSize>,
  route: ScreenPoint[],
): Map<string, LabelLayout> {
  if (!atlas) return labels;
  const placedNames = new Set(placedCountries.map((country) => country.name));
  const missing = countries.filter(
    (country) => country.opacity >= 0.05 && !placedNames.has(country.name),
  );
  if (missing.length === 0) return labels;
  const next = new Map(labels);
  const compact = stageWidth < 760;
  const inset = compact ? 18 : 16;
  const stage = document.querySelector(".globe-stage")?.getBoundingClientRect();
  const stageLeft = stage?.left ?? 0;
  const stageTop = stage?.top ?? 0;
  const chrome = chromeObstacles(stageLeft, stageTop);
    const shifts: [number, number][] = [];
    for (let dy = -96; dy <= 96; dy += 8) {
      for (let dx = -96; dx <= 96; dx += 8) {
        if (dx === 0 && dy === 0) continue;
        shifts.push([dx, dy]);
      }
    }
    shifts.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));

  for (const country of missing) {
    const fontSize = compact ? Math.min(country.fontSize, 10) : country.fontSize;
    const tracking = compact ? 0.04 : 0.22;
    const measured = sizes[country.name];
    const w = measured?.w ?? Math.ceil(country.name.length * fontSize * (0.72 + tracking) + 8);
    const h = measured?.h ?? Math.ceil(fontSize + 6);
    const blockers = new Set<string>();
    const probeOffsets = [0, -10, 10, -20, 20];
    for (const candidate of country.candidates) {
      if (!candidate.visible) continue;
      for (const dy of probeOffsets) {
        for (const dx of probeOffsets) {
          const rect = {
            x: candidate.x + dx - w / 2,
            y: candidate.y + dy - h / 2,
            w,
            h,
          };
          if (!boxInsideCountry(atlas, country.name, rect, stageLeft, stageTop)) continue;
          if (rectHitsRoute(rect, route, 12)) continue;
          if (hitsChrome(rect, chrome)) continue;
          if (
            markers.some(
              (marker) => marker.visible && overlapArea(rect, inflateRect(flagRect(marker), 4)) > 0,
            )
          ) {
            continue;
          }
          for (const label of next.values()) {
            if (!label.showLabels) continue;
            if (
              overlapArea(
                rect,
                inflateRect({ x: label.labelX, y: label.labelY, w: label.labelW, h: label.labelH }, 4),
              ) > 0
            ) {
              blockers.add(label.id);
            }
          }
        }
      }
    }
    for (const id of blockers) {
      const label = next.get(id);
      if (!label) continue;
      for (const [dx, dy] of shifts) {
        const moved = {
          ...label,
          labelX: label.labelX + dx,
          labelY: label.labelY + dy,
        };
        const rect = { x: moved.labelX, y: moved.labelY, w: moved.labelW, h: moved.labelH };
        if (!stopLabelClear(rect, id, markers, next, route, stageWidth, stageHeight, inset, chrome)) {
          continue;
        }
        const marker = markers.find((entry) => entry.id === id);
        if (marker) {
          const origin = leaderOrigin(marker.x, marker.y, marker.y - flagHeight(marker), rect);
          const anchor = nearestOnRect(origin.x, origin.y, rect);
          moved.leaderX = anchor.x;
          moved.leaderY = anchor.y;
          moved.leaderStartX = origin.x;
          moved.leaderStartY = origin.y;
        }
        next.set(id, moved);
        break;
      }
    }
  }
  return next;
}

export function App({
  username,
  role,
  satellite = false,
}: {
  username?: string;
  role?: "customer" | "admin";
  satellite?: boolean;
}) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRotate, setAutoRotate] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const [imageryVisible, setImageryVisible] = useState(false);
  const [satelliteHintDismissed, setSatelliteHintDismissed] = useState(false);
  const [trips, setTrips] = useState<TripRecord[]>([]);
  const [previewCustomers, setPreviewCustomers] = useState<
    { id: string; name: string; tripCount: number }[]
  >([]);
  const [previewCustomerId, setPreviewCustomerId] = useState<string | null>(null);
  const [markers, setMarkers] = useState<ProjectedMarker[]>([]);
  const [routeScreen, setRouteScreen] = useState<ScreenPoint[]>([]);
  const [countryPoints, setCountryPoints] = useState<ProjectedCountry[]>([]);
  const [atlas, setAtlas] = useState<CountryAtlas | null>(null);
  const [labelSizes, setLabelSizes] = useState<Record<string, LabelSize>>({});
  const [countrySizes, setCountrySizes] = useState<Record<string, LabelSize>>({});
  const [measuredLeaders, setMeasuredLeaders] = useState<
    Record<string, { x1: number; y1: number; x2: number; y2: number }>
  >({});
  const countryLayoutCache = useRef<CountryLabelLayout[]>([]);
  const [openStopId, setOpenStopId] = useState<string | null>(null);
  const [stageSize, setStageSize] = useState({ width: 1440, height: 900 });
  const labelNodes = useRef(new Map<string, HTMLButtonElement>());
  const flagTapRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);

  const handleReady = useCallback(() => {
    setReady(true);
    setError(null);
  }, []);

  const handleError = useCallback((message: string) => {
    setError(message);
  }, []);

  const handleMarkers = useCallback(
    (next: ProjectedMarker[], route: ScreenPoint[], countries: ProjectedCountry[]) => {
      setMarkers(next);
      setRouteScreen(route);
      setCountryPoints(countries);
    },
    [],
  );

  const handleImagery = useCallback((visible: boolean) => {
    setImageryVisible(visible);
    if (visible) setSatelliteHintDismissed(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadCountryAtlas()
      .then((next) => {
        if (!cancelled) setAtlas(next);
      })
      .catch(() => {
        if (!cancelled) setAtlas(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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
    return countriesAlongTrip(
      atlas,
      trip.route,
      trip.stops.map((stop) => [stop.lon, stop.lat]),
    );
  }, [trip, atlas]);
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

  const labelTexts = useMemo(() => {
    const texts = new Map<string, string>();
    for (const stop of trip?.stops ?? []) {
      texts.set(stop.id, `${stop.name} · ${stop.daysLabel}`);
    }
    return texts;
  }, [trip]);

  const laidOutMarkers = useMemo(
    () =>
      layoutLabels(
        markers,
        routeScreen,
        stageSize.width,
        stageSize.height,
        new Map(Object.entries(labelSizes)),
        labelTexts,
      ),
    [markers, routeScreen, stageSize, labelSizes, labelTexts],
  );

  const laidOutCountries = useMemo(() => {
    const reused = reuseCountryLabels(
      countryLayoutCache.current,
      countryPoints,
      markers,
      laidOutMarkers,
      stageSize.width,
      stageSize.height,
      atlas,
      countrySizes,
      routeScreen,
    );
    if (reused) return reused;
    return layoutCountryLabels(
      countryPoints,
      markers,
      laidOutMarkers,
      stageSize.width,
      stageSize.height,
      atlas,
      countrySizes,
      routeScreen,
    );
  }, [countryPoints, markers, laidOutMarkers, stageSize, atlas, countrySizes, routeScreen]);

  const repairedMarkers = useMemo(() => {
    const nudged = nudgeStopLabelsForCountries(
      countryPoints,
      markers,
      laidOutMarkers,
      laidOutCountries,
      stageSize.width,
      stageSize.height,
      atlas,
      countrySizes,
      routeScreen,
    );
    return nudged;
  }, [
    countryPoints,
    markers,
    laidOutMarkers,
    laidOutCountries,
    stageSize,
    atlas,
    countrySizes,
    routeScreen,
  ]);

  const repairedCountries = useMemo(() => {
    const reused = reuseCountryLabels(
      countryLayoutCache.current,
      countryPoints,
      markers,
      repairedMarkers,
      stageSize.width,
      stageSize.height,
      atlas,
      countrySizes,
      routeScreen,
    );
    if (reused) {
      countryLayoutCache.current = reused;
      return reused;
    }
    const placed = layoutCountryLabels(
      countryPoints,
      markers,
      repairedMarkers,
      stageSize.width,
      stageSize.height,
      atlas,
      countrySizes,
      routeScreen,
    );
    countryLayoutCache.current = placed;
    return placed;
  }, [countryPoints, markers, repairedMarkers, stageSize, atlas, countrySizes, routeScreen]);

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

  return (
    <div
      className="app-shell"
      data-app-ready={ready && markers.some((marker) => marker.visible) ? "true" : "false"}
    >
      <div
        className="globe-stage"
        onPointerDown={(event) => {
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
          if (target.closest(".flag-label-button, .stop-sheet, a, select, input, label")) return;
          if (target.closest("button") && !target.closest(".flag-pin-button")) return;
          const stopId = stopIdForFlagTap(event.clientX, event.clientY);
          if (stopId) setOpenStopId(stopId);
        }}
        onClickCapture={(event) => {
          const start = flagTapRef.current;
          flagTapRef.current = null;
          if (start?.moved) return;
          const target = event.target as HTMLElement;
          if (target.closest(".flag-label-button, .stop-sheet, a, select, input, label")) return;
          if (target.closest("button") && !target.closest(".flag-pin-button")) return;
          const stopId = stopIdForFlagTap(event.clientX, event.clientY);
          if (!stopId) return;
          event.preventDefault();
          event.stopPropagation();
          setOpenStopId(stopId);
        }}
      >
        <GlobeCanvas
          autoRotate={autoRotate}
          resetToken={resetToken}
          trip={overlay}
          satelliteEnabled={satellite}
          onReady={handleReady}
          onError={handleError}
          onMarkers={handleMarkers}
          onImagery={handleImagery}
        />
        <div className="flag-layer">
          <svg className="flag-leaders" aria-hidden="true">
            {trip?.stops.map((stop) => {
              const marker = repairedMarkers.get(stop.id);
              if (!marker?.visible || !marker.showLabels) return null;
              const measured = measuredLeaders[stop.id];
              const origin = leaderOrigin(marker.pinX, marker.pinY, marker.flagTop, {
                x: marker.labelX,
                y: marker.labelY,
                w: marker.labelW,
                h: marker.labelH,
              });
              const x1 = measured?.x1 ?? origin.x;
              const y1 = measured?.y1 ?? origin.y;
              const x2 = measured?.x2 ?? marker.leaderX;
              const y2 = measured?.y2 ?? marker.leaderY;
              const gap = Math.hypot(x2 - x1, y2 - y1);
              if (gap < 4) return null;
              return (
                <line
                  key={`leader-${stop.id}`}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={stop.kind === "scenic" ? "#fff4d2" : "#f3a84f"}
                  strokeWidth="1"
                />
              );
            })}
          </svg>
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
                {country.name}
              </span>
            ))}
          </div>
          {repairedCountries.map((country) => (
            <div
              key={country.id}
              className="country-label"
              data-country={country.name}
              data-lon={country.lon}
              data-lat={country.lat}
              style={{
                left: country.x,
                top: country.y,
                opacity: country.opacity,
                fontSize: country.fontSize,
              }}
            >
              {country.name}
            </div>
          ))}
          {trip?.stops.map((stop) => {
            const marker = repairedMarkers.get(stop.id);
            if (!marker?.visible) return null;
            return (
              <div key={stop.id}>
                <button
                  type="button"
                  className={`flag-pin-button${stop.kind === "scenic" ? " is-scenic" : ""}`}
                  style={{ left: marker.pinX, top: marker.pinY }}
                  aria-label={`${stop.name} · ${stop.daysLabel}`}
                  data-stop-id={stop.id}
                  data-lon={stop.lon}
                  data-lat={stop.lat}
                  onClick={() => setOpenStopId(stop.id)}
                >
                  <span className="flag-pole" aria-hidden="true" />
                  <span className="flag-cloth" aria-hidden="true" />
                </button>
                {marker.showLabels ? (
                  <button
                    type="button"
                    className={`flag-label-button${stop.kind === "scenic" ? " is-scenic" : ""}`}
                    style={{ left: marker.labelX, top: marker.labelY }}
                    data-stop-label={stop.id}
                    ref={(node) => {
                      if (node) labelNodes.current.set(stop.id, node);
                      else labelNodes.current.delete(stop.id);
                    }}
                    onClick={() => setOpenStopId(stop.id)}
                  >
                    {stop.name} · {stop.daysLabel}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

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

      {sampleLoaded ? (
        <div className="sample-badge" role="status">
          Sample Data
        </div>
      ) : null}

      {trip ? (
        <div className="route-legend" aria-label="Map legend">
          <span className="legend-route">Route</span>
          <span className="legend-scenic">Scenic Sailing</span>
        </div>
      ) : null}

      <div className="control-dock" role="toolbar" aria-label="Globe controls">
        <button
          type="button"
          className="control-button"
          onClick={() => setResetToken((value) => value + 1)}
        >
          Reset View
        </button>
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
      {username ? <p className="session-user">{username}</p> : null}

      {satellite && !imageryVisible && !satelliteHintDismissed ? (
        <p className="satellite-hint">Zoom In For Satellite View</p>
      ) : null}
      <p className="interaction-hint">Drag to rotate · Scroll or pinch to zoom</p>
      <p className="map-attribution">
        © OpenStreetMap contributors
        {imageryVisible
          ? " · Powered by Esri | Esri, Vantor, Earthstar Geographics, and the GIS User Community"
          : ""}
      </p>
      {trip?.footnote ? <p className="trip-footnote">{trip.footnote}</p> : null}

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
