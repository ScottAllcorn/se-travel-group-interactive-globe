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

function routeAt(png, x, y) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return false;
  const i = (y * png.width + x) * png.bpp;
  const r = png.pixels[i];
  const g = png.pixels[i + 1];
  const b = png.pixels[i + 2];
  // Width is the gold cruise stroke, including the blended edge of a 2 CSS px
  // line. A stricter core-only cutoff measured about 1 CSS px and failed a
  // stroke that is actually 2 CSS px. Scenic dashes are white and stay out.
  return r > 195 && g > 120 && b < 140 && r > g + 30 && g > b + 20;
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

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
]) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
    hasTouch: viewport.name === "mobile",
    isMobile: viewport.name === "mobile",
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await flyToTrip(page);

  const budapest = await page.evaluate(async () => {
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    return payload.trips?.[0]?.stops?.[0] ?? null;
  });
  if (!budapest) {
    fail(`${viewport.name}: the trip has no stops`);
    await context.close();
    continue;
  }
  for (let step = 0; step < 40; step += 1) {
    const state = await page.evaluate((stop) => {
      const canvas = document.querySelector("canvas");
      return {
        opacity: Number(canvas.dataset.satelliteOpacity || "0"),
        span: Number(canvas.dataset.viewSpanKm || "0"),
        point: canvas.globeSurface.project(stop.lon, stop.lat),
      };
    }, budapest);
    if (state.opacity >= 0.95 && state.span < 120) break;
    if (!state.point) {
      fail(`${viewport.name}: the first stop left the view before the satellite close-up`);
      break;
    }
    await wheelAt(page, state.point, -100);
    await page.waitForTimeout(160);
  }
  await page.waitForTimeout(900);
  await page.addStyleTag({ content: ".flag-layer, .country-label, .map-attribution { visibility: hidden !important; }" });
  await page.waitForTimeout(80);

  await page.evaluate(() => document.querySelector("canvas")?.globeSurface?.drawFrame?.());
  const shot = await page.locator("canvas.globe-canvas").screenshot();
  const png = decodePng(shot);
  const cookie = (await context.cookies()).map((entry) => `${entry.name}=${entry.value}`).join("; ");
  const trips = await fetch(`${baseUrl}/api/trips`, { headers: { cookie } }).then((response) => response.json());
  const route = trips.trips?.[0]?.route || [];
  const sample = await page.evaluate((coords) => {
    const canvas = document.querySelector("canvas");
    const rect = canvas.getBoundingClientRect();
    const points = [];
    for (let i = 0; i < coords.length; i += 6) {
      const point = canvas.globeSurface.project(coords[i][0], coords[i][1], 1.0025);
      if (!point) continue;
      const x = point.x - rect.left;
      const y = point.y - rect.top;
      if (x < 12 || y < 12 || x > rect.width - 12 || y > rect.height - 12) continue;
      const next = coords[Math.min(coords.length - 1, i + 6)];
      const ahead = canvas.globeSurface.project(next[0], next[1], 1.0025);
      points.push({
        x,
        y,
        dx: ahead ? ahead.x - point.x : 1,
        dy: ahead ? ahead.y - point.y : 0,
      });
    }
    return {
      dpr: canvas.width / Math.max(1, canvas.clientWidth),
      opacity: Number(canvas.dataset.satelliteOpacity || "0"),
      span: Number(canvas.dataset.viewSpanKm || "0"),
      routeWidth: Number(canvas.dataset.routeWidth || "0"),
      points,
    };
  }, route);
  const widths = [];
  let misses = 0;
  let longestMiss = 0;
  let missRun = 0;
  for (const point of sample.points) {
    const length = Math.hypot(point.dx, point.dy) || 1;
    const nx = -point.dy / length;
    const ny = point.dx / length;
    const px = point.x * sample.dpr;
    const py = point.y * sample.dpr;
    let hitX = null;
    let hitY = null;
    const search = Math.ceil(12 * sample.dpr);
    for (let radius = 0; radius <= search && hitX == null; radius += 1) {
      for (let dy = -radius; dy <= radius && hitX == null; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          const sx = Math.round(px + dx);
          const sy = Math.round(py + dy);
          if (routeAt(png, sx, sy)) {
            hitX = sx;
            hitY = sy;
            break;
          }
        }
      }
    }
    if (hitX == null || hitY == null) {
      misses += 1;
      missRun += 1;
      longestMiss = Math.max(longestMiss, missRun);
      continue;
    }
    missRun = 0;
    let start = 0;
    let end = 0;
    while (routeAt(png, Math.round(hitX + nx * (start - 1)), Math.round(hitY + ny * (start - 1)))) start -= 1;
    while (routeAt(png, Math.round(hitX + nx * (end + 1)), Math.round(hitY + ny * (end + 1)))) end += 1;
    widths.push(end - start + 1);
  }
  widths.sort((a, b) => a - b);
  const median = widths.length ? widths[Math.floor(widths.length / 2)] : 0;
  const maxWidth = widths.length ? widths[widths.length - 1] : 0;
  const minDevice = 1.4 * sample.dpr;
  const maxDevice = 3.6 * sample.dpr;
  console.log(
    `${viewport.name} satellite route: opacity ${sample.opacity.toFixed(2)}, span ${sample.span.toFixed(1)} km, median ${median} device px, max ${maxWidth}, samples ${widths.length}, misses ${misses}, dpr ${sample.dpr.toFixed(2)}`,
  );
  if (!(sample.opacity >= 0.7)) fail(`${viewport.name}: satellite was not fully in at the route sample`);
  if (!(sample.routeWidth >= 1.8 && sample.routeWidth <= 2.4)) {
    fail(`${viewport.name}: route width setting was ${sample.routeWidth}`);
  }
  if (widths.length < 8) fail(`${viewport.name}: too few route samples on satellite`);
  if (!(median >= minDevice && median <= maxDevice)) {
    fail(`${viewport.name}: route width median ${median} device px, expected about ${minDevice.toFixed(1)}-${maxDevice.toFixed(1)}`);
  }
  if (maxWidth > 5 * sample.dpr) fail(`${viewport.name}: route blob width ${maxWidth} device px`);
  if (longestMiss > 1) fail(`${viewport.name}: route gap of ${longestMiss} samples`);
  await context.close();
}

await browser.close();
if (failed) {
  console.error("Satellite route checks failed.");
  process.exit(1);
}
console.log("Satellite route checks passed.");
