import { readFileSync } from "node:fs";
import { firefox } from "playwright";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";

function readPassword() {
  if (process.env.GLOBE_DEMO_PASSWORD) return process.env.GLOBE_DEMO_PASSWORD;
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_DEMO_PASSWORD="));
  if (!line) throw new Error("GLOBE_DEMO_PASSWORD is not set.");
  return line.slice("GLOBE_DEMO_PASSWORD=".length);
}

const password = readPassword();
let failed = false;

for (let attempt = 1; attempt <= 3; attempt += 1) {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("crash", () => errors.push("page crashed"));
  try {
    await page.goto(`${baseUrl}/login`);
    await page.fill("#username", "demo");
    await page.fill("#password", password);
    await page.click("button[type=submit]");
    await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
    const state = await page.evaluate(() => ({
      ready: document.querySelector("[data-app-ready]")?.getAttribute("data-app-ready"),
      error: document.querySelector(".status-veil.is-error")?.textContent || "",
      span: document.querySelector("canvas")?.dataset.viewSpanKm || "",
    }));
    const memoryError = errors.find((message) =>
      /allocation size overflow|out of memory|invalid array length/i.test(message),
    );
    if (state.ready !== "true" || state.error || memoryError) {
      failed = true;
      console.error(`firefox cold start ${attempt} failed`, state, errors);
    } else {
      console.log(`firefox cold start ${attempt}: ready, span ${state.span} km`);
    }
  } catch (error) {
    failed = true;
    console.error(
      `firefox cold start ${attempt} failed`,
      error instanceof Error ? error.message : error,
      errors,
    );
  }
  await browser.close();
}

if (failed) {
  console.error("Firefox smoke checks failed.");
  process.exit(1);
}
console.log("Firefox smoke checks passed.");
