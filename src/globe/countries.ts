import { fetchGeo } from "./fetchGeo.ts";
import { geoUrl } from "./geoVersions.ts";

export type LonLat = [number, number];

export type CountryPolygon = LonLat[][];

export type CountryShape = {
  name: string;
  bbox: [number, number, number, number];
  polygons: CountryPolygon[];
};

export type CountryLabelOverride = {
  lon?: number;
  lat?: number;
  phoneLon?: number;
  phoneLat?: number;
};

const COUNTRY_DISPLAY_NAMES: Record<string, string> = {
  "Czech Republic": "Czechia",
};

export function displayCountryName(name: string): string {
  return COUNTRY_DISPLAY_NAMES[name] ?? name;
}

export type CountryAtlas = {
  source: string;
  countries: CountryShape[];
  labelOverrides?: Record<string, CountryLabelOverride>;
  poles?: Record<string, (LonLat | null)[]>;
};

export type CountryCandidate = {
  lon: number;
  lat: number;
};

export type CountryLabelAnchor = {
  id: string;
  name: string;
  lon: number;
  lat: number;
  role: "route" | "neighbor";
  candidates: CountryCandidate[];
};

type RouteSample = {
  lon: number;
  lat: number;
  prev: LonLat;
  next: LonLat;
};

function pointInRing(lon: number, lat: number, ring: LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const crosses = yi > lat !== yj > lat;
    if (crosses && lon < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-15) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInPolygon(lon: number, lat: number, polygon: CountryPolygon): boolean {
  if (!polygon.length || !pointInRing(lon, lat, polygon[0])) return false;
  for (let i = 1; i < polygon.length; i += 1) {
    if (pointInRing(lon, lat, polygon[i])) return false;
  }
  return true;
}

function inBbox(
  lon: number,
  lat: number,
  bbox: [number, number, number, number],
  pad = 0,
): boolean {
  return (
    lon >= bbox[0] - pad &&
    lon <= bbox[2] + pad &&
    lat >= bbox[1] - pad &&
    lat <= bbox[3] + pad
  );
}

export function countryAt(
  atlas: CountryAtlas,
  lon: number,
  lat: number,
): CountryShape | null {
  for (const country of atlas.countries) {
    if (!inBbox(lon, lat, country.bbox)) continue;
    for (const polygon of country.polygons) {
      if (pointInPolygon(lon, lat, polygon)) return country;
    }
  }
  return null;
}

export function countryContains(
  atlas: CountryAtlas,
  name: string,
  lon: number,
  lat: number,
): boolean {
  const country = atlas.countries.find((entry) => entry.name === name);
  return country ? contains(country, lon, lat) : false;
}

function densifyRoute(route: LonLat[], stops: LonLat[]): RouteSample[] {
  const samples: RouteSample[] = [];
  if (route.length === 0) {
    for (const stop of stops) {
      samples.push({ lon: stop[0], lat: stop[1], prev: stop, next: stop });
    }
    return samples;
  }

  for (let i = 0; i < route.length; i += 1) {
    const point = route[i];
    const prev = route[Math.max(0, i - 1)];
    const next = route[Math.min(route.length - 1, i + 1)];
    samples.push({ lon: point[0], lat: point[1], prev, next });
    if (i < route.length - 1) {
      const following = route[i + 1];
      samples.push({
        lon: (point[0] + following[0]) / 2,
        lat: (point[1] + following[1]) / 2,
        prev: point,
        next: following,
      });
    }
  }

  for (const stop of stops) {
    samples.push({ lon: stop[0], lat: stop[1], prev: stop, next: stop });
  }
  return samples;
}

function contains(country: CountryShape, lon: number, lat: number): boolean {
  if (!inBbox(lon, lat, country.bbox)) return false;
  return country.polygons.some((polygon) => pointInPolygon(lon, lat, polygon));
}

function segmentDistance(
  lon: number,
  lat: number,
  start: LonLat,
  end: LonLat,
): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const length2 = dx * dx + dy * dy || 1e-15;
  const t = Math.max(
    0,
    Math.min(1, ((lon - start[0]) * dx + (lat - start[1]) * dy) / length2),
  );
  return Math.hypot(lon - (start[0] + t * dx), lat - (start[1] + t * dy));
}

function boundaryDistance(country: CountryShape, lon: number, lat: number): number {
  let min = Number.POSITIVE_INFINITY;
  for (const polygon of country.polygons) {
    for (const ring of polygon) {
      for (let i = 0; i < ring.length - 1; i += 1) {
        min = Math.min(min, segmentDistance(lon, lat, ring[i], ring[i + 1]));
      }
    }
  }
  return min;
}

function ringArea(ring: LonLat[]): number {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(area) / 2;
}

function largestPolygon(country: CountryShape): CountryPolygon | null {
  let best: CountryPolygon | null = null;
  let bestArea = -1;
  for (const polygon of country.polygons) {
    if (!polygon[0]?.length) continue;
    const area = ringArea(polygon[0]);
    if (area > bestArea) {
      bestArea = area;
      best = polygon;
    }
  }
  return best;
}

function polygonBbox(polygon: CountryPolygon): [number, number, number, number] {
  let minLon = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const [lon, lat] of polygon[0] ?? []) {
    minLon = Math.min(minLon, lon);
    minLat = Math.min(minLat, lat);
    maxLon = Math.max(maxLon, lon);
    maxLat = Math.max(maxLat, lat);
  }
  return [minLon, minLat, maxLon, maxLat];
}

function pointInCountryPolygon(lon: number, lat: number, polygon: CountryPolygon): boolean {
  return pointInPolygon(lon, lat, polygon);
}

function polygonBoundaryDistance(polygon: CountryPolygon, lon: number, lat: number): number {
  let min = Number.POSITIVE_INFINITY;
  for (const ring of polygon) {
    for (let i = 0; i < ring.length - 1; i += 1) {
      min = Math.min(min, segmentDistance(lon, lat, ring[i], ring[i + 1]));
    }
  }
  return min;
}

/** Pole of inaccessibility of one polygon: an interior point farthest from the border. */
export function poleOfInaccessibility(polygon: CountryPolygon): LonLat | null {
  const box = polygonBbox(polygon);
  let best: LonLat | null = null;
  let bestDistance = -1;
  const search = (searchBox: [number, number, number, number], steps: number) => {
    const lonStep = (searchBox[2] - searchBox[0]) / steps;
    const latStep = (searchBox[3] - searchBox[1]) / steps;
    for (let row = 0; row <= steps; row += 1) {
      for (let col = 0; col <= steps; col += 1) {
        const lon = searchBox[0] + col * lonStep;
        const lat = searchBox[1] + row * latStep;
        if (!pointInCountryPolygon(lon, lat, polygon)) continue;
        const distance = polygonBoundaryDistance(polygon, lon, lat);
        if (distance > bestDistance) {
          bestDistance = distance;
          best = [lon, lat];
        }
      }
    }
  };

  search(box, 28);
  if (!best) return null;
  for (let pass = 0; pass < 5; pass += 1) {
    const span = Math.max(box[2] - box[0], box[3] - box[1]) * 0.12 / (pass + 1);
    search([best[0] - span, best[1] - span, best[0] + span, best[1] + span], 10);
  }
  return best;
}

export function borderDistanceKm(atlas: CountryAtlas, name: string, lon: number, lat: number): number {
  const country = atlas.countries.find((entry) => entry.name === name);
  if (!country) return 0;
  const degrees = boundaryDistance(country, lon, lat);
  const kmPerDeg = 111.32 * Math.cos((lat * Math.PI) / 180);
  return degrees * Math.max(kmPerDeg, 40);
}

function polygonAt(country: CountryShape, lon: number, lat: number): CountryPolygon | null {
  return country.polygons.find((polygon) => pointInPolygon(lon, lat, polygon)) ?? null;
}

function labelAnchor(
  atlas: CountryAtlas,
  country: CountryShape,
  polygon: CountryPolygon | null = largestPolygon(country),
): { lon: number; lat: number } | null {
  const polygonIndex = polygon ? country.polygons.indexOf(polygon) : -1;
  const cached = polygonIndex >= 0 ? atlas.poles?.[country.name]?.[polygonIndex] : undefined;
  const pole = cached !== undefined ? cached : polygon ? poleOfInaccessibility(polygon) : null;
  if (!pole || !contains(country, pole[0], pole[1])) return null;
  const override = atlas.labelOverrides?.[country.name];
  if (
    override &&
    override.lon !== undefined &&
    override.lat !== undefined &&
    contains(country, override.lon, override.lat)
  ) {
    return { lon: override.lon, lat: override.lat };
  }
  return { lon: pole[0], lat: pole[1] };
}

/** Use the pinned phone anchor on every layout when one is set. */
export function applyPhoneLabelAnchors(
  atlas: CountryAtlas,
  anchors: CountryLabelAnchor[],
): CountryLabelAnchor[] {
  return anchors.map((anchor) => {
    const override = atlas.labelOverrides?.[anchor.name];
    if (override?.phoneLon === undefined || override.phoneLat === undefined) return anchor;
    const country = atlas.countries.find((entry) => entry.name === anchor.name);
    if (!country || !contains(country, override.phoneLon, override.phoneLat)) return anchor;
    return {
      ...anchor,
      lon: override.phoneLon,
      lat: override.phoneLat,
      candidates: [{ lon: override.phoneLon, lat: override.phoneLat }],
    };
  });
}

function countryLabel(
  country: CountryShape,
  anchor: { lon: number; lat: number },
  role: "route" | "neighbor",
): CountryLabelAnchor {
  return {
    id: country.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name: country.name,
    lon: anchor.lon,
    lat: anchor.lat,
    role,
    candidates: [{ lon: anchor.lon, lat: anchor.lat }],
  };
}

export function neighborCountries(
  atlas: CountryAtlas,
  routePolygons: { name: string; polygon: CountryPolygon }[],
): CountryShape[] {
  const routeNames = new Set(routePolygons.map((entry) => entry.name));
  // Index each border vertex once. Comparing every country with every route
  // polygon rebuilt those sets on the main thread and froze startup.
  const owners = new Map<string, { country: CountryShape; polygon: number }[]>();
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const entry of routePolygons) {
    for (const [lon, lat] of entry.polygon[0] ?? []) {
      west = Math.min(west, lon);
      south = Math.min(south, lat);
      east = Math.max(east, lon);
      north = Math.max(north, lat);
    }
  }
  for (const country of atlas.countries) {
    if (routeNames.has(country.name)) continue;
    const [countryWest, countrySouth, countryEast, countryNorth] = country.bbox;
    if (countryEast < west || countryWest > east || countryNorth < south || countrySouth > north) continue;
    country.polygons.forEach((polygon, polygonIndex) => {
      const seen = new Set<string>();
      for (const ring of polygon) {
        for (const [lon, lat] of ring) {
          const key = `${lon.toFixed(4)},${lat.toFixed(4)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const list = owners.get(key);
          if (list) list.push({ country, polygon: polygonIndex });
          else owners.set(key, [{ country, polygon: polygonIndex }]);
        }
      }
    });
  }
  const shared = new Map<string, number>();
  const neighbors: CountryShape[] = [];
  const found = new Set<string>();
  for (const entry of routePolygons) {
    shared.clear();
    const seen = new Set<string>();
    for (const ring of entry.polygon) {
      for (const [lon, lat] of ring) {
        const key = `${lon.toFixed(4)},${lat.toFixed(4)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        for (const owner of owners.get(key) ?? []) {
          const slot = `${owner.country.name}:${owner.polygon}`;
          const count = (shared.get(slot) ?? 0) + 1;
          shared.set(slot, count);
          if (count >= 2 && !found.has(owner.country.name)) {
            found.add(owner.country.name);
            neighbors.push(owner.country);
          }
        }
      }
    }
  }
  neighbors.sort((left, right) => left.name.localeCompare(right.name));
  return neighbors;
}

export function countriesAlongTrip(
  atlas: CountryAtlas,
  route: LonLat[],
  stops: LonLat[],
): CountryLabelAnchor[] {
  const samples = densifyRoute(route, stops);
  const hits = new Map<string, { country: CountryShape; polygons: CountryPolygon[] }>();

  for (const sample of samples) {
    const country = countryAt(atlas, sample.lon, sample.lat);
    if (!country) continue;
    const polygon = polygonAt(country, sample.lon, sample.lat);
    if (!polygon) continue;
    const hit = hits.get(country.name) ?? { country, polygons: [] };
    if (!hit.polygons.includes(polygon)) hit.polygons.push(polygon);
    hits.set(country.name, hit);
  }

  const labels: CountryLabelAnchor[] = [];
  const touched: { name: string; polygon: CountryPolygon }[] = [];
  for (const hit of hits.values()) {
    const polygon = hit.polygons.slice().sort((left, right) => ringArea(right[0] ?? []) - ringArea(left[0] ?? []))[0] ?? null;
    const anchor = labelAnchor(atlas, hit.country, polygon);
    if (!anchor) continue;
    labels.push(countryLabel(hit.country, anchor, "route"));
    for (const routePolygon of hit.polygons) touched.push({ name: hit.country.name, polygon: routePolygon });
  }
  for (const country of neighborCountries(atlas, touched)) {
    const anchor = labelAnchor(atlas, country);
    if (!anchor) continue;
    labels.push(countryLabel(country, anchor, "neighbor"));
  }
  return labels;
}

export async function loadCountryAtlas(): Promise<CountryAtlas> {
  const [response, overrideResponse, poleResponse] = await Promise.all([
    fetchGeo(geoUrl("/geo/countries-10m.json")),
    fetchGeo(geoUrl("/geo/country-label-overrides.json")),
    fetchGeo(geoUrl("/geo/country-poles.json")),
  ]);
  if (!response.ok) {
    throw new Error(`Country polygons failed to load (${response.status}).`);
  }
  const atlas = (await response.json()) as CountryAtlas;
  if (overrideResponse.ok) {
    atlas.labelOverrides = (await overrideResponse.json()) as Record<string, CountryLabelOverride>;
  }
  if (poleResponse.ok) {
    atlas.poles = (await poleResponse.json()) as Record<string, (LonLat | null)[]>;
  }
  return atlas;
}
