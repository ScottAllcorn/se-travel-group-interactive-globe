import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";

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

let failed = false;
function fail(message) {
  failed = true;
  console.error(message);
}

async function wheelAt(page, point, deltaY) {
  await page.mouse.move(point.x, point.y);
  await page.evaluate(
    ({ x, y, deltaY: dy }) => {
      document.querySelector("canvas").dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          deltaY: dy,
        }),
      );
    },
    { x: point.x, y: point.y, deltaY },
  );
}

function overlaps(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "mobile", width: 390, height: 844, touch: true },
]) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await flyToTrip(page);
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".flag-pin-button").length + document.querySelectorAll(".flag-cluster").length >= 1,
  );

  const firstStop = await page.evaluate(async () => {
    const trips = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    const stop = trips.trips?.[0]?.stops?.[0];
    if (!stop) return null;
    const canvas = document.querySelector("canvas");
    return { lon: stop.lon, lat: stop.lat, point: canvas.globeSurface.project(stop.lon, stop.lat) };
  });
  if (!firstStop?.point) {
    fail(`${viewport.name}: the first trip stop was not projectable before the mid-zoom`);
    await context.close();
    continue;
  }

  const readMarkers = () =>
    page.evaluate(() => {
      const boxes = [...document.querySelectorAll(".flag-cluster, .flag-pin-button")].map((node) => {
        const pin = node.querySelector(".flag-cluster-badge, .flag-cloth, .flag-cluster-pin");
        const rect = (pin || node).getBoundingClientRect();
        const hit = node.getBoundingClientRect();
        const name = node.querySelector(".flag-cluster-name, .flag-name")?.getBoundingClientRect();
        return {
          kind: node.classList.contains("flag-cluster") ? "cluster" : "flag",
          x: rect.left,
          y: rect.top,
          w: Math.max(rect.width, 8),
          h: Math.max(rect.height, 8),
          hit: { x: hit.left, y: hit.top, w: hit.width, h: hit.height },
          name: name
            ? { x: name.left, y: name.top, w: name.width, h: name.height }
            : null,
        };
      });
      return {
        span: Number(document.querySelector("canvas").dataset.viewSpanKm || "0"),
        clusters: document.querySelectorAll(".flag-cluster").length,
        flags: document.querySelectorAll(".flag-pin-button").length,
        boxes,
      };
    });

  const assertNoOverlap = (view, label) => {
    const markers = [];
    for (const box of view.boxes) {
      markers.push({ ...(box.kind === "cluster" ? box.hit : box), owner: box });
      if (box.name) markers.push({ ...box.name, owner: box, label: true });
    }
    for (let i = 0; i < markers.length; i += 1) {
      for (let j = i + 1; j < markers.length; j += 1) {
        if (markers[i].owner === markers[j].owner) continue;
        if (overlaps(markers[i], markers[j])) {
          fail(`${viewport.name}: visible markers overlap at ${label} (${view.span.toFixed(1)} km)`);
        }
      }
    }
  };

  for (let step = 0; step < 10; step += 1) {
    const distance = await page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
    if (distance <= 1.04) break;
    await wheelAt(page, firstStop.point, -160);
    await page.waitForTimeout(160);
  }
  await page.waitForTimeout(280);

  const spanTargets = [220, 500, 720, 1000, 1276, 1600, 2200, 3200, 5000, 9000];
  let sawCluster = false;
  for (const target of spanTargets) {
    for (let step = 0; step < 16; step += 1) {
      const span = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
      if (span >= target * 0.92) break;
      const point = await page.evaluate(({ lon, lat }) => {
        const canvas = document.querySelector("canvas");
        return canvas.globeSurface.project(lon, lat);
      }, firstStop);
      if (!point) break;
      await wheelAt(page, point, 140);
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(240);
    const view = await readMarkers();
    console.log(
      `${viewport.name} span ${view.span.toFixed(1)} km: clusters ${view.clusters}, flags ${view.flags}`,
    );
    assertNoOverlap(view, `span target ${target}`);
    if (view.clusters > 0) {
      sawCluster = true;
      const stopLabels = await page.locator(".flag-name").count();
      if (stopLabels > 0) fail(`${viewport.name}: clustered view still showed ${stopLabels} stop labels`);
    }
  }
  if (!sawCluster) fail(`${viewport.name}: no span clustered the trip flags`);

  await flyToTrip(page);
  await page.waitForTimeout(400);
  for (let step = 0; step < 18; step += 1) {
    const span = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
    const clusters = await page.locator(".flag-cluster").count();
    if (clusters > 0 && span >= 900) break;
    const point = await page.evaluate(({ lon, lat }) => document.querySelector("canvas").globeSurface.project(lon, lat), firstStop);
    if (!point) break;
    await wheelAt(page, point, 120);
    await page.waitForTimeout(160);
  }
  await page.waitForTimeout(280);
  const view = await readMarkers();
  if (view.clusters < 1) fail(`${viewport.name}: mid-zoom did not cluster the trip flags`);
  assertNoOverlap(view, "cluster tap span");

  const cluster = page.locator(".flag-cluster").first();
  const clusterBox = view.clusters > 0 ? await cluster.boundingBox() : null;
  if (!clusterBox) fail(`${viewport.name}: cluster marker had no hit box`);
  else if (viewport.touch) await page.touchscreen.tap(clusterBox.x + clusterBox.width / 2, clusterBox.y + clusterBox.height / 2);
  else await page.mouse.click(clusterBox.x + clusterBox.width / 2, clusterBox.y + clusterBox.height / 2);
  try {
    await page.waitForFunction(
      () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "trip",
      null,
      { timeout: 8000 },
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".flag-pin-button").length + document.querySelectorAll(".flag-cluster").length >= 1,
      null,
      { timeout: 8000 },
    );
    console.log(`${viewport.name}: cluster tap returned to the trip framing`);
  } catch {
    fail(`${viewport.name}: cluster tap did not fly in to the trip framing`);
  }
  await context.close();
}

await browser.close();
if (failed) {
  console.error("Flag cluster checks failed.");
  process.exit(1);
}
console.log("Flag cluster checks passed.");
