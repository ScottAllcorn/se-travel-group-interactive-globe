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

async function viewState(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const toggle = [...document.querySelectorAll(".control-button")].find((button) =>
      /Satellite View|Map View/.test(button.textContent || ""),
    );
    return {
      mode: canvas.dataset.imageryMode || "",
      opacity: Number(canvas.dataset.satelliteOpacity || "0"),
      tiles: Number(canvas.dataset.satelliteVisible || "0"),
      span: Number(canvas.dataset.viewSpanKm || "0"),
      label: toggle?.textContent || "",
      hint: document.querySelector(".satellite-hint")?.textContent || "",
    };
  });
}

async function waitForImagery(page, visible) {
  await page.waitForFunction(
    (want) => {
      const canvas = document.querySelector("canvas");
      const opacity = Number(canvas.dataset.satelliteOpacity || "0");
      const tiles = Number(canvas.dataset.satelliteVisible || "0");
      return want ? opacity > 0.8 && tiles > 0 : opacity < 0.05;
    },
    visible,
    { timeout: 20000 },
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

const tileReport = [];

for (const viewport of [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "mobile", width: 390, height: 844, touch: true },
]) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
  });
  const page = await context.newPage();
  const networkUrls = [];
  page.on("request", (request) => networkUrls.push(request.url()));
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface));

  const worldMap = await viewState(page);
  if (worldMap.label !== "Satellite View") fail(`${viewport.name}: world button was ${worldMap.label}`);
  if (worldMap.opacity > 0.05) fail(`${viewport.name}: world auto view was not the map`);
  const toggle = page.getByRole("button", { name: "Satellite View" });
  const box = await toggle.boundingBox();
  if (!box || box.height < 44 || box.width < 44) {
    fail(`${viewport.name}: Satellite View target was ${box ? `${box.width}x${box.height}` : "missing"}`);
  }
  if (viewport.touch) await toggle.tap();
  else await toggle.click();
  await waitForImagery(page, true);
  await page.waitForTimeout(800);
  const worldSat = await viewState(page);
  console.log(`${viewport.name} world satellite: tiles ${worldSat.tiles}, span ${worldSat.span.toFixed(1)} km`);
  tileReport.push({ viewport: viewport.name, view: "world", tiles: worldSat.tiles, span: worldSat.span });
  if (worldSat.label !== "Map View") fail(`${viewport.name}: world satellite button was ${worldSat.label}`);
  if (worldSat.mode !== "satellite") fail(`${viewport.name}: world toggle mode was ${worldSat.mode}`);
  if (worldSat.tiles < 12 || worldSat.tiles > 80) {
    fail(`${viewport.name}: world satellite used ${worldSat.tiles} tiles`);
  }
  if (worldSat.hint) fail(`${viewport.name}: satellite hint stayed after the toggle`);

  await page.getByRole("button", { name: "Reset View" }).click();
  await page.waitForTimeout(400);
  const reset = await viewState(page);
  if (reset.mode !== "auto") fail(`${viewport.name}: Reset View left imagery mode ${reset.mode}`);
  if (reset.opacity > 0.05) fail(`${viewport.name}: Reset View did not return the world map`);
  if (reset.label !== "Satellite View") fail(`${viewport.name}: Reset View button was ${reset.label}`);

  await flyToTrip(page);
  const budapest = await page.evaluate(() =>
    document.querySelector("canvas").globeSurface.project(19.049199, 47.490694),
  );
  for (let step = 0; step < 16; step += 1) {
    const span = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
    if (span >= 1800 && span <= 5200) break;
    if (budapest) await wheelAt(page, budapest, 120);
    await page.waitForTimeout(140);
  }
  const midBefore = await viewState(page);
  const midToggle = page.getByRole("button", { name: midBefore.label === "Map View" ? "Map View" : "Satellite View" });
  if (viewport.touch) await midToggle.tap();
  else await midToggle.click();
  await waitForImagery(page, midBefore.label !== "Map View");
  await page.waitForTimeout(600);
  const midSat = await viewState(page);
  console.log(`${viewport.name} mid satellite: tiles ${midSat.tiles}, span ${midSat.span.toFixed(1)} km, opacity ${midSat.opacity}`);
  tileReport.push({ viewport: viewport.name, view: "mid", tiles: midSat.tiles, span: midSat.span });
  if (!(midSat.opacity > 0.8)) fail(`${viewport.name}: mid zoom toggle did not show satellite`);

  const closePoint = await page.evaluate(() =>
    document.querySelector("canvas").globeSurface.project(19.049199, 47.490694),
  );
  for (let step = 0; step < 28; step += 1) {
    const span = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
    if (span < 160) break;
    if (closePoint) await wheelAt(page, closePoint, -120);
    await page.waitForTimeout(140);
  }
  await page.waitForTimeout(700);
  const closeSat = await viewState(page);
  console.log(`${viewport.name} close satellite: tiles ${closeSat.tiles}, span ${closeSat.span.toFixed(1)} km`);
  tileReport.push({ viewport: viewport.name, view: "close", tiles: closeSat.tiles, span: closeSat.span });
  if (!(closeSat.opacity > 0.8)) fail(`${viewport.name}: manual satellite did not stay on at close zoom`);

  const mapButton = page.getByRole("button", { name: "Map View" });
  if (viewport.touch) await mapButton.tap();
  else await mapButton.click();
  await waitForImagery(page, false);
  const closeMap = await viewState(page);
  if (closeMap.mode !== "map") fail(`${viewport.name}: close toggle mode was ${closeMap.mode}`);
  if (closeMap.opacity > 0.05) fail(`${viewport.name}: manual map choice did not stay wireframe at close zoom`);
  if (closeMap.label !== "Satellite View") fail(`${viewport.name}: close map button was ${closeMap.label}`);

  const html = await page.content();
  if (html.includes("token=") || networkUrls.some((url) => url.includes("token="))) {
    fail(`${viewport.name}: a client URL contained token=`);
  }
  if (networkUrls.some((url) => url.includes("ibasemaps-api.arcgis.com") || url.includes("satellite-key"))) {
    fail(`${viewport.name}: the client requested imagery outside the proxy`);
  }
  await context.close();
}

console.log(JSON.stringify(tileReport, null, 2));
await browser.close();
if (failed) {
  console.error("View toggle checks failed.");
  process.exit(1);
}
console.log("View toggle checks passed.");
