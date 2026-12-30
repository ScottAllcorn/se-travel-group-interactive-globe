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

export type CountryLabelAnchor = {
  id: string;
  name: string;
  lon: number;
  lat: number;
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
    const [lon, lat] = offsetInsideCountry(country, mid);
    labels.push({
      id: country.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      name: country.name,
      lon,
      lat,
    });
  }
  return labels;
}

export async function loadCountryAtlas(): Promise<CountryAtlas> {
  const response = await fetch("/geo/countries-10m.json");
  if (!response.ok) {
    throw new Error(`Country polygons failed to load (${response.status}).`);
  }
  return (await response.json()) as CountryAtlas;
}
