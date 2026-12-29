import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.VERIFY_BASE_URL ?? "http://127.0.0.1:4173";
const artifactDir = process.env.VERIFY_ARTIFACT_DIR ?? "/opt/cursor/artifacts";
const credentialsPath =
  "/cursor/stores/bot/se-travel-group/globe/credentials/initial-logins.txt";

function loadCreds(text) {
  const creds = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes(":")) continue;
    const idx = line.indexOf(":");
    creds[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return creds;
}

function attachMonitors(page, bucket) {
  page.on("console", (msg) => {
    if (msg.type() === "error") bucket.console.push(msg.text());
  });
  page.on("pageerror", (err) => bucket.page.push(String(err)));
  page.on("requestfailed", (req) => {
    bucket.failed.push(`${req.failure()?.errorText ?? "failed"} ${req.url()}`);
  });
}

async function waitForGlobe(page) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.waitForSelector("canvas.globe-canvas", { timeout: 20000 });
    try {
      await page.waitForFunction(() => !document.querySelector(".status-veil"), null, {
        timeout: 12000,
      });
      return;
    } catch {
      const veil = await page.locator(".status-veil").innerText().catch(() => "");
      if (attempt === 2) {
        throw new Error(`globe did not become ready: ${veil}`);
      }
      await page.reload({ waitUntil: "networkidle" });
    }
  }
}

async function globeShot(page) {
  const box = await page.locator("canvas.globe-canvas").boundingBox();
  if (!box) throw new Error("globe canvas missing");
  return page.screenshot({
    clip: {
      x: Math.max(0, box.x),
      y: Math.max(0, box.y),
      width: Math.min(1024, box.width),
      height: Math.min(640, box.height),
    },
  });
}

const creds = loadCreds(await readFile(credentialsPath, "utf8"));
const browser = await chromium.launch({
  headless: true,
  args: [
    "--ignore-gpu-blocklist",
    "--enable-webgl",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});

const results = {};

{
  const context = await browser.newContext({
    viewport: { width: 1024, height: 640 },
  });
  const page = await context.newPage();
  const bucket = { console: [], page: [], failed: [] };
  attachMonitors(page, bucket);
  const response = await page.goto(`${base}/`, { waitUntil: "networkidle" });
  results.unauth_final_url = page.url();
  results.unauth_status = response?.status() ?? null;
  results.unauth_has_signin = await page.getByRole("heading", { name: "Sign In" }).count();
  results.unauth_has_globe = await page.locator("canvas.globe-canvas").count();
  await page.screenshot({
    path: `${artifactDir}/signin_page.png`,
    clip: { x: 0, y: 0, width: 1024, height: 640 },
  });
  await page.fill("#username", "demo");
  await page.fill("#password", "wrong-password-value");
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle" }),
    page.click('button[type="submit"]'),
  ]);
  results.wrong_password_url = page.url();
  results.wrong_password_error = await page.locator(".form-error").innerText();
  results.signin_console_errors = bucket.console;
  results.signin_page_errors = bucket.page;
  results.signin_failed_requests = bucket.failed;
  await context.close();
}

{
  const context = await browser.newContext({
    viewport: { width: 1024, height: 640 },
  });
  const page = await context.newPage();
  const bucket = { console: [], page: [], failed: [] };
  attachMonitors(page, bucket);
  await page.goto(`${base}/login`, { waitUntil: "networkidle" });
  await page.fill("#username", "demo");
  await page.fill("#password", creds.demo);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle" }),
    page.click('button[type="submit"]'),
  ]);
  await waitForGlobe(page);
  results.demo_url = page.url();
  results.demo_title = await page.locator("h1").innerText();
  results.demo_banner = await page.locator("img.page-banner").count();
  results.demo_signout = await page.getByRole("button", { name: "Sign Out" }).count();
  const before = await globeShot(page);
  const box = await page.locator("canvas.globe-canvas").boundingBox();
  if (!box) throw new Error("globe canvas missing");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 20, {
    steps: 8,
  });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const afterDrag = await globeShot(page);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(500);
  const afterZoom = await globeShot(page);
  results.drag_changed = Buffer.compare(before, afterDrag) !== 0;
  results.zoom_changed = Buffer.compare(afterDrag, afterZoom) !== 0;
  await page.screenshot({
    path: `${artifactDir}/globe_after_login.png`,
    clip: { x: 0, y: 0, width: 1024, height: 640 },
  });
  await page.goto(`${base}/admin`, { waitUntil: "networkidle" });
  results.demo_admin_url = page.url();
  results.demo_admin_has_logins_heading = await page
    .getByRole("heading", { name: "Customer Logins" })
    .count();
  results.demo_console_errors = bucket.console;
  results.demo_page_errors = bucket.page;
  results.demo_failed_requests = bucket.failed;
  await context.close();
}

{
  const context = await browser.newContext({
    viewport: { width: 1024, height: 640 },
  });
  const page = await context.newPage();
  const bucket = { console: [], page: [], failed: [] };
  attachMonitors(page, bucket);
  await page.goto(`${base}/login`, { waitUntil: "networkidle" });
  await page.fill("#username", "scott");
  await page.fill("#password", creds.scott);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle" }),
    page.click('button[type="submit"]'),
  ]);
  await page.goto(`${base}/admin`, { waitUntil: "networkidle" });
  results.scott_admin_url = page.url();
  results.scott_admin_heading = await page
    .getByRole("heading", { name: "Customer Logins" })
    .count();
  await page.screenshot({
    path: `${artifactDir}/admin_page.png`,
    clip: { x: 0, y: 0, width: 1024, height: 640 },
  });

  const testUser = `testlogin${Date.now()}`;
  await page.fill("#username", testUser);
  await page.fill("#displayName", "Test Login");
  await page.click('button:has-text("Add Login")');
  await page.waitForSelector(`text=${testUser}`, { timeout: 10000 });
  results.added_test_login = true;
  const row = page.locator("tr", { hasText: testUser });
  await row.getByRole("button", { name: "Deactivate" }).click();
  await page.waitForTimeout(500);
  results.deactivated_status = await row.locator("td").nth(3).innerText();
  await row.getByRole("button", { name: "Remove" }).click();
  await page.waitForTimeout(500);
  results.removed_test_login = (await page.locator(`text=${testUser}`).count()) === 0;
  results.admin_console_errors = bucket.console;
  results.admin_page_errors = bucket.page;
  results.admin_failed_requests = bucket.failed;
  await context.close();
}

await browser.close();
console.log(JSON.stringify(results, null, 2));
