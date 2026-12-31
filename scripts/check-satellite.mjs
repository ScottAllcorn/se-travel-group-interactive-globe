import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const TILE = "/api/tiles/imagery/4/5/8";

function readSecret(name) {
  if (process.env[name]) return process.env[name];
  try {
    const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
    const line = text.split("\n").find((entry) => entry.startsWith(`${name}=`));
    if (line) return line.slice(name.length + 1);
  } catch {
    // The deploy box keeps login secrets in the environment, not in .dev.vars.
  }
  return "";
}

function requireSecret(name) {
  const value = readSecret(name);
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

async function login(base, username, password) {
  const body = new FormData();
  body.set("username", username);
  body.set("password", password);
  const response = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    body,
    redirect: "manual",
  });
  const cookie = response.headers.get("set-cookie");
  if (!cookie) {
    throw new Error(
      `${username} login at ${base} did not set a session cookie (${response.status} ${response.headers.get("location") || ""})`,
    );
  }
  return cookie.split(";")[0];
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
    server.on("error", reject);
  });
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited ${code}`));
    });
  });
}

async function get(base, path, cookie) {
  const headers = cookie ? { cookie } : {};
  return fetch(`${base}${path}`, { headers, redirect: "manual" });
}

let failed = false;
function fail(message) {
  failed = true;
  console.error(message);
}

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, files);
    else files.push(path);
  }
  return files;
}

const distFiles = walk(new URL("../dist", import.meta.url).pathname).filter((path) =>
  /\.(js|css|html|map)$/.test(path),
);
for (const path of distFiles) {
  const text = readFileSync(path, "utf8");
  if (text.includes("token=")) fail(`client bundle contains token=: ${path}`);
  if (text.includes("satellite-key")) fail(`client bundle still mentions satellite-key: ${path}`);
  if (text.includes("ibasemaps-api.arcgis.com")) fail(`client bundle still loads Esri directly: ${path}`);
}
console.log(`scanned ${distFiles.length} client files for token=`);

const loggedOut = await get(baseUrl, TILE);
console.log(`logged-out tile: ${loggedOut.status}`);
if (loggedOut.status !== 401) fail("logged-out tile proxy should return 401");

const demoCookie = await login(baseUrl, "demo", requireSecret("GLOBE_DEMO_PASSWORD"));
const scottCookie = await login(baseUrl, "scott", requireSecret("GLOBE_SCOTT_PASSWORD"));
const demoMe = await get(baseUrl, "/api/me", demoCookie);
const adminMe = await get(baseUrl, "/api/me", scottCookie);
const demoMeJson = await demoMe.json();
const adminMeJson = await adminMe.json();
console.log(`flag-on /api/me demo satellite=${demoMeJson.satellite} admin satellite=${adminMeJson.satellite}`);
if (demoMeJson.satellite !== true) fail("customer should receive satellite when the flag is on");
if (adminMeJson.satellite !== true) fail("admin should always receive satellite");

const demoTile = await get(baseUrl, TILE, demoCookie);
const adminTile = await get(baseUrl, TILE, scottCookie);
console.log(`flag-on tiles: demo ${demoTile.status} admin ${adminTile.status}`);
if (demoTile.status !== 200) fail("customer tile should return 200 when the flag is on");
if (adminTile.status !== 200) fail("admin tile should return 200");
const demoType = demoTile.headers.get("content-type") || "";
if (!demoType.startsWith("image/")) fail(`customer tile content-type was ${demoType}`);
if ((demoTile.headers.get("cache-control") || "").includes("no-store")) {
  fail("successful tiles should pass through Esri cache headers");
}
const missingKey = await get(baseUrl, "/api/satellite-key", scottCookie);
if (missingKey.status !== 404) fail("/api/satellite-key should return 404");
const badTile = await get(baseUrl, "/api/tiles/imagery/20/0/0", scottCookie);
if (badTile.status !== 400) fail("z above 19 should return 400");

async function waitForLogin(url, timeoutMs = 45000) {
  const start = Date.now();
  let last = "";
  while (Date.now() - start < timeoutMs) {
    try {
      const cookie = await login(url, "demo", requireSecret("GLOBE_DEMO_PASSWORD"));
      if (cookie) return;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`flag-off server did not create a login session at ${url}: ${last}`);
}

let flagOff = null;
let flagOffSecrets = "";
let flagOffUrl = process.env.GLOBE_FLAG_OFF_URL || "";
const flagOffDemoPassword = readSecret("GLOBE_DEMO_PASSWORD");
const flagOffAdminPassword = readSecret("GLOBE_SCOTT_PASSWORD");
if (!flagOffUrl && (!flagOffDemoPassword || !flagOffAdminPassword)) {
  console.log("flag-off skipped: GLOBE_DEMO_PASSWORD or GLOBE_SCOTT_PASSWORD is not set");
} else if (!flagOffUrl) {
  const port = await freePort();
  const persist = mkdtempSync(join(tmpdir(), "globe-flag-off-"));
  flagOffUrl = `http://127.0.0.1:${port}`;
  flagOffSecrets = join(tmpdir(), `globe-flag-off-${port}.vars`);
  const secretLines = [];
  for (const name of ["GLOBE_DEMO_PASSWORD", "GLOBE_SCOTT_PASSWORD", "GLOBE_ERIEN_PASSWORD", "ESRI_API_KEY"]) {
    const value = readSecret(name);
    if (value) secretLines.push(`${name}=${value}`);
  }
  writeFileSync(flagOffSecrets, `${secretLines.join("\n")}\n`, { mode: 0o600 });
  await run("npx", [
    "wrangler",
    "d1",
    "migrations",
    "apply",
    "se-travel-group-globe",
    "--local",
    "--persist-to",
    persist,
    "--force",
  ]);
  flagOff = spawn(
    "npx",
    [
      "wrangler",
      "dev",
      "--local",
      "--persist-to",
      persist,
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--env-file",
      flagOffSecrets,
      "--var",
      "SATELLITE_FOR_CUSTOMERS:false",
    ],
    {
      stdio: "inherit",
      detached: true,
      env: {
        ...process.env,
        GLOBE_DEMO_PASSWORD: flagOffDemoPassword,
        GLOBE_SCOTT_PASSWORD: flagOffAdminPassword,
      },
    },
  );
}
try {
  if (flagOffUrl && flagOffDemoPassword && flagOffAdminPassword) {
  await waitForLogin(flagOffUrl);
  const offDemoCookie = await login(flagOffUrl, "demo", flagOffDemoPassword);
  const offAdminCookie = await login(flagOffUrl, "scott", flagOffAdminPassword);
  const offDemoMe = await (await get(flagOffUrl, "/api/me", offDemoCookie)).json();
  const offAdminMe = await (await get(flagOffUrl, "/api/me", offAdminCookie)).json();
  const offDemoTile = await get(flagOffUrl, TILE, offDemoCookie);
  const offAdminTile = await get(flagOffUrl, TILE, offAdminCookie);
  console.log(
    `flag-off: demo me=${offDemoMe.satellite} tile ${offDemoTile.status}; admin me=${offAdminMe.satellite} tile ${offAdminTile.status}`,
  );
  if (offDemoMe.satellite !== false) fail("customer /api/me should hide satellite when the flag is off");
  if (offDemoTile.status !== 403) fail("customer tile should return 403 when the flag is off");
  if (offAdminMe.satellite !== true) fail("admin should keep satellite when the customer flag is off");
  if (offAdminTile.status !== 200) fail("admin tile should return 200 when the customer flag is off");
  }
} finally {
  if (flagOff?.pid) {
    try {
      process.kill(-flagOff.pid, "SIGTERM");
    } catch {
      flagOff.kill("SIGTERM");
    }
  }
  if (flagOffSecrets) {
    try {
      unlinkSync(flagOffSecrets);
    } catch {
      // The temporary secret file is already gone.
    }
  }
}

const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});
const page = await context.newPage();
const networkUrls = [];
page.on("request", (request) => networkUrls.push(request.url()));
await page.goto(`${baseUrl}/login`);
await page.fill("#username", "demo");
await page.fill("#password", requireSecret("GLOBE_DEMO_PASSWORD"));
await page.click("button[type=submit]");
await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface));
await page.waitForTimeout(400);
if (await page.locator(".satellite-hint").isVisible().catch(() => false)) {
  fail("world view should not show the satellite hint beside the vacation button");
}
if (!(await page.getByRole("button", { name: "Take Me On Vacation" }).isVisible().catch(() => false))) {
  fail("world view should show Take Me On Vacation");
}
await flyToTrip(page);

const toggle = await page.getByRole("button", { name: "Satellite Preview" }).count();
if (toggle !== 0) fail("Satellite Preview toggle should be gone");
const hint = page.locator(".satellite-hint");
if (!(await hint.isVisible().catch(() => false))) fail("overview should show Use Satellite View For Imagery");
if ((await hint.textContent()) !== "Use Satellite View For Imagery") {
  fail("satellite hint text should be Use Satellite View For Imagery");
}
const flag = page.locator(".flag-pin-button").first();
const flagBox = await flag.boundingBox();
if (!flagBox) fail("The first flag was not on screen");
else {
  const beforeFlagZoom = await page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
  await page.mouse.move(flagBox.x + flagBox.width / 2, flagBox.y + flagBox.height / 2);
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(220);
  const afterFlagZoom = await page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
  console.log(`flag wheel distance ${beforeFlagZoom.toFixed(3)} -> ${afterFlagZoom.toFixed(3)}`);
  if (!(afterFlagZoom < beforeFlagZoom - 0.001)) fail("wheel over the first flag did not zoom the globe");
  await page.getByRole("button", { name: "Reset View" }).click();
  await flyToTrip(page);
}

const startStop = await page.evaluate(async () => {
  const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
  return payload.trips?.[0]?.stops?.[0] ?? null;
});
if (!startStop) fail("The trip has no stops");
const budapest = startStop ?? { lon: 0, lat: 0 };
let appeared = false;
for (let step = 0; step < 60; step += 1) {
  const state = await page.evaluate((stop) => {
    const canvas = document.querySelector("canvas");
    return {
      opacity: Number(canvas.dataset.satelliteOpacity || "0"),
      span: Number(canvas.dataset.viewSpanKm || "0"),
      tiles: Number(canvas.dataset.satelliteTiles || "0"),
      point: canvas.globeSurface.project(stop.lon, stop.lat),
      attribution: document.querySelector(".map-attribution")?.textContent || "",
    };
  }, budapest);
  if (state.opacity > 0.05) {
    appeared = true;
    console.log(
      `auto fade: opacity ${state.opacity.toFixed(2)} span ${state.span.toFixed(1)} km tiles ${state.tiles}`,
    );
    if (!state.attribution.includes("OpenStreetMap") || !state.attribution.includes("Esri")) {
      fail("imagery credits should include Esri and OpenStreetMap");
    }
    break;
  }
  const target = state.point;
  if (!target) {
    fail("The first stop left the view before satellite fade");
    break;
  }
  await page.mouse.move(target.x, target.y);
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(180);
}
if (!appeared) fail("normal wheel zoom toward the first stop did not fade imagery in");
if (await hint.isVisible().catch(() => false)) fail("satellite hint should dismiss after the first fade");
await page.waitForTimeout(1200);
const loaded = await page.evaluate(() => Number(document.querySelector("canvas").dataset.satelliteTiles || "0"));
if (!(loaded > 0)) fail("satellite tiles did not load through the proxy");
if (networkUrls.some((url) => url.includes("token="))) fail("a network URL contained token=");
if (networkUrls.some((url) => url.includes("satellite-key"))) fail("the client requested /api/satellite-key");
if (networkUrls.some((url) => url.includes("ibasemaps-api.arcgis.com"))) {
  fail("the client requested Esri directly");
}
if (!networkUrls.some((url) => url.includes("/api/tiles/imagery/"))) {
  fail("the client did not request proxy tiles");
}
console.log(`proxy tile requests: ${networkUrls.filter((url) => url.includes("/api/tiles/imagery/")).length}`);

await context.close();
await browser.close();
if (failed) {
  console.error("Satellite checks failed.");
  process.exit(1);
}
console.log("Satellite checks passed.");
