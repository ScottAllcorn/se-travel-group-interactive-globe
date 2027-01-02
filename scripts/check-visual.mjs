import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const CHANNEL_DELTA = 30;
const MAX_DIFF_FRACTION = 0.01;
// Satellite imagery is photographic and is not part of the vector check.
// Compare borders, rivers, the route, and the map chrome only.
const SATELLITE_DIFF_FRACTION = 0.01;

function readPassword() {
  if (process.env.GLOBE_DEMO_PASSWORD) return process.env.GLOBE_DEMO_PASSWORD;
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_DEMO_PASSWORD="));
  if (!line) throw new Error("GLOBE_DEMO_PASSWORD is not set.");
  return line.slice("GLOBE_DEMO_PASSWORD=".length);
}

function decodePng(buffer) {
  if (buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    throw new Error("screenshot was not a PNG");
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

function pixelAt(png, index) {
  const offset = index * png.bpp;
  return [png.pixels[offset], png.pixels[offset + 1], png.pixels[offset + 2]];
}

function isGold([r, g, b]) {
  return r > 150 && g > 90 && b < 120 && r > b + 40;
}

function isRiver([r, g, b]) {
  return b > 70 && b > r + 18 && b > g + 8;
}

function isBorder([r, g, b]) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max > 145 && max - min < 55;
}

function isOverlayPixel(png, index) {
  const color = pixelAt(png, index);
  return isGold(color) || isRiver(color) || isBorder(color);
}

function isChromePixel(png, index) {
  const y = Math.floor(index / png.width);
  return y < 78 || y > png.height - 96;
}

function diffFraction(actual, reference, overlaysOnly = false) {
  if (actual.width !== reference.width || actual.height !== reference.height) {
    throw new Error(`size ${actual.width}x${actual.height} != ${reference.width}x${reference.height}`);
  }
  let changed = 0;
  let total = 0;
  const pixels = actual.width * actual.height;
  for (let i = 0; i < pixels; i += 1) {
    if (overlaysOnly && !isChromePixel(actual, i) && !isOverlayPixel(actual, i) && !isOverlayPixel(reference, i)) {
      continue;
    }
    total += 1;
    const a = i * actual.bpp;
    const b = i * reference.bpp;
    const delta = Math.max(
      Math.abs(actual.pixels[a] - reference.pixels[b]),
      Math.abs(actual.pixels[a + 1] - reference.pixels[b + 1]),
      Math.abs(actual.pixels[a + 2] - reference.pixels[b + 2]),
    );
    if (delta > CHANNEL_DELTA) changed += 1;
  }
  return total === 0 ? 1 : changed / total;
}

function nearGold(png, x, y) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return false;
  const i = (y * png.width + x) * png.bpp;
  const r = png.pixels[i];
  const g = png.pixels[i + 1];
  const b = png.pixels[i + 2];
  return r > 150 && g > 90 && b < 120 && r > b + 40;
}

async function login(page) {
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", readPassword());
  await page.click("button[type=submit]");
}

async function hideTransient(page) {
  await page.addStyleTag({ content: ".satellite-hint, .phone-toast { visibility: hidden !important; }" });
}

async function stageShot(page) {
  await hideTransient(page);
  await page.evaluate(() => document.querySelector("canvas")?.globeSurface?.drawFrame?.());
  await page.waitForTimeout(300);
  return decodePng(await page.locator(".globe-stage").screenshot());
}

async function zoomMid(page) {
  for (let step = 0; step < 40; step += 1) {
    const span = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
    if (span >= 7000 && span <= 7800) break;
    const box = await page.locator("canvas").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, span > 7800 || span === 0 ? -80 : 40);
    await page.waitForTimeout(180);
  }
  await page.waitForTimeout(400);
}

let failed = false;
function fail(message) {
  failed = true;
  console.error(message);
}

const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

{
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await login(page);
  await page.waitForSelector('[data-app-ready="true"]');
  await page.waitForTimeout(1200);
  const actual = await stageShot(page);
  const reference = decodePng(readFileSync(new URL("./visual-refs/desktop-world.png", import.meta.url)));
  const fraction = diffFraction(actual, reference);
  console.log(`desktop world: ${(fraction * 100).toFixed(2)}% of pixels differ`);
  if (!(fraction <= MAX_DIFF_FRACTION)) fail(`desktop world differed by ${(fraction * 100).toFixed(2)}%`);
  await context.close();
}

{
  const context = await browser.newContext({
    viewport: { width: 430, height: 932 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await login(page);
  await flyToTrip(page);
  await page.waitForTimeout(800);
  const actual = await stageShot(page);
  const reference = decodePng(readFileSync(new URL("./visual-refs/phone-trip.png", import.meta.url)));
  const fraction = diffFraction(actual, reference);
  console.log(`phone trip: ${(fraction * 100).toFixed(2)}% of pixels differ`);
  if (!(fraction <= MAX_DIFF_FRACTION)) fail(`phone trip differed by ${(fraction * 100).toFixed(2)}%`);

  const canvasShot = decodePng(await page.locator("canvas.globe-canvas").screenshot());
  const anchors = await page.evaluate(() =>
    [...document.querySelectorAll(".flag-pin-button")].map((node) => {
      const box = node.getBoundingClientRect();
      const canvas = document.querySelector("canvas").getBoundingClientRect();
      return { x: box.left + box.width / 2 - canvas.left, y: box.bottom - canvas.top };
    }),
  );
  const scale = canvasShot.width / Math.max(1, await page.locator("canvas").evaluate((node) => node.clientWidth));
  let missing = 0;
  for (const anchor of anchors) {
    const cx = Math.round(anchor.x * scale);
    const cy = Math.round(anchor.y * scale);
    let found = false;
    for (let y = cy - 18; y <= cy + 18 && !found; y += 1) {
      for (let x = cx - 18; x <= cx + 18; x += 1) {
        if (nearGold(canvasShot, x, y)) found = true;
      }
    }
    if (!found) missing += 1;
  }
  console.log(`phone trip: ${anchors.length - missing}/${anchors.length} flag anchors sit on the route`);
  if (anchors.length < 1 || missing > 0) fail(`phone route missed ${missing} flag anchors`);
  await context.close();
}

{
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await login(page);
  await flyToTrip(page);
  const map = page.getByRole("button", { name: "Map View" });
  if (await map.isVisible().catch(() => false)) await map.click();
  await zoomMid(page);
  const mapShot = await stageShot(page);
  const mapRef = decodePng(readFileSync(new URL("./visual-refs/desktop-map-mid.png", import.meta.url)));
  const mapFraction = diffFraction(mapShot, mapRef);
  console.log(`desktop map mid: ${(mapFraction * 100).toFixed(2)}% of pixels differ`);
  if (!(mapFraction <= MAX_DIFF_FRACTION)) fail(`desktop map mid differed by ${(mapFraction * 100).toFixed(2)}%`);

  const sat = page.getByRole("button", { name: "Satellite View" });
  if (await sat.isVisible().catch(() => false)) await sat.click();
  await page.waitForFunction(() => Number(document.querySelector("canvas")?.dataset.satelliteOpacity || "0") > 0.8, null, {
    timeout: 15000,
  }).catch(() => {});
  await page.waitForFunction(() => {
    const canvas = document.querySelector("canvas");
    const loaded = Number(canvas?.dataset.satelliteTiles || "0");
    const visible = Number(canvas?.dataset.satelliteVisible || "0");
    const previous = canvas?.dataset.visualTiles || "";
    const key = `${loaded}/${visible}`;
    if (canvas) canvas.dataset.visualTiles = key;
    // Imagery is ready when loaded tiles stop changing. A local build without
    // an imagery key never loads tiles, and the overlay mask covers that case.
    return visible > 0 && loaded > 0 && key === previous;
  }, null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(800);
  const satShot = await stageShot(page);
  const satRef = decodePng(readFileSync(new URL("./visual-refs/desktop-satellite-mid.png", import.meta.url)));
  const satFraction = diffFraction(satShot, satRef, true);
  console.log(`desktop satellite mid: ${(satFraction * 100).toFixed(2)}% of overlay pixels differ`);
  if (!(satFraction <= SATELLITE_DIFF_FRACTION)) {
    fail(`desktop satellite mid differed by ${(satFraction * 100).toFixed(2)}%`);
  }
  await context.close();
}

await browser.close();
if (failed) {
  console.error("Visual checks failed.");
  process.exit(1);
}
console.log("Visual checks passed.");
