import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const MAX_FRAME_MS = 50;
const P95_MS = 20;

function readPassword() {
  if (process.env.GLOBE_DEMO_PASSWORD) return process.env.GLOBE_DEMO_PASSWORD;
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_DEMO_PASSWORD="));
  if (!line) throw new Error("GLOBE_DEMO_PASSWORD is not set.");
  return line.slice("GLOBE_DEMO_PASSWORD=".length);
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function login(page) {
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", readPassword());
  await page.click("button[type=submit]");
  await flyToTrip(page);
}

async function setImagery(page, mode) {
  const button = page.getByRole("button", { name: mode === "satellite" ? "Satellite View" : "Map View" });
  if (await button.isVisible().catch(() => false)) await button.click();
  const ready =
    mode === "satellite"
      ? () => Number(document.querySelector("canvas")?.dataset.satelliteOpacity || "0") > 0.8
      : () => Number(document.querySelector("canvas")?.dataset.satelliteOpacity || "0") < 0.2;
  await page.waitForFunction(ready, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
}

async function record(page, action) {
  await page.evaluate(() => {
    window.__frames = [];
    window.__recording = true;
    let last = performance.now();
    const tick = (now) => {
      if (!window.__recording) return;
      window.__frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await action();
  return page.evaluate(() => {
    window.__recording = false;
    return window.__frames.slice(1);
  });
}

let failed = false;
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

for (const width of [1440, 1024]) {
  for (const imagery of ["map", "satellite"]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 1440 ? 900 : 768 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await login(page);
    await setImagery(page, imagery);

    const dragFrames = await record(page, async () => {
      const box = await page.locator("canvas").boundingBox();
      const x = box.x + box.width * 0.55;
      const y = box.y + box.height * 0.5;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 220, y + 40, { steps: 24 });
      await page.mouse.up();
      await page.waitForTimeout(1500);
    });
    const zoomFrames = await record(page, async () => {
      const box = await page.locator("canvas").boundingBox();
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
      for (let i = 0; i < 6; i += 1) {
        await page.mouse.wheel(0, 180);
        await page.waitForTimeout(40);
      }
      for (let i = 0; i < 6; i += 1) {
        await page.mouse.wheel(0, -180);
        await page.waitForTimeout(40);
      }
      await page.waitForTimeout(250);
    });

    for (const [phase, frames] of [
      ["drag", dragFrames],
      ["zoom", zoomFrames],
    ]) {
      const p95 = percentile(frames, 95);
      const max = frames.length ? Math.max(...frames) : 0;
      const p50 = percentile(frames, 50);
      console.log(
        `${width} ${imagery} ${phase}: frames ${frames.length} p50 ${p50.toFixed(1)} p95 ${p95.toFixed(1)} max ${max.toFixed(1)}`,
      );
      if (!(max <= MAX_FRAME_MS)) {
        console.error(`${width} ${imagery} ${phase}: max frame ${max.toFixed(1)} ms exceeds ${MAX_FRAME_MS} ms`);
        failed = true;
      }
      if (!(p95 < P95_MS)) {
        console.error(`${width} ${imagery} ${phase}: p95 ${p95.toFixed(1)} ms is not under ${P95_MS} ms`);
        failed = true;
      }
    }
    await context.close();
  }
}

await browser.close();
if (failed) {
  console.error("Frame-time checks failed.");
  process.exit(1);
}
console.log("Frame-time checks passed.");
