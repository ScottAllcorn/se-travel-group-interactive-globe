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

function expectedImageryZoom(spanKm, cssWidth, cssHeight, dpr, lat) {
  const cssSpanPx = Math.max(cssWidth, cssHeight, 1);
  const deviceSpanPx = cssSpanPx * Math.min(Math.max(dpr, 1), 2);
  const metersPerPixel = (spanKm * 1000) / deviceSpanPx;
  const latScale = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const zoom = Math.log2((40075016.686 * latScale) / (256 * Math.max(metersPerPixel, 1)));
  return Math.min(16, Math.max(2, Math.round(zoom)));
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

const cases = [
  { name: "1024x640", width: 1024, height: 640, dpr: 1 },
  { name: "1024x640", width: 1024, height: 640, dpr: 2 },
  { name: "1440x900", width: 1440, height: 900, dpr: 1 },
  { name: "1440x900", width: 1440, height: 900, dpr: 2 },
  { name: "390x844", width: 390, height: 844, dpr: 3, phone: true },
];

for (const view of cases) {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.dpr,
    hasTouch: Boolean(view.phone),
    isMobile: Boolean(view.phone),
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 60000 });
  await flyToTrip(page);
  if (view.phone) {
    await page.locator(".phone-fab-menu").click();
    await page.getByRole("menuitem", { name: "Satellite View" }).click();
  } else {
    const satellite = page.getByRole("button", { name: "Satellite View" });
    if (await satellite.count()) await satellite.click();
    for (let step = 0; step < 28; step += 1) {
      const span = await page.evaluate(() => Number(document.querySelector("canvas")?.dataset.viewSpanKm || "0"));
      if (span >= 940 && span <= 1100) break;
      const point = await page.evaluate(() => {
        const rect = document.querySelector("canvas").getBoundingClientRect();
        return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.42 };
      });
      await page.mouse.move(point.x, point.y);
      await page.mouse.wheel(0, span < 1000 ? 120 : -120);
      await page.waitForTimeout(160);
    }
  }
  await page.waitForTimeout(1800);
  const state = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const cameraLat = Number(canvas.dataset.viewLat || "48");
    return {
      span: Number(canvas.dataset.viewSpanKm || "0"),
      zoom: Number(canvas.dataset.satelliteZoom || "0"),
      needed: Number(canvas.dataset.satelliteNeededZoom || "0"),
      tiles: Number(canvas.dataset.satelliteVisible || "0"),
      requested: Number(canvas.dataset.satelliteRequested || "0"),
      cssW: canvas.clientWidth,
      cssH: canvas.clientHeight,
      dpr: window.devicePixelRatio,
      lat: cameraLat,
      mode: document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") || "",
    };
  });
  const expected = expectedImageryZoom(state.span, state.cssW, state.cssH, state.dpr, state.lat);
  console.log(
    `${view.name} dpr${view.dpr}: span ${state.span.toFixed(1)} km, chosen ${state.zoom}, needed ${state.needed}, expected ${expected}, visible ${state.tiles}, requested ${state.requested}`,
  );
  if (view.phone && state.mode !== "trip") {
    fail(`${view.name} dpr${view.dpr}: phone case left trip zoom (${state.mode})`);
  }
  if (view.phone && state.dpr !== 3) {
    fail(`${view.name}: device pixel ratio was ${state.dpr}, expected 3`);
  }
  if (state.zoom !== expected) {
    fail(`${view.name} dpr${view.dpr}: chosen zoom ${state.zoom} did not match expected ${expected}`);
  }
  if (state.needed > 0 && state.zoom > state.needed + 1) {
    fail(`${view.name} dpr${view.dpr}: zoom ${state.zoom} is more than one level above needed ${state.needed}`);
  }
  await context.close();
}

await browser.close();
if (failed) {
  console.error("Satellite zoom checks failed.");
  process.exit(1);
}
console.log("Satellite tile level matches the screen size and device pixel ratio.");
