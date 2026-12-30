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

function measureRuns(png) {
  const runs = [];
  const lit = (x, y) => {
    const i = (y * png.width + x) * png.bpp;
    const r = png.pixels[i];
    const g = png.pixels[i + 1];
    const b = png.pixels[i + 2];
    // Coast and border strokes are a pale beige. The gold route and white
    // scenic dashes are brighter and more orange, so they stay out of the sample.
    const beige = r > 70 && g > 58 && b > 42 && r >= g && g >= b - 8 && r - b < 90;
    const river = b > 70 && g > 64 && r > 48 && b >= r && b - r < 50 && r + g + b < 420;
    return beige || river;
  };
  for (let y = Math.floor(png.height * 0.3); y < png.height * 0.7; y += 2) {
    let run = 0;
    for (let x = Math.floor(png.width * 0.16); x < png.width * 0.84; x += 1) {
      if (lit(x, y)) run += 1;
      else if (run > 0) {
        if (run <= 10) runs.push(run);
        run = 0;
      }
    }
  }
  runs.sort((a, b) => a - b);
  return {
    samples: runs.length,
    medianDevicePx: runs.length ? runs[Math.floor(runs.length / 2)] : 0,
  };
}

async function sampleLineWidth(page) {
  const shot = await page.locator("canvas.globe-canvas").screenshot();
  const png = decodePng(shot);
  const runs = measureRuns(png);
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
await page.waitForSelector('[data-app-ready="true"]', { timeout: 8000 });
await page.waitForFunction(() => document.querySelector("canvas")?.dataset.lineLod === "110m", null, {
  timeout: 8000,
});
await page.waitForTimeout(500);

let failed = false;
function fail(message) {
  failed = true;
  console.error(message);
}

const world = await sampleLineWidth(page);
console.log(
  `world lod ${world.lod}: median ${world.medianDevicePx} device px, ${world.cssPx.toFixed(2)} CSS px, samples ${world.samples}`,
);

await flyToTrip(page);
await page.waitForTimeout(700);
const trip = await sampleLineWidth(page);
console.log(
  `trip lod ${trip.lod}: median ${trip.medianDevicePx} device px, ${trip.cssPx.toFixed(2)} CSS px, samples ${trip.samples}`,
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
const close = await sampleLineWidth(page);
console.log(
  `close lod ${close.lod}: median ${close.medianDevicePx} device px, ${close.cssPx.toFixed(2)} CSS px, samples ${close.samples}`,
);

for (const [name, sample] of [
  ["world", world],
  ["trip", trip],
  ["close", close],
]) {
  if (!(sample.samples > 20)) fail(`${name}: too few line samples (${sample.samples})`);
  if (!(sample.outlineWidth >= 0.75 && sample.outlineWidth <= 1)) {
    fail(`${name}: outline width dataset was ${sample.outlineWidth}`);
  }
  if (!(sample.cssPx >= 0.6 && sample.cssPx <= 1.25)) {
    fail(`${name}: rendered line width was ${sample.cssPx.toFixed(2)} CSS px`);
  }
}
if (Math.abs(world.cssPx - trip.cssPx) > 0.35) {
  fail(`line width changed from world ${world.cssPx.toFixed(2)} to trip ${trip.cssPx.toFixed(2)} CSS px`);
}
if (Math.abs(trip.cssPx - close.cssPx) > 0.35) {
  fail(`line width changed from trip ${trip.cssPx.toFixed(2)} to close ${close.cssPx.toFixed(2)} CSS px`);
}
if (world.lod !== "110m") fail(`world view used ${world.lod} outlines`);
if (close.lod !== "10m" && close.lod !== "50m") fail(`close view used ${close.lod} outlines`);

await browser.close();
if (failed) {
  console.error("Line width checks failed.");
  process.exit(1);
}
console.log("Line width checks passed.");
