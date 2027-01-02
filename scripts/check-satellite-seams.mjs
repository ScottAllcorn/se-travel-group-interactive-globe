import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";
import { tripStops } from "./trip-stop.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";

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

function luma(png, x, y) {
  const i = (y * png.width + x) * png.bpp;
  return 0.2126 * png.pixels[i] + 0.7152 * png.pixels[i + 1] + 0.0722 * png.pixels[i + 2];
}

function straightSeams(png) {
  const hits = [];
  const y0 = Math.round(png.height * 0.22);
  const y1 = Math.round(png.height * 0.72);
  const x0 = Math.round(png.width * 0.12);
  const x1 = Math.round(png.width * 0.88);
  const minRun = Math.round((y1 - y0) * 0.42);
  for (let x = x0; x < x1; x += 1) {
    let run = 0;
    let best = 0;
    for (let y = y0; y < y1; y += 1) {
      const jump = Math.abs(luma(png, x, y) - luma(png, x - 1, y));
      const neighbor = Math.abs(luma(png, x + 4, y) - luma(png, x + 3, y));
      if (jump >= 10 && jump <= 36 && jump > neighbor + 7) run += 1;
      else run = 0;
      if (run > best) best = run;
    }
    if (best >= minRun) hits.push({ axis: "vertical", at: x, run: best });
  }
  const minCol = Math.round((x1 - x0) * 0.42);
  for (let y = y0; y < y1; y += 1) {
    let run = 0;
    let best = 0;
    for (let x = x0; x < x1; x += 1) {
      const jump = Math.abs(luma(png, x, y) - luma(png, x, y - 1));
      const neighbor = Math.abs(luma(png, x, y + 4) - luma(png, x, y + 3));
      if (jump >= 10 && jump <= 36 && jump > neighbor + 7) run += 1;
      else run = 0;
      if (run > best) best = run;
    }
    if (best >= minCol) hits.push({ axis: "horizontal", at: y, run: best });
  }
  return hits;
}

const password = readPassword();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

let failed = false;
for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
]) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
    hasTouch: viewport.width < 500,
    isMobile: viewport.width < 500,
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await flyToTrip(page);
  const stops = await tripStops(page);
  const closeStop = stops[Math.min(2, Math.max(0, stops.length - 1))] ?? null;
  await page.getByRole("button", { name: "Satellite View" }).click();
  for (let i = 0; i < 14; i += 1) {
    const state = await page.evaluate((stop) => {
      const canvas = document.querySelector("canvas");
      return {
        distance: canvas.globeSurface.distance(),
        point: stop ? canvas.globeSurface.project(stop.lon, stop.lat) : null,
        opacity: Number(canvas.dataset.satelliteOpacity || "0"),
      };
    }, closeStop);
    if (state.distance <= 1.04) break;
    if (state.point) {
      await page.mouse.move(state.point.x, state.point.y);
      await page.mouse.wheel(0, -320);
    }
    await page.waitForTimeout(90);
  }
  await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteOpacity || "0") > 0.85, null, {
    timeout: 20000,
  });
  await page.waitForTimeout(1800);
  await page.evaluate(() => document.querySelector("canvas")?.globeSurface?.drawFrame?.());
  const shot = await page.locator("canvas").screenshot({ type: "png" });
  const png = decodePng(shot);
  const seams = straightSeams(png);
  console.log(`${viewport.name}: ${seams.length} straight seam candidates`);
  if (seams.length) {
    console.error(`${viewport.name}: tile seams ${JSON.stringify(seams.slice(0, 6))}`);
    failed = true;
  }
  await context.close();
}

await browser.close();
if (failed) {
  console.error("Satellite seam checks failed.");
  process.exit(1);
}
console.log("Close satellite imagery has no straight tile-seam discontinuities.");
