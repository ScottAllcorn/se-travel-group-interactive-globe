import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";
import { tripStops } from "./trip-stop.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const artifactDir = process.env.GLOBE_MOBILE_ARTIFACTS || "/opt/cursor/artifacts/phone";

function readPassword() {
  if (process.env.GLOBE_DEMO_PASSWORD) return process.env.GLOBE_DEMO_PASSWORD;
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith("GLOBE_DEMO_PASSWORD="));
  if (!line) throw new Error("GLOBE_DEMO_PASSWORD is not set.");
  return line.slice("GLOBE_DEMO_PASSWORD=".length);
}

const password = readPassword();
const viewports = [
  { name: "390", width: 390, height: 844 },
  { name: "414", width: 414, height: 896 },
  { name: "430", width: 430, height: 932 },
  { name: "360", width: 360, height: 800 },
];

let failed = false;
let checks = 0;
let passed = 0;

function fail(message) {
  failed = true;
  console.error(message);
}

function ok(message) {
  passed += 1;
  console.log(message);
}

function check(condition, message) {
  checks += 1;
  if (condition) ok(message);
  else fail(message);
}

function inside(box, width, height, pad = 0) {
  return (
    box &&
    box.left >= -pad &&
    box.top >= -pad &&
    box.right <= width + pad &&
    box.bottom <= height + pad &&
    box.width > 0 &&
    box.height > 0
  );
}

async function login(page) {
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface));
}

async function flagCloth(page, name) {
  return page.evaluate((stopName) => {
    const button = [...document.querySelectorAll(".flag-pin-button")].find((node) =>
      (node.getAttribute("aria-label") || "").startsWith(stopName),
    );
    const cloth = button?.querySelector(".flag-cloth")?.getBoundingClientRect();
    if (!cloth) return null;
    return { x: cloth.left + cloth.width / 2, y: cloth.top + cloth.height / 2 };
  }, name);
}

mkdirSync(artifactDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
});

for (const viewport of viewports) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await login(page);
  await page.waitForSelector(".vacation-cta", { timeout: 15000 });

  const world = await page.evaluate(() => {
    const header = document.querySelector(".phone-header, .app-header")?.getBoundingClientRect();
    const title = document.querySelector(".app-header h1");
    const badge = document.querySelector(".sample-badge");
    const cta = document.querySelector(".vacation-cta")?.getBoundingClientRect();
    const canvas = document.querySelector("canvas")?.getBoundingClientRect();
    const info = document.querySelector(".phone-fab-info")?.getBoundingClientRect();
    const menu = document.querySelector(".phone-fab-menu")?.getBoundingClientRect();
    const greeting = document.querySelector(".phone-greeting")?.getBoundingClientRect();
    const greetingLine = document.querySelector(".phone-greeting-line")?.textContent || "";
    const greetingSub = document.querySelector(".phone-greeting-sub");
    const greetingSubStyle = greetingSub ? getComputedStyle(greetingSub) : null;
    return {
      phone: document.querySelector(".app-shell")?.getAttribute("data-phone-layout"),
      title: Boolean(title),
      badge: Boolean(badge),
      headerText: document.querySelector(".app-header")?.textContent || "",
      greetingLine,
      greetingSub: greetingSub?.textContent || "",
      greetingItalic: greetingSubStyle?.fontStyle || "",
      greetingTransform: greetingSubStyle?.textTransform || "",
      greetingFont: greetingSubStyle?.fontFamily || "",
      greeting: greeting
        ? { left: greeting.left, right: greeting.right, top: greeting.top, bottom: greeting.bottom, width: greeting.width, height: greeting.height }
        : null,
      cta: cta ? { left: cta.left, right: cta.right, top: cta.top, bottom: cta.bottom, width: cta.width, height: cta.height } : null,
      canvas: canvas
        ? { left: canvas.left, right: canvas.right, top: canvas.top, bottom: canvas.bottom, width: canvas.width, height: canvas.height }
        : null,
    info: info
      ? { left: info.left, right: info.right, top: info.top, bottom: info.bottom, width: info.width, height: info.height }
      : null,
    menu: menu
      ? { left: menu.left, right: menu.right, top: menu.top, bottom: menu.bottom, width: menu.width, height: menu.height }
      : null,
    width: window.innerWidth,
    height: window.innerHeight,
  };
  });

  function overlaps(a, b) {
    if (!a || !b) return false;
    return !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
  }

  check(world.phone === "true", `${viewport.name}: phone layout is active`);
  check(!world.title, `${viewport.name}: header title is omitted`);
  check(!world.badge, `${viewport.name}: sample badge is omitted from the map`);
  check(!/SAMPLE DATA|Interactive Globe/i.test(world.headerText) && !/\bDEMO\b/.test(world.headerText), `${viewport.name}: header has no title, DEMO, or sample marker`);
  check(Boolean(world.cta), `${viewport.name}: Take Me On Vacation stays on the world view`);
  check(/^Good (Morning|Afternoon|Evening), /.test(world.greetingLine), `${viewport.name}: greeting line is ${world.greetingLine || "missing"}`);
  check(world.greetingLine.includes("Demo Client"), `${viewport.name}: greeting uses the display name`);
  check(world.greetingSub === "the world is yours ...", `${viewport.name}: greeting tagline is exact`);
  check(world.greetingItalic === "italic", `${viewport.name}: greeting tagline is italic`);
  check(world.greetingTransform === "none", `${viewport.name}: greeting tagline is not uppercased`);
  check(/Josefin Sans/i.test(world.greetingFont), `${viewport.name}: greeting uses Josefin Sans`);
  check(world.greeting && world.greeting.top >= 0 && world.greeting.right <= world.width + 0.5, `${viewport.name}: greeting stays inside the safe header`);
  check(!overlaps(world.greeting, world.cta), `${viewport.name}: greeting does not overlap Take Me On Vacation`);
  check(!overlaps(world.greeting, world.info) && !overlaps(world.greeting, world.menu), `${viewport.name}: greeting does not overlap the FABs`);
  check(world.canvas && world.canvas.left <= 0.5 && world.canvas.right >= world.width - 0.5, `${viewport.name}: map is edge to edge`);
  check(world.info && world.info.width >= 44 && world.info.height >= 44, `${viewport.name}: info FAB hit target is ${world.info ? `${world.info.width}x${world.info.height}` : "missing"}`);
  check(world.menu && world.menu.width >= 44 && world.menu.height >= 44, `${viewport.name}: menu FAB hit target is ${world.menu ? `${world.menu.width}x${world.menu.height}` : "missing"}`);

  await flyToTrip(page);
  await page.waitForTimeout(700);
  const stops = await tripStops(page);
  const closePairs = [];
  for (let index = 0; index < stops.length - 1; index += 1) {
    const left = stops[index];
    const right = stops[index + 1];
    const gap = Math.hypot((left.lon - right.lon) * 70, (left.lat - right.lat) * 111);
    if (gap < 40) closePairs.push([left.name, right.name]);
  }
  const tapStop = stops[Math.min(2, Math.max(0, stops.length - 1))];
  const tapName = tapStop?.name || "";

  const trip = await page.evaluate(() => {
    const labels = [...document.querySelectorAll(".country-label")].map((node) => {
      const box = node.getBoundingClientRect();
      return {
        name: node.textContent || "",
        opacity: Number(getComputedStyle(node).opacity),
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
      };
    });
    const flags = [...document.querySelectorAll(".flag-pin-button")].map((node) => node.getAttribute("aria-label"));
    const names = [...document.querySelectorAll(".flag-name")].map((node) => node.textContent);
    const toast = document.querySelector(".phone-toast");
    const credit = document.querySelector(".map-attribution")?.textContent || "";
    return {
      labels,
      flags,
      names,
      toast: toast?.textContent || "",
      credit,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  });

  const framing = await page.evaluate(() => {
    const stage = document.querySelector(".globe-stage")?.getBoundingClientRect();
    const fab = document.querySelector(".phone-fab-menu")?.getBoundingClientRect();
    const flags = [...document.querySelectorAll(".flag-pin-button")].map((node) => {
      const cloth = node.querySelector(".flag-cloth")?.getBoundingClientRect();
      const pole = node.querySelector(".flag-pole")?.getBoundingClientRect();
      if (!cloth || !pole) return null;
      return {
        label: node.getAttribute("aria-label") || "",
        left: Math.min(cloth.left, pole.left),
        right: Math.max(cloth.right, pole.right),
        top: Math.min(cloth.top, pole.top),
        bottom: Math.max(cloth.bottom, pole.bottom),
      };
    }).filter(Boolean);
    return { stage, fab, flags, width: window.innerWidth };
  });
  const pad = framing.width * 0.1;
  const leftMost = Math.min(...framing.flags.map((flag) => flag.left));
  const rightMost = Math.max(...framing.flags.map((flag) => flag.right));
  const minPad = Math.min(leftMost, framing.width - rightMost);
  const topMost = Math.min(...framing.flags.map((flag) => flag.top));
  const bottomMost = Math.max(...framing.flags.map((flag) => flag.bottom));
  const usableTop = framing.stage?.top ?? 0;
  const usableBottom = framing.fab?.top ?? framing.stage?.bottom ?? window.innerHeight;
  const routeCenter = (topMost + bottomMost) / 2;
  const usableCenter = (usableTop + usableBottom) / 2;
  check(trip.flags.length >= 7, `${viewport.name}: default trip view shows ${trip.flags.length} flags`);
  check(
    leftMost >= pad - 1 && framing.width - rightMost >= pad - 1 && minPad <= framing.width * 0.13 + 1,
    `${viewport.name}: trip flags keep about 10-12% side padding ${leftMost.toFixed(1)} / ${(framing.width - rightMost).toFixed(1)}`,
  );
  check(
    Math.abs(routeCenter - usableCenter) <= Math.max(36, (usableBottom - usableTop) * 0.12),
    `${viewport.name}: trip flags are centered in the usable map (${routeCenter.toFixed(1)} vs ${usableCenter.toFixed(1)})`,
  );
  check(
    topMost > usableTop + 8 && bottomMost < usableBottom - 4,
    `${viewport.name}: trip flags stay between the header and the FAB row`,
  );
  check(trip.names.length === 0, `${viewport.name}: default trip view hides flag names`);
  check(trip.toast.includes("Use Satellite View For Imagery"), `${viewport.name}: satellite toast is visible`);
  check(trip.credit.includes("OpenStreetMap"), `${viewport.name}: map credit stays on the map`);
  for (const label of trip.labels) {
    const hidden = !(label.opacity >= 0.4);
    check(
      hidden || inside(label, trip.width, trip.height, 0.5),
      hidden
        ? `${viewport.name}: country label ${label.name} is hidden`
        : `${viewport.name}: country label ${label.name} is fully on screen (${label.left.toFixed(1)}-${label.right.toFixed(1)})`,
    );
  }
  const hungary = trip.labels.find((label) => /hungary/i.test(label.name) && label.opacity >= 0.4);
  if (hungary) {
    check(hungary.left >= 0 && hungary.right <= trip.width, `${viewport.name}: HUNGARY is fully visible`);
  } else {
    console.log(`${viewport.name}: HUNGARY label faded for collision or left the view`);
  }

  if (viewport.name === "390") {
    await page.screenshot({ path: `${artifactDir}/390-map-default.png` });
  }

  await page.locator(".phone-fab-menu").tap();
  await page.waitForTimeout(150);
  const menu = await page.evaluate(() => {
    const panel = document.querySelector(".phone-menu");
    const items = [...(panel?.querySelectorAll("button, a") || [])].map((node) => (node.textContent || "").trim());
    const fab = document.querySelector(".phone-fab-menu");
    const box = panel?.getBoundingClientRect();
    return {
      open: Boolean(panel),
      items,
      fabText: fab?.textContent || "",
      box: box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height } : null,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  });
  check(menu.open, `${viewport.name}: menu opens`);
  check(menu.items.includes("Reset View"), `${viewport.name}: menu has Reset View`);
  check(menu.items.includes("Satellite View") || menu.items.includes("Map View"), `${viewport.name}: menu has Satellite View or Map View`);
  check(menu.items.some((item) => item.startsWith("Auto-Rotate")), `${viewport.name}: menu has Auto-Rotate`);
  check(menu.items.includes("Sign Out"), `${viewport.name}: menu has Sign Out`);
  check(menu.fabText.includes("×") || menu.fabText.includes("x"), `${viewport.name}: menu FAB shows an x`);
  check(inside(menu.box, menu.width, menu.height, 0.5), `${viewport.name}: menu panel is fully on screen`);
  if (viewport.name === "390") {
    await page.screenshot({ path: `${artifactDir}/390-map-menu.png` });
  }
  await page.locator(".phone-fab-menu").tap();
  await page.waitForTimeout(150);

  const toastGone = await page
    .waitForFunction(() => !document.querySelector(".phone-toast"), null, { timeout: 4500 })
    .then(() => true)
    .catch(() => false);
  check(toastGone, `${viewport.name}: satellite toast fades after 3 s`);

  for (const [first, second] of closePairs) {
    const a = await flagCloth(page, first);
    const b = await flagCloth(page, second);
    check(Boolean(a && b), `${viewport.name}: ${first} and ${second} are both tappable flags`);
    if (!a || !b) continue;
    await page.touchscreen.tap(a.x, a.y);
    await page.waitForTimeout(200);
    const firstTitle = await page.locator("#stop-sheet-title").innerText().catch(() => "");
    check(firstTitle.includes(first.split(" ")[0]), `${viewport.name}: tapping ${first} opened ${firstTitle || "nothing"}`);
    const firstName = await page.locator(".flag-name").allTextContents();
    check(firstName.some((text) => text.includes(first.split(" ")[0])), `${viewport.name}: tapping ${first} showed its name`);
    if (await page.locator(".stop-sheet-close").isVisible().catch(() => false)) {
      await page.locator(".stop-sheet-close").click();
      await page.waitForTimeout(150);
    }
    await page.touchscreen.tap(b.x, b.y);
    await page.waitForTimeout(200);
    const secondTitle = await page.locator("#stop-sheet-title").innerText().catch(() => "");
    check(secondTitle.includes(second), `${viewport.name}: tapping ${second} opened ${secondTitle || "nothing"}`);
    if (await page.locator(".stop-sheet-close").isVisible().catch(() => false)) {
      await page.locator(".stop-sheet-close").click();
      await page.waitForTimeout(150);
    }
  }

  const vienna = await flagCloth(page, tapName);
  check(Boolean(vienna), `${viewport.name}: ${tapName} flag is tappable`);
  if (vienna) {
    await page.touchscreen.tap(vienna.x, vienna.y);
    await page.waitForTimeout(200);
    const title = await page.locator("#stop-sheet-title").innerText().catch(() => "");
    check(title.includes(tapName), `${viewport.name}: ${tapName} tap opened stop info`);
    const stopVisible = await page.evaluate((stopName) => {
      const flag = [...document.querySelectorAll(".flag-pin-button")].find((node) =>
        (node.getAttribute("aria-label") || "").startsWith(stopName),
      );
      const cloth = flag?.querySelector(".flag-cloth")?.getBoundingClientRect();
      const name = flag?.querySelector(".flag-name")?.getBoundingClientRect();
      const sheetBox = document.querySelector(".stop-sheet")?.getBoundingClientRect();
      if (!cloth || !name || !sheetBox) return false;
      return cloth.bottom <= sheetBox.top - 2 && name.bottom <= sheetBox.top - 2 && name.top >= 0;
    }, tapName);
    check(stopVisible, `${viewport.name}: tapped ${tapName} flag and name stay above the stop sheet`);
    if (await page.locator(".stop-sheet-close").isVisible().catch(() => false)) {
      await page.locator(".stop-sheet-close").click();
      await page.waitForTimeout(150);
    }
  }

  await page.locator(".phone-fab-info").tap();
  await page.waitForTimeout(200);
  const sheet = await page.evaluate(() => {
    const panel = document.querySelector(".map-info-sheet");
    const box = panel?.getBoundingClientRect();
    return {
      title: document.querySelector("#map-info-title")?.textContent || "",
      text: panel?.textContent || "",
      names: [...document.querySelectorAll(".flag-name")].map((node) => node.textContent),
      box: box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height } : null,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  });
  check(sheet.title === "Map Information", `${viewport.name}: info sheet title is Map Information`);
  check(sheet.text.includes("Legend") && sheet.text.includes("Route") && sheet.text.includes("Scenic Sailing"), `${viewport.name}: info sheet has the legend`);
  check(sheet.text.includes("Itinerary and shore excursions"), `${viewport.name}: info sheet has the disclaimer`);
  check(sheet.text.includes("OpenStreetMap"), `${viewport.name}: info sheet has map credits`);
  check(sheet.text.includes("Sample Data"), `${viewport.name}: info sheet keeps a tiny sample-data marker`);
  check(sheet.names.includes(tapName), `${viewport.name}: tapped ${tapName} name stays visible with the info sheet`);
  const visibleAboveSheet = await page.evaluate((stopName) => {
    const flag = [...document.querySelectorAll(".flag-pin-button")].find((node) =>
      (node.getAttribute("aria-label") || "").startsWith(stopName),
    );
    const cloth = flag?.querySelector(".flag-cloth")?.getBoundingClientRect();
    const name = flag?.querySelector(".flag-name")?.getBoundingClientRect();
    const sheetBox = document.querySelector(".map-info-sheet")?.getBoundingClientRect();
    if (!cloth || !name || !sheetBox) return { ok: false, reason: "missing flag, name, or sheet" };
    const clear =
      cloth.bottom <= sheetBox.top - 2 &&
      name.bottom <= sheetBox.top - 2 &&
      cloth.top >= 0 &&
      name.top >= 0 &&
      name.left >= 0 &&
      name.right <= window.innerWidth;
    return {
      ok: clear,
      reason: `cloth ${cloth.top.toFixed(1)}-${cloth.bottom.toFixed(1)}, name ${name.top.toFixed(1)}-${name.bottom.toFixed(1)}, sheet ${sheetBox.top.toFixed(1)}`,
    };
  }, tapName);
  check(visibleAboveSheet.ok, `${viewport.name}: tapped ${tapName} flag and name stay above the info sheet (${visibleAboveSheet.reason})`);
  check(inside(sheet.box, sheet.width, sheet.height, 1), `${viewport.name}: info sheet is fully on screen`);
  if (viewport.name === "390") {
    await page.screenshot({ path: `${artifactDir}/390-map-info-flag.png` });
  }
  await page.locator(".map-info-close").click();
  await page.waitForTimeout(150);

  await page.locator(".phone-fab-menu").tap();
  await page.getByRole("menuitem", { name: "Satellite View" }).tap();
  await page.waitForTimeout(800);
  const satelliteCredit = await page.locator(".map-attribution").innerText();
  check(satelliteCredit.includes("OpenStreetMap"), `${viewport.name}: satellite view keeps OpenStreetMap credit`);
  check(
    satelliteCredit.includes("Powered by Esri") && satelliteCredit.includes("Earthstar Geographics"),
    `${viewport.name}: satellite view keeps Esri attribution`,
  );

  await page.locator(".phone-fab-menu").tap();
  await page.waitForTimeout(150);
  const satMenu = await page.evaluate(() =>
    [...document.querySelectorAll(".phone-menu button, .phone-menu a")].map((node) => (node.textContent || "").trim()),
  );
  check(satMenu.includes("Map View"), `${viewport.name}: satellite menu offers Map View`);
  if (viewport.name === "390") {
    await page.screenshot({ path: `${artifactDir}/390-satellite-menu.png` });
  }
  await page.locator(".phone-fab-menu").tap();
  await page.waitForTimeout(150);
  if (viewport.name === "390") {
    await page.screenshot({ path: `${artifactDir}/390-satellite-default.png` });
  }

  const viennaSat = await flagCloth(page, tapName);
  if (viennaSat) {
    await page.touchscreen.tap(viennaSat.x, viennaSat.y);
    await page.waitForTimeout(200);
    if (await page.locator(".stop-sheet-close").isVisible().catch(() => false)) {
      await page.locator(".stop-sheet-close").click();
      await page.waitForTimeout(150);
    }
  }
  await page.locator(".phone-fab-info").tap();
  await page.waitForTimeout(200);
  const satSheet = await page.locator(".map-info-sheet").innerText();
  check(satSheet.includes("Powered by Esri"), `${viewport.name}: satellite info sheet keeps Esri attribution`);
  if (viewport.name === "390") {
    await page.screenshot({ path: `${artifactDir}/390-satellite-info-flag.png` });
  }

  await context.close();
}

await browser.close();
console.log(`Mobile layout checks: ${passed}/${checks} passed.`);
if (failed) {
  console.error("Mobile layout checks failed.");
  process.exit(1);
}
console.log("Mobile layout checks passed.");
