import { readFileSync, writeFileSync } from "node:fs";
import { bordersAwayFromRivers, countryOutlineLines } from "../src/globe/lineLayers.ts";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeOutlines(path, lines) {
  writeFileSync(path, JSON.stringify({ lines }));
  console.log(`wrote ${path} (${lines.length} lines)`);
}

const jobs = [
  {
    countries: "data/countries-110m.geojson",
    rivers: "data/rivers-110m.json",
    out: "data/outlines-110m-noriver.json",
  },
  {
    countries: "data/countries-50m.geojson",
    rivers: "data/rivers-50m.json",
    out: "data/outlines-50m-noriver.json",
  },
];

for (const job of jobs) {
  const countries = readJson(job.countries);
  const rivers = readJson(job.rivers);
  const plain = countryOutlineLines(countries);
  const trimmed = bordersAwayFromRivers(plain, rivers.lines ?? []);
  writeOutlines(job.out, trimmed);
}
