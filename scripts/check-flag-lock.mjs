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

const stops = [
  { name: "Budapest", lon: 19.049199, lat: 47.490694 },
  { name: "Vienna", lon: 16.407493, lat: 48.227097 },
  { name: "Krems", lon: 15.58, lat: 48.398863 },
];

const password = readPassword();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

let failed = false;

async function startSampler(page) {
  await page.evaluate(() => {
    window.__lockSamples = [];
    const tick = () => {
      const canvas = document.querySelector("canvas");
      const surface = canvas?.globeSurface;
      if (!surface) {
        window.__lockRaf = requestAnimationFrame(tick);
        return;
      }
      let worst = 0;
      let checked = 0;
      for (const node of document.querySelectorAll(".flag-pin-button, .country-label")) {
        const lon = Number(node.getAttribute("data-lon"));
        const lat = Number(node.getAttribute("data-lat"));
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        const projected = surface.project(lon, lat);
        if (!projected) continue;
        const box = node.getBoundingClientRect();
        const country = node.classList.contains("country-label");
        const x = country ? box.left + box.width / 2 : box.left;
        const y = country ? box.top + box.height / 2 : box.top;
        worst = Math.max(worst, Math.hypot(x - projected.x, y - projected.y));
        checked += 1;
      }
      window.__lockSamples.push({ worst, checked });
      window.__lockRaf = requestAnimationFrame(tick);
    };
    tick();
  });
}

async function stopSampler(page) {
  return page.evaluate(() => {
    cancelAnimationFrame(window.__lockRaf);
    const samples = window.__lockSamples || [];
    const usable = samples.filter((sample) => sample.checked > 0);
    return {
      frames: usable.length,
      worst: usable.reduce((max, sample) => Math.max(max, sample.worst), 0),
    };
  });
}

async function focusStop(page, stop) {
  await page.getByRole("button", { name: "Reset View" }).click();
  await page.waitForFunction(
    () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "world",
    null,
    { timeout: 4000 },
  );
  await flyToTrip(page);
  for (let i = 0; i < 10; i += 1) {
    const state = await page.evaluate(({ lon, lat }) => {
      const canvas = document.querySelector("canvas");
      return {
        distance: canvas.globeSurface.distance(),
        point: canvas.globeSurface.project(lon, lat),
      };
    }, stop);
    if (!state.point || state.distance <= 1.08) break;
    await page.mouse.move(state.point.x, state.point.y);
    await page.mouse.wheel(0, -280);
    await page.waitForTimeout(80);
  }
  await page.waitForTimeout(200);
}

async function pinch(page, x, y) {
  const session = await page.context().newCDPSession(page);
  const send = (type, points) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map((point, index) => ({ x: point.x, y: point.y, id: index })),
    });
  await send("touchStart", [
    { x: x - 24, y },
    { x: x + 24, y },
  ]);
  for (let step = 1; step <= 8; step += 1) {
    const spread = 24 + step * 10;
    await send("touchMove", [
      { x: x - spread, y: y - step },
      { x: x + spread, y: y + step },
    ]);
  }
  await send("touchEnd", []);
  await session.detach();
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

  for (const stop of stops) {
    await focusStop(page, stop);
    const point = await page.evaluate(({ lon, lat }) => document.querySelector("canvas").globeSurface.project(lon, lat), stop);
    if (!point) {
      console.error(`${viewport.name} ${stop.name}: stop is not on screen`);
      failed = true;
      continue;
    }

    await startSampler(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + 140, point.y - 90, { steps: 4 });
    await page.mouse.move(point.x - 110, point.y + 70, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(80);
    const drag = await stopSampler(page);
    console.log(`${viewport.name} ${stop.name} drag: ${drag.frames} frames, worst ${drag.worst.toFixed(2)} px`);
    if (drag.frames < 4 || drag.worst > 1) {
      console.error(`${viewport.name} ${stop.name}: marker lagged during drag`);
      failed = true;
    }

    await startSampler(page);
    if (viewport.touch) {
      await pinch(page, point.x, point.y);
    } else {
      await page.mouse.move(point.x, point.y);
      await page.mouse.wheel(0, -240);
      await page.mouse.wheel(0, 180);
    }
    await page.waitForTimeout(120);
    const zoom = await stopSampler(page);
    console.log(`${viewport.name} ${stop.name} zoom: ${zoom.frames} frames, worst ${zoom.worst.toFixed(2)} px`);
    if (zoom.frames < 3 || zoom.worst > 1) {
      console.error(`${viewport.name} ${stop.name}: marker lagged during zoom`);
      failed = true;
    }
  }
  await context.close();
}

await browser.close();
if (failed) {
  console.error("Flag or country-label lock checks failed.");
  process.exit(1);
}
console.log("Flags and country labels stayed within 1px of their lat/lon on every sampled frame.");
