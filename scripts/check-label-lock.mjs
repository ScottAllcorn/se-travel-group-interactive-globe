import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";
import { artifactPath } from "./artifact-path.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const LIMIT_PX = 2;
const OUTLINE_RADIUS = 1.0035;
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

const viewports = [
  { name: "430x932", width: 430, height: 932, dpr: 3, touch: true, ua: IPHONE_UA },
  { name: "390x844", width: 390, height: 844, dpr: 3, touch: true, ua: IPHONE_UA },
  { name: "1440x900", width: 1440, height: 900, dpr: 1, touch: false },
].filter((viewport) => !process.env.GLOBE_LABEL_LOCK_VIEWPORT || viewport.name === process.env.GLOBE_LABEL_LOCK_VIEWPORT);

const zooms = [
  { name: "trip", wheel: 0 },
  { name: "mid", wheel: 280 },
].filter((zoom) => !process.env.GLOBE_LABEL_LOCK_ZOOM || zoom.name === process.env.GLOBE_LABEL_LOCK_ZOOM);

function readPassword() {
  if (process.env.GLOBE_DEMO_PASSWORD) return process.env.GLOBE_DEMO_PASSWORD;
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_DEMO_PASSWORD="));
  if (!line) throw new Error("GLOBE_DEMO_PASSWORD is not set.");
  return line.slice("GLOBE_DEMO_PASSWORD=".length);
}

let failed = false;
function fail(message) {
  failed = true;
  console.error(message);
}

async function login(page) {
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", readPassword());
  await page.click("button[type=submit]");
  await flyToTrip(page);
  await page.waitForFunction(
    () => [...document.querySelectorAll(".country-label")].some((node) => Number(getComputedStyle(node).opacity) >= 0.35),
    null,
    { timeout: 15000 },
  );
}

async function sampleLabels(page) {
  return page.evaluate((radius) => {
    const canvas = document.querySelector("canvas");
    const project = canvas?.globeSurface?.project;
    const labels = [...document.querySelectorAll(".country-label")]
      .map((node) => {
        const opacity = Number(getComputedStyle(node).opacity);
        if (!(opacity >= 0.35)) return null;
        const box = node.getBoundingClientRect();
        const lon = Number(node.getAttribute("data-lon"));
        const lat = Number(node.getAttribute("data-lat"));
        const projected = project?.(lon, lat, radius);
        const cx = box.left + box.width / 2;
        const cy = box.top + box.height / 2;
        return {
          name: node.getAttribute("data-country") || "",
          lon,
          lat,
          cx,
          cy,
          opacity,
          projected,
          dist: projected ? Math.hypot(cx - projected.x, cy - projected.y) : null,
        };
      })
      .filter(Boolean);
    return {
      distance: canvas?.globeSurface?.distance?.() ?? 0,
      inertia: Boolean(canvas?.globeSurface?.inertia?.()),
      labels,
    };
  }, OUTLINE_RADIUS);
}

async function zoomMid(page) {
  const stage = await page.locator(".globe-stage").boundingBox();
  if (!stage) return;
  await page.mouse.move(stage.x + stage.width * 0.5, stage.y + stage.height * 0.5);
  await page.mouse.wheel(0, 280);
  await page.waitForTimeout(200);
}

async function dragAndSample(page, touch, onFrame) {
  const stage = await page.locator(".globe-stage").boundingBox();
  const start = { x: stage.x + stage.width * 0.58, y: stage.y + stage.height * 0.52 };
  const steps = 10;
  if (touch) {
    const session = await page.context().newCDPSession(page);
    const send = (type, x, y) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 0 }],
      });
    await send("touchStart", start.x, start.y);
    for (let i = 1; i <= steps; i += 1) {
      await send("touchMove", start.x - i * 14, start.y + i * 3);
      await onFrame(`drag-${i}`);
    }
    await send("touchEnd", start.x - steps * 14, start.y + steps * 3);
    await session.detach();
  } else {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i += 1) {
      await page.mouse.move(start.x - i * 14, start.y + i * 3);
      await onFrame(`drag-${i}`);
    }
    await page.mouse.up();
  }
  const settleUntil = Date.now() + 1500;
  let coast = 0;
  while (Date.now() < settleUntil) {
    await page.waitForTimeout(50);
    await onFrame(`settle-${coast}`);
    coast += 1;
  }
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.dpr,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
    userAgent: viewport.ua,
  });
  const page = await context.newPage();
  await login(page);
  const shots = [];

  for (const zoom of zooms) {
    if (zoom.wheel) await zoomMid(page);
    await page.waitForTimeout(250);
    let worst = 0;
    let worstJump = 0;
    let checked = 0;
    const previous = new Map();
    const record = async (phase) => {
      const sample = await sampleLabels(page);
      const seen = new Set();
      for (const label of sample.labels) {
        if (label.dist == null) {
          fail(`${viewport.name} ${zoom.name} ${phase}: ${label.name} had no projected anchor`);
          continue;
        }
        checked += 1;
        worst = Math.max(worst, label.dist);
        if (!(label.dist < LIMIT_PX) && !sample.reported) {
          sample.reported = true;
          fail(
            `${viewport.name} ${zoom.name} ${phase}: ${label.name} is ${label.dist.toFixed(2)} px from its outline-radius anchor`,
          );
        }
        const prior = previous.get(label.name);
        if (phase.startsWith("settle-") && prior) {
          const jump = Math.hypot(label.cx - prior.cx, label.cy - prior.cy);
          const anchorMove = Math.hypot(label.projected.x - prior.projected.x, label.projected.y - prior.projected.y);
          const slip = Math.abs(jump - anchorMove);
          worstJump = Math.max(worstJump, slip);
          if (!(slip < LIMIT_PX)) {
            fail(
              `${viewport.name} ${zoom.name} ${phase}: ${label.name} jumped ${slip.toFixed(2)} px off its fixed anchor`,
            );
          }
        }
        previous.set(label.name, label);
        seen.add(label.name);
      }
      for (const name of [...previous.keys()]) {
        if (!seen.has(name)) previous.delete(name);
      }
      return sample;
    };

    await record("rest");
    shots.push(await page.screenshot({ type: "png" }));
    await dragAndSample(page, viewport.touch, record);
    shots.push(await page.screenshot({ type: "png" }));
    console.log(
      `${viewport.name} ${zoom.name}: worst ${worst.toFixed(2)} px, settle jump ${worstJump.toFixed(2)} px across ${checked} label samples`,
    );
    if (checked === 0) fail(`${viewport.name} ${zoom.name}: no visible country label was measured`);
  }

  if (shots.length >= 2) {
    writeFileSync(artifactPath(`label_lock_${viewport.name}_drag.png`), shots[1]);
  }
  await context.close();
}

const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});
for (const viewport of viewports) {
  await runViewport(browser, viewport);
}
await browser.close();
if (failed) {
  console.error("Country label lock checks failed.");
  process.exit(1);
}
console.log("Country labels stay within 2 px of their fixed anchors during drag and the 1.5 s settle.");
