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
import {
  nearbyRouteSegments,
  routeIndexCellCount,
  routeIndexOverflow,
  setRouteClip,
} from "./globe/routeIndex";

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

function mastRect(marker: ProjectedMarker): Rect {
  return flagRect(marker);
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
  labelH: number,
): { x: number; y: number }[] {
  const pole = marker.kind === "scenic" ? 25 : 18;
  const clothTop = marker.y - pole - 1;
  const candidates: { x: number; y: number }[] = [];
  for (const dy of [0, -12, 12, -24, 24, -36, 36, -48, 48]) {
    candidates.push({ x: marker.x + 14, y: clothTop + dy });
    candidates.push({ x: marker.x - 14 - labelW, y: clothTop + dy });
  }
  for (const dx of [0, -16, 16, -32, 32]) {
    candidates.push({ x: marker.x - labelW / 2 + dx, y: clothTop - labelH - 6 });
    candidates.push({ x: marker.x - labelW / 2 + dx, y: marker.y + 8 });
  }
  return candidates;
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
  setRouteClip(stageWidth, stageHeight);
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
  setRouteClip(stageWidth, stageHeight);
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
  setRouteClip(stageWidth, stageHeight);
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
        const markerForAttach = markers.find((entry) => entry.id === id);
        if (
          markerForAttach &&
          Math.hypot(
            moved.labelX + moved.labelW / 2 - markerForAttach.x,
            moved.labelY + moved.labelH / 2 - markerForAttach.y,
          ) > 46
        ) {
          continue;
        }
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
  const [flyToken, setFlyToken] = useState(0);
  const [viewMode, setViewMode] = useState<"world" | "flying" | "trip" | "manual">("world");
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
  const labelNodes = useRef(new Map<string, HTMLElement>());
  const flagTapRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);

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

  const handleView = useCallback((mode: "world" | "flying" | "trip" | "manual") => {
    setViewMode(mode);
    if (mode === "world") setSatelliteHintDismissed(false);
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
      texts.set(stop.id, titleCaseName(stop.name));
    }
    return texts;
  }, [trip]);

  const laidOutMarkers = useMemo(() => {
    if (viewMode === "flying") return pinOnlyLayout(markers);
    return layoutLabels(
      markers,
      routeScreen,
      stageSize.width,
      stageSize.height,
      new Map(Object.entries(labelSizes)),
      labelTexts,
    );
  }, [markers, routeScreen, stageSize, labelSizes, labelTexts, viewMode]);

  const laidOutCountries = useMemo(() => {
    if (viewMode === "flying") return [];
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
  }, [countryPoints, markers, laidOutMarkers, stageSize, atlas, countrySizes, routeScreen, viewMode]);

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

  const repairedMarkers = useMemo(() => {
    if (viewMode === "flying") return laidOutMarkers;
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
    viewMode,
  ]);

  const repairedCountries = useMemo(() => {
    if (viewMode === "flying") return [];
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
  }, [countryPoints, markers, repairedMarkers, stageSize, atlas, countrySizes, routeScreen, viewMode]);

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
      data-app-ready={ready ? "true" : "false"}
      data-view-mode={viewMode}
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
          if (target.closest(".stop-sheet, a, select, input, label")) return;
          if (target.closest("button") && !target.closest(".flag-pin-button")) return;
          const stopId = stopIdForFlagTap(event.clientX, event.clientY);
          if (stopId) setOpenStopId(stopId);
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
          setOpenStopId(stopId);
        }}
      >
        <GlobeCanvas
          autoRotate={autoRotate}
          resetToken={resetToken}
          trip={overlay}
          satelliteEnabled={satellite}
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
                  <span className="flag-mast" aria-hidden="true">
                    <span className="flag-pole" />
                    <span className="flag-cloth" />
                  </span>
                  {marker.showLabels && viewMode !== "flying" ? (
                    <span
                      className={`flag-name flag-label-button${stop.kind === "scenic" ? " is-scenic" : ""}`}
                      data-stop-label={stop.id}
                      style={{
                        left: marker.labelX - marker.pinX,
                        top: marker.labelY - marker.pinY,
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
