import { readFileSync } from "node:fs";
import {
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

let failed = false;
for (const label of labels) {
  if (!label.candidates.length) {
    console.error(`${label.name}: no candidate points`);
    failed = true;
    continue;
  }
  for (const candidate of label.candidates) {
    if (!countryContains(atlas, label.name, candidate.lon, candidate.lat)) {
      console.error(
        `${label.name}: candidate ${candidate.lat.toFixed(4)}N ${candidate.lon.toFixed(4)}E is outside the country`,
      );
      failed = true;
    }
  }
  console.log(
    `${label.name}: ${label.candidates.length} candidates, anchor ${label.lat.toFixed(4)}N ${label.lon.toFixed(4)}E`,
  );
}

if (countryContains(atlas, "Slovakia", 15.01, 47.36)) {
  console.error("47.36N 15.01E should not fall inside Slovakia");
  failed = true;
}

if (failed) process.exit(1);
console.log("Country candidate points stay inside their countries.");
