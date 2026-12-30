import { geoUrl } from "./geoVersions.ts";

export type LonLat = [number, number];

type CountryPolygon = LonLat[][];

export type CountryShape = {
  name: string;
  bbox: [number, number, number, number];
  polygons: CountryPolygon[];
};

export type CountryAtlas = {
  source: string;
  countries: CountryShape[];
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

function offsetInsideCountry(
  country: CountryShape,
  sample: RouteSample,
): LonLat {
  const dx = sample.next[0] - sample.prev[0];
  const dy = sample.next[1] - sample.prev[1];
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;
  for (const distance of [0.16, 0.26, 0.38, 0.1, 0.5]) {
    for (const sign of [1, -1]) {
      const lon = sample.lon + nx * sign * distance;
      const lat = sample.lat + ny * sign * distance;
      if (contains(country, lon, lat)) return [lon, lat];
    }
  }
  return [sample.lon, sample.lat];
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

function routeFocusBox(samples: RouteSample[]): [number, number, number, number] {
  let minLon = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const sample of samples) {
    minLon = Math.min(minLon, sample.lon);
    minLat = Math.min(minLat, sample.lat);
    maxLon = Math.max(maxLon, sample.lon);
    maxLat = Math.max(maxLat, sample.lat);
  }
  const pad = 2.6;
  return [minLon - pad, minLat - pad, maxLon + pad, maxLat + pad];
}

function poleOfInaccessibility(
  country: CountryShape,
  focus: [number, number, number, number],
): LonLat | null {
  let best: LonLat | null = null;
  let bestDistance = -1;
  const search = (
    box: [number, number, number, number],
    steps: number,
  ) => {
    const lonStep = (box[2] - box[0]) / steps;
    const latStep = (box[3] - box[1]) / steps;
    for (let row = 0; row <= steps; row += 1) {
      for (let col = 0; col <= steps; col += 1) {
        const lon = box[0] + col * lonStep;
        const lat = box[1] + row * latStep;
        if (!contains(country, lon, lat)) continue;
        const distance = boundaryDistance(country, lon, lat);
        if (distance > bestDistance) {
          bestDistance = distance;
          best = [lon, lat];
        }
      }
    }
  };

  search(focus, 16);
  if (!best) return null;
  for (let pass = 0; pass < 3; pass += 1) {
    const span = 0.18 / (pass + 1);
    search(
      [best[0] - span, best[1] - span, best[0] + span, best[1] + span],
      8,
    );
  }
  return best;
}

function addCandidate(
  candidates: CountryCandidate[],
  seen: Set<string>,
  country: CountryShape,
  lon: number,
  lat: number,
): void {
  if (!contains(country, lon, lat)) return;
  // Keep candidate centers far enough inland that a full label box can stay
  // inside the country instead of only the center point.
  if (boundaryDistance(country, lon, lat) < 0.03) return;
  const key = `${lon.toFixed(4)},${lat.toFixed(4)}`;
  if (seen.has(key)) return;
  seen.add(key);
  candidates.push({ lon, lat });
}

function countryCandidates(
  country: CountryShape,
  samples: RouteSample[],
  preferred: LonLat,
): CountryCandidate[] {
  const candidates: CountryCandidate[] = [];
  const seen = new Set<string>();
  addCandidate(candidates, seen, country, preferred[0], preferred[1]);

  const focus = routeFocusBox(samples);
  const pole = poleOfInaccessibility(country, focus);
  if (pole) addCandidate(candidates, seen, country, pole[0], pole[1]);

  const stride = Math.max(1, Math.floor(samples.length / 10));
  for (let i = 0; i < samples.length; i += stride) {
    const sample = samples[i];
    const dx = sample.next[0] - sample.prev[0];
    const dy = sample.next[1] - sample.prev[1];
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    for (const distance of [0.08, 0.16, 0.28, 0.42, 0.62, 0.86, 1.15, 1.5, 1.9]) {
      for (const sign of [1, -1]) {
        addCandidate(
          candidates,
          seen,
          country,
          sample.lon + nx * sign * distance,
          sample.lat + ny * sign * distance,
        );
      }
    }
  }

  const denseStride = Math.max(1, Math.floor(samples.length / 6));
  for (let i = 0; i < samples.length; i += denseStride) {
    const sample = samples[i];
    for (let dLat = -0.72; dLat <= 0.72; dLat += 0.08) {
      for (let dLon = -0.72; dLon <= 0.72; dLon += 0.08) {
        if (Math.hypot(dLon, dLat) > 0.78) continue;
        addCandidate(candidates, seen, country, sample.lon + dLon, sample.lat + dLat);
      }
    }
  }

  const lonStep = Math.max(0.1, (focus[2] - focus[0]) / 12);
  const latStep = Math.max(0.1, (focus[3] - focus[1]) / 12);
  const grid: { lon: number; lat: number; distance: number }[] = [];
  for (let lat = focus[1]; lat <= focus[3]; lat += latStep) {
    for (let lon = focus[0]; lon <= focus[2]; lon += lonStep) {
      if (!contains(country, lon, lat)) continue;
      grid.push({
        lon,
        lat,
        distance: Math.hypot(lon - preferred[0], lat - preferred[1]),
      });
    }
  }
  grid.sort((a, b) => a.distance - b.distance);
  for (const point of grid) {
    addCandidate(candidates, seen, country, point.lon, point.lat);
  }

  for (const distance of [1.05, 1.4, 1.8, 2.2, 2.6, 3.1]) {
    for (let step = 0; step < 16; step += 1) {
      const angle = (step / 16) * Math.PI * 2;
      addCandidate(
        candidates,
        seen,
        country,
        preferred[0] + Math.cos(angle) * distance,
        preferred[1] + Math.sin(angle) * distance,
      );
    }
  }

  // Narrow border countries can be covered by stop labels on a small screen.
  // Extra inland samples give the label a free in-country spot away from the river.
  const inlandStride = Math.max(1, Math.floor(samples.length / 8));
  for (let i = 0; i < samples.length; i += inlandStride) {
    const sample = samples[i];
    for (const dLat of [0.35, 0.55, 0.8, 1.1, 1.45, 1.8, 2.2]) {
      for (const dLon of [-1.4, -0.9, -0.45, 0, 0.45, 0.9, 1.4]) {
        addCandidate(candidates, seen, country, sample.lon + dLon, sample.lat + dLat);
        addCandidate(candidates, seen, country, sample.lon + dLon, sample.lat - dLat);
      }
    }
  }

  const spaced: CountryCandidate[] = [];
  for (const candidate of candidates) {
    const separated = spaced.every(
      (other) => Math.hypot(other.lon - candidate.lon, other.lat - candidate.lat) >= 0.045,
    );
    if (separated) spaced.push(candidate);
  }
  return spaced;
}

export function countriesAlongTrip(
  atlas: CountryAtlas,
  route: LonLat[],
  stops: LonLat[],
): CountryLabelAnchor[] {
  const samples = densifyRoute(route, stops);
  const hits = new Map<string, { country: CountryShape; samples: RouteSample[] }>();

  for (const sample of samples) {
    const country = countryAt(atlas, sample.lon, sample.lat);
    if (!country) continue;
    const existing = hits.get(country.name);
    if (existing) existing.samples.push(sample);
    else hits.set(country.name, { country, samples: [sample] });
  }

  const labels: CountryLabelAnchor[] = [];
  for (const { country, samples: countrySamples } of hits.values()) {
    const mid = countrySamples[Math.floor(countrySamples.length / 2)];
    const preferred = offsetInsideCountry(country, mid);
    const candidates = countryCandidates(country, countrySamples, preferred);
    const anchor = candidates[0] ?? { lon: preferred[0], lat: preferred[1] };
    labels.push({
      id: country.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      name: country.name,
      lon: anchor.lon,
      lat: anchor.lat,
      candidates,
    });
  }
  return labels;
}

export async function loadCountryAtlas(): Promise<CountryAtlas> {
  const response = await fetch(geoUrl("/geo/countries-10m.json"));
  if (!response.ok) {
    throw new Error(`Country polygons failed to load (${response.status}).`);
  }
  return (await response.json()) as CountryAtlas;
}
