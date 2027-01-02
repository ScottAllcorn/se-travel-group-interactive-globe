import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";
import { artifactPath } from "./artifact-path.mjs";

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
    if (a.x >= padded.x && a.x <= padded.x + padded.w && a.y >= padded.y && a.y <= padded.y + padded.h) {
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

function rectGap(a, b) {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
  return Math.hypot(dx, dy);
}

function overlaps(a, b, pad = 0) {
  return !(
    a.x + a.w <= b.x - pad ||
    b.x + b.w <= a.x - pad ||
    a.y + a.h <= b.y - pad ||
    b.y + b.h <= a.y - pad
  );
}

const password = readPassword();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

const viewports = [
  { name: "desktop", width: 1440, height: 900, stopEdge: 16 },
  { name: "mobile", width: 390, height: 844, stopEdge: 18 },
];

let failed = false;

async function login(page) {
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await flyToTrip(page);
  await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface));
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

async function readAnchors(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll(".country-label")].map((node) => ({
      name: node.getAttribute("data-country"),
      text: node.textContent,
      lon: Number(node.getAttribute("data-lon")),
      lat: Number(node.getAttribute("data-lat")),
      opacity: Number(getComputedStyle(node).opacity),
      role: node.getAttribute("data-role") || "route",
    })),
  );
}

async function snapshot(page) {
  return page.evaluate(async () => {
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
      return {
        name: node.getAttribute("data-country"),
        lon: Number(node.getAttribute("data-lon")),
        lat: Number(node.getAttribute("data-lat")),
        opacity: Number(getComputedStyle(node).opacity),
        rect: {
          x: box.left - stage.left,
          y: box.top - stage.top,
          w: box.width,
          h: box.height,
        },
      };
    });
    const stopLabels = [...document.querySelectorAll(".flag-pin-button")].flatMap((node) => {
      const label = node.querySelector(".flag-label-button");
      if (!label) return [];
      const box = label.getBoundingClientRect();
      const cloth = node.querySelector(".flag-cloth")?.getBoundingClientRect();
      const pole = node.querySelector(".flag-pole")?.getBoundingClientRect();
      const flag = cloth && pole
        ? {
            x: Math.min(cloth.left, pole.left) - stage.left,
            y: Math.min(cloth.top, pole.top) - stage.top,
            w: Math.max(cloth.right, pole.right) - Math.min(cloth.left, pole.left),
            h: Math.max(cloth.bottom, pole.bottom) - Math.min(cloth.top, pole.top),
          }
        : null;
      return [{
        name: label.textContent,
        flag,
        rect: {
          x: box.left - stage.left,
          y: box.top - stage.top,
          w: box.width,
          h: box.height,
        },
      }];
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
}

async function wheelOut(page, steps) {
  const point = await page.evaluate(() => {
    const rect = document.querySelector("canvas").getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, 180);
    await page.waitForTimeout(160);
  }
}

async function revealCountryLabels(page, minimum = 1) {
  for (let step = 0; step < 12; step += 1) {
    const count = await page.locator(".country-label").count();
    if (count >= minimum) return;
    await wheelOut(page, 1);
  }
}

for (const viewport of viewports) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await login(page);
  await page.waitForTimeout(400);
  await revealCountryLabels(page);
  const first = await readAnchors(page);
  await wheelOut(page, 4);
  await page.waitForTimeout(300);
  const second = await readAnchors(page);
  const box = await page.evaluate(() => {
    const rect = document.querySelector("canvas").getBoundingClientRect();
    return { x: rect.left + rect.width * 0.55, y: rect.top + rect.height * 0.45 };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x - 80, box.y + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const third = await readAnchors(page);

  const byName = (rows) => Object.fromEntries(rows.map((row) => [row.name, row]));
  const a = byName(first);
  const b = byName(second);
  const c = byName(third);
  const expectedNames = [...new Set([...first, ...second, ...third].map((row) => row.name).filter(Boolean))];
  if (expectedNames.length === 0) {
    console.error(`${viewport.name}: no country labels were drawn for the trip`);
    failed = true;
  }
  for (const name of expectedNames) {
    const samples = [a[name], b[name], c[name]].filter(Boolean);
    if (samples.length < 2) {
      console.log(`${viewport.name}: ${name} was off-screen in some views`);
    }
    for (const sample of samples) {
      if (!countryContains(name, sample.lon, sample.lat)) {
        console.error(`${viewport.name}: ${name} anchor is outside the country`);
        failed = true;
      }
    }
    for (let i = 1; i < samples.length; i += 1) {
      if (samples[i].lon !== samples[0].lon || samples[i].lat !== samples[0].lat) {
        console.error(
          `${viewport.name}: ${name} anchor moved from ${samples[0].lon},${samples[0].lat} to ${samples[i].lon},${samples[i].lat}`,
        );
        failed = true;
      }
    }
    if (samples[0]) {
      console.log(
        `${viewport.name}: ${name} fixed at ${samples[0].lat.toFixed(4)}N ${samples[0].lon.toFixed(4)}E`,
      );
    }
  }

  await clickChrome(page, "Reset View");
  await page.waitForFunction(
    () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "world",
    null,
    { timeout: 4000 },
  );
  await flyToTrip(page);
  await wheelOut(page, 3);
  await page.waitForTimeout(400);
  const view = await snapshot(page);
  const hitsChrome = (rect) => view.chrome.some((obstacle) => overlaps(rect, obstacle.rect, 4));

  for (const label of view.countryLabels) {
    if (label.opacity < 0.4) {
      console.log(`${viewport.name}: ${label.name} faded for collision`);
      continue;
    }
    const routeOk = !rectHitsRoute(label.rect, view.route, 10);
    const chromeOk = !hitsChrome(label.rect);
    console.log(
      `${viewport.name}: ${label.name} visible ${routeOk ? "route-clear" : "ROUTE"} ${chromeOk ? "chrome-clear" : "CHROME"}`,
    );
    if (!routeOk) {
      console.error(`${viewport.name}: visible ${label.name} label is within 10px of the route`);
      failed = true;
    }
    if (!chromeOk) {
      console.error(`${viewport.name}: visible ${label.name} label overlaps chrome`);
      failed = true;
    }
  }

  for (let i = 0; i < view.stopLabels.length; i += 1) {
    for (let j = i + 1; j < view.stopLabels.length; j += 1) {
      if (overlaps(view.stopLabels[i].rect, view.stopLabels[j].rect)) {
        console.error(
          `${viewport.name}: stop labels ${view.stopLabels[i].name} and ${view.stopLabels[j].name} overlap`,
        );
        failed = true;
      }
    }
  }

  for (const label of view.stopLabels) {
    const edgeOk =
      label.rect.x >= viewport.stopEdge - 0.5 &&
      label.rect.y >= viewport.stopEdge - 0.5 &&
      label.rect.x + label.rect.w <= view.stage.width - viewport.stopEdge + 0.5 &&
      label.rect.y + label.rect.h <= view.stage.height - 8;
    const chromeOk = !hitsChrome(label.rect);
    const gap = label.flag ? rectGap(label.rect, label.flag) : Number.POSITIVE_INFINITY;
    console.log(
      `${viewport.name}: stop ${label.name} attached ${gap.toFixed(1)}px ${edgeOk ? "edge-ok" : "EDGE"} ${chromeOk ? "chrome-clear" : "CHROME"}`,
    );
    if (!(gap <= 4) || !edgeOk || !chromeOk) failed = true;
  }
  await context.close();
}

async function checkCloseChrome(viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await login(page);
  for (let step = 0; step < 36; step += 1) {
    const state = await page.evaluate(async () => {
      const canvas = document.querySelector("canvas");
      const trips = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
      const stop = trips.trips?.[0]?.stops?.[0];
      return {
        distance: canvas.globeSurface.distance(),
        point: stop ? canvas.globeSurface.project(stop.lon, stop.lat) : null,
      };
    });
    if (!state.point || state.distance <= 1.02) break;
    await page.evaluate(
      ({ x, y }) => {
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
      },
      { x: state.point.x, y: state.point.y + 24 },
    );
    await page.waitForTimeout(180);
  }
  await page.waitForTimeout(700);
  const overlapsChrome = await page.evaluate(() => {
    const chrome = [".trip-footnote", ".route-legend", ".interaction-hint", ".control-dock", ".map-attribution"]
      .flatMap((selector) => [...document.querySelectorAll(selector)])
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width >= 1 && box.height >= 1);
    const labels = [...document.querySelectorAll(".flag-label-button, .country-label")].filter((node) => {
      if (!node.classList.contains("country-label")) return true;
      return Number(getComputedStyle(node).opacity) >= 0.4;
    });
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
  if (overlapsChrome.length > 0) {
    console.error(`${viewport.name} close: labels overlap chrome: ${overlapsChrome.join(", ")}`);
    failed = true;
  } else {
    console.log(`${viewport.name} close: visible labels stay clear of chrome`);
  }
  await context.close();
}

async function checkCountryMidSatellite(countryName) {
  const country = atlas.countries.find((entry) => entry.name === countryName);
  if (!country) {
    console.error(`${countryName} is missing from the country atlas`);
    failed = true;
    return;
  }
  const rings = country.polygons.flatMap((polygon) => polygon);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await login(page);
  const satellite = page.getByRole("button", { name: "Satellite View" });
  if (await satellite.isVisible().catch(() => false)) await satellite.click();
  await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteOpacity || "0") > 0.8, null, {
    timeout: 12000,
  }).catch(() => {});
  await wheelOut(page, 2);
  for (let step = 0; step < 8; step += 1) {
    const present = await page.locator(`.country-label[data-country="${countryName}"]`).count();
    if (present > 0) break;
    await wheelOut(page, 1);
  }
  // A close trip can already be in automatic imagery, so the button reads Map View.
  // Zooming out can drop that fade. Force Satellite View again before the halo check.
  const satelliteAgain = page.getByRole("button", { name: "Satellite View" });
  if (await satelliteAgain.isVisible().catch(() => false)) await satelliteAgain.click();
  await page.waitForFunction(() => Number(document.querySelector("canvas").dataset.satelliteOpacity || "0") > 0.8, null, {
    timeout: 12000,
  }).catch(() => {});
  await page.waitForTimeout(500);
  const view = await page.evaluate(({ borderRings, countryName }) => {
    const stage = document.querySelector(".globe-stage").getBoundingClientRect();
    const canvas = document.querySelector("canvas");
    const surface = canvas.globeSurface;
    const label = [...document.querySelectorAll(".country-label")].find(
      (node) => node.getAttribute("data-country") === countryName,
    );
    if (!label || !surface) return null;
    const box = label.getBoundingClientRect();
    const style = getComputedStyle(label);
    const borders = borderRings.map((ring) =>
      ring
        .map(([lon, lat]) => surface.project(lon, lat))
        .filter(Boolean)
        .map((point) => ({ x: point.x - stage.left, y: point.y - stage.top })),
    );
    return {
      span: Number(canvas.dataset.viewSpanKm || "0"),
      opacity: Number(style.opacity),
      background: style.backgroundColor,
      rect: {
        x: box.left - stage.left,
        y: box.top - stage.top,
        w: box.width,
        h: box.height,
      },
      borders,
    };
  }, { borderRings: rings, countryName });
  if (!view) {
    console.error(`desktop: ${countryName} label was missing on the mid satellite view`);
    failed = true;
    await context.close();
    return;
  }
  const background = view.background.match(/rgba?\(([^)]+)\)/);
  const channels = background ? background[1].split(",").map((part) => Number(part.trim())) : [];
  const dark =
    channels.length >= 3 &&
    channels[0] <= 24 &&
    channels[1] <= 24 &&
    channels[2] <= 24 &&
    (channels.length < 4 || channels[3] >= 0.7);
  let clearance = Number.POSITIVE_INFINITY;
  const hitsRect = (x, y) =>
    x >= view.rect.x && x <= view.rect.x + view.rect.w && y >= view.rect.y && y <= view.rect.y + view.rect.h;
  for (const ring of view.borders) {
    for (let i = 1; i < ring.length; i += 1) {
      const a = ring[i - 1];
      const b = ring[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
      for (let step = 0; step <= steps; step += 1) {
        const t = step / steps;
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        if (hitsRect(x, y)) {
          clearance = 0;
          break;
        }
        const cx = Math.min(Math.max(x, view.rect.x), view.rect.x + view.rect.w);
        const cy = Math.min(Math.max(y, view.rect.y), view.rect.y + view.rect.h);
        clearance = Math.min(clearance, Math.hypot(x - cx, y - cy));
      }
    }
  }
  console.log(
    `desktop: ${countryName} mid satellite span ${view.span.toFixed(1)} km, opacity ${view.opacity.toFixed(2)}, halo ${dark ? "dark" : view.background}, border clearance ${clearance.toFixed(1)} px`,
  );
  if (!(view.opacity >= 0.4)) {
    console.error(`desktop: ${countryName} label faded on the mid satellite view`);
    failed = true;
  }
  if (!dark) {
    console.error(`desktop: ${countryName} satellite label backing was ${view.background}`);
    failed = true;
  }
  if (!(clearance >= 8)) {
    console.error(`desktop: ${countryName} label is ${clearance.toFixed(1)} px from the border`);
    failed = true;
  }
  await page.screenshot({
    path: artifactPath(`${countryName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_mid_satellite_halo.png`),
  });
  await context.close();
}

function countryAtPoint(lon, lat) {
  return atlas.countries.find((country) => countryContains(country.name, lon, lat)) ?? null;
}

function polygonKeys(polygon) {
  const keys = new Set();
  for (const ring of polygon) {
    for (const [lon, lat] of ring) keys.add(`${lon.toFixed(4)},${lat.toFixed(4)}`);
  }
  return keys;
}

function sharesBorder(left, right) {
  const [small, large] = left.size < right.size ? [left, right] : [right, left];
  let shared = 0;
  for (const key of small) {
    if (!large.has(key)) continue;
    shared += 1;
    if (shared >= 2) return true;
  }
  return false;
}

function computedNeighbors(route) {
  const routeNames = new Set();
  const routeKeys = [];
  for (const [lon, lat] of route) {
    const country = countryAtPoint(lon, lat);
    if (!country) continue;
    const polygon = country.polygons.find((entry) => {
      if (!entry.length || !pointInRing(lon, lat, entry[0])) return false;
      for (let i = 1; i < entry.length; i += 1) {
        if (pointInRing(lon, lat, entry[i])) return false;
      }
      return true;
    });
    if (!polygon) continue;
    routeNames.add(country.name);
    routeKeys.push(polygonKeys(polygon));
  }
  const neighbors = [];
  for (const country of atlas.countries) {
    if (routeNames.has(country.name)) continue;
    const keys = country.polygons.map((polygon) => polygonKeys(polygon));
    if (routeKeys.some((routeKey) => keys.some((key) => sharesBorder(routeKey, key)))) {
      neighbors.push(country.name);
    }
  }
  return { routeNames: [...routeNames], neighbors: neighbors.sort() };
}

async function checkNeighborLabels() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await login(page);
  await page.waitForTimeout(400);
  const trip = await page.evaluate(async () => {
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    return payload.trips?.[0] ?? null;
  });
  const computed = computedNeighbors(trip?.route ?? []);
  console.log(`computed route countries: ${computed.routeNames.join(", ")}`);
  console.log(`computed neighbors: ${computed.neighbors.join(", ")}`);
  await revealCountryLabels(page);
  for (let step = 0; step < 8; step += 1) {
    const neighborCount = await page.locator(".country-label.is-neighbor").count();
    if (neighborCount > 0) break;
    await wheelOut(page, 1);
  }
  await page.waitForTimeout(400);
  const labels = await readAnchors(page);
  const neighbors = labels.filter((label) => label.role === "neighbor");
  const routes = labels.filter((label) => label.role !== "neighbor");
  console.log(`desktop: route labels ${routes.map((label) => label.name).join(", ") || "none"}`);
  console.log(`desktop: neighbor labels ${neighbors.map((label) => label.name).join(", ") || "none"}`);
  if (computed.neighbors.length === 0) {
    console.error("desktop: neighbor countries were not computed from the route");
    failed = true;
  }
  if (neighbors.length === 0) {
    console.error("desktop: no neighbor country labels were drawn");
    failed = true;
  }
  for (const label of labels) {
    const allowed = label.role === "neighbor" ? computed.neighbors : computed.routeNames;
    if (!allowed.includes(label.name)) {
      console.error(`desktop: ${label.name} is not in the computed ${label.role} set`);
      failed = true;
    }
    if (!countryContains(label.name, label.lon, label.lat)) {
      console.error(`desktop: ${label.name} anchor is outside the country`);
      failed = true;
    }
    const expectedText = label.name === "Czech Republic" ? "Czechia" : label.name;
    if (label.text !== expectedText) {
      console.error(`desktop: ${label.name} label read ${label.text}`);
      failed = true;
    }
  }
  const czech = labels.find((label) => label.name === "Czech Republic");
  if (czech) console.log(`desktop: Czech label reads ${czech.text}`);
  await context.close();

  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  });
  const phonePage = await phone.newPage();
  await login(phonePage);
  await phonePage.waitForTimeout(400);
  const phoneView = await phonePage.evaluate(() => ({
    span: Number(document.querySelector("canvas")?.dataset.viewSpanKm || "0"),
    imagery: document.querySelector(".app-shell")?.classList.contains("is-imagery") || false,
    neighbors: [...document.querySelectorAll(".country-label.is-neighbor")].map((node) => node.getAttribute("data-country")),
    visibleNeighbors: [...document.querySelectorAll(".country-label.is-neighbor")].filter(
      (node) => Number(getComputedStyle(node).opacity) >= 0.4,
    ).length,
    labels: [...document.querySelectorAll(".country-label")].map((node) => {
      const box = node.getBoundingClientRect();
      const stage = document.querySelector(".globe-stage").getBoundingClientRect();
      return {
        name: node.getAttribute("data-country"),
        opacity: Number(getComputedStyle(node).opacity),
        rect: {
          x: box.left - stage.left,
          y: box.top - stage.top,
          w: box.width,
          h: box.height,
        },
      };
    }),
  }));
  console.log(
    `mobile: span ${phoneView.span.toFixed(1)} km, neighbor labels ${phoneView.neighbors.length}, visible ${phoneView.visibleNeighbors}`,
  );
  if (phoneView.imagery) {
    console.error("mobile: default trip view was not Map View");
    failed = true;
  }
  if (phoneView.span > 900 && phoneView.visibleNeighbors > 0) {
    console.error("mobile: neighbor labels stayed visible on the wide trip view");
    failed = true;
  }
  const phoneTrip = await phonePage.evaluate(async () => {
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    return payload.trips?.[0] ?? null;
  });
  const phoneRouteCountries = computedNeighbors(phoneTrip?.route ?? []).routeNames;
  if (phoneRouteCountries.includes("Slovakia")) {
    const slovakia = phoneView.labels.find((label) => label.name === "Slovakia");
    if (!slovakia || slovakia.opacity < 0.4) {
      console.error("mobile: Slovakia label was missing on the default trip view");
      failed = true;
    }
  }
  await revealCountryLabels(phonePage);
  const phoneLabels = await phonePage.evaluate(() =>
    [...document.querySelectorAll(".country-label")].map((node) => {
      const box = node.getBoundingClientRect();
      const stage = document.querySelector(".globe-stage").getBoundingClientRect();
      return {
        name: node.getAttribute("data-country"),
        opacity: Number(getComputedStyle(node).opacity),
        rect: {
          x: box.left - stage.left,
          y: box.top - stage.top,
          w: box.width,
          h: box.height,
        },
      };
    }),
  );
  if (!phoneLabels.some((label) => label.opacity >= 0.4)) {
    console.error("mobile: no country label became visible");
    failed = true;
  }
  for (const label of phoneLabels) {
    if (label.opacity < 0.4) continue;
    const country = atlas.countries.find((entry) => entry.name === label.name);
    if (!country) continue;
    const rings = country.polygons.flatMap((polygon) => polygon);
    const clearance = await phonePage.evaluate(({ borderRings, rect }) => {
      const stage = document.querySelector(".globe-stage").getBoundingClientRect();
      const surface = document.querySelector("canvas").globeSurface;
      let best = Number.POSITIVE_INFINITY;
      const hitsRect = (x, y) => x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
      for (const ring of borderRings) {
        let previous = null;
        for (const [lon, lat] of ring) {
          const point = surface.project(lon, lat);
          if (!point) {
            previous = null;
            continue;
          }
          const current = { x: point.x - stage.left, y: point.y - stage.top };
          if (previous) {
            const steps = Math.max(1, Math.ceil(Math.hypot(current.x - previous.x, current.y - previous.y)));
            for (let step = 0; step <= steps; step += 1) {
              const t = step / steps;
              const x = previous.x + (current.x - previous.x) * t;
              const y = previous.y + (current.y - previous.y) * t;
              if (hitsRect(x, y)) return 0;
              const cx = Math.min(Math.max(x, rect.x), rect.x + rect.w);
              const cy = Math.min(Math.max(y, rect.y), rect.y + rect.h);
              best = Math.min(best, Math.hypot(x - cx, y - cy));
            }
          }
          previous = current;
        }
      }
      return best;
    }, { borderRings: rings, rect: label.rect });
    console.log(`mobile: ${label.name} border clearance ${clearance.toFixed(1)} px`);
    if (!(clearance >= 8)) {
      console.error(`mobile: ${label.name} label is ${clearance.toFixed(1)} px from the border`);
      failed = true;
    }
  }
  const hungary = phoneLabels.find((label) => label.name === "Hungary" && label.opacity >= 0.4);
  if (hungary && phoneTrip?.route?.length) {
    const routeClearance = await phonePage.evaluate(({ route, rect }) => {
      const stage = document.querySelector(".globe-stage").getBoundingClientRect();
      const surface = document.querySelector("canvas").globeSurface;
      let best = Number.POSITIVE_INFINITY;
      let previous = null;
      for (const [lon, lat] of route) {
        const point = surface.project(lon, lat, 1.0025);
        if (!point) {
          previous = null;
          continue;
        }
        const current = { x: point.x - stage.left, y: point.y - stage.top };
        if (previous) {
          const steps = Math.max(1, Math.ceil(Math.hypot(current.x - previous.x, current.y - previous.y)));
          for (let step = 0; step <= steps; step += 1) {
            const t = step / steps;
            const x = previous.x + (current.x - previous.x) * t;
            const y = previous.y + (current.y - previous.y) * t;
            const cx = Math.min(Math.max(x, rect.x), rect.x + rect.w);
            const cy = Math.min(Math.max(y, rect.y), rect.y + rect.h);
            best = Math.min(best, Math.hypot(x - cx, y - cy));
          }
        }
        previous = current;
      }
      return best;
    }, { route: phoneTrip.route, rect: hungary.rect });
    console.log(`mobile: Hungary route clearance ${routeClearance.toFixed(1)} px`);
    if (!(routeClearance >= 12)) {
      console.error(`mobile: Hungary label is ${routeClearance.toFixed(1)} px from the Danube route`);
      failed = true;
    }
  }
  await phonePage.screenshot({ path: artifactPath("phone_map_trip_country_labels.png") });
  await phone.close();
}

async function loginWorld(page) {
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface));
  await page.waitForTimeout(700);
}

async function readWorldLabels(page, limbProbe = null) {
  return page.evaluate((probe) => {
    const canvas = document.querySelector("canvas");
    const stage = document.querySelector(".globe-stage").getBoundingClientRect();
    const disk = {
      x: Number(canvas.dataset.globeCx),
      y: Number(canvas.dataset.globeCy),
      r: Number(canvas.dataset.globeR),
    };
    const nodes = [
      ...document.querySelectorAll(".country-label, .flag-name, .flag-cluster, .flag-cluster-name"),
    ];
    const labels = nodes.map((node) => {
      const box = node.getBoundingClientRect();
      const rect = {
        x: box.left - stage.left,
        y: box.top - stage.top,
        w: box.width,
        h: box.height,
      };
      const corners = [
        [rect.x, rect.y],
        [rect.x + rect.w, rect.y],
        [rect.x, rect.y + rect.h],
        [rect.x + rect.w, rect.y + rect.h],
      ];
      const farthest = Math.max(...corners.map(([x, y]) => Math.hypot(x - disk.x, y - disk.y)));
      return {
        name: node.getAttribute("data-country") || node.getAttribute("data-stop-label") || node.textContent || node.className,
        kind: node.classList.contains("country-label")
          ? "country"
          : node.classList.contains("flag-cluster")
            ? "cluster"
            : "stop",
        opacity: Number(getComputedStyle(node).opacity),
        facing: node.hasAttribute("data-facing") ? Number(node.getAttribute("data-facing")) : null,
        outside: Number.isFinite(disk.r) && farthest > disk.r + 1,
      };
    });
    const limbPoint = probe ? canvas.globeSurface.project(probe.lon, probe.lat) : null;
    return {
      mode: document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode"),
      span: Number(canvas.dataset.viewSpanKm || "0"),
      disk,
      limbPoint: limbPoint ? { x: limbPoint.x - stage.left, y: limbPoint.y - stage.top } : null,
      labels,
      visibleCountries: labels.filter((label) => label.kind === "country" && label.opacity >= 0.4),
    };
  }, limbProbe);
}

async function waitForCameraIdle(page) {
  await page.waitForFunction(() => {
    const surface = document.querySelector("canvas")?.globeSurface;
    return Boolean(surface) && !surface.moving() && !surface.inertia();
  }, null, { timeout: 8000 });
}

async function danubeCenter(page) {
  return page.evaluate(async () => {
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    const route = payload.trips?.[0]?.route ?? [];
    if (route.length < 1) return null;
    const point = route[Math.floor(route.length / 2)];
    return { lon: point[0], lat: point[1] };
  });
}

async function settleRenderedFrame(page) {
  await page.evaluate(async () => {
    const canvas = document.querySelector("canvas");
    canvas?.globeSurface?.drawFrame?.();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForFunction(() => {
    const labels = [...document.querySelectorAll(".country-label")].map((node) => {
      const box = node.getBoundingClientRect();
      return `${node.getAttribute("data-country")}:${box.left.toFixed(1)}:${box.top.toFixed(1)}:${getComputedStyle(node).opacity}`;
    }).join("|");
    const previous = window.__countryLabelSettle;
    window.__countryLabelSettle = labels;
    return Boolean(previous) && previous === labels;
  }, null, { timeout: 4000 }).catch(() => {});
}

async function dragGlobe(page, dx) {
  const box = await page.locator("canvas").boundingBox();
  const y = box.y + box.height * 0.48;
  await page.mouse.move(box.x + box.width * 0.55, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55 + dx, y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(80);
}

async function checkDesktopMidBorders() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await loginWorld(page);
  await waitForCameraIdle(page);
  const danube = await danubeCenter(page);
  if (!danube) {
    console.error("desktop mid: the trip route has no Danube center");
    failed = true;
    await context.close();
    return;
  }
  // 7375.6 km was measured at camera distance 1.890747. Scale that altitude to 7600 km.
  const midDistance = 1 + 0.8907471928445623 * (7600 / 7375.6);
  await page.evaluate(({ lon, lat, distance }) => {
    document.querySelector("canvas").globeSurface.setCamera(lon, lat, distance);
  }, { lon: danube.lon, lat: danube.lat, distance: midDistance });
  await waitForCameraIdle(page);
  const framed = await page.evaluate(() => {
    const surface = document.querySelector("canvas").globeSurface;
    return {
      center: surface.center(),
      distance: surface.distance(),
      moving: surface.moving(),
      span: Number(document.querySelector("canvas").dataset.viewSpanKm || "0"),
    };
  });
  const centerError = Math.hypot(framed.center.lon - danube.lon, framed.center.lat - danube.lat);
  console.log(
    `desktop mid: camera ${framed.center.lat.toFixed(3)}N ${framed.center.lon.toFixed(3)}E, target ${danube.lat.toFixed(3)}N ${danube.lon.toFixed(3)}E, error ${centerError.toFixed(3)} deg, distance ${framed.distance.toFixed(3)}`,
  );
  if (framed.moving || !(centerError <= 0.35)) {
    console.error(
      `desktop mid: camera center ${framed.center.lat.toFixed(3)}N ${framed.center.lon.toFixed(3)}E was not over the Danube`,
    );
    failed = true;
  }
  await settleRenderedFrame(page);
  const span = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
  const labels = await page.evaluate(() =>
    [...document.querySelectorAll(".country-label")]
      .filter((node) => Number(getComputedStyle(node).opacity) >= 0.4)
      .map((node) => {
        const box = node.getBoundingClientRect();
        const stage = document.querySelector(".globe-stage").getBoundingClientRect();
        return {
          name: node.getAttribute("data-country"),
          rect: { x: box.left - stage.left, y: box.top - stage.top, w: box.width, h: box.height },
        };
      }),
  );
  console.log(`desktop mid: span ${span.toFixed(1)} km, visible ${labels.map((label) => label.name).join(", ") || "none"}`);
  if (!(span > 0 && span < 9000)) {
    console.error(`desktop mid: span ${span.toFixed(1)} km was not near 7,600 km`);
    failed = true;
  }
  const germany = labels.find((label) => label.name === "Germany");
  if (!germany) {
    console.error("desktop mid: Germany was missing near 7,600 km");
    failed = true;
  }
  for (const label of labels) {
    const country = atlas.countries.find((entry) => entry.name === label.name);
    if (!country) continue;
    const rings = country.polygons.flatMap((polygon) => polygon);
    const clearance = await page.evaluate(({ borderRings, rect }) => {
      const stage = document.querySelector(".globe-stage").getBoundingClientRect();
      const surface = document.querySelector("canvas").globeSurface;
      let best = Number.POSITIVE_INFINITY;
      const hitsRect = (x, y) => x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
      for (const ring of borderRings) {
        let previous = null;
        for (const [lon, lat] of ring) {
          const point = surface.project(lon, lat, 1.0035);
          if (!point) {
            previous = null;
            continue;
          }
          const current = { x: point.x - stage.left, y: point.y - stage.top };
          if (previous) {
            const steps = Math.max(1, Math.ceil(Math.hypot(current.x - previous.x, current.y - previous.y)));
            for (let step = 0; step <= steps; step += 1) {
              const t = step / steps;
              const x = previous.x + (current.x - previous.x) * t;
              const y = previous.y + (current.y - previous.y) * t;
              if (hitsRect(x, y)) return 0;
              const cx = Math.min(Math.max(x, rect.x), rect.x + rect.w);
              const cy = Math.min(Math.max(y, rect.y), rect.y + rect.h);
              best = Math.min(best, Math.hypot(x - cx, y - cy));
            }
          }
          previous = current;
        }
      }
      return best;
    }, { borderRings: rings, rect: label.rect });
    console.log(`desktop mid: ${label.name} border clearance ${clearance.toFixed(1)} px`);
    if (!(clearance > 0)) {
      console.error(`desktop mid: ${label.name} label crosses its border`);
      failed = true;
    }
  }
  await page.screenshot({ path: artifactPath("desktop_mid_country_labels.png") });
  await context.close();
}

async function checkDesktopWorldLabels() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await loginWorld(page);
  const worldTrip = await page.evaluate(async () => {
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    return payload.trips?.[0] ?? null;
  });
  const worldRoute = computedNeighbors(worldTrip?.route ?? []);
  const focusGermany = worldRoute.routeNames.includes("Germany");
  const focusStop = worldTrip?.stops?.[0];
  const focus = focusGermany
    ? { lon: 9.6126, lat: 51.0408, name: "Germany" }
    : focusStop
      ? { lon: focusStop.lon, lat: focusStop.lat, name: worldRoute.routeNames[0] || focusStop.country }
      : null;
  if (!focus) {
    console.error("desktop world: the trip has no stop to face");
    failed = true;
    await context.close();
    return;
  }
  for (let step = 0; step < 16; step += 1) {
    const view = await page.evaluate((target) => {
      const canvas = document.querySelector("canvas");
      const stage = document.querySelector(".globe-stage").getBoundingClientRect();
      const point = canvas.globeSurface.project(target.lon, target.lat);
      return {
        point,
        cx: Number(canvas.dataset.globeCx),
        cy: Number(canvas.dataset.globeCy),
        stageLeft: stage.left,
        stageTop: stage.top,
      };
    }, focus);
    if (view.point) {
      const dx = view.point.x - view.stageLeft - view.cx;
      const dy = view.point.y - view.stageTop - view.cy;
      if (Math.hypot(dx, dy) < 48) break;
      const box = await page.locator("canvas").boundingBox();
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(
        box.x + box.width * 0.5 - Math.max(-180, Math.min(180, dx)),
        box.y + box.height * 0.5 - Math.max(-120, Math.min(120, dy)),
        { steps: 8 },
      );
      await page.mouse.up();
      await page.waitForTimeout(180);
    } else {
      await dragGlobe(page, -140);
    }
  }
  await settleRenderedFrame(page);
  // World-view names stay on their anchors. A name that overlaps the route or
  // the cluster marker fades under it. A clear route-country name still shows.
  const labels = await page.evaluate(() =>
    [...document.querySelectorAll(".country-label")]
      .filter((node) => Number(getComputedStyle(node).opacity) >= 0.4)
      .map((node) => ({ name: node.getAttribute("data-country"), text: node.textContent })),
  );
  const span = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
  console.log(`desktop world: span ${span.toFixed(1)} km, visible country labels ${labels.map((label) => label.text).join(", ") || "none"}`);
  const focusLabel = await page.evaluate((name) => {
    const node = [...document.querySelectorAll(".country-label")].find(
      (label) => label.getAttribute("data-country") === name,
    );
    if (!node) return null;
    const box = node.getBoundingClientRect();
    const cluster = document.querySelector(".flag-cluster, .flag-pin-button");
    const clusterBox = cluster?.getBoundingClientRect();
    const overlapsCluster = Boolean(
      clusterBox &&
        box.left < clusterBox.right &&
        box.right > clusterBox.left &&
        box.top < clusterBox.bottom &&
        box.bottom > clusterBox.top,
    );
    return {
      opacity: Number(getComputedStyle(node).opacity),
      overlapsCluster,
    };
  }, focus.name);
  if (!focusLabel) {
    console.error(`desktop world: ${focus.name} label was missing from the page`);
    failed = true;
  } else if (focusLabel.opacity < 0.4 && !focusLabel.overlapsCluster) {
    console.error(`desktop world: ${focus.name} faded while clear of the cluster marker`);
    failed = true;
  } else if (focusLabel.opacity < 0.4) {
    console.log(`desktop world: ${focus.name} faded under the cluster marker`);
  }
  const czech = labels.find((label) => label.name === "Czech Republic");
  if (czech && czech.text !== "Czechia") {
    console.error(`desktop world: Czech label read ${czech.text}`);
    failed = true;
  }
  await page.screenshot({ path: artifactPath("desktop_world_country_labels.png") });
  await context.close();
}

async function checkWorldLimbLabels() {
  for (const viewport of [
    { name: "desktop", width: 1440, height: 900, phone: false },
    { name: "phone", width: 390, height: 844, phone: true },
  ]) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: viewport.phone ? 2 : 1,
      hasTouch: viewport.phone,
      isMobile: viewport.phone,
    });
    const page = await context.newPage();
    await loginWorld(page);
    const limbProbe = await page.evaluate(async () => {
      const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
      const stop = payload.trips?.[0]?.stops?.[0];
      return stop ? { lon: stop.lon, lat: stop.lat } : null;
    });
    if (viewport.phone) {
      const world = await readWorldLabels(page, limbProbe);
      console.log(`phone world: span ${world.span.toFixed(1)} km, visible country labels ${world.visibleCountries.length}`);
      if (world.visibleCountries.length !== 0) {
        console.error(`phone world: expected no country labels, found ${world.visibleCountries.map((label) => label.name).join(", ")}`);
        failed = true;
      }
      await page.screenshot({ path: artifactPath("phone_world_no_country_labels.png") });
    }

    let limb = null;
    for (let step = 0; step < 36; step += 1) {
      const view = await readWorldLabels(page, limbProbe);
      const limbPoint = view.limbPoint;
      const nearLimb =
        limbPoint &&
        Number.isFinite(view.disk.r) &&
        Math.hypot(limbPoint.x - view.disk.x, limbPoint.y - view.disk.y) > view.disk.r * 0.78;
      if (nearLimb) {
        limb = view;
        break;
      }
      await dragGlobe(page, step % 2 === 0 ? -90 : 70);
    }
    if (!limb) {
      console.error(`${viewport.name}: could not rotate the world view onto the limb`);
      failed = true;
    } else {
      const bad = limb.labels.filter(
        (label) =>
          label.opacity >= 0.4 &&
          (label.outside || (label.kind === "country" && label.facing !== null && label.facing <= 0.18)),
      );
      console.log(
        `${viewport.name} limb: visible countries ${limb.visibleCountries.length}, labels outside disk or far side ${bad.length}`,
      );
      if (bad.length > 0) {
        console.error(`${viewport.name}: visible labels sit outside the globe or on the far side: ${bad.map((label) => label.name).join(", ")}`);
        failed = true;
      }
      if (!viewport.phone) {
        await page.screenshot({ path: artifactPath("desktop_world_limb_labels.png") });
      }
    }
    await context.close();
  }

  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  });
  const phonePage = await phone.newPage();
  await login(phonePage);
  await phonePage.waitForTimeout(400);
  const tripProbe = await phonePage.evaluate(async () => {
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    const stop = payload.trips?.[0]?.stops?.[0];
    return stop ? { lon: stop.lon, lat: stop.lat } : null;
  });
  let trip = await readWorldLabels(phonePage, tripProbe);
  for (let step = 0; step < 10 && trip.visibleCountries.length === 0 && trip.span < 2500; step += 1) {
    await wheelOut(phonePage, 1);
    trip = await readWorldLabels(phonePage, tripProbe);
  }
  console.log(`phone trip: span ${trip.span.toFixed(1)} km, visible country labels ${trip.visibleCountries.map((label) => label.name).join(", ") || "none"}`);
  if (trip.visibleCountries.length === 0) {
    console.error("phone trip: country labels were missing at trip or mid zoom");
    failed = true;
  }
  await phonePage.screenshot({ path: artifactPath("phone_trip_country_labels.png") });
  await phone.close();
}

for (const viewport of viewports) {
  await checkCloseChrome(viewport);
}
await checkNeighborLabels();
await checkDesktopWorldLabels();
await checkDesktopMidBorders();
await checkWorldLimbLabels();
{
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await login(page);
  await revealCountryLabels(page);
  const names = await page.evaluate(() =>
    [...document.querySelectorAll(".country-label")].map((node) => node.getAttribute("data-country")),
  );
  await context.close();
  const haloCountry = names.includes("Slovakia") ? "Slovakia" : names[0];
  if (!haloCountry) {
    console.error("desktop: no country label was available for the satellite halo check");
    failed = true;
  } else {
    await checkCountryMidSatellite(haloCountry);
  }
}

await browser.close();
if (failed) {
  console.error("A country anchor moved, left its country, or a visible label failed clearance.");
  process.exit(1);
}
console.log("Country anchors stay fixed, neighbor labels sit inside their countries, visible labels stay clear of the route and chrome, and the satellite label keeps a dark halo.");
