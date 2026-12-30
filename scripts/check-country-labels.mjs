import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const atlas = JSON.parse(readFileSync(new URL("../data/countries-10m.json", import.meta.url), "utf8"));

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const crosses = yi > lat !== yj > lat;
    if (crosses && lon < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-15) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function countryContains(name, lon, lat) {
  const country = atlas.countries.find((entry) => entry.name === name);
  if (!country) return false;
  return country.polygons.some((polygon) => {
    if (!polygon.length || !pointInRing(lon, lat, polygon[0])) return false;
    for (let i = 1; i < polygon.length; i += 1) {
      if (pointInRing(lon, lat, polygon[i])) return false;
    }
    return true;
  });
}

function readPassword() {
  if (process.env.GLOBE_DEMO_PASSWORD) return process.env.GLOBE_DEMO_PASSWORD;
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_DEMO_PASSWORD="));
  if (!line) throw new Error("GLOBE_DEMO_PASSWORD is not set.");
  return line.slice("GLOBE_DEMO_PASSWORD=".length);
}

function rectHitsRoute(rect, route, pad) {
  const padded = { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 };
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i];
    const b = route[i + 1];
    if (lineHitsRect(a.x, a.y, b.x, b.y, padded)) return true;
    if (
      a.x >= padded.x &&
      a.x <= padded.x + padded.w &&
      a.y >= padded.y &&
      a.y <= padded.y + padded.h
    ) {
      return true;
    }
  }
  return false;
}

function lineHitsRect(x1, y1, x2, y2, rect) {
  const left = rect.x;
  const right = rect.x + rect.w;
  const top = rect.y;
  const bottom = rect.y + rect.h;
  if (x1 >= left && x1 <= right && y1 >= top && y1 <= bottom) return true;
  if (x2 >= left && x2 <= right && y2 >= top && y2 <= bottom) return true;
  return (
    segmentsIntersect(x1, y1, x2, y2, left, top, right, top) ||
    segmentsIntersect(x1, y1, x2, y2, right, top, right, bottom) ||
    segmentsIntersect(x1, y1, x2, y2, right, bottom, left, bottom) ||
    segmentsIntersect(x1, y1, x2, y2, left, bottom, left, top)
  );
}

function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const det = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (Math.abs(det) < 1e-9) return false;
  const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / det;
  const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / det;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

const password = readPassword();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

const viewports = [
  { name: "desktop", width: 1440, height: 900, edge: 18, stopEdge: 16 },
  { name: "mobile", width: 390, height: 844, edge: 16, stopEdge: 18 },
];

let failed = false;
for (const viewport of viewports) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await flyToTrip(page);
  await page.waitForFunction(
    () => document.querySelectorAll(".country-label").length >= 4,
    null,
    { timeout: 20000 },
  );
  await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface));
  await page.waitForTimeout(900);
  const snapshot = await page.evaluate(async () => {
    const stage = document.querySelector(".globe-stage").getBoundingClientRect();
    const canvas = document.querySelector("canvas");
    const surface = canvas.globeSurface;
    const trips = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    const route = (trips.trips?.[0]?.route ?? [])
      .map(([lon, lat]) => surface.project(lon, lat, 1.0025))
      .filter(Boolean)
      .map((point) => ({ x: point.x - stage.left, y: point.y - stage.top }));
    const countryLabels = [...document.querySelectorAll(".country-label")].map((node) => {
      const box = node.getBoundingClientRect();
      const rect = {
        x: box.left - stage.left,
        y: box.top - stage.top,
        w: box.width,
        h: box.height,
      };
      const samples = [
        [rect.x, rect.y],
        [rect.x + rect.w, rect.y],
        [rect.x, rect.y + rect.h],
        [rect.x + rect.w, rect.y + rect.h],
        [rect.x + rect.w / 2, rect.y],
        [rect.x + rect.w / 2, rect.y + rect.h],
        [rect.x, rect.y + rect.h / 2],
        [rect.x + rect.w, rect.y + rect.h / 2],
        [rect.x + rect.w / 2, rect.y + rect.h / 2],
      ].map(([x, y]) => surface.pick(stage.left + x, stage.top + y));
      return {
        name: node.getAttribute("data-country"),
        lon: Number(node.getAttribute("data-lon")),
        lat: Number(node.getAttribute("data-lat")),
        rect,
        samples,
      };
    });
    const stopLabels = [...document.querySelectorAll(".flag-label-button")].map((node) => {
      const box = node.getBoundingClientRect();
      return {
        name: node.textContent,
        rect: {
          x: box.left - stage.left,
          y: box.top - stage.top,
          w: box.width,
          h: box.height,
        },
      };
    });
    const chrome = [".trip-footnote", ".route-legend", ".interaction-hint", ".control-dock", ".map-attribution"]
      .flatMap((selector) => [...document.querySelectorAll(selector)])
      .map((node) => {
        const box = node.getBoundingClientRect();
        return {
          name: node.className,
          rect: {
            x: box.left - stage.left,
            y: box.top - stage.top,
            w: box.width,
            h: box.height,
          },
        };
      })
      .filter((item) => item.rect.w >= 1 && item.rect.h >= 1);
    return {
      stage: { width: stage.width, height: stage.height },
      route,
      countryLabels,
      stopLabels,
      chrome,
    };
  });

  const hitsChrome = (rect) =>
    snapshot.chrome.some((obstacle) => {
      const pad = 4;
      return !(
        rect.x + rect.w <= obstacle.rect.x - pad ||
        obstacle.rect.x + obstacle.rect.w <= rect.x - pad ||
        rect.y + rect.h <= obstacle.rect.y - pad ||
        obstacle.rect.y + obstacle.rect.h <= rect.y - pad
      );
    });

  const rendered = new Set(snapshot.countryLabels.map((label) => label.name));
  for (const name of ["Hungary", "Slovakia", "Austria", "Germany"]) {
    if (!rendered.has(name)) {
      console.error(`${viewport.name}: ${name} label was not rendered`);
      failed = true;
    }
  }

  for (const label of snapshot.countryLabels) {
    const insideCenter =
      Boolean(label.name) &&
      Number.isFinite(label.lon) &&
      Number.isFinite(label.lat) &&
      countryContains(label.name, label.lon, label.lat);
    const outsideSample = label.samples.find(
      (sample) => !sample || !countryContains(label.name, sample.lon, sample.lat),
    );
    const edgeOk =
      label.rect.x >= viewport.edge - 0.5 &&
      label.rect.y >= viewport.edge - 0.5 &&
      label.rect.x + label.rect.w <= snapshot.stage.width - viewport.edge + 0.5 &&
      label.rect.y + label.rect.h <= snapshot.stage.height - 8;
    const routeOk = !rectHitsRoute(label.rect, snapshot.route, 10);
    const chromeOk = !hitsChrome(label.rect);
    const boxInside = !outsideSample;
    console.log(
      `${viewport.name}: ${label.name} ${label.lat.toFixed(4)}N ${label.lon.toFixed(4)}E ` +
        `${insideCenter && boxInside ? "box-inside" : "OUTSIDE"} ` +
        `${routeOk ? "route-clear" : "ROUTE"} ${edgeOk ? "edge-ok" : "EDGE"} ` +
        `${chromeOk ? "chrome-clear" : "CHROME"}`,
    );
    if (!insideCenter || !boxInside) failed = true;
    if (!routeOk) {
      console.error(`${viewport.name}: ${label.name} label is within 10px of the route`);
      failed = true;
    }
    if (!edgeOk) {
      console.error(`${viewport.name}: ${label.name} label is inside the viewport-edge margin`);
      failed = true;
    }
    if (!chromeOk) {
      console.error(`${viewport.name}: ${label.name} label overlaps the footnote, legend, hint, or toolbar`);
      failed = true;
    }
  }

  for (let i = 0; i < snapshot.stopLabels.length; i += 1) {
    for (let j = i + 1; j < snapshot.stopLabels.length; j += 1) {
      const a = snapshot.stopLabels[i].rect;
      const b = snapshot.stopLabels[j].rect;
      const overlap = !(
        a.x + a.w <= b.x ||
        b.x + b.w <= a.x ||
        a.y + a.h <= b.y ||
        b.y + b.h <= a.y
      );
      if (overlap) {
        console.error(
          `${viewport.name}: stop labels ${snapshot.stopLabels[i].name} and ${snapshot.stopLabels[j].name} overlap`,
        );
        failed = true;
      }
    }
  }

  for (const label of snapshot.stopLabels) {
    const edgeOk =
      label.rect.x >= viewport.stopEdge - 0.5 &&
      label.rect.y >= viewport.stopEdge - 0.5 &&
      label.rect.x + label.rect.w <= snapshot.stage.width - viewport.stopEdge + 0.5 &&
      label.rect.y + label.rect.h <= snapshot.stage.height - 8;
    const routeOk = !rectHitsRoute(label.rect, snapshot.route, 10);
    const chromeOk = !hitsChrome(label.rect);
    console.log(
      `${viewport.name}: stop ${label.name} ${routeOk ? "route-clear" : "ROUTE"} ${edgeOk ? "edge-ok" : "EDGE"} ${chromeOk ? "chrome-clear" : "CHROME"}`,
    );
    if (!routeOk) {
      console.error(`${viewport.name}: stop label ${label.name} is within 10px of the route`);
      failed = true;
    }
    if (!edgeOk) {
      console.error(`${viewport.name}: stop label ${label.name} is inside the viewport-edge margin`);
      failed = true;
    }
    if (!chromeOk) {
      console.error(`${viewport.name}: stop label ${label.name} overlaps the footnote, legend, hint, or toolbar`);
      failed = true;
    }
  }
  await context.close();
}

async function checkCloseChrome(viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface));
  await flyToTrip(page);
  for (let step = 0; step < 36; step += 1) {
    const state = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      return {
        distance: canvas.globeSurface.distance(),
        point: canvas.globeSurface.project(15.418883, 48.361482),
      };
    });
    if (!state.point || state.distance <= 1.02) break;
    await page.evaluate(({ x, y }) => {
      document.querySelector("canvas").dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          deltaY: -100,
          deltaMode: 0,
        }),
      );
    }, { x: state.point.x, y: state.point.y + 24 });
    await page.waitForTimeout(180);
  }
  await page.waitForTimeout(700);
  const overlaps = await page.evaluate(() => {
    const chrome = [".trip-footnote", ".route-legend", ".interaction-hint", ".control-dock", ".map-attribution"]
      .flatMap((selector) => [...document.querySelectorAll(selector)])
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width >= 1 && box.height >= 1);
    const labels = [...document.querySelectorAll(".country-label, .flag-label-button")];
    const hits = [];
    for (const label of labels) {
      const box = label.getBoundingClientRect();
      for (const obstacle of chrome) {
        const clear =
          box.right <= obstacle.left - 4 ||
          obstacle.right <= box.left - 4 ||
          box.bottom <= obstacle.top - 4 ||
          obstacle.bottom <= box.top - 4;
        if (!clear) hits.push(label.textContent || label.getAttribute("data-country"));
      }
    }
    return hits;
  });
  if (overlaps.length > 0) {
    console.error(`${viewport.name} Wachau: labels overlap chrome: ${overlaps.join(", ")}`);
    failed = true;
  } else {
    console.log(`${viewport.name} Wachau: labels stay clear of the footnote, legend, hint, and toolbar`);
  }
  await context.close();
}

for (const viewport of viewports) {
  await checkCloseChrome(viewport);
}

await browser.close();
if (failed) {
  console.error("A rendered label failed the full-box, route-clearance, edge-margin, or chrome check.");
  process.exit(1);
}
console.log("Every rendered label box stays in its country, clear of the route, chrome, and edge margin.");
