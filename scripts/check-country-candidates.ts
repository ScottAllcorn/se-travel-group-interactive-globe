import { readFileSync } from "node:fs";
import {
  borderDistanceKm,
  countriesAlongTrip,
  countryContains,
  neighborCountries,
  type CountryAtlas,
  type LonLat,
} from "../src/globe/countries.ts";

const atlas = JSON.parse(
  readFileSync(new URL("../data/countries-10m.json", import.meta.url), "utf8"),
) as CountryAtlas;
atlas.labelOverrides = JSON.parse(
  readFileSync(new URL("../data/country-label-overrides.json", import.meta.url), "utf8"),
);

const seed = readFileSync(new URL("../sql/seed-sample-danube.sql", import.meta.url), "utf8");
const routeMatch = seed.match(/'(\[\[.*?\]\])'/);
if (!routeMatch) {
  throw new Error("Sample route was not found in the seed file.");
}
const route = JSON.parse(routeMatch[1]) as LonLat[];
const stops = [...seed.matchAll(/, ([\d.]+), ([\d.]+), \d+,/g)].map(
  (match) => [Number(match[1]), Number(match[2])] as LonLat,
);

const labels = countriesAlongTrip(atlas, route, stops);
const routeLabels = labels.filter((label) => label.role === "route");
const neighborLabels = labels.filter((label) => label.role === "neighbor");
const names = routeLabels.map((label) => label.name);
const expected = ["Hungary", "Slovakia", "Austria", "Germany"];
if (names.join(",") !== expected.join(",")) {
  throw new Error(`Unexpected countries: ${names.join(", ")}`);
}
const routeShapes = expected.map((name) => {
  const country = atlas.countries.find((entry) => entry.name === name);
  if (!country) throw new Error(`${name} is missing from the atlas.`);
  return country;
});
const expectedNeighbors = neighborCountries(
  atlas,
  routeShapes.flatMap((country) => country.polygons.map((polygon) => ({ name: country.name, polygon }))),
).map((country) => country.name);
const neighborNames = neighborLabels.map((label) => label.name);
if (neighborNames.join(",") !== expectedNeighbors.join(",")) {
  throw new Error(`Unexpected neighbors: ${neighborNames.join(", ")}`);
}
console.log(`Sample neighbors: ${neighborNames.join(", ")}`);

const MIN_BORDER_KM = 40;
let failed = false;
for (const label of labels) {
  if (label.candidates.length !== 1) {
    console.error(`${label.name}: expected one fixed anchor, found ${label.candidates.length}`);
    failed = true;
  }
  const anchor = label.candidates[0] ?? { lon: label.lon, lat: label.lat };
  if (anchor.lon !== label.lon || anchor.lat !== label.lat) {
    console.error(`${label.name}: candidate does not match the fixed anchor`);
    failed = true;
  }
  if (!countryContains(atlas, label.name, label.lon, label.lat)) {
    console.error(
      `${label.name}: anchor ${label.lat.toFixed(4)}N ${label.lon.toFixed(4)}E is outside the country`,
    );
    failed = true;
  }
  const borderKm = borderDistanceKm(atlas, label.name, label.lon, label.lat);
  console.log(
    `${label.name}: anchor ${label.lat.toFixed(4)}N ${label.lon.toFixed(4)}E, ${borderKm.toFixed(1)} km from the border`,
  );
  if (label.role === "route" && borderKm < MIN_BORDER_KM) {
    console.error(`${label.name}: anchor is only ${borderKm.toFixed(1)} km from the border`);
    failed = true;
  }
}

if (countryContains(atlas, "Slovakia", 15.01, 47.36)) {
  console.error("47.36N 15.01E should not fall inside Slovakia");
  failed = true;
}

const fixture = JSON.parse(readFileSync(new URL("../fixtures/loire-test-trip.json", import.meta.url), "utf8")) as {
  stops: { lon: number; lat: number }[];
};
const fixtureStops = fixture.stops.map((stop) => [stop.lon, stop.lat] as LonLat);
const fixtureRoute: LonLat[] = [];
for (let i = 0; i < fixtureStops.length - 1; i += 1) {
  const a = fixtureStops[i];
  const b = fixtureStops[i + 1];
  for (let step = 0; step < 12; step += 1) {
    const t = step / 12;
    fixtureRoute.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
}
fixtureRoute.push(fixtureStops[fixtureStops.length - 1]);
const fixtureLabels = countriesAlongTrip(atlas, fixtureRoute, fixtureStops);
const fixtureRouteNames = fixtureLabels.filter((label) => label.role === "route").map((label) => label.name);
const fixtureNeighbors = fixtureLabels.filter((label) => label.role === "neighbor").map((label) => label.name);
if (fixtureRouteNames.join(",") !== "France") {
  console.error(`Loire fixture route countries: ${fixtureRouteNames.join(", ")}`);
  failed = true;
}
if (fixtureNeighbors.length === 0) {
  console.error("Loire fixture computed no neighbor countries");
  failed = true;
}
for (const label of fixtureLabels) {
  if (!countryContains(atlas, label.name, label.lon, label.lat)) {
    console.error(`Loire ${label.name}: anchor is outside the country`);
    failed = true;
  }
}
console.log(`Loire neighbors: ${fixtureNeighbors.join(", ")}`);

if (failed) process.exit(1);
console.log("Each country label uses one fixed anchor inside the country, and neighbor countries are computed from shared borders.");
