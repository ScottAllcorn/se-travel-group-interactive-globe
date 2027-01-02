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
  await page.waitForSelector(".vacation-cta", { timeout: 15000 });
  await flyToTrip(page);
  await page.waitForFunction(() => document.querySelectorAll(".flag-pin-button").length >= 7, null, {
    timeout: 8000,
  });
  await page.waitForTimeout(400);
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
  await login(page);
  const flags = await page.evaluate(() =>
    [...document.querySelectorAll(".flag-pin-button")].map((button) => {
      const cloth = button.querySelector(".flag-cloth").getBoundingClientRect();
      const name = button.querySelector(".flag-name")?.getBoundingClientRect();
      return {
        id: button.getAttribute("data-stop-id"),
        label: button.getAttribute("aria-label"),
        x: cloth.left + cloth.width / 2,
        y: cloth.top + cloth.height / 2,
        nameX: name ? name.left + name.width / 2 : null,
        nameY: name ? name.top + name.height / 2 : null,
        nameText: button.querySelector(".flag-name")?.textContent || "",
      };
    }),
  );
  if (flags.length < 7) fail(`${viewport.name}: expected 7 flags, saw ${flags.length}`);
  for (const flag of flags) {
    if (viewport.touch) await page.touchscreen.tap(flag.x, flag.y);
    else await page.mouse.click(flag.x, flag.y);
    const sheet = page.locator(".stop-sheet");
    const opened = await sheet.isVisible().catch(() => false);
    const title = opened ? await page.locator("#stop-sheet-title").innerText() : "";
    const stopName = (flag.label || "").split(" · ")[0];
    if (!opened || !title.includes(stopName)) {
      fail(`${viewport.name}: tapping ${flag.label} cloth opened ${opened ? title.slice(0, 60) : "nothing"}`);
    } else {
      console.log(`${viewport.name}: ${flag.label} cloth opened that stop`);
    }
    if (opened) {
      await page.locator(".stop-sheet-close").click();
      await page.waitForTimeout(150);
    }
    if (flag.nameX == null || flag.nameY == null) {
      fail(`${viewport.name}: ${flag.label} is missing its attached name`);
      continue;
    }
    if (viewport.touch) await page.touchscreen.tap(flag.nameX, flag.nameY);
    else await page.mouse.click(flag.nameX, flag.nameY);
    const named = await sheet.isVisible().catch(() => false);
    const namedTitle = named ? await page.locator("#stop-sheet-title").innerText() : "";
    if (!named || !namedTitle.includes(stopName)) {
      fail(`${viewport.name}: tapping ${flag.nameText || flag.label} label opened ${named ? namedTitle.slice(0, 60) : "nothing"}`);
    } else {
      console.log(`${viewport.name}: ${flag.nameText} label opened that stop`);
    }
    if (named) {
      await page.locator(".stop-sheet-close").click();
      await page.waitForTimeout(150);
    }
  }
  await context.close();
}

await browser.close();
if (failed) {
  console.error("Flag hit checks failed.");
  process.exit(1);
}
console.log("Flag hit checks passed.");
