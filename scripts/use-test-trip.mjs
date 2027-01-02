import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const action = process.argv[2] || "load";
const fixture = JSON.parse(readFileSync(new URL("../fixtures/loire-test-trip.json", import.meta.url), "utf8"));
const sqlPath = path.resolve("/tmp/loire-test-trip.sql");

function densify(stops, steps = 12) {
  const route = [];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      route.push([
        Number((a.lon + (b.lon - a.lon) * t).toFixed(6)),
        Number((a.lat + (b.lat - a.lat) * t).toFixed(6)),
      ]);
    }
  }
  const last = stops[stops.length - 1];
  route.push([last.lon, last.lat]);
  return route;
}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

const clearSql = `
delete from trip_segments where trip_id = ${sqlString(fixture.id)};
delete from trip_stops where trip_id = ${sqlString(fixture.id)};
delete from trips where id = ${sqlString(fixture.id)};
`;

if (action === "clear") {
  writeFileSync(sqlPath, clearSql);
} else if (action === "load") {
  const route = densify(fixture.stops);
  const about = sqlString(JSON.stringify({ facts: ["Synthetic test stop."], sources: [] }));
  const itinerary = sqlString(JSON.stringify([{ day: 1, heading: "Day 1", text: "Test fixture stop." }]));
  const stops = fixture.stops
    .map(
      (stop) => `insert into trip_stops (id, trip_id, kind, name, country, days_label, lon, lat, sort_order, itinerary_json, about_json, is_sample)
values (${sqlString(stop.id)}, ${sqlString(fixture.id)}, ${sqlString(stop.kind)}, ${sqlString(stop.name)}, ${sqlString(stop.country)}, ${sqlString(stop.daysLabel)}, ${stop.lon}, ${stop.lat}, ${stop.sortOrder}, ${itinerary}, ${about}, 0);`,
    )
    .join("\n");
  writeFileSync(
    sqlPath,
    `${clearSql}
insert into trips (id, customer_id, title, is_sample, footnote, route_json, created_at)
values (${sqlString(fixture.id)}, ${sqlString(fixture.customerId)}, ${sqlString(fixture.title)}, 0, ${sqlString(fixture.footnote)}, ${sqlString(JSON.stringify(route))}, '2099-01-01T00:00:00.000Z');
${stops}
insert into trip_segments (id, trip_id, name, style, coordinates_json, sort_order, is_sample)
values ('00000000-0000-4000-8000-00000000f201', ${sqlString(fixture.id)}, 'Loire', 'cruise', ${sqlString(JSON.stringify(route))}, 1, 0);
`,
  );
} else {
  throw new Error("Usage: node scripts/use-test-trip.mjs load|clear");
}

const result = spawnSync(
  "npx",
  ["wrangler", "d1", "execute", "se-travel-group-globe", "--local", "--file", sqlPath],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
