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

async function login(page) {
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface));
  await flyToTrip(page);
  await page.waitForTimeout(400);
}

async function canvasPoint(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const rect = canvas.getBoundingClientRect();
    const surface = canvas.globeSurface;
    for (const fy of [0.42, 0.5, 0.34, 0.58]) {
      for (const fx of [0.5, 0.42, 0.58]) {
        const x = rect.left + rect.width * fx;
        const y = rect.top + rect.height * fy;
        const hit = surface.pick(x, y);
        const blocked = document.elementFromPoint(x, y)?.closest("button, a");
        if (hit && !blocked) return { x, y };
      }
    }
    return null;
  });
}

async function altitude(page) {
  const distance = await page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
  return Math.max(distance - 1, 1e-6);
}

async function waitZoomSettle(page) {
  // Zoom easing lasts 160 ms. A slow frame can leave the altitude unchanged
  // for one poll, so the settle waits out the ease before treating a pause as done.
  const started = Date.now();
  await page.waitForTimeout(200);
  let previous = await altitude(page);
  for (let step = 0; step < 16; step += 1) {
    await page.waitForTimeout(50);
    const next = await altitude(page);
    if (Date.now() - started >= 450 && Math.abs(next - previous) < 1e-5) return;
    previous = next;
  }
}

async function wheelAt(page, point, deltaY, options = {}) {
  await page.mouse.move(point.x, point.y);
  await page.evaluate(
    ({ x, y, deltaY: dy, deltaMode, ctrlKey }) => {
      const canvas = document.querySelector("canvas");
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          deltaY: dy,
          deltaMode,
          ctrlKey,
        }),
      );
    },
    {
      x: point.x,
      y: point.y,
      deltaY,
      deltaMode: options.deltaMode ?? 0,
      ctrlKey: Boolean(options.ctrlKey),
    },
  );
  await waitZoomSettle(page);
}

async function resetView(page) {
  const direct = page.getByRole("button", { name: "Reset View" });
  if (await direct.isVisible().catch(() => false)) {
    await direct.click();
  } else {
    const menuFab = page.locator(".phone-fab-menu");
    if (!(await page.locator(".phone-menu").isVisible().catch(() => false))) {
      await menuFab.click();
    }
    await page.getByRole("menuitem", { name: "Reset View" }).click();
  }
  await page.waitForFunction(
    () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "world",
    null,
    { timeout: 4000 },
  );
  await flyToTrip(page);
}

async function dispatchTouch(client, type, points) {
  await client.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: points.map((point) => ({
      x: point.x,
      y: point.y,
      id: point.id,
    })),
  });
}

async function pinchRatio(page, client, mid, fromSpread, toSpread) {
  const left = { x: mid.x - fromSpread, y: mid.y, id: 1 };
  const right = { x: mid.x + fromSpread, y: mid.y, id: 2 };
  await dispatchTouch(client, "touchStart", [left, right]);
  await dispatchTouch(client, "touchMove", [
    { x: mid.x - toSpread, y: mid.y, id: 1 },
    { x: mid.x + toSpread, y: mid.y, id: 2 },
  ]);
  await page.waitForTimeout(80);
  await dispatchTouch(client, "touchEnd", []);
  await page.waitForTimeout(80);
}

const desktop = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});
const page = await desktop.newPage();
await login(page);
await resetView(page);
let point = await canvasPoint(page);
if (point) {
  const beforeSpan = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
  await wheelAt(page, point, -100);
  const afterSpan = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
  const spanDrop = beforeSpan > 0 ? (beforeSpan - afterSpan) / beforeSpan : 0;
  console.log(
    `desktop: overview notch span ${beforeSpan.toFixed(1)} -> ${afterSpan.toFixed(1)} km (${(spanDrop * 100).toFixed(1)}%)`,
  );
  if (!(beforeSpan > 0)) fail(`desktop: overview span was ${beforeSpan.toFixed(1)} km`);
  if (!(afterSpan < beforeSpan) || spanDrop > 0.25) {
    fail(`desktop: one overview notch changed span ${(spanDrop * 100).toFixed(1)}%`);
  }
  await resetView(page);
  point = await canvasPoint(page);
}
if (!point) {
  fail("desktop: no globe point for zoom");
} else {
  for (let step = 0; step < 36; step += 1) {
    const current = await altitude(page);
    if (current >= 1.05) break;
    await wheelAt(page, point, 100);
  }
  const farAltitude = await altitude(page);
  const percents = [];
  for (let step = 0; step < 40; step += 1) {
    const before = await altitude(page);
    await wheelAt(page, point, -100);
    const after = await altitude(page);
    const percent = (before - after) / before;
    percents.push({ before, after, percent });
    if (after <= 0.014) break;
  }
  console.log(
    `desktop: wheel notch altitude drops ${percents
      .map((entry) => `${(entry.percent * 100).toFixed(1)}% at ${entry.before.toFixed(3)}`)
      .join(", ")}`,
  );
  if (percents.length < 6) fail("desktop: not enough wheel notches to judge the zoom curve");
  for (const entry of percents) {
    if (!(entry.percent > 0)) fail(`desktop: wheel notch did not reduce altitude from ${entry.before}`);
    if (entry.percent > 0.26) {
      fail(`desktop: wheel notch changed altitude ${(entry.percent * 100).toFixed(1)}%`);
    }
  }
  for (let i = 1; i < percents.length; i += 1) {
    if (percents[i].percent > percents[i - 1].percent + 0.004) {
      fail(
        `desktop: wheel notch percent rose from ${(percents[i - 1].percent * 100).toFixed(1)}% to ${(percents[i].percent * 100).toFixed(1)}%`,
      );
    }
  }
  if (percents[0] && percents[0].before >= 0.08 && (percents[0].percent < 0.2 || percents[0].percent > 0.25)) {
    fail(`desktop: far wheel notch changed ${(percents[0].percent * 100).toFixed(1)}% of altitude`);
  }
  const close = percents[percents.length - 1];
  if (close && close.after <= 0.03 && close.percent > 0.08) {
    fail(`desktop: close wheel notch still changed ${(close.percent * 100).toFixed(1)}% of altitude`);
  }
  console.log(`desktop: zoomed out to altitude ${farAltitude.toFixed(3)} before the notch series`);

  await resetView(page);
  point = await canvasPoint(page);
  const beforeTrack = await altitude(page);
  await wheelAt(page, point, -10);
  const afterSmall = await altitude(page);
  const smallPercent = (beforeTrack - afterSmall) / beforeTrack;
  await resetView(page);
  point = await canvasPoint(page);
  const beforeNotch = await altitude(page);
  await wheelAt(page, point, -100);
  const afterNotch = await altitude(page);
  const notchPercent = (beforeNotch - afterNotch) / beforeNotch;
  console.log(
    `desktop: trackpad -10px changed altitude ${(smallPercent * 100).toFixed(2)}%, notch ${(notchPercent * 100).toFixed(2)}%`,
  );
  if (!(smallPercent > 0) || !(smallPercent < notchPercent * 0.35)) {
    fail("desktop: small trackpad delta was not a small proportional zoom");
  }
  if (smallPercent > 0.05) {
    fail(`desktop: 10px trackpad delta changed altitude ${(smallPercent * 100).toFixed(1)}%`);
  }

  await resetView(page);
  point = await canvasPoint(page);
  const beforeLine = await altitude(page);
  await wheelAt(page, point, -3, { deltaMode: 1 });
  const afterLine = await altitude(page);
  const linePercent = (beforeLine - afterLine) / beforeLine;
  console.log(`desktop: line-mode notch changed altitude ${(linePercent * 100).toFixed(2)}%`);
  if (!(linePercent > 0) || linePercent > 0.16) {
    fail("desktop: line-mode wheel delta was not normalized");
  }

  await resetView(page);
  point = await canvasPoint(page);
  const beforePinchWheel = await altitude(page);
  await wheelAt(page, point, -12, { ctrlKey: true });
  const afterPinchWheel = await altitude(page);
  const ctrlPercent = (beforePinchWheel - afterPinchWheel) / beforePinchWheel;
  console.log(`desktop: ctrlKey trackpad pinch changed altitude ${(ctrlPercent * 100).toFixed(2)}%`);
  if (!(ctrlPercent > 0) || ctrlPercent > 0.06) {
    fail("desktop: ctrlKey trackpad pinch was not a small proportional zoom");
  }

  await resetView(page);
  point = await canvasPoint(page);
  const tripSpan = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
  let fadeNotch = 0;
  let fullNotch = 0;
  for (let step = 1; step <= 16; step += 1) {
    await wheelAt(page, point, -100);
    const span = await page.evaluate(() => Number(document.querySelector("canvas").dataset.viewSpanKm || "0"));
    if (!fadeNotch && span < 300) fadeNotch = step;
    if (!fullNotch && span <= 150) {
      fullNotch = step;
      break;
    }
  }
  console.log(`desktop: fade started on notch ${fadeNotch}, full imagery on notch ${fullNotch}`);
  if (tripSpan > 600) {
    if (fadeNotch < 6 || fadeNotch > 8) {
      fail(`desktop: satellite fade started on notch ${fadeNotch}`);
    }
    const extra = fullNotch - fadeNotch;
    if (fullNotch === 0 || extra < 4 || extra > 6) {
      fail(`desktop: full imagery took ${extra} notches after the fade started`);
    }
  } else if (fullNotch === 0) {
    fail("desktop: zooming in from the trip view did not reach full satellite imagery");
  }
}
await desktop.close();

const phone = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  hasTouch: true,
});
const phonePage = await phone.newPage();
const client = await phone.newCDPSession(phonePage);
await login(phonePage);
await resetView(phonePage);
const mid = await phonePage.evaluate(() => {
  const canvas = document.querySelector("canvas");
  const rect = canvas.getBoundingClientRect();
  return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.42 };
});
const phonePoint = await canvasPoint(phonePage);
if (!phonePoint || !client) {
  fail("phone: no globe point for pinch curve");
} else {
  for (let step = 0; step < 36; step += 1) {
    if ((await altitude(phonePage)) >= 1.05) break;
    await wheelAt(phonePage, phonePoint, 100);
  }
  const farBefore = await altitude(phonePage);
  await pinchRatio(phonePage, client, mid, 70, 84);
  const farAfter = await altitude(phonePage);
  const farPercent = Math.abs(farAfter - farBefore) / farBefore;
  await resetView(phonePage);
  for (let step = 0; step < 36; step += 1) {
    if ((await altitude(phonePage)) <= 0.03) break;
    await wheelAt(phonePage, phonePoint, -100);
  }
  const closeBefore = await altitude(phonePage);
  await pinchRatio(phonePage, client, mid, 70, 84);
  const closeAfter = await altitude(phonePage);
  const closePercent = Math.abs(closeAfter - closeBefore) / closeBefore;
  console.log(
    `phone: pinch altitude change far ${(farPercent * 100).toFixed(1)}% at ${farBefore.toFixed(3)}, close ${(closePercent * 100).toFixed(1)}% at ${closeBefore.toFixed(3)}`,
  );
  if (!(farPercent > 0.01) || !(closePercent > 0.005)) {
    fail("phone: pinch did not change altitude");
  }
  if (!(closePercent < farPercent - 0.005)) {
    fail("phone: close pinch step was not finer than the far pinch step");
  }
  if (farPercent > 0.2 || closePercent > 0.15) {
    fail("phone: pinch step changed altitude too far in one gesture");
  }
}
await phone.close();

await browser.close();
if (failed) {
  console.error("Globe zoom checks failed.");
  process.exit(1);
}
console.log("Globe zoom checks passed.");
