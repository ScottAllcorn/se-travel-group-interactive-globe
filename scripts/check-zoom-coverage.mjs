import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";
import { firstTripStop } from "./trip-stop.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const live = process.env.GLOBE_LIVE === "1";
const coverageCycles = live ? 1 : 1;
const coverageSteps = live ? 6 : 6;

function readPassword() {
  if (process.env.GLOBE_DEMO_PASSWORD) return process.env.GLOBE_DEMO_PASSWORD;
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_DEMO_PASSWORD="));
  if (!line) throw new Error("GLOBE_DEMO_PASSWORD is not set.");
  return line.slice("GLOBE_DEMO_PASSWORD=".length);
}

function decodePng(buffer) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    const chunk = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      colorType = chunk[9];
    } else if (type === "IDAT") idat.push(chunk);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const pixels = Buffer.alloc(height * stride);
  let src = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[src];
    src += 1;
    const row = raw.subarray(src, src + stride);
    src += stride;
    const dest = y * stride;
    const prev = (y - 1) * stride;
    for (let i = 0; i < stride; i += 1) {
      const left = i >= bpp ? pixels[dest + i - bpp] : 0;
      const up = y > 0 ? pixels[prev + i] : 0;
      const upLeft = y > 0 && i >= bpp ? pixels[prev + i - bpp] : 0;
      let value = row[i];
      if (filter === 1) value = (value + left) & 255;
      else if (filter === 2) value = (value + up) & 255;
      else if (filter === 3) value = (value + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value = (value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 255;
      }
      pixels[dest + i] = value;
    }
  }
  return { width, height, bpp, pixels };
}

function pixel(png, x, y) {
  const i = (y * png.width + x) * png.bpp;
  return [png.pixels[i], png.pixels[i + 1], png.pixels[i + 2]];
}

function linePixel(png, x, y) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return false;
  const [r, g, b] = pixel(png, x, y);
  return r + g + b > 70 && Math.max(r, g, b) > 36;
}

function borderPixel(png, x, y) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return false;
  const [r, g, b] = pixel(png, x, y);
  return r > 80 && g > 80 && b > 80 && Math.abs(r - g) < 48 && Math.abs(g - b) < 48;
}

function imageryPixel(png, x, y) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return false;
  const [r, g, b] = pixel(png, x, y);
  return r + g + b > 36;
}

async function wheelAt(page, point, deltaY, times = 1) {
  await page.evaluate(
    ({ x, y, deltaY: dy, times: count }) => {
      const canvas = document.querySelector("canvas");
      for (let index = 0; index < count; index += 1) {
        canvas.dispatchEvent(
          new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            deltaY: dy,
          }),
        );
      }
    },
    { x: point.x, y: point.y, deltaY, times },
  );
}

async function lockMapView(page) {
  const mapButton = page.getByRole("button", { name: "Map View" });
  if (await mapButton.isVisible().catch(() => false)) {
    await mapButton.click();
  } else {
    await page.getByRole("button", { name: "Satellite View" }).click();
    await page.getByRole("button", { name: "Map View" }).click();
  }
  await page.waitForFunction(() => document.querySelector("canvas").dataset.imageryMode === "map", null, {
    timeout: 8000,
  });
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

async function assertCoverage(page, viewport, view, stepLabel) {
  if (view === "satellite") {
    await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteVisible || "0") > 0, null, {
      timeout: 8000,
    }).catch(() => {});
    await page.waitForTimeout(360);
  } else {
    await page.waitForTimeout(80);
  }
  const coarse = await page.evaluate(() => document.querySelector("canvas").dataset.coarseLayer || "0");
  if (coarse !== "1") fail(`${viewport.name} ${view} ${stepLabel}: coarse layer was hidden`);
  await page.evaluate(() => {
    for (const node of document.querySelectorAll(
      ".flag-layer, .trip-footnote, .route-legend, .interaction-hint, .satellite-hint, .control-dock, .map-attribution, .sample-badge, .app-header, .session-user, .preview-customer",
    )) {
      node.dataset.coverageHidden = node.style.visibility;
      node.style.visibility = "hidden";
    }
  });
  await page.evaluate(() => document.querySelector("canvas")?.globeSurface?.drawFrame?.());
  const shot = await page.locator("canvas.globe-canvas").screenshot();
  await page.evaluate(() => {
    for (const node of document.querySelectorAll("[data-coverage-hidden]")) {
      node.style.visibility = node.dataset.coverageHidden || "";
      delete node.dataset.coverageHidden;
    }
  });
  const png = decodePng(shot);
  const samples = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const rect = canvas.getBoundingClientRect();
    const points = [];
    for (let iy = 1; iy <= 6; iy += 1) {
      for (let ix = 1; ix <= 6; ix += 1) {
        const x = rect.left + (rect.width * ix) / 7;
        const y = rect.top + (rect.height * iy) / 7;
        const hit = canvas.globeSurface.pick(x, y);
        if (!hit) continue;
        points.push({ x: x - rect.left, y: y - rect.top, lon: hit.lon, lat: hit.lat });
      }
    }
    return {
      points,
      dpr: canvas.width / Math.max(1, canvas.clientWidth),
      span: Number(canvas.dataset.viewSpanKm || "0"),
    };
  });
  const canvasSize = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    return { width: canvas.clientWidth, height: canvas.clientHeight };
  });
  if (samples.points.length < 8) {
    fail(`${viewport.name} ${view} ${stepLabel}: globe surface missing (${samples.points.length} picks)`);
  }
  let checked = 0;
  if (view === "map") {
    // A blank globe has to show the wireframe somewhere on the disk, and wider
    // views have to show country borders.
    let lines = 0;
    for (let y = 0; y < png.height; y += 3) {
      for (let x = 0; x < png.width; x += 3) {
        if (linePixel(png, x, y)) lines += 1;
      }
    }
    if (lines < 40) {
      fail(`${viewport.name} ${view} ${stepLabel}: wireframe missing at span ${samples.span.toFixed(0)} km`);
    }
  } else {
    const cols = 4;
    const rows = 4;
    const regions = new Map();
    for (const sample of samples.points) {
      const col = Math.min(cols - 1, Math.floor((sample.x / Math.max(1, canvasSize.width)) * cols));
      const row = Math.min(rows - 1, Math.floor((sample.y / Math.max(1, canvasSize.height)) * rows));
      const key = `${col},${row}`;
      const region = regions.get(key) || { lit: false, col, row, x: sample.x, y: sample.y };
      regions.set(key, region);
    }
    for (const region of regions.values()) {
      checked += 1;
      const x0 = Math.floor((region.col * canvasSize.width * samples.dpr) / cols);
      const x1 = Math.ceil(((region.col + 1) * canvasSize.width * samples.dpr) / cols);
      const y0 = Math.floor((region.row * canvasSize.height * samples.dpr) / rows);
      const y1 = Math.ceil(((region.row + 1) * canvasSize.height * samples.dpr) / rows);
      for (let y = y0; y < y1 && !region.lit; y += 3) {
        for (let x = x0; x < x1; x += 3) {
          if (imageryPixel(png, x, y)) {
            region.lit = true;
            break;
          }
        }
      }
      if (!region.lit) {
        fail(`${viewport.name} ${view} ${stepLabel}: blank region near ${region.x.toFixed(0)},${region.y.toFixed(0)} at span ${samples.span.toFixed(0)} km`);
      }
    }
  }
  if (view === "satellite" && checked < 2) {
    fail(`${viewport.name} ${view} ${stepLabel}: too few globe regions to sample`);
  }
  if (view === "map" && samples.span >= 1200) {
    let borders = 0;
    for (let y = 0; y < png.height && borders < 24; y += 4) {
      for (let x = 0; x < png.width; x += 4) {
        if (borderPixel(png, x, y)) borders += 1;
      }
    }
    if (borders < 24) {
      fail(`${viewport.name} ${view} ${stepLabel}: wireframe borders missing at span ${samples.span.toFixed(0)} km`);
    }
  }
}

async function assertLayout(page, viewport) {
  const layout = await page.evaluate(() => {
    const title = document.querySelector(".app-header h1")?.getBoundingClientRect();
    const legend = document.querySelector(".route-legend")?.getBoundingClientRect();
    const buttons = [...document.querySelectorAll(".control-dock .control-button, .control-dock button")].map((node) =>
      node.getBoundingClientRect(),
    );
    const canvas = document.querySelector("canvas").getBoundingClientRect();
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      title,
      legend,
      buttons,
      canvas,
    };
  });
  const inside = (box) =>
    box && box.left >= -1 && box.top >= -1 && box.right <= layout.width + 1 && box.bottom <= layout.height + 1 && box.width > 8 && box.height > 8;
  if (!inside(layout.title)) fail(`${viewport.name}: header title is clipped`);
  if (!inside(layout.legend)) fail(`${viewport.name}: legend is clipped`);
  if (layout.buttons.length < 4 || layout.buttons.some((box) => !inside(box))) {
    fail(`${viewport.name}: toolbar buttons are clipped`);
  }
  if (layout.canvas.top < 0 || layout.canvas.bottom > layout.height + 1) {
    fail(`${viewport.name}: globe canvas is cropped`);
  }
}

async function assertWorldGlobeFits(page, viewport) {
  const fit = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const rect = canvas.getBoundingClientRect();
    const hits = [];
    for (let iy = 0; iy <= 24; iy += 1) {
      for (let ix = 0; ix <= 24; ix += 1) {
        const x = rect.left + (rect.width * ix) / 24;
        const y = rect.top + (rect.height * iy) / 24;
        if (canvas.globeSurface.pick(x, y)) hits.push({ x, y });
      }
    }
    const footnote = document.querySelector(".trip-footnote")?.getBoundingClientRect();
    const dock = document.querySelector(".control-dock")?.getBoundingClientRect();
    const legend = document.querySelector(".route-legend")?.getBoundingClientRect();
    const diskTop = hits.length ? Math.min(...hits.map((hit) => hit.y)) : 0;
    const diskBottom = hits.length ? Math.max(...hits.map((hit) => hit.y)) : 0;
    const diskLeft = hits.length ? Math.min(...hits.map((hit) => hit.x)) : 0;
    const diskRight = hits.length ? Math.max(...hits.map((hit) => hit.x)) : 0;
    return {
      diskTop,
      diskBottom,
      diskLeft,
      diskRight,
      footnote: footnote
        ? { left: footnote.left, right: footnote.right, top: footnote.top, bottom: footnote.bottom }
        : null,
      dockTop: dock?.top ?? window.innerHeight,
      legendBottom: legend?.bottom ?? 0,
      height: window.innerHeight,
    };
  });
  if (!(fit.diskTop > 0 && fit.diskBottom < fit.height)) {
    fail(`${viewport.name}: world globe is cropped by the viewport`);
  }
  if (fit.footnote) {
    const cx = (fit.diskLeft + fit.diskRight) / 2;
    const cy = (fit.diskTop + fit.diskBottom) / 2;
    const radius = Math.max(fit.diskRight - fit.diskLeft, fit.diskBottom - fit.diskTop) / 2;
    const nearestX = Math.min(Math.max(cx, fit.footnote.left), fit.footnote.right);
    const nearestY = Math.min(Math.max(cy, fit.footnote.top), fit.footnote.bottom);
    if (Math.hypot(nearestX - cx, nearestY - cy) < radius - 2) {
      fail(`${viewport.name}: world globe runs under the footnote`);
    }
  }
  if (fit.diskBottom > fit.dockTop + 2) {
    fail(`${viewport.name}: world globe runs under the toolbar`);
  }
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "desktop-1024", width: 1024, height: 640, touch: false },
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
  await page.waitForSelector(".route-legend", { timeout: 15000 });
  if (viewport.name !== "desktop") {
    await assertLayout(page, viewport);
    await assertWorldGlobeFits(page, viewport);
  }
  await flyToTrip(page);
  if (viewport.name !== "desktop") await assertLayout(page, viewport);

  for (const view of ["map", "satellite"]) {
    if (view === "satellite") {
      await page.getByRole("button", { name: "Satellite View" }).click();
      await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteOpacity || "0") > 0.8, null, {
        timeout: 20000,
      });
    } else if ((await page.evaluate(() => document.querySelector("canvas").dataset.imageryMode)) !== "auto") {
      await page.getByRole("button", { name: "Reset View" }).click();
      await flyToTrip(page);
    }
    for (let cycle = 1; cycle <= coverageCycles; cycle += 1) {
      await page.getByRole("button", { name: "Reset View" }).click();
      await page.waitForFunction(() => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "world", null, {
        timeout: 8000,
      });
      await flyToTrip(page);
      if (view === "map") await lockMapView(page);
      else {
        await page.getByRole("button", { name: "Satellite View" }).click();
        await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteOpacity || "0") > 0.8, null, {
          timeout: 20000,
        });
      }
      for (let step = 1; step <= coverageSteps; step += 1) {
        const point = await page.evaluate(async () => {
          const canvas = document.querySelector("canvas");
          const rect = canvas.getBoundingClientRect();
          const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
          const stop = payload.trips?.[0]?.stops?.[0];
          return (stop && canvas.globeSurface.project(stop.lon, stop.lat)) || {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          };
        });
        await wheelAt(page, point, -320);
        await page.waitForTimeout(180);
        await assertCoverage(page, viewport, view, `cycle ${cycle} in ${step}`);
      }
      for (let step = 1; step <= 16; step += 1) {
        const point = await page.evaluate(() => {
          const canvas = document.querySelector("canvas");
          const rect = canvas.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        await wheelAt(page, point, 420);
        await page.waitForTimeout(120);
        if (step === 1 || step === 4 || step % 4 === 0) {
          await assertCoverage(page, viewport, view, `cycle ${cycle} out ${step}`);
        }
        const spanNow = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
        if (spanNow >= 8000) break;
      }
      const span = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
      if (span < 8000) fail(`${viewport.name} ${view} cycle ${cycle}: zoom-out ended at ${span.toFixed(0)} km, short of the world view`);
      console.log(`${viewport.name} ${view} cycle ${cycle} coverage held, span ${span.toFixed(0)} km`);
    }
    if (view === "satellite") {
      await page.getByRole("button", { name: "Map View" }).click();
    }
  }

  await page.getByRole("button", { name: "Reset View" }).click();
  await page.waitForFunction(() => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "world", null, {
    timeout: 8000,
  });
  await flyToTrip(page);
  if ((await page.evaluate(() => document.querySelector("canvas").dataset.imageryMode)) !== "auto") {
    fail(`${viewport.name}: Reset View did not return imagery to auto`);
  }
  await lockMapView(page);
  for (let step = 1; step <= coverageSteps; step += 1) {
    const point = await page.evaluate(async () => {
      const canvas = document.querySelector("canvas");
      const rect = canvas.getBoundingClientRect();
      const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
      const stop = payload.trips?.[0]?.stops?.[0];
      return (stop && canvas.globeSurface.project(stop.lon, stop.lat)) || {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      };
    });
    await wheelAt(page, point, -420);
    await page.waitForTimeout(140);
    await assertCoverage(page, viewport, "map", `auto in ${step}`);
  }
  const close = await page.evaluate(() => ({
    span: Number(document.querySelector("canvas").dataset.viewSpanKm || "0"),
    opacity: Number(document.querySelector("canvas").dataset.satelliteOpacity || "0"),
    mode: document.querySelector("canvas").dataset.imageryMode,
  }));
  if (close.mode !== "map") fail(`${viewport.name}: manual Map View did not stay selected near the stops`);
  if (close.opacity > 0.15) {
    fail(`${viewport.name}: manual Map View showed satellite near the stops (opacity ${close.opacity})`);
  }
  await page.getByRole("button", { name: "Reset View" }).click();
  await page.waitForFunction(() => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "world", null, {
    timeout: 8000,
  });
  await flyToTrip(page);
  for (let step = 1; step <= coverageSteps; step += 1) {
    const point = await page.evaluate(async () => {
      const canvas = document.querySelector("canvas");
      const rect = canvas.getBoundingClientRect();
      const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
      const stop = payload.trips?.[0]?.stops?.[0];
      return (stop && canvas.globeSurface.project(stop.lon, stop.lat)) || {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      };
    });
    await wheelAt(page, point, -420);
    await page.waitForTimeout(140);
  }
  await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteOpacity || "0") > 0.8, null, {
    timeout: 20000,
  });
  const autoClose = await page.evaluate(() => ({
    span: Number(document.querySelector("canvas").dataset.viewSpanKm || "0"),
    opacity: Number(document.querySelector("canvas").dataset.satelliteOpacity || "0"),
    mode: document.querySelector("canvas").dataset.imageryMode,
  }));
  if (autoClose.mode !== "auto") fail(`${viewport.name}: auto mode was lost before the close satellite check`);
  if (autoClose.span > 180) fail(`${viewport.name}: auto close view stayed at ${autoClose.span.toFixed(0)} km`);
  console.log(
    `${viewport.name} auto: map stayed wireframe near the stops, then satellite reached opacity ${autoClose.opacity.toFixed(2)} at ${autoClose.span.toFixed(0)} km`,
  );
  await context.close();
}

const layoutContext = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 2,
});
const layoutPage = await layoutContext.newPage();
await layoutPage.goto(`${baseUrl}/login`);
await layoutPage.fill("#username", "demo");
await layoutPage.fill("#password", password);
await layoutPage.click("button[type=submit]");
await layoutPage.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
await layoutPage.waitForSelector(".route-legend", { timeout: 15000 });
await assertLayout(layoutPage, { name: "desktop-1280" });
await assertWorldGlobeFits(layoutPage, { name: "desktop-1280" });
await flyToTrip(layoutPage);
await assertLayout(layoutPage, { name: "desktop-1280" });
await layoutContext.close();

await browser.close();
if (failed) {
  console.error("Zoom coverage checks failed.");
  process.exit(1);
}
console.log("Zoom coverage checks passed.");
