import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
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

function decodePng(buffer) {
  if (buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    throw new Error("canvas screenshot was not a PNG");
  }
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
    } else if (type === "IDAT") {
      idat.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!bpp) throw new Error(`unsupported PNG color type ${colorType}`);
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
        const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        value = (value + pr) & 255;
      } else if (filter !== 0) {
        throw new Error(`unsupported PNG filter ${filter}`);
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

function luminance(png, x, y) {
  const [r, g, b] = pixel(png, x, y);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function nearGold(png, x, y) {
  for (let dy = -8; dy <= 8; dy += 1) {
    for (let dx = -8; dx <= 8; dx += 1) {
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= png.width || yy >= png.height) continue;
      const [r, g, b] = pixel(png, xx, yy);
      if (r > 175 && g > 95 && b < 140 && r > g + 24 && g > b) return true;
    }
  }
  return false;
}

function ridgeWidth(png, x, y, axis) {
  const peak = luminance(png, x, y);
  const bg =
    axis === "v"
      ? Math.min(luminance(png, x, y - 6), luminance(png, x, y + 6))
      : Math.min(luminance(png, x - 6, y), luminance(png, x + 6, y));
  if (peak < bg + 22) return 0;
  const half = bg + (peak - bg) * 0.5;
  let span = 1;
  if (axis === "v") {
    for (let k = 1; k <= 6 && luminance(png, x, y - k) >= half; k += 1) span += 1;
    for (let k = 1; k <= 6 && luminance(png, x, y + k) >= half; k += 1) span += 1;
  } else {
    for (let k = 1; k <= 6 && luminance(png, x - k, y) >= half; k += 1) span += 1;
    for (let k = 1; k <= 6 && luminance(png, x + k, y) >= half; k += 1) span += 1;
  }
  return span;
}

function measureRuns(png, mode = "map") {
  const runs = [];
  // Close satellite borders are thin, so sample every pixel. A stride of 2
  // sometimes found fewer than 20 ridges and the median flipped to 1.50 px.
  const stride = mode === "satellite" ? 1 : 2;
  for (let y = 16; y < png.height - 16; y += stride) {
    for (let x = 16; x < png.width - 16; x += stride) {
      if (nearGold(png, x, y)) continue;
      const [r, g, b] = pixel(png, x, y);
      const center = luminance(png, x, y);
      if (mode === "satellite") {
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (center < 190 || chroma > 34) continue;
        const vertical = center > luminance(png, x, y - 3) + 70 && center > luminance(png, x, y + 3) + 70;
        const horizontal = center > luminance(png, x - 3, y) + 70 && center > luminance(png, x + 3, y) + 70;
        if (!vertical && !horizontal) continue;
        const axis = vertical && (!horizontal || center - Math.min(luminance(png, x, y - 3), luminance(png, x, y + 3)) >= center - Math.min(luminance(png, x - 3, y), luminance(png, x + 3, y)))
          ? "v"
          : "h";
        const width = ridgeWidth(png, x, y, axis);
        // Widths above 4 device px are joints and bright imagery, not the stroke.
        if (width >= 1 && width <= 4) runs.push(width);
        continue;
      }
      // Muted beige borders and mid-deep blue rivers on the black map. Gold route
      // edges are excluded above, and gray UI chrome is excluded by the color gates.
      const outline = r >= 55 && r <= 170 && g >= 42 && b >= 28 && r > g && g >= b - 4 && r - b >= 10 && r - b <= 58 && r - g <= 30;
      const river = b > 70 && b > g + 20 && g > r && r < 120 && b < 230;
      if (!outline && !river) continue;
      const vertical = luminance(png, x, y - 6) < 30 && luminance(png, x, y + 6) < 30;
      const horizontal = luminance(png, x - 6, y) < 30 && luminance(png, x + 6, y) < 30;
      if (!vertical && !horizontal) continue;
      const widthV = vertical ? ridgeWidth(png, x, y, "v") : 99;
      const widthH = horizontal ? ridgeWidth(png, x, y, "h") : 99;
      const width = Math.min(widthV, widthH);
      if (width >= 1 && width <= 6) runs.push(width);
    }
  }
  runs.sort((a, b) => a - b);
  return {
    samples: runs.length,
    medianDevicePx: runs.length ? runs[Math.floor(runs.length / 2)] : 0,
  };
}

async function sampleLineWidth(page, mode = "map") {
  await page.evaluate(() => {
    for (const node of document.querySelectorAll(
      ".flag-layer, .trip-footnote, .route-legend, .control-dock, .satellite-hint, .interaction-hint, .map-attribution, .country-label, .sample-badge, .vacation-cta, .stop-label, .flag-name, .session-user, .session-greeting",
    )) {
      node.dataset.lineWidthHidden = node.style.visibility;
      node.style.visibility = "hidden";
    }
  });
  await page.evaluate(() => document.querySelector("canvas")?.globeSurface?.drawFrame?.());
  const shot = await page.locator("canvas.globe-canvas").screenshot();
  await page.evaluate(() => {
    for (const node of document.querySelectorAll("[data-line-width-hidden]")) {
      node.style.visibility = node.dataset.lineWidthHidden;
      delete node.dataset.lineWidthHidden;
    }
  });
  const png = decodePng(shot);
  const runs = measureRuns(png, mode);
  const meta = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    return {
      lod: canvas.dataset.lineLod || "",
      outlineWidth: Number(canvas.dataset.outlineWidth || "0"),
      dpr: canvas.width / Math.max(1, canvas.clientWidth),
      cssWidth: canvas.clientWidth,
      shotWidth: 0,
    };
  });
  const scale = png.width / Math.max(1, meta.cssWidth);
  return {
    ...meta,
    ...runs,
    cssPx: runs.medianDevicePx / Math.max(scale, 1),
  };
}

const password = readPassword();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});
const page = await context.newPage();
await page.goto(`${baseUrl}/login`);
await page.fill("#username", "demo");
await page.fill("#password", password);
await page.click("button[type=submit]");
const readyTimeout = process.env.GLOBE_LIVE === "1" ? 20000 : 20000;
await page.waitForSelector('[data-app-ready="true"]', { timeout: readyTimeout });
await page.waitForFunction(() => document.querySelector("canvas")?.dataset.lineLod === "110m", null, {
  timeout: readyTimeout,
});
await page.waitForTimeout(500);

let failed = false;
function fail(message) {
  failed = true;
  console.error(message);
}

async function setView(name) {
  const button = page.getByRole("button", { name });
  if (await button.count()) {
    await button.click();
    await page.waitForTimeout(700);
  }
}

await setView("Map View");
const world = await sampleLineWidth(page, "map");
console.log(
  `world map lod ${world.lod}: median ${world.medianDevicePx} device px, ${world.cssPx.toFixed(2)} CSS px, samples ${world.samples}`,
);

await flyToTrip(page);
await page.waitForTimeout(700);
await setView("Map View");
const trip = await sampleLineWidth(page, "map");
console.log(
  `trip map lod ${trip.lod}: median ${trip.medianDevicePx} device px, ${trip.cssPx.toFixed(2)} CSS px, samples ${trip.samples}`,
);

const point = await page.evaluate(() => {
  const canvas = document.querySelector("canvas");
  return canvas.globeSurface.project(15.418883, 48.361482);
});
for (let step = 0; step < 10; step += 1) {
  const distance = await page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
  if (distance <= 1.03) break;
  await page.mouse.move(point.x, point.y + 20);
  await page.mouse.wheel(0, -180);
  await page.waitForTimeout(180);
}
await page.waitForTimeout(800);
await setView("Map View");
await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteOpacity || "0") < 0.05, null, {
  timeout: 8000,
}).catch(() => {});
const close = await sampleLineWidth(page, "map");
console.log(
  `close map lod ${close.lod}: median ${close.medianDevicePx} device px, ${close.cssPx.toFixed(2)} CSS px, samples ${close.samples}`,
);

await setView("Satellite View");
await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteOpacity || "0") > 0.8, null, {
  timeout: 12000,
}).catch(() => {});
await page.waitForTimeout(800);
const closeSatellite = await sampleLineWidth(page, "satellite");
console.log(
  `close satellite lod ${closeSatellite.lod}: median ${closeSatellite.medianDevicePx} device px, ${closeSatellite.cssPx.toFixed(2)} CSS px, samples ${closeSatellite.samples}`,
);

await page.getByRole("button", { name: "Reset View" }).click();
await page.waitForTimeout(800);
await flyToTrip(page);
await page.waitForTimeout(500);
await setView("Satellite View");
await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteOpacity || "0") > 0.8, null, {
  timeout: 12000,
}).catch(() => {});
await page.waitForTimeout(800);
const tripSatellite = await sampleLineWidth(page, "satellite");
console.log(
  `trip satellite lod ${tripSatellite.lod}: median ${tripSatellite.medianDevicePx} device px, ${tripSatellite.cssPx.toFixed(2)} CSS px, samples ${tripSatellite.samples}`,
);

for (const [name, sample] of [
  ["world map", world],
  ["trip map", trip],
  ["close map", close],
  ["close satellite", closeSatellite],
  ["trip satellite", tripSatellite],
]) {
  if (!(sample.samples > 20)) fail(`${name}: too few line samples (${sample.samples})`);
  if (!(sample.outlineWidth >= 0.75 && sample.outlineWidth <= 1)) {
    fail(`${name}: outline width dataset was ${sample.outlineWidth}`);
  }
  if (!(sample.cssPx >= 0.9 && sample.cssPx <= 1.0)) {
    fail(`${name}: rendered line width was ${sample.cssPx.toFixed(2)} CSS px`);
  }
}
if (world.lod !== "110m") fail(`world view used ${world.lod} outlines`);
if (close.lod !== "10m" && close.lod !== "50m") fail(`close view used ${close.lod} outlines`);

await browser.close();
if (failed) {
  console.error("Line width checks failed.");
  process.exit(1);
}
console.log("Line width checks passed.");
