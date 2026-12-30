import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const atlas = JSON.parse(readFileSync(new URL("../data/countries-10m.json", import.meta.url), "utf8"));

function pointInRing(lon, lat, ring) {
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

function countryContains(name, lon, lat) {
  const country = atlas.countries.find((entry) => entry.name === name);
  if (!country) return false;
  return country.polygons.some((polygon) => {
    if (!polygon.length || !pointInRing(lon, lat, polygon[0])) return false;
    for (let i = 1; i < polygon.length; i += 1) {
      if (pointInRing(lon, lat, polygon[i])) return false;
    }
    return true;
  });
}

function readPassword() {
  if (process.env.GLOBE_DEMO_PASSWORD) return process.env.GLOBE_DEMO_PASSWORD;
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_DEMO_PASSWORD="));
  if (!line) throw new Error("GLOBE_DEMO_PASSWORD is not set.");
  return line.slice("GLOBE_DEMO_PASSWORD=".length);
}

const password = readPassword();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];

let failed = false;
for (const viewport of viewports) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector(".country-label", { timeout: 15000 });
  await page.waitForTimeout(800);
  const labels = await page.$$eval(".country-label", (nodes) =>
    nodes.map((node) => ({
      name: node.getAttribute("data-country"),
      lon: Number(node.getAttribute("data-lon")),
      lat: Number(node.getAttribute("data-lat")),
    })),
  );
  const rendered = new Set(labels.map((label) => label.name));
  for (const name of ["Hungary", "Slovakia", "Austria", "Germany"]) {
    if (!rendered.has(name)) {
      console.error(`${viewport.name}: ${name} label was not rendered`);
      failed = true;
    }
  }
  for (const label of labels) {
    const inside =
      Boolean(label.name) &&
      Number.isFinite(label.lon) &&
      Number.isFinite(label.lat) &&
      countryContains(label.name, label.lon, label.lat);
    const result = inside ? "inside" : "OUTSIDE";
    console.log(
      `${viewport.name}: ${label.name} ${label.lat.toFixed(4)}N ${label.lon.toFixed(4)}E ${result}`,
    );
    if (!inside) failed = true;
  }
  await context.close();
}

await browser.close();
if (failed) {
  console.error("A rendered country label fell outside its country.");
  process.exit(1);
}
console.log("Every rendered country label falls inside its country.");
