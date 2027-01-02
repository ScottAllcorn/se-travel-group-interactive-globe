import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
// Real-hardware targets stay documented in docs/itinerary-checklist.md.
// Headless software GL is slower, so this run compares against its own idle frame.
const MAX_IDLE_MULTIPLE = 2.5;
const P95_IDLE_MULTIPLE = 1.5;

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
    window.__tasks = [];
    window.__recording = true;
    let last = performance.now();
    const tick = (now) => {
      if (!window.__recording) return;
      window.__frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.__observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__tasks.push(entry.duration);
    });
    window.__observer.observe({ type: "longtask" });
  });
  await action();
  return page.evaluate(() => {
    window.__recording = false;
    window.__observer?.disconnect();
    return { frames: window.__frames.slice(1), tasks: window.__tasks };
  });
}

let failed = false;

async function measureStartup(browser, label) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", readPassword());
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  const tasks = await page.evaluate(async () => {
    const found = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) found.push(entry.duration);
    });
    observer.observe({ type: "longtask" });
    const canvas = document.querySelector("canvas");
    const mode = document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") || "";
    if (mode !== "trip") {
      canvas?.globeSurface?.flyToTrip?.();
      await new Promise((resolve) => {
        const done = () => {
          if (canvas?.dataset.flyInComplete === "1") resolve();
        };
        canvas?.addEventListener("fly-in-complete", done, { once: true });
        setTimeout(resolve, 20000);
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 15000));
    observer.disconnect();
    return found;
  });
  const over = tasks.filter((duration) => duration > 200);
  const max = tasks.length ? Math.max(...tasks) : 0;
  console.log(
    `${label} startup: longtasks ${tasks.length} over200 ${over.length} max ${max.toFixed(1)} ms`,
  );
  if (over.length > 0) {
    console.error(`${label} startup: ${over.length} long tasks over 200 ms after ready`);
    failed = true;
  }
  await context.close();
}

async function runFrames(browser, label, widths, swiftshader) {
for (const width of widths) {
  for (const imagery of ["map", "satellite"]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 1440 ? 900 : 768 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await login(page);
    await setImagery(page, imagery);

    const idle = await record(page, async () => {
      // Idle no longer redraws a still globe. Sample drawn frames so the
      // drag and zoom ratios still compare against the cost of a render.
      await page.evaluate(async () => {
        const canvas = document.querySelector("canvas");
        const start = performance.now();
        while (performance.now() - start < 1000) {
          canvas?.globeSurface?.drawFrame?.();
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      });
    });
    // Headless software GL idle frames land on 66.7 or 83.3 ms. The idle p95
    // is the frame time this run actually sustains while the globe is still.
    const idleFrame = percentile(idle.frames, 95);
    console.log(`${label} ${width} ${imagery} idle: p95 ${idleFrame.toFixed(1)} ms`);

    const dragSample = await record(page, async () => {
      const box = await page.locator("canvas").boundingBox();
      const x = box.x + box.width * 0.55;
      const y = box.y + box.height * 0.5;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 220, y + 40, { steps: 24 });
      await page.mouse.up();
      await page.waitForTimeout(1500);
    });
    const zoomSample = await record(page, async () => {
      // Playwright's mouse.wheel waits on the driver and adds ~200 ms gaps that
      // the globe itself does not produce. Dispatch the same wheel events the
      // zoom test uses so the frame clock measures the map.
      await page.evaluate(async () => {
        const canvas = document.querySelector("canvas");
        const rect = canvas.getBoundingClientRect();
        const x = rect.left + rect.width * 0.5;
        const y = rect.top + rect.height * 0.5;
        const wheel = (deltaY) => {
          canvas.dispatchEvent(
            new WheelEvent("wheel", {
              bubbles: true,
              cancelable: true,
              clientX: x,
              clientY: y,
              deltaY,
            }),
          );
        };
        for (let i = 0; i < 6; i += 1) {
          wheel(180);
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        for (let i = 0; i < 6; i += 1) {
          wheel(-180);
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        await new Promise((resolve) => setTimeout(resolve, 1600));
      });
    });

    for (const [phase, sample] of [
      ["drag", dragSample],
      ["zoom", zoomSample],
    ]) {
      const frames = sample.frames;
      const p95 = percentile(frames, 95);
      const max = frames.length ? Math.max(...frames) : 0;
      const p50 = percentile(frames, 50);
      console.log(
        `${label} ${width} ${imagery} ${phase}: frames ${frames.length} p50 ${p50.toFixed(1)} p95 ${p95.toFixed(1)} max ${max.toFixed(1)} longtasks ${sample.tasks.length}`,
      );
      if (swiftshader) {
        if (phase === "drag" && !(p50 < 250)) {
          console.error(`${label} ${width} ${imagery} drag: p50 ${p50.toFixed(1)} ms exceeds 250 ms`);
          failed = true;
        }
        if (!(max < 1000)) {
          console.error(`${label} ${width} ${imagery} ${phase}: max frame ${max.toFixed(1)} ms exceeds 1000 ms`);
          failed = true;
        }
        continue;
      }
      if (sample.tasks.length > 0) {
        console.error(`${label} ${width} ${imagery} ${phase}: ${sample.tasks.length} long tasks`);
        failed = true;
      }
      if (!(idleFrame > 0) || !(max <= idleFrame * MAX_IDLE_MULTIPLE)) {
        console.error(
          `${label} ${width} ${imagery} ${phase}: max frame ${max.toFixed(1)} ms exceeds ${MAX_IDLE_MULTIPLE}x idle ${idleFrame.toFixed(1)} ms`,
        );
        failed = true;
      }
      if (!(idleFrame > 0) || !(p95 <= idleFrame * P95_IDLE_MULTIPLE)) {
        console.error(
          `${label} ${width} ${imagery} ${phase}: p95 ${p95.toFixed(1)} ms exceeds ${P95_IDLE_MULTIPLE}x idle ${idleFrame.toFixed(1)} ms`,
        );
        failed = true;
      }
    }
    await context.close();
  }
}
}

const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});
await measureStartup(browser, "standard");
await runFrames(browser, "standard", [1440, 1024], false);
await browser.close();

const swift = await chromium.launch({
  headless: true,
  args: ["--disable-gpu", "--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
});
await runFrames(swift, "swiftshader", [1440], true);
await swift.close();
if (failed) {
  console.error("Frame-time checks failed.");
  process.exit(1);
}
console.log("Frame-time checks passed.");
