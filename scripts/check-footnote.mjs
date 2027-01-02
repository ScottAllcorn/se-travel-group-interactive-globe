import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { flyToTrip } from "./fly-to-trip.mjs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const FOOTNOTE = "Itinerary and shore excursions are subject to change and may vary by departure.";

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
  { name: "1440", width: 1440, height: 900 },
  { name: "1280", width: 1280, height: 720 },
  { name: "1024", width: 1024, height: 640 },
  { name: "390", width: 390, height: 844 },
];

let failed = false;

function overlaps(a, b, pad = 2) {
  return !(
    a.right <= b.left + pad ||
    b.right <= a.left + pad ||
    a.bottom <= b.top + pad ||
    b.bottom <= a.top + pad
  );
}

for (const viewport of viewports) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
    hasTouch: viewport.width <= 760,
    isMobile: viewport.width <= 760,
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`);
  await page.fill("#username", "demo");
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await page.waitForSelector(".trip-footnote", { timeout: 15000 });
  await flyToTrip(page);
  await page.waitForTimeout(400);

  const result = await page.evaluate((expected) => {
    const note = document.querySelector(".trip-footnote");
    const style = getComputedStyle(note);
    const text = note.textContent.trim();
    const words = [...text.matchAll(/\S+/g)];
    const lines = [];
    for (const match of words) {
      const range = document.createRange();
      range.setStart(note.firstChild, match.index);
      range.setEnd(note.firstChild, match.index + match[0].length);
      const box = range.getBoundingClientRect();
      const top = Math.round(box.top);
      const line = lines.find((entry) => Math.abs(entry.top - top) <= 2);
      if (line) line.words.push(match[0]);
      else lines.push({ top, words: [match[0]] });
    }
    const noteBox = note.getBoundingClientRect();
    const legend = document.querySelector(".route-legend")?.getBoundingClientRect();
    const labels = [...document.querySelectorAll(".flag-label-button, .country-label")]
      .filter((node) => Number(getComputedStyle(node).opacity) >= 0.4)
      .map((node) => ({
        name: node.textContent,
        box: node.getBoundingClientRect(),
      }));
    return {
      text,
      expected,
      align: style.textAlign,
      wrap: style.textWrap || style.getPropertyValue("text-wrap"),
      maxWidth: style.maxWidth,
      lines: lines.map((line) => line.words),
      noteBox: { left: noteBox.left, right: noteBox.right, top: noteBox.top, bottom: noteBox.bottom },
      legend: legend
        ? { left: legend.left, right: legend.right, top: legend.top, bottom: legend.bottom }
        : null,
      labels,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  }, FOOTNOTE);

  if (result.text !== FOOTNOTE) {
    console.error(`${viewport.name}: footnote text changed`);
    failed = true;
  }
  if (result.align !== "left" && result.align !== "start") {
    console.error(`${viewport.name}: footnote is ${result.align}, expected left`);
    failed = true;
  }
  if (result.lines.length > 2) {
    console.error(`${viewport.name}: footnote wrapped onto ${result.lines.length} lines`);
    failed = true;
  }
  if (result.lines.length > 1) {
    for (const line of result.lines) {
      if (line.length < 3) {
        console.error(`${viewport.name}: wrapped line has fewer than 3 words: ${line.join(" ")}`);
        failed = true;
      }
    }
  }
  const box = result.noteBox;
  if (box.left < -1 || box.top < -1 || box.right > result.width + 1 || box.bottom > result.height + 1) {
    console.error(`${viewport.name}: footnote is clipped`);
    failed = true;
  }
  if (result.legend && overlaps(box, result.legend)) {
    console.error(`${viewport.name}: footnote overlaps the legend`);
    failed = true;
  }
  for (const label of result.labels) {
    if (overlaps(box, label.box)) {
      console.error(`${viewport.name}: footnote overlaps ${label.name}`);
      failed = true;
    }
  }
  console.log(
    `${viewport.name}: ${result.align}, ${result.lines.length} line(s): ${result.lines.map((line) => line.join(" ")).join(" | ")}`,
  );
  await context.close();
}

await browser.close();
if (failed) {
  console.error("Footnote layout checks failed.");
  process.exit(1);
}
console.log("Footnote stays left-aligned, balanced, and clear of the legend and labels.");
