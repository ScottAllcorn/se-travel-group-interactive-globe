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

for (const viewport of [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
]) {
  for (let load = 1; load <= 20; load += 1) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 2,
      hasTouch: viewport.mobile,
      isMobile: viewport.mobile,
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    try {
      await page.goto(`${baseUrl}/login`, { timeout: 15000 });
      await page.fill("#username", "demo");
      await page.fill("#password", password);
      const started = Date.now();
      await page.click("button[type=submit]");
      await page.waitForSelector('[data-app-ready="true"]', { timeout: 8000 });
      const elapsed = Date.now() - started;
      const readyMark = await page.evaluate(() =>
        performance.getEntriesByName("app-ready").length,
      );
      console.log(`${viewport.name} cold load ${load}: ready in ${elapsed} ms`);
      if (elapsed >= 8000) fail(`${viewport.name} cold load ${load} took ${elapsed} ms`);
      if (!(readyMark > 0)) fail(`${viewport.name} cold load ${load} did not mark app-ready`);
    } catch (error) {
      fail(
        `${viewport.name} cold load ${load} failed: ${
          error instanceof Error ? error.message.split("\n")[0] : error
        }`,
      );
    }
    if (errors.length > 0) {
      fail(`${viewport.name} cold load ${load} console errors: ${errors.join(" | ")}`);
    }
    await context.close();
  }
}

await browser.close();
if (failed) {
  console.error("Cold load checks failed.");
  process.exit(1);
}
console.log("Cold load checks passed.");
