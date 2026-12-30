import { readFileSync } from "node:fs";
import {
  borderDistanceKm,
  countriesAlongTrip,
  countryContains,
  type CountryAtlas,
  type LonLat,
} from "../src/globe/countries.ts";

const atlas = JSON.parse(
  readFileSync(new URL("../data/countries-10m.json", import.meta.url), "utf8"),
) as CountryAtlas;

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
const names = labels.map((label) => label.name);
const expected = ["Hungary", "Slovakia", "Austria", "Germany"];
if (names.join(",") !== expected.join(",")) {
  throw new Error(`Unexpected countries: ${names.join(", ")}`);
}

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
  if (borderKm < MIN_BORDER_KM) {
    console.error(`${label.name}: anchor is only ${borderKm.toFixed(1)} km from the border`);
    failed = true;
  }
}

if (countryContains(atlas, "Slovakia", 15.01, 47.36)) {
  console.error("47.36N 15.01E should not fall inside Slovakia");
  failed = true;
}

if (failed) process.exit(1);
console.log("Each country label uses one fixed anchor inside the country and clear of the border.");
