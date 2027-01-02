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

let failed = false;
function fail(message) {
  failed = true;
  console.error(message);
}

async function framed(page) {
  return page.evaluate(async () => {
    const canvas = document.querySelector("canvas");
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    const stop = payload.trips?.[0]?.stops?.[0];
    const point = stop ? canvas.globeSurface.project(stop.lon, stop.lat) : null;
    const rect = canvas.getBoundingClientRect();
    return {
      mode: document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") || "",
      span: Number(canvas.dataset.viewSpanKm || "0"),
      startOnScreen: Boolean(
        point &&
          point.x >= rect.left &&
          point.x <= rect.right &&
          point.y >= rect.top &&
          point.y <= rect.bottom,
      ),
    };
  });
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "mobile", width: 390, height: 844, touch: true },
]) {
  for (let attempt = 1; attempt <= 10; attempt += 1) {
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
    const readyTimeout = process.env.GLOBE_LIVE === "1" ? 20000 : 20000;
    await page.waitForSelector('[data-app-ready="true"]', { timeout: readyTimeout });
    const cta = page.getByRole("button", { name: "Take Me On Vacation" });
    await cta.waitFor({ state: "visible", timeout: readyTimeout });
    if (viewport.touch) await cta.tap();
    else await cta.click();
    try {
      await page.waitForFunction(
        () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "trip",
        null,
        { timeout: 8000 },
      );
    } catch {
      fail(`${viewport.name} attempt ${attempt}: early vacation click stayed out of trip framing`);
      await context.close();
      continue;
    }
    const state = await framed(page);
    const spanMax = viewport.name === "mobile" ? 2200 : 900;
    if (state.mode !== "trip" || !state.startOnScreen || !(state.span > 400 && state.span < spanMax)) {
      fail(
        `${viewport.name} attempt ${attempt}: framing mode ${state.mode}, span ${state.span.toFixed(1)} km, first stop ${state.startOnScreen}`,
      );
    } else {
      console.log(
        `${viewport.name} attempt ${attempt}: first-stop framing, span ${state.span.toFixed(1)} km`,
      );
    }
    await context.close();
  }
}

await browser.close();
if (failed) {
  console.error("Early vacation checks failed.");
  process.exit(1);
}
console.log("Early vacation checks passed.");
