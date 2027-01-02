import { readFileSync, writeFileSync } from "node:fs";
import { poleOfInaccessibility } from "../src/globe/countries.ts";

const atlas = JSON.parse(readFileSync("data/countries-10m.json", "utf8"));
const poles = {};
for (const country of atlas.countries) {
  poles[country.name] = country.polygons.map((polygon) => poleOfInaccessibility(polygon));
}
writeFileSync("data/country-poles.json", JSON.stringify(poles));
console.log(`wrote data/country-poles.json (${Object.keys(poles).length} countries)`);
