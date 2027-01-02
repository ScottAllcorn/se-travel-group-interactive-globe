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
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 8000 });
  await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface));
  await page.getByRole("button", { name: "Take Me On Vacation" }).waitFor({ timeout: 8000 });
  await page.waitForTimeout(400);

  const start = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const cta = document.querySelector(".vacation-cta");
    const hint = document.querySelector(".satellite-hint");
    return {
      mode: document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode"),
      distance: canvas.globeSurface.distance(),
      span: Number(canvas.dataset.viewSpanKm || "0"),
      lod: canvas.dataset.lineLod || "",
      cta: cta?.textContent || "",
      hint: Boolean(hint),
    };
  });
  console.log(
    `${viewport.name} world: mode ${start.mode}, distance ${start.distance.toFixed(3)}, span ${start.span.toFixed(1)} km, lod ${start.lod}`,
  );
  if (start.mode !== "world") fail(`${viewport.name}: start mode was ${start.mode}`);
  if (!(start.distance > 3.2)) fail(`${viewport.name}: world camera distance was ${start.distance.toFixed(3)}`);
  if (!(start.span > 2000)) fail(`${viewport.name}: world span was ${start.span.toFixed(1)} km`);
  if (start.cta !== "Take Me On Vacation") fail(`${viewport.name}: vacation button missing`);
  if (start.hint) fail(`${viewport.name}: satellite hint showed beside the vacation button`);

  const flyStarted = Date.now();
  await page.getByRole("button", { name: "Take Me On Vacation" }).click();
  let sawOverflow = false;
  let maxCells = 0;
  while (Date.now() - flyStarted < 8000) {
    const sample = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      return {
        mode: document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") || "",
        overflow: canvas?.dataset.routeOverflow || "0",
        cells: Number(canvas?.dataset.routeCells || "0"),
        hint: Boolean(document.querySelector(".satellite-hint")),
        cta: Boolean(document.querySelector(".vacation-cta")),
      };
    });
    if (sample.overflow === "1") sawOverflow = true;
    if (sample.cells > maxCells) maxCells = sample.cells;
    if (sample.mode === "flying" && sample.hint) {
      fail(`${viewport.name}: satellite hint showed during the fly-in`);
    }
    if (sample.mode === "flying" && sample.cta) {
      fail(`${viewport.name}: vacation button stayed visible during the fly-in`);
    }
    if (sample.mode === "trip") break;
    await page.waitForTimeout(80);
  }
  await flyToTrip(page);
  const tripStops = await page.evaluate(async () => {
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    return payload.trips?.[0]?.stops ?? [];
  });
  const startStop = tripStops[0];
  if (!startStop) fail(`${viewport.name}: the trip has no stops`);
  const flyMs = Date.now() - flyStarted;
  console.log(`${viewport.name} route index: max cells ${maxCells}, overflow ${sawOverflow}`);
  if (sawOverflow) fail(`${viewport.name}: fly-in overflowed the route collision index`);
  if (maxCells > 8192) fail(`${viewport.name}: fly-in route index grew to ${maxCells} cells`);
  const framed = await page.evaluate((stop) => {
    const canvas = document.querySelector("canvas");
    const point = stop ? canvas.globeSurface.project(stop.lon, stop.lat) : null;
    const rect = canvas.getBoundingClientRect();
    return {
      mode: document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode"),
      distance: canvas.globeSurface.distance(),
      span: Number(canvas.dataset.viewSpanKm || "0"),
      cta: Boolean(document.querySelector(".vacation-cta")),
      hint: document.querySelector(".satellite-hint")?.textContent || "",
      startOnScreen: Boolean(
        point &&
          point.x >= rect.left &&
          point.x <= rect.right &&
          point.y >= rect.top &&
          point.y <= rect.bottom,
      ),
      flags: document.querySelectorAll(".flag-pin-button").length,
    };
  }, startStop);
  console.log(
    `${viewport.name} fly-in: ${flyMs} ms, distance ${framed.distance.toFixed(3)}, span ${framed.span.toFixed(1)} km, flags ${framed.flags}`,
  );
  if (flyMs < 2400 || flyMs > 4500) fail(`${viewport.name}: fly-in took ${flyMs} ms`);
  if (framed.mode !== "trip") fail(`${viewport.name}: fly-in ended in ${framed.mode}`);
  const spanMax = viewport.name === "mobile" ? 2200 : 900;
  if (!(framed.span > 400 && framed.span < spanMax)) {
    fail(`${viewport.name}: trip framing span was ${framed.span.toFixed(1)} km`);
  }
  if (!framed.startOnScreen) fail(`${viewport.name}: the first stop was not on screen after fly-in`);
  if (framed.cta) fail(`${viewport.name}: vacation button stayed visible after fly-in`);
  if (framed.hint !== "Use Satellite View For Imagery") {
    fail(`${viewport.name}: satellite hint missing after fly-in`);
  }
  if (framed.flags < tripStops.length) fail(`${viewport.name}: expected ${tripStops.length} flags after fly-in, saw ${framed.flags}`);

  await page.getByRole("button", { name: "Reset View" }).click();
  await page.waitForFunction(
    () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "world",
    null,
    { timeout: 4000 },
  );
  const reset = await page.evaluate(() => ({
    distance: document.querySelector("canvas").globeSurface.distance(),
    cta: document.querySelector(".vacation-cta")?.textContent || "",
    hint: Boolean(document.querySelector(".satellite-hint")),
  }));
  if (!(reset.distance > 3.2)) fail(`${viewport.name}: Reset View did not return to the world camera`);
  if (reset.cta !== "Take Me On Vacation") fail(`${viewport.name}: Reset View did not restore the vacation button`);
  if (reset.hint) fail(`${viewport.name}: satellite hint returned with the vacation button`);

  if (errors.length > 0) fail(`${viewport.name}: ${errors.join(" | ")}`);
  await context.close();
}

{
  const adminPassword = (() => {
    if (process.env.GLOBE_SCOTT_PASSWORD) return process.env.GLOBE_SCOTT_PASSWORD;
    const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
    const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_SCOTT_PASSWORD="));
    if (!line) throw new Error("GLOBE_SCOTT_PASSWORD is not set.");
    return line.slice("GLOBE_SCOTT_PASSWORD=".length);
  })();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "scott");
  await page.fill("#password", adminPassword);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 8000 });
  await page.waitForSelector(".preview-customer select", { timeout: 8000 });
  await page.selectOption(".preview-customer select", "00000000-0000-4000-8000-000000000001");
  await page.getByRole("button", { name: "Take Me On Vacation" }).waitFor({ timeout: 8000 });
  await flyToTrip(page);
  const previewStop = await page.evaluate(async () => {
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    return payload.trips?.[0]?.stops?.[0] ?? null;
  });
  const preview = await page.evaluate((stop) => {
    const canvas = document.querySelector("canvas");
    const point = stop ? canvas.globeSurface.project(stop.lon, stop.lat) : null;
    const rect = canvas.getBoundingClientRect();
    return {
      mode: document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode"),
      startOnScreen: Boolean(
        point &&
          point.x >= rect.left &&
          point.x <= rect.right &&
          point.y >= rect.top &&
          point.y <= rect.bottom,
      ),
      overflow: canvas.dataset.routeOverflow || "0",
    };
  }, previewStop);
  console.log(`admin preview fly-in: mode ${preview.mode}, first stop ${preview.startOnScreen}`);
  if (preview.mode !== "trip") fail(`admin preview fly-in ended in ${preview.mode}`);
  if (!preview.startOnScreen) fail("admin preview fly-in did not reach the first stop");
  if (preview.overflow === "1") fail("admin preview fly-in overflowed the route collision index");
  if (errors.length > 0) fail(`admin preview: ${errors.join(" | ")}`);
  await context.close();
}

await browser.close();
if (failed) {
  console.error("World fly-in checks failed.");
  process.exit(1);
}
console.log("World fly-in checks passed.");
