import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";
import { firstTripStop, projectTripStop } from "./trip-stop.mjs";
import { artifactPath } from "./artifact-path.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const readyTimeout = process.env.GLOBE_LIVE === "1" ? 20000 : 30000;

function readPassword() {
  if (process.env.GLOBE_DEMO_PASSWORD) return process.env.GLOBE_DEMO_PASSWORD;
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_DEMO_PASSWORD="));
  if (!line) throw new Error("GLOBE_DEMO_PASSWORD is not set.");
  return line.slice("GLOBE_DEMO_PASSWORD=".length);
}

function gap(a, b) {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
  return Math.hypot(dx, dy);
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
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: readyTimeout });
  await flyToTrip(page);
  await page.waitForTimeout(500);

  const budapest = await projectTripStop(page, await firstTripStop(page));
  if (budapest) {
    for (let step = 0; step < 12; step += 1) {
      const distance = await page.evaluate(() => document.querySelector("canvas").globeSurface.distance());
      if (distance <= 1.05) break;
      await page.mouse.move(budapest.x, budapest.y);
      await page.mouse.wheel(0, -180);
      await page.waitForTimeout(180);
    }
  }
  await page.waitForTimeout(700);

  const labels = await page.evaluate(() => {
    return [...document.querySelectorAll(".flag-pin-button")].flatMap((node) => {
      const label = node.querySelector(".flag-name");
      if (!label) return [];
      const box = label.getBoundingClientRect();
      const cloth = node.querySelector(".flag-cloth")?.getBoundingClientRect();
      const pole = node.querySelector(".flag-pole")?.getBoundingClientRect();
      if (!cloth || !pole) return [];
      const flag = {
        x: Math.min(cloth.left, pole.left),
        y: Math.min(cloth.top, pole.top),
        w: Math.max(cloth.right, pole.right) - Math.min(cloth.left, pole.left),
        h: Math.max(cloth.bottom, pole.bottom) - Math.min(cloth.top, pole.top),
      };
      return [{
        name: label.textContent,
        label: { x: box.left, y: box.top, w: box.width, h: box.height },
        flag,
      }];
    });
  });

  if (labels.length < 1) fail(`${viewport.name}: close zoom showed no stop labels`);
  for (const label of labels) {
    const distance = gap(label.label, label.flag);
    console.log(`${viewport.name}: ${label.name} is ${distance.toFixed(1)} px from its flag`);
    if (!(distance <= 4)) fail(`${viewport.name}: ${label.name} label is ${distance.toFixed(1)} px from its flag`);
  }
  if (viewport.name === "mobile") {
    await page.screenshot({ path: artifactPath("mobile_budapest_label_attached.png") });
  }
  await context.close();
}

await browser.close();
if (failed) {
  console.error("Stop label attachment checks failed.");
  process.exit(1);
}
console.log("Stop label attachment checks passed.");
