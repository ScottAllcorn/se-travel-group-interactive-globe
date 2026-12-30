import { readFileSync } from "node:fs";
import { chromium } from "playwright";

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

const viewports = [
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "phone-360", width: 360, height: 800, touch: true },
  { name: "desktop", width: 1440, height: 900, touch: false },
];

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
  await page.waitForTimeout(400);
}

async function canvasPoint(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const rect = canvas.getBoundingClientRect();
    const surface = canvas.globeSurface;
    for (const fy of [0.34, 0.42, 0.5, 0.58, 0.28]) {
      for (const fx of [0.5, 0.38, 0.62, 0.28, 0.72]) {
        const x = rect.left + rect.width * fx;
        const y = rect.top + rect.height * fy;
        const hit = surface.pick(x, y);
        const blocked = document.elementFromPoint(x, y)?.closest("button, a");
        if (hit && !blocked) return { x, y, lon: hit.lon, lat: hit.lat };
      }
    }
    return null;
  });
}

async function zoomClose(page, point) {
  for (let step = 0; step < 48; step += 1) {
    const distance = await page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
    if (distance <= 1.06) break;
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
    }, point);
    await page.waitForTimeout(180);
  }
  await page.waitForTimeout(200);
  return page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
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

async function drag(page, client, touch, start, dx, dy, steps = 8) {
  if (!touch) {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let step = 1; step <= steps; step += 1) {
      await page.mouse.move(start.x + (dx * step) / steps, start.y + (dy * step) / steps);
    }
    await page.mouse.up();
    return;
  }
  await dispatchTouch(client, "touchStart", [{ x: start.x, y: start.y, id: 1 }]);
  for (let step = 1; step <= steps; step += 1) {
    await dispatchTouch(client, "touchMove", [
      { x: start.x + (dx * step) / steps, y: start.y + (dy * step) / steps, id: 1 },
    ]);
  }
  await dispatchTouch(client, "touchEnd", []);
}

for (const viewport of viewports) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
  });
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  await login(page);

  const tapTarget = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll(".flag-label-button, .flag-pin-button")];
    for (const button of buttons) {
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + Math.min(rect.height / 2, 8);
      const top = document.elementFromPoint(x, y);
      if (top === button || button.contains(top)) {
        return { x, y, label: button.getAttribute("aria-label") || button.textContent };
      }
    }
    return null;
  });
  if (tapTarget) {
    if (viewport.touch) await page.touchscreen.tap(tapTarget.x, tapTarget.y);
    else await page.mouse.click(tapTarget.x, tapTarget.y);
  }
  const sheet = page.locator(".stop-sheet");
  if (!tapTarget || !(await sheet.isVisible().catch(() => false))) {
    fail(`${viewport.name}: flag tap did not open the stop sheet`);
  } else {
    console.log(`${viewport.name}: flag tap opened ${tapTarget.label}`);
    await page.locator(".stop-sheet-close").click();
    await page.waitForTimeout(200);
  }

  let start = await canvasPoint(page);
  if (!start) {
    fail(`${viewport.name}: no draggable globe point`);
    await context.close();
    continue;
  }
  const closeDistance = await zoomClose(page, start);
  if (closeDistance > 1.08) {
    fail(`${viewport.name}: close zoom stayed at distance ${closeDistance.toFixed(3)}`);
  }

  start = await canvasPoint(page);
  if (!start) {
    fail(`${viewport.name}: globe point missing after close zoom`);
    await context.close();
    continue;
  }

  if (!viewport.touch) {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let step = 1; step <= 10; step += 1) {
      await page.mouse.move(start.x + step * 5, start.y);
    }
    await page.waitForTimeout(140);
  } else {
    await dispatchTouch(client, "touchStart", [{ x: start.x, y: start.y, id: 1 }]);
    for (let step = 1; step <= 10; step += 1) {
      await dispatchTouch(client, "touchMove", [{ x: start.x + step * 5, y: start.y, id: 1 }]);
    }
    await page.waitForTimeout(140);
  }
  const afterDrag = await page.evaluate(({ lon, lat }) => {
    return document.querySelector("canvas").globeSurface.project(lon, lat);
  }, start);
  if (viewport.touch) await dispatchTouch(client, "touchEnd", []);
  else await page.mouse.up();
  await page.waitForTimeout(280);
  if (!afterDrag) {
    fail(`${viewport.name}: grabbed surface point left the view`);
  } else {
    const moved = Math.hypot(afterDrag.x - start.x, afterDrag.y - start.y);
    const error = Math.abs(moved - 50) / 50;
    const slip = Math.hypot(afterDrag.x - (start.x + 50), afterDrag.y - start.y);
    console.log(
      `${viewport.name}: 50px drag moved surface ${moved.toFixed(1)}px, slip ${slip.toFixed(1)}px, distance ${closeDistance.toFixed(3)}`,
    );
    if (error > 0.1) {
      fail(`${viewport.name}: 50px drag moved the surface ${moved.toFixed(1)}px`);
    }
    if (slip > 5) {
      fail(`${viewport.name}: grabbed point ended ${slip.toFixed(1)}px from the finger`);
    }
  }

  if (viewport.touch) {
    const beforePinch = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      const rect = canvas.getBoundingClientRect();
      const mid = { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.42 };
      const hit = canvas.globeSurface.pick(mid.x, mid.y);
      return {
        mid,
        hit,
        distance: canvas.globeSurface.distance(),
      };
    });
    if (!beforePinch.hit) {
      fail(`${viewport.name}: pinch midpoint missed the globe`);
    } else {
      const left = { x: beforePinch.mid.x - 70, y: beforePinch.mid.y, id: 1 };
      const right = { x: beforePinch.mid.x + 70, y: beforePinch.mid.y, id: 2 };
      await page.evaluate(() => {
        window.__zoomSamples = [];
        const canvas = document.querySelector("canvas");
        const tick = () => {
          window.__zoomSamples.push(canvas.globeSurface.distance());
          window.__zoomRaf = requestAnimationFrame(tick);
        };
        tick();
      });
      await dispatchTouch(client, "touchStart", [left]);
      await dispatchTouch(client, "touchStart", [left, right]);
      await dispatchTouch(client, "touchMove", [
        { x: beforePinch.mid.x - 64, y: beforePinch.mid.y, id: 1 },
        { x: beforePinch.mid.x + 64, y: beforePinch.mid.y, id: 2 },
      ]);
      await page.waitForTimeout(180);
      const smallStep = await page.evaluate(() => {
        cancelAnimationFrame(window.__zoomRaf);
        return window.__zoomSamples ?? [];
      });
      let maxStep = 0;
      for (let i = 1; i < smallStep.length; i += 1) {
        const previous = smallStep[i - 1];
        if (previous > 0) maxStep = Math.max(maxStep, Math.abs(smallStep[i] - previous) / previous);
      }
      console.log(
        `${viewport.name}: small pinch step max frame zoom change ${(maxStep * 100).toFixed(1)}% over ${smallStep.length} frames`,
      );
      if (maxStep > 0.15) {
        fail(`${viewport.name}: small pinch step changed zoom ${(maxStep * 100).toFixed(1)}% in one frame`);
      }
      for (let step = 1; step <= 6; step += 1) {
        const spread = 64 - step * 6;
        await dispatchTouch(client, "touchMove", [
          { x: beforePinch.mid.x - spread, y: beforePinch.mid.y, id: 1 },
          { x: beforePinch.mid.x + spread, y: beforePinch.mid.y, id: 2 },
        ]);
      }
      await dispatchTouch(client, "touchEnd", [{ x: beforePinch.mid.x + 28, y: beforePinch.mid.y, id: 2 }]);
      await dispatchTouch(client, "touchEnd", []);
      await page.waitForTimeout(280);
      const afterPinch = await page.evaluate(({ lon, lat, mid }) => {
        const canvas = document.querySelector("canvas");
        return {
          distance: canvas.globeSurface.distance(),
          projected: canvas.globeSurface.project(lon, lat),
          mid,
        };
      }, { lon: beforePinch.hit.lon, lat: beforePinch.hit.lat, mid: beforePinch.mid });
      const lateral = afterPinch.projected
        ? Math.hypot(afterPinch.projected.x - beforePinch.mid.x, afterPinch.projected.y - beforePinch.mid.y)
        : Number.POSITIVE_INFINITY;
      console.log(
        `${viewport.name}: pinch distance ${beforePinch.distance.toFixed(3)} -> ${afterPinch.distance.toFixed(3)}, lateral ${lateral.toFixed(1)}px`,
      );
      if (!(afterPinch.distance > beforePinch.distance + 0.001)) {
        fail(`${viewport.name}: pinch did not change zoom`);
      }
      if (lateral > 8) {
        fail(`${viewport.name}: pinch jumped ${lateral.toFixed(1)}px sideways`);
      }
    }
  }

  start = await canvasPoint(page);
  if (start) {
    if (viewport.touch) {
      await dispatchTouch(client, "touchStart", [{ x: start.x, y: start.y, id: 1 }]);
      for (let step = 1; step <= 6; step += 1) {
        await dispatchTouch(client, "touchMove", [{ x: start.x + step * 14, y: start.y, id: 1 }]);
      }
      await dispatchTouch(client, "touchEnd", []);
    } else {
      // Drive the desktop flick through CDP so the release velocity stays
      // above the inertia threshold even when close-zoom frames are slow.
      await client.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: start.x,
        y: start.y,
        button: "left",
        buttons: 0,
      });
      await client.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: start.x,
        y: start.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      for (let step = 1; step <= 6; step += 1) {
        await client.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: start.x + step * 14,
          y: start.y,
          button: "left",
          buttons: 1,
        });
        await page.waitForTimeout(16);
      }
      await client.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: start.x + 84,
        y: start.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
    }
    await page.waitForTimeout(30);
    const coasting = await page.evaluate(() => document.querySelector("canvas").globeSurface.inertia());
    if (viewport.touch) {
      await dispatchTouch(client, "touchStart", [{ x: start.x, y: start.y + 24, id: 1 }]);
    } else {
      await page.mouse.move(start.x, start.y + 24);
      await page.mouse.down();
    }
    const stopped = await page.evaluate(() => document.querySelector("canvas").globeSurface.inertia());
    const beforeStop = await page.evaluate(({ lon, lat }) => {
      return document.querySelector("canvas").globeSurface.project(lon, lat);
    }, start);
    await page.waitForTimeout(220);
    const afterStop = await page.evaluate(({ lon, lat }) => {
      return document.querySelector("canvas").globeSurface.project(lon, lat);
    }, start);
    if (viewport.touch) await dispatchTouch(client, "touchEnd", []);
    else await page.mouse.up();
    const drift = beforeStop && afterStop
      ? Math.hypot(afterStop.x - beforeStop.x, afterStop.y - beforeStop.y)
      : Number.POSITIVE_INFINITY;
    console.log(
      `${viewport.name}: inertia before stop ${coasting}, after finger-down ${stopped}, drift ${drift.toFixed(1)}px`,
    );
    if (!coasting) fail(`${viewport.name}: release did not start inertia`);
    if (stopped) fail(`${viewport.name}: finger-down did not cancel inertia`);
    if (drift > 2.5) fail(`${viewport.name}: globe kept moving ${drift.toFixed(1)}px after finger-down`);
  }

  await context.close();
}

await browser.close();
if (failed) {
  console.error("Globe gesture checks failed.");
  process.exit(1);
}
console.log("Globe gesture checks passed.");
