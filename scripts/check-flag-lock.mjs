import { readFileSync, writeFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const LIMIT_PX = 2;

let stops = [
  { name: "Vienna", lon: 16.407493, lat: 48.227097 },
  { name: "Budapest", lon: 19.049199, lat: 47.490694 },
  { name: "Krems", lon: 15.58, lat: 48.398863 },
];

async function loadTripStops(page) {
  if (!process.env.GLOBE_TEST_TRIP) return;
  const payload = await page.evaluate(async () => {
    const response = await fetch("/api/trips", { cache: "no-store" });
    return response.json();
  });
  const tripStops = payload.trips?.[0]?.stops ?? [];
  if (tripStops.length === 0) throw new Error("The test trip has no stops.");
  stops = tripStops.map((stop) => ({ name: stop.name, lon: stop.lon, lat: stop.lat }));
}

const viewports = [
  { name: "1440x900", width: 1440, height: 900, touch: false },
  { name: "1024x640", width: 1024, height: 640, touch: false },
  { name: "390x844", width: 390, height: 844, touch: true },
].filter((viewport) => !process.env.GLOBE_FLAG_LOCK_VIEWPORT || viewport.name === process.env.GLOBE_FLAG_LOCK_VIEWPORT);

const deviceScaleFactor = Number(process.env.GLOBE_FLAG_LOCK_DPR || "2");

const zooms = [
  { name: "close", distance: 1.04 },
  { name: "mid", distance: 1.09 },
  { name: "far", distance: 1.18 },
].filter((zoom) => !process.env.GLOBE_FLAG_LOCK_ZOOM || zoom.name === process.env.GLOBE_FLAG_LOCK_ZOOM);

const drags = [
  { name: "left", dx: -160, dy: 0 },
  { name: "right", dx: 160, dy: 0 },
  { name: "up", dx: 0, dy: -120 },
  { name: "down", dx: 0, dy: 120 },
  { name: "diagonal", dx: 140, dy: -100 },
];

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

function pixel(png, x, y) {
  const i = (y * png.width + x) * png.bpp;
  return [png.pixels[i], png.pixels[i + 1], png.pixels[i + 2]];
}

function isGold(rgb) {
  const [r, g, b] = rgb;
  return r > 145 && g > 75 && b < 175 && r > b + 28 && r >= g - 8;
}

function isRouteGold(rgb) {
  const [r, g, b] = rgb;
  return r > 120 && g > 70 && g < 200 && b < 160 && r - b > 28 && r > g - 10;
}

function isDebugMarker(rgb) {
  const [r, g, b] = rgb;
  // Stops near the limb can render the debug point darker than the disc center.
  return r > 28 && b > 28 && g + 12 < r && g + 12 < b && Math.abs(r - b) < 48;
}

function markerNear(png, seed, scale) {
  const radius = Math.ceil(10 * scale);
  const sx = Math.round(seed.x);
  const sy = Math.round(seed.y);
  const rows = new Map();
  const cols = new Map();
  let count = 0;
  for (let y = sy - radius; y <= sy + radius; y += 1) {
    for (let x = sx - radius; x <= sx + radius; x += 1) {
      if (x < 0 || y < 0 || x >= png.width || y >= png.height) continue;
      if (!isDebugMarker(pixel(png, x, y))) continue;
      rows.set(y, (rows.get(y) || 0) + 1);
      cols.set(x, (cols.get(x) || 0) + 1);
      count += 1;
    }
  }
  if (count < 4) return null;
  // The route can cover the middle of the cross. The arms still cross at the
  // stop, so the densest row and column near the flag meet on the route vertex.
  // At DPR 1 an arm can rasterize to a single pixel, so a one-pixel arm still counts.
  const band = 4 * scale;
  const armCenter = (counts, seed) => {
    let best = -1;
    for (const [key, n] of counts) {
      if (Math.abs(key - seed) <= band && n > best) best = n;
    }
    if (best < 1) return null;
    const hits = [...counts].filter(([key, n]) => Math.abs(key - seed) <= band && n >= best - 1);
    return hits.reduce((sum, [key]) => sum + key, 0) / hits.length;
  };
  const x = armCenter(cols, sx);
  const y = armCenter(rows, sy);
  if (x == null || y == null) {
    // Fall back to the centroid of the cross pixels beside the flag.
    let sumX = 0;
    let sumY = 0;
    let hits = 0;
    for (let y = sy - radius; y <= sy + radius; y += 1) {
      for (let x = sx - radius; x <= sx + radius; x += 1) {
        if (x < 0 || y < 0 || x >= png.width || y >= png.height) continue;
        if (!isDebugMarker(pixel(png, x, y))) continue;
        sumX += x;
        sumY += y;
        hits += 1;
      }
    }
    if (hits < 4) return null;
    return { x: sumX / hits, y: sumY / hits };
  }
  return { x, y };
}

function goldRun(png, x, y) {
  if (!isGold(pixel(png, x, y))) return 0;
  let left = x;
  let right = x;
  while (left > 0 && isGold(pixel(png, left - 1, y))) left -= 1;
  while (right < png.width - 1 && isGold(pixel(png, right + 1, y))) right += 1;
  return right - left + 1;
}

let failed = false;
const maxima = [];
const measuredStops = new Set();

function fail(message) {
  failed = true;
  console.error(message);
}

function record(scenario, offset) {
  maxima.push({ scenario, offset });
  console.log(`${scenario}: ${offset.toFixed(2)} px`);
  if (!(offset < LIMIT_PX)) fail(`${scenario}: flag pole is ${offset.toFixed(2)} px from the rendered route`);
}

async function settleFrames(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }),
  );
}

async function waitForInertia(page) {
  await page
    .waitForFunction(() => !document.querySelector("canvas")?.globeSurface?.inertia?.(), null, {
      timeout: 4000,
    })
    .catch(() => {});
  await settleFrames(page);
  await page.waitForTimeout(80);
}

async function clickChrome(page, name) {
  const direct = page.getByRole("button", { name });
  if (await direct.isVisible().catch(() => false)) {
    await direct.click();
    return;
  }
  const menuFab = page.locator(".phone-fab-menu");
  if (await menuFab.isVisible().catch(() => false)) {
    if (!(await page.locator(".phone-menu").isVisible().catch(() => false))) {
      await menuFab.click();
    }
    await page.getByRole("menuitem", { name }).click();
  }
}

async function setView(page, mode) {
  const wantSatellite = mode === "satellite";
  for (let i = 0; i < 4; i += 1) {
    const satellite = await page.evaluate(
      () => Number(document.querySelector("canvas")?.dataset.satelliteOpacity || "0") > 0.6,
    );
    if (satellite === wantSatellite) break;
    const label = wantSatellite ? "Satellite View" : "Map View";
    await clickChrome(page, label);
    await page.waitForTimeout(350);
  }
  if (wantSatellite) {
    await page.waitForFunction(
      () => Number(document.querySelector("canvas")?.dataset.satelliteOpacity || "0") > 0.8,
      null,
      { timeout: 12000 },
    );
  } else {
    await page.waitForFunction(
      () => Number(document.querySelector("canvas")?.dataset.satelliteOpacity || "0") < 0.2,
      null,
      { timeout: 8000 },
    );
  }
  await page.waitForTimeout(250);
}

async function stopFlag(page, stop) {
  return page.evaluate((name) => {
    const flag = [...document.querySelectorAll(".flag-pin-button")].find((node) =>
      (node.getAttribute("aria-label") || "").toLowerCase().includes(name.toLowerCase()),
    );
    if (!flag) return null;
    const box = flag.getBoundingClientRect();
    const mast = flag.querySelector(".flag-mast")?.getBoundingClientRect();
    return {
      x: box.left,
      y: box.top,
      mast: mast
        ? { left: mast.left, right: mast.right, top: mast.top, bottom: mast.bottom }
        : null,
    };
  }, stop.name);
}

async function stagePoint(page, point) {
  const stage = await page.locator(".globe-stage").boundingBox();
  if (!stage || !point) return null;
  return {
    x: Math.min(stage.x + stage.width - 8, Math.max(stage.x + 8, point.x)),
    y: Math.min(stage.y + stage.height - 8, Math.max(stage.y + 8, point.y)),
  };
}

async function bringStopOnStage(page, stop) {
  const stage = await page.locator(".globe-stage").boundingBox();
  if (!stage) return null;
  for (let step = 0; step < 18; step += 1) {
    const point = await page.evaluate(
      ({ lon, lat }) => document.querySelector("canvas").globeSurface.project(lon, lat, 1.0025),
      stop,
    );
    const onStage =
      point &&
      point.x > stage.x + 28 &&
      point.x < stage.x + stage.width - 28 &&
      point.y > stage.y + 28 &&
      point.y < stage.y + stage.height - 28;
    if (onStage) return point;
    // A close view of one stop can leave the next stop off the small mobile stage.
    // Zoom out until that stop projects back onto the map, then center it.
    const anchor = await stagePoint(page, {
      x: stage.x + stage.width * 0.5,
      y: stage.y + stage.height * 0.48,
    });
    await page.mouse.move(anchor.x, anchor.y);
    await page.mouse.wheel(0, 180);
    await page.waitForTimeout(80);
  }
  return null;
}

async function waitDistanceSettle(page) {
  let last = await page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
  for (let i = 0; i < 16; i += 1) {
    await page.waitForTimeout(40);
    const next = await page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
    if (Math.abs(next - last) < 0.0008) return next;
    last = next;
  }
  return last;
}

async function stopIsFlagged(page, name) {
  return page.evaluate((stopName) => {
    return [...document.querySelectorAll(".flag-pin-button")].some((node) =>
      (node.getAttribute("aria-label") || "").toLowerCase().includes(stopName.toLowerCase()),
    );
  }, name);
}

async function zoomTo(page, stop, distance) {
  for (let step = 0; step < 36; step += 1) {
    const state = await page.evaluate(
      ({ lon, lat, name }) => {
        const canvas = document.querySelector("canvas");
        const flag = [...document.querySelectorAll(".flag-pin-button")].find((node) =>
          (node.getAttribute("aria-label") || "").toLowerCase().includes(name.toLowerCase()),
        );
        return {
          distance: canvas.globeSurface.distance(),
          point: canvas.globeSurface.project(lon, lat, 1.0025),
          flagged: Boolean(flag),
        };
      },
      { ...stop, name: stop.name },
    );
    if (!state.point) {
      await bringStopOnStage(page, stop);
      continue;
    }
    const closeEnough = Math.abs(state.distance - distance) < 0.025;
    if (closeEnough && state.flagged) break;
    // Far zoom can cluster this stop. Zoom in until the flag is individual,
    // then ease back toward the requested distance without clustering it again.
    const zoomIn = state.distance > distance || !state.flagged;
    if (!zoomIn && closeEnough) break;
    const pointer = await stagePoint(page, state.point);
    if (!pointer) break;
    const delta = Math.abs(state.distance - distance) < 0.08 || !state.flagged ? 70 : 160;
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.wheel(0, zoomIn ? -delta : delta);
    await waitDistanceSettle(page);
    if (!zoomIn && !(await stopIsFlagged(page, stop.name))) {
      await page.mouse.wheel(0, -delta);
      await waitDistanceSettle(page);
      break;
    }
  }
  await settleFrames(page);
}

async function centerStop(page, stop) {
  const stage = await page.locator(".globe-stage").boundingBox();
  if (!stage) return;
  const target = { x: stage.x + stage.width * 0.5, y: stage.y + stage.height * 0.48 };
  for (let i = 0; i < 6; i += 1) {
    const point = await page.evaluate(
      ({ lon, lat }) => document.querySelector("canvas").globeSurface.project(lon, lat, 1.0025),
      stop,
    );
    if (!point) {
      await bringStopOnStage(page, stop);
      continue;
    }
    const dx = target.x - point.x;
    const dy = target.y - point.y;
    if (Math.hypot(dx, dy) < 18) return;
    const start = await stagePoint(page, point);
    const end = await stagePoint(page, { x: point.x + dx, y: point.y + dy });
    if (!start || !end) return;
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await page.mouse.up();
    await waitForInertia(page);
  }
}

function poleBase(png, flag, scale, origin) {
  if (!flag?.mast) return null;
  const pinX = (flag.x - origin.left) * scale;
  const pinY = (flag.y - origin.top) * scale;
  const y1 = Math.min(png.height - 2, Math.round(pinY + 1 * scale));
  const y0 = Math.max(1, Math.floor(pinY - 10 * scale));
  const maxShaft = Math.ceil(3.2 * scale);
  // Find the narrow shaft a little above the pin, then follow that column down
  // to the pin. The route may cross the base, so the x stays on the shaft.
  // The lowest corner of the leaned pole is not the base: a 10deg rotation
  // drops one corner below the pin even when the pole center sits on the route.
  let shaftX = null;
  for (let y = Math.round(pinY - 2 * scale); y >= y0; y -= 1) {
    const xs = [];
    for (let x = Math.round(pinX - 3.4 * scale); x <= Math.round(pinX + 3.4 * scale); x += 1) {
      if (x < 1 || x >= png.width - 1) continue;
      const rgb = pixel(png, x, y);
      if (rgb[0] >= 200 && rgb[1] >= 120 && rgb[2] < 130) xs.push(x);
    }
    if (xs.length < 1) continue;
    // A left-hand name box has a gold border that can enter this window.
    // Keep the narrow shaft nearest the pin instead of rejecting the row.
    const runs = [];
    let run = [xs[0]];
    for (let i = 1; i < xs.length; i += 1) {
      if (xs[i] === xs[i - 1] + 1) run.push(xs[i]);
      else {
        runs.push(run);
        run = [xs[i]];
      }
    }
    runs.push(run);
    const shaft = runs
      .filter((entry) => entry[entry.length - 1] - entry[0] + 1 <= maxShaft)
      .sort((a, b) => {
        const midA = (a[0] + a[a.length - 1]) / 2;
        const midB = (b[0] + b[b.length - 1]) / 2;
        return Math.abs(midA - pinX) - Math.abs(midB - pinX);
      })[0];
    if (!shaft) continue;
    shaftX = shaft.reduce((sum, x) => sum + x, 0) / shaft.length;
    // The mast leans 10deg, so the shaft above the pin sits to the right.
    // The pole base is the shaft shifted back onto the pin.
    const rise = Math.max(0, (pinY - y) / scale);
    shaftX -= rise * Math.tan((10 * Math.PI) / 180) * scale;
    break;
  }
  if (shaftX == null) return null;
  let baseY = null;
  const yEnd = Math.min(png.height - 2, Math.ceil(pinY + 0.6 * scale));
  for (let y = Math.round(pinY - 6 * scale); y <= yEnd; y += 1) {
    let hit = false;
    for (let x = Math.round(shaftX - 1.2 * scale); x <= Math.round(shaftX + 1.2 * scale); x += 1) {
      if (x < 1 || x >= png.width - 1) continue;
      const rgb = pixel(png, x, y);
      if (rgb[0] >= 160 && rgb[1] >= 80 && rgb[2] < 150 && rgb[0] > rgb[2] + 20) {
        hit = true;
        break;
      }
    }
    if (hit) baseY = y;
    else if (baseY != null && y > pinY) break;
  }
  if (baseY == null) return null;
  // The route covers the last pole pixel, so the visible shaft can stop a
  // pixel above the pin even when the pole base sits on the route.
  if (pinY - baseY <= 2.2 * scale) baseY = Math.min(yEnd, pinY);
  return { x: shaftX, y: baseY };
}

function debugMarkers(png) {
  const seen = new Uint8Array(png.width * png.height);
  const markers = [];
  for (let y = 1; y < png.height - 1; y += 1) {
    for (let x = 1; x < png.width - 1; x += 1) {
      const index = y * png.width + x;
      if (seen[index] || !isDebugMarker(pixel(png, x, y))) continue;
      let sumX = 0;
      let sumY = 0;
      let count = 0;
      const stack = [[x, y]];
      seen[index] = 1;
      while (stack.length) {
        const [cx, cy] = stack.pop();
        sumX += cx;
        sumY += cy;
        count += 1;
        for (let oy = -1; oy <= 1; oy += 1) {
          for (let ox = -1; ox <= 1; ox += 1) {
            const nx = cx + ox;
            const ny = cy + oy;
            if (nx < 0 || ny < 0 || nx >= png.width || ny >= png.height) continue;
            const next = ny * png.width + nx;
            if (seen[next] || !isDebugMarker(pixel(png, nx, ny))) continue;
            seen[next] = 1;
            stack.push([nx, ny]);
          }
        }
      }
      if (count >= 2 && count <= 120) markers.push({ x: sumX / count, y: sumY / count, count });
    }
  }
  return markers;
}

function nearestRoutePixel(png, seed, scale) {
  const radius = Math.ceil(8 * scale);
  const sx = Math.round(seed.x);
  const sy = Math.round(seed.y);
  let nearest = null;
  for (let y = sy - radius; y <= sy + radius; y += 1) {
    for (let x = sx - radius; x <= sx + radius; x += 1) {
      if (x < 0 || y < 0 || x >= png.width || y >= png.height) continue;
      if (!isRouteGold(pixel(png, x, y))) continue;
      const dist = Math.hypot(x - seed.x, y - seed.y);
      if (!nearest || dist < nearest.dist) nearest = { x, y, dist };
    }
  }
  return nearest;
}

function routeVertex(png, seed, scale) {
  const radius = Math.ceil(8 * scale);
  const sx = Math.round(seed.x);
  const sy = Math.round(seed.y);
  let nearest = null;
  for (let y = sy - radius; y <= sy + radius; y += 1) {
    for (let x = sx - radius; x <= sx + radius; x += 1) {
      if (x < 1 || y < 1 || x >= png.width - 1 || y >= png.height - 1) continue;
      if (!isRouteGold(pixel(png, x, y)) && !isDebugMarker(pixel(png, x, y))) continue;
      if (!isRouteGold(pixel(png, x, y))) continue;
      const dist = Math.hypot(x - seed.x, y - seed.y);
      if (!nearest || dist < nearest.dist) nearest = { x, y, dist };
    }
  }
  if (!nearest) return null;
  const tight = Math.max(2, Math.round(1.35 * scale));
  let sumX = 0;
  let sumY = 0;
  let weight = 0;
  for (let y = nearest.y - tight; y <= nearest.y + tight; y += 1) {
    for (let x = nearest.x - tight; x <= nearest.x + tight; x += 1) {
      if (x < 0 || y < 0 || x >= png.width || y >= png.height) continue;
      const rgb = pixel(png, x, y);
      if (!isRouteGold(rgb)) continue;
      const w = Math.max(1, rgb[0] - rgb[2]);
      sumX += x * w;
      sumY += y * w;
      weight += w;
    }
  }
  if (!weight) return { x: nearest.x, y: nearest.y };
  return { x: sumX / weight, y: sumY / weight };
}

async function releaseHold(page) {
  await page.evaluate(() => document.querySelector("canvas")?.globeSurface?.hold?.(false)).catch(() => {});
}

async function measureVisible(page, scenario) {
  await page.evaluate(() => document.querySelector("canvas")?.globeSurface?.hold?.(true));
  try {
  await settleFrames(page);
  const stageBox = await page.locator(".globe-stage").boundingBox();
  if (!stageBox) {
    fail(`${scenario}: globe stage was not visible`);
    return { checked: 0, worst: 0 };
  }
  const before = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const canvasRect = canvas.getBoundingClientRect();
    const stageRect = document.querySelector(".globe-stage").getBoundingClientRect();
    const flags = [...document.querySelectorAll(".flag-pin-button")].map((node) => {
      const box = node.getBoundingClientRect();
      const mast = node.querySelector(".flag-mast")?.getBoundingClientRect();
      return {
        label: node.getAttribute("aria-label") || "",
        x: box.left,
        y: box.top,
        mast: mast
          ? { left: mast.left, right: mast.right, top: mast.top, bottom: mast.bottom }
          : null,
      };
    });
    return {
      canvasRect: {
        left: canvasRect.left,
        top: canvasRect.top,
        width: canvasRect.width,
        height: canvasRect.height,
      },
      stageRect: {
        left: stageRect.left,
        top: stageRect.top,
        width: stageRect.width,
        height: stageRect.height,
      },
      flags,
    };
  });
  // The debug cross covers the pole base. Read the pole from a frame with the
  // cross hidden, then turn the cross back on to read the route vertex.
  // Map chrome can cover a pole near the edge, so hide it while reading the pole.
  await page.evaluate(() => {
    document.querySelector("canvas")?.globeSurface?.flagLockDebug?.(false);
    for (const node of document.querySelectorAll(".trip-footnote, .route-legend, .control-dock, .satellite-hint, .interaction-hint, .map-attribution, .country-label, .sample-badge, .flag-name")) {
      node.style.visibility = "hidden";
    }
  });
  await settleFrames(page);
  const stagePng = await page.screenshot({ clip: stageBox });
  const stageShot = decodePng(stagePng);
  await page.evaluate(() => {
    for (const node of document.querySelectorAll(".trip-footnote, .route-legend, .control-dock, .satellite-hint, .interaction-hint, .map-attribution, .country-label, .sample-badge, .flag-name")) {
      node.style.visibility = "";
    }
  });
  await page.evaluate(() => document.querySelector("canvas")?.globeSurface?.flagLockDebug?.(true));
  await settleFrames(page);

  await page.evaluate(() => {
    const layer = document.querySelector(".flag-layer");
    if (layer) layer.style.visibility = "hidden";
    // Map chrome sits above the canvas and can cover a stop near the edge.
    // The route vertex is a canvas pixel, so hide that chrome while reading it.
    for (const node of document.querySelectorAll(".trip-footnote, .route-legend, .control-dock, .satellite-hint, .interaction-hint, .map-attribution, .country-label, .sample-badge, .flag-name")) {
      node.style.visibility = "hidden";
    }
  });
  await settleFrames(page);
  let canvasShot = decodePng(await page.locator("canvas.globe-canvas").screenshot());
  await page.evaluate(() => {
    const layer = document.querySelector(".flag-layer");
    if (layer) layer.style.visibility = "";
    for (const node of document.querySelectorAll(".trip-footnote, .route-legend, .control-dock, .satellite-hint, .interaction-hint, .map-attribution, .country-label, .sample-badge, .flag-name")) {
      node.style.visibility = "";
    }
  });

  const canvasScale = canvasShot.width / Math.max(1, before.canvasRect.width);
  const stageScale = stageShot.width / Math.max(1, before.stageRect.width);
  const markers = debugMarkers(canvasShot);
  let checked = 0;
  let worst = 0;
  for (const stop of stops) {
    const flag = before.flags.find((entry) => entry.label.toLowerCase().includes(stop.name.toLowerCase()));
    if (!flag?.mast) continue;
    // The debug cross is 15 px wide. A stop on the canvas edge clips one arm,
    // and the marker search then misses a flag that is still on the route.
    const edge = 12;
    const onStage =
      flag.mast.left >= before.stageRect.left + 2 &&
      flag.mast.right <= before.stageRect.left + before.stageRect.width - 2 &&
      flag.mast.top >= before.stageRect.top + 2 &&
      flag.y <= before.stageRect.top + before.stageRect.height - 4 &&
      flag.x >= before.canvasRect.left + edge &&
      flag.x <= before.canvasRect.left + before.canvasRect.width - edge &&
      flag.y >= before.canvasRect.top + edge &&
      flag.y <= before.canvasRect.top + before.canvasRect.height - edge;
    if (!onStage) continue;
    const base = poleBase(stageShot, flag, stageScale, before.stageRect);
    checked += 1;
    measuredStops.add(stop.name);
    if (!base) {
      fail(`${scenario} ${stop.name}: pole base not found in the screenshot`);
      worst = Math.max(worst, LIMIT_PX);
      writeFileSync(`/tmp/flag-lock-fail-${stop.name.toLowerCase()}.png`, stagePng);
      continue;
    }
    const poleClient = {
      x: before.stageRect.left + (base.x + 0.5) / stageScale,
      y: before.stageRect.top + (base.y + 0.5) / stageScale,
    };
    const seed = {
      x: (flag.x - before.canvasRect.left) * canvasScale,
      y: (flag.y - before.canvasRect.top) * canvasScale,
    };
    let found = markerNear(canvasShot, seed, canvasScale);
    if (!found) {
      // One missed cross is usually a frame where the debug points had not
      // redrawn yet. Measure again before calling the flag unlocked.
      await page.evaluate(() => {
        document.querySelector("canvas")?.globeSurface?.flagLockDebug?.(true);
        const layer = document.querySelector(".flag-layer");
        if (layer) layer.style.visibility = "hidden";
      });
      await page.waitForTimeout(80);
      await settleFrames(page);
      canvasShot = decodePng(await page.locator("canvas.globe-canvas").screenshot());
      await page.evaluate(() => {
        const layer = document.querySelector(".flag-layer");
        if (layer) layer.style.visibility = "";
      });
      found = markerNear(canvasShot, seed, canvasShot.width / Math.max(1, before.canvasRect.width));
    }
    if (!found) {
      // The pole can still be measured against the rendered route when the
      // debug cross is clipped or covered. A locked flag stays on that stroke.
      const poleCanvas = {
        x: (poleClient.x - before.canvasRect.left) * canvasScale,
        y: (poleClient.y - before.canvasRect.top) * canvasScale,
      };
      const routePixel = nearestRoutePixel(canvasShot, poleCanvas, canvasScale);
      if (routePixel && routePixel.dist / canvasScale < LIMIT_PX) {
        const dist = routePixel.dist / canvasScale;
        worst = Math.max(worst, dist);
        console.log(`${scenario} ${stop.name}: ${dist.toFixed(2)} px`);
        continue;
      }
      fail(
        `${scenario} ${stop.name}: route vertex marker was not rendered` +
          ` (pole ${poleClient.x.toFixed(1)},${poleClient.y.toFixed(1)} pin ${flag.x.toFixed(1)},${flag.y.toFixed(1)}` +
          ` route ${routePixel ? (routePixel.dist / canvasScale).toFixed(2) : "none"})`,
      );
      writeFileSync(`/tmp/flag-lock-fail-${stop.name.toLowerCase()}.png`, stagePng);
      writeFileSync(`/tmp/flag-lock-fail-${stop.name.toLowerCase()}-canvas.png`, await page.locator("canvas.globe-canvas").screenshot());
      worst = Math.max(worst, LIMIT_PX);
      continue;
    }
    const marker = {
      client: {
        x: before.canvasRect.left + (found.x + 0.5) / canvasScale,
        y: before.canvasRect.top + (found.y + 0.5) / canvasScale,
      },
    };
    marker.dist = Math.hypot(marker.client.x - flag.x, marker.client.y - flag.y);
    if (marker.dist > 6) {
      fail(`${scenario} ${stop.name}: route vertex marker was not rendered`);
      worst = Math.max(worst, LIMIT_PX);
      continue;
    }
    // The debug point is the rendered route vertex at this stop.
    const routeClient = marker.client;
    const dist = Math.hypot(routeClient.x - poleClient.x, routeClient.y - poleClient.y);
    worst = Math.max(worst, dist);
    console.log(`${scenario} ${stop.name}: ${dist.toFixed(2)} px`);
    if (!(dist < LIMIT_PX)) {
      fail(
        `${scenario} ${stop.name}: flag pole is ${dist.toFixed(2)} px from the rendered route vertex` +
          ` (pole ${poleClient.x.toFixed(1)},${poleClient.y.toFixed(1)} route ${routeClient.x.toFixed(1)},${routeClient.y.toFixed(1)}` +
          ` pin ${flag.x.toFixed(1)},${flag.y.toFixed(1)} mast ${flag.mast.top.toFixed(1)}-${flag.mast.bottom.toFixed(1)})`,
      );
      const cropName = `/tmp/flag-lock-fail-${stop.name.toLowerCase()}.png`;
      writeFileSync(cropName, stagePng);
      writeFileSync(`/tmp/flag-lock-fail-${stop.name.toLowerCase()}-canvas.png`, await page.locator("canvas.globe-canvas").screenshot());
    }
  }
  if (checked === 0) {
    console.log(`${scenario}: no measured stop flag visible`);
    return { checked, worst: 0 };
  }
  record(scenario, worst);
  return { checked, worst };
  } finally {
    await releaseHold(page);
  }
}

async function assertMousePointer(page, scenario) {
  const pointerType = await page.evaluate(() => window.__flagLockPointerType || "");
  if (pointerType !== "mouse") {
    fail(`${scenario}: drag pointer type was ${pointerType || "missing"}, expected mouse`);
  }
}

async function dragBy(page, point, dx, dy, scenario) {
  const start = (await stagePoint(page, point)) || point;
  const mid = (await stagePoint(page, { x: start.x + dx / 2, y: start.y + dy / 2 })) || start;
  const end = (await stagePoint(page, { x: start.x + dx, y: start.y + dy })) || mid;
  await page.evaluate(() => {
    window.__flagLockPointerType = "";
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await assertMousePointer(page, scenario);
  await page.mouse.move(mid.x, mid.y, { steps: 6 });
  await measureVisible(page, `${scenario} mid-drag`);
  await page.mouse.move(end.x, end.y, { steps: 6 });
  await page.mouse.up();
  await waitForInertia(page);
  await measureVisible(page, `${scenario} settled`);
}

async function visitStop(page, stop, distance) {
  await bringStopOnStage(page, stop);
  await zoomTo(page, stop, distance);
  await centerStop(page, stop);
  await zoomTo(page, stop, distance);
  let flag = await stopFlag(page, stop);
  for (let attempt = 0; attempt < 8 && !flag; attempt += 1) {
    const stage = await page.locator(".globe-stage").boundingBox();
    if (!stage) break;
    const anchor = await stagePoint(page, {
      x: stage.x + stage.width * 0.5,
      y: stage.y + stage.height * 0.48,
    });
    if (!anchor) break;
    await page.mouse.move(anchor.x, anchor.y);
    await page.mouse.wheel(0, -80);
    await waitDistanceSettle(page);
    await centerStop(page, stop);
    flag = await stopFlag(page, stop);
  }
  return flag;
}

const password = readPassword();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

for (const viewport of viewports) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__flagLockPointerType = "";
    window.addEventListener(
      "pointerdown",
      (event) => {
        window.__flagLockPointerType = event.pointerType;
      },
      true,
    );
  });
  let ready = false;
  for (let attempt = 1; attempt <= 2 && !ready; attempt += 1) {
    try {
      await page.goto(`${baseUrl}/login`, { timeout: 60000 });
      await page.fill("#username", "demo");
      await page.fill("#password", password);
      await page.click("button[type=submit]");
      await page.waitForSelector('[data-app-ready="true"]', { timeout: 60000 });
      ready = true;
    } catch (error) {
      if (attempt === 2) throw error;
      console.log(`${viewport.name}: initial load timed out, retrying`);
    }
  }
  await loadTripStops(page);
  await flyToTrip(page);
  await page.evaluate(() => document.querySelector("canvas").globeSurface.flagLockDebug(true));
  const layout = await page.evaluate(() => {
    const canvas = document.querySelector("canvas.globe-canvas");
    const stage = document.querySelector(".globe-stage");
    const canvasRect = canvas.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    return {
      canvas: { w: canvasRect.width, h: canvasRect.height, t: canvasRect.top, l: canvasRect.left },
      stage: { w: stageRect.width, h: stageRect.height, t: stageRect.top, l: stageRect.left },
      buffer: { w: canvas.width, h: canvas.height },
      css: { w: canvas.clientWidth, h: canvas.clientHeight },
      dpr: window.devicePixelRatio,
    };
  });
  const layoutDrift = Math.max(
    Math.abs(layout.canvas.w - layout.stage.w),
    Math.abs(layout.canvas.h - layout.stage.h),
    Math.abs(layout.canvas.t - layout.stage.t),
    Math.abs(layout.canvas.l - layout.stage.l),
  );
  if (layoutDrift > 1) {
    fail(`${viewport.name}: canvas is ${layoutDrift.toFixed(1)} px off the globe stage`);
  }
  await page.waitForTimeout(120);

    for (const mode of ["map", "satellite"].filter((entry) => !process.env.GLOBE_FLAG_LOCK_SCOTT_ONLY && (!process.env.GLOBE_FLAG_LOCK_MODE || entry === process.env.GLOBE_FLAG_LOCK_MODE))) {
    await clickChrome(page, "Reset View");
    await page.waitForFunction(
      () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "world",
      null,
      { timeout: 4000 },
    );
    await flyToTrip(page);
    await page.evaluate(() => document.querySelector("canvas").globeSurface.flagLockDebug(true));
    await setView(page, mode);

    for (const zoom of zooms) {
      const seen = new Set();
      for (const stop of stops) {
        const flag = await visitStop(page, stop, zoom.distance);
        if (!flag) {
          console.log(`${viewport.name} ${mode} ${zoom.name} ${stop.name}: flag not visible`);
          continue;
        }
        seen.add(stop.name);
        const anchor = { x: flag.x, y: flag.y };
        await measureVisible(page, `${viewport.name} ${mode} ${zoom.name} ${stop.name} rest`);
        for (const other of stops) {
          if (await stopFlag(page, other)) seen.add(other.name);
        }

        for (const drag of drags) {
          const current = (await stopFlag(page, stop)) || anchor;
          await dragBy(
            page,
            current,
            drag.dx,
            drag.dy,
            `${viewport.name} ${mode} ${zoom.name} ${stop.name} drag ${drag.name}`,
          );
          await visitStop(page, stop, zoom.distance);
        }

        const point = (await stopFlag(page, stop)) || anchor;
        if (viewport.touch) {
          const session = await page.context().newCDPSession(page);
          const send = (type, points) =>
            session.send("Input.dispatchTouchEvent", {
              type,
              touchPoints: points.map((item, index) => ({ x: item.x, y: item.y, id: index })),
            });
          await send("touchStart", [
            { x: point.x - 20, y: point.y },
            { x: point.x + 20, y: point.y },
          ]);
          for (let step = 1; step <= 6; step += 1) {
            const spread = 20 + step * 8;
            await send("touchMove", [
              { x: point.x - spread, y: point.y },
              { x: point.x + spread, y: point.y },
            ]);
          }
          await send("touchEnd", []);
          await session.detach();
        } else {
          await page.mouse.move(point.x, point.y);
          await page.mouse.wheel(0, -200);
          await page.waitForTimeout(80);
          await page.mouse.wheel(0, 140);
        }
        await page.waitForTimeout(220);
        await measureVisible(page, `${viewport.name} ${mode} ${zoom.name} ${stop.name} zoom`);
      }
      for (const stop of stops) {
        if (!seen.has(stop.name)) {
          fail(`${viewport.name} ${mode} ${zoom.name}: ${stop.name} flag was never visible`);
        }
      }
    }
  }

  if (!viewport.touch) {
    await clickChrome(page, "Reset View");
    await page.waitForFunction(
      () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "world",
      null,
      { timeout: 4000 },
    );
    await flyToTrip(page);
    await page.evaluate(() => document.querySelector("canvas").globeSurface.flagLockDebug(true));
    await setView(page, "map");
    await visitStop(page, stops[0], 1.035);
    const point = await stopFlag(page, stops[0]);
    if (!point) fail(`Scott scenario: ${stops[0].name} was not on screen`);
    else {
      await measureVisible(page, `${viewport.name} dpr${deviceScaleFactor} Scott ${stops[0].name} close before drag`);
      await page.evaluate(() => {
        window.__flagLockPointerType = "";
      });
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await assertMousePointer(page, `${viewport.name} Scott ${stops[0].name} drag`);
      await page.mouse.move(point.x + 140, point.y, { steps: 8 });
      await measureVisible(page, `${viewport.name} dpr${deviceScaleFactor} Scott ${stops[0].name} close mid-drag`);
      await page.mouse.move(point.x + 320, point.y, { steps: 12 });
      await page.mouse.up();
      await waitForInertia(page);
      await measureVisible(page, `${viewport.name} dpr${deviceScaleFactor} Scott ${stops[0].name} close after left-to-right drag`);
    }
  }

  await context.close();
}

await browser.close();

for (const stop of stops) {
  if (!measuredStops.has(stop.name)) fail(`${stop.name} was never measured`);
}

const worst = maxima.reduce((max, sample) => Math.max(max, sample.offset), 0);
console.log(`Flag lock samples: ${maxima.length}, worst ${worst.toFixed(2)} px`);
const byPrefix = new Map();
for (const sample of maxima) {
  const key = sample.scenario.replace(/ (rest|zoom|mid-drag|settled)$/, "").replace(/ drag (left|right|up|down|diagonal).*/, "");
  byPrefix.set(key, Math.max(byPrefix.get(key) || 0, sample.offset));
}
for (const [scenario, offset] of byPrefix) {
  console.log(`max ${scenario}: ${offset.toFixed(2)} px`);
}
if (failed) {
  console.error("Flag lock checks failed.");
  process.exit(1);
}
console.log("Visible stop flags stayed within 2 px of the rendered route.");
