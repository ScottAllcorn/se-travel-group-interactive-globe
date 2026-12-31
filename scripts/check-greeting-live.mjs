import { chromium } from "playwright";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";

function readSecret(name) {
  return process.env[name]?.trim() || "";
}

const accounts = [
  { username: "demo", password: readSecret("GLOBE_DEMO_PASSWORD"), displayName: "Demo Client" },
  { username: "scott", password: readSecret("GLOBE_SCOTT_PASSWORD"), displayName: "Scott" },
  { username: "erien", password: readSecret("GLOBE_ERIEN_PASSWORD"), displayName: "Erien" },
];

if (accounts.some((account) => !account.password)) {
  console.log("Greeting live check skipped: GLOBE_DEMO_PASSWORD, GLOBE_SCOTT_PASSWORD, or GLOBE_ERIEN_PASSWORD is absent.");
  process.exit(0);
}

const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

let failed = false;
function fail(message) {
  failed = true;
  console.error(message);
}

async function signIn(page, account) {
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", account.username);
  await page.fill("#password", account.password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await page.waitForSelector(".session-greeting-line, .phone-greeting-line", { timeout: 15000 });
}

async function greetingText(page) {
  return page.evaluate(() => {
    const line =
      document.querySelector(".phone-greeting-line")?.textContent ||
      document.querySelector(".session-greeting-line")?.textContent ||
      "";
    const tagline =
      document.querySelector(".phone-greeting-sub")?.textContent ||
      document.querySelector(".session-greeting-tagline")?.textContent ||
      "";
    return { line, tagline };
  });
}

async function signOut(page) {
  const phone = await page.locator(".phone-fab-menu").isVisible().catch(() => false);
  if (phone) {
    await page.locator(".phone-fab-menu").click();
    await page.getByRole("menuitem", { name: "Sign Out" }).click();
  } else {
    await page.getByRole("button", { name: "Sign Out" }).click();
  }
  await page.waitForSelector("#username", { timeout: 15000 });
}

const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();

for (const account of accounts) {
  await signIn(page, account);
  const greeting = await greetingText(page);
  const expected = new RegExp(`^Good (Morning|Afternoon|Evening), ${account.displayName}$`);
  if (!expected.test(greeting.line)) {
    fail(`${account.username}: greeting was ${JSON.stringify(greeting.line)}, expected ${account.displayName}`);
  } else {
    console.log(`${account.username}: ${greeting.line}`);
  }
  if (greeting.tagline !== "the world is yours ...") {
    fail(`${account.username}: tagline was ${JSON.stringify(greeting.tagline)}`);
  }
  if (account.username !== "demo" && greeting.line.includes("Demo Client")) {
    fail(`${account.username}: greeting still showed the previewed Demo Client`);
  }
  await signOut(page);
}

await signIn(page, accounts[1]);
let greeting = await greetingText(page);
if (!greeting.line.endsWith(", Scott")) fail(`switch: scott greeting was ${greeting.line}`);
await signOut(page);
await signIn(page, accounts[2]);
greeting = await greetingText(page);
if (!greeting.line.endsWith(", Erien")) fail(`switch: erien greeting was ${greeting.line}`);
if (greeting.line.includes("Scott") || greeting.line.includes("Demo Client")) {
  fail(`switch: erien greeting kept a stale name: ${greeting.line}`);
} else {
  console.log(`switch scott -> erien: ${greeting.line}`);
}
await signOut(page);
await signIn(page, accounts[0]);
greeting = await greetingText(page);
if (!greeting.line.endsWith(", Demo Client")) fail(`switch: demo greeting was ${greeting.line}`);
else console.log(`switch erien -> demo: ${greeting.line}`);

await context.close();
await browser.close();
if (failed) {
  console.error("Greeting live checks failed.");
  process.exit(1);
}
console.log("Greeting live checks passed for demo, scott, and erien.");
