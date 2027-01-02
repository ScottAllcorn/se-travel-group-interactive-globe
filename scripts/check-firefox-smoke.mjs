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

async function waitForServer(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(`${baseUrl}/login`);
      if (response.ok) return;
    } catch {
      // The local Worker is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`globe server did not answer at ${baseUrl}`);
}

const password = readPassword();
let failed = false;

await waitForServer();

for (let attempt = 1; attempt <= 3; attempt += 1) {
  let lastError = "";
  let passed = false;
  for (let trial = 1; trial <= 2 && !passed; trial += 1) {
    const browser = await firefox.launch({ headless: true });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("crash", () => errors.push("page crashed"));
    const started = Date.now();
    try {
      await page.goto(`${baseUrl}/login`, { timeout: 30000 });
      await page.fill("#username", "demo");
      await page.fill("#password", password);
      await page.click("button[type=submit]");
      await page.waitForSelector('[data-app-ready="true"]', { timeout: 60000 });
      await page.waitForFunction(
        () => Boolean(document.querySelector("canvas")?.dataset.viewSpanKm),
        null,
        { timeout: 15000 },
      );
      const state = await page.evaluate(() => ({
        ready: document.querySelector("[data-app-ready]")?.getAttribute("data-app-ready"),
        error: document.querySelector(".status-veil.is-error")?.textContent || "",
        span: document.querySelector("canvas")?.dataset.viewSpanKm || "",
      }));
      const memoryError = errors.find((message) =>
        /allocation size overflow|out of memory|invalid array length/i.test(message),
      );
      if (state.ready !== "true" || state.error || memoryError) {
        lastError = `state ${JSON.stringify(state)} errors ${errors.join(" | ")}`;
      } else {
        passed = true;
        console.log(
          `firefox cold start ${attempt}: ready in ${Date.now() - started} ms, span ${state.span} km`,
        );
      }
    } catch (error) {
      lastError = `${error instanceof Error ? error.message : error} ${errors.join(" | ")}`;
    }
    await browser.close();
    if (!passed && trial === 1) console.error(`firefox cold start ${attempt} retrying: ${lastError}`);
  }
  if (!passed) {
    failed = true;
    console.error(`firefox cold start ${attempt} failed`, lastError);
  }
}

if (failed) {
  console.error("Firefox smoke checks failed.");
  process.exit(1);
}
console.log("Firefox smoke checks passed.");
