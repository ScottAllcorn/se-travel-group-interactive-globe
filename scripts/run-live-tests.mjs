import { spawn } from "node:child_process";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const started = Date.now();
const budgetMs = 15 * 60 * 1000;

const steps = [
  ["test:line-segments", ["scripts/check-line-segments.ts"], true],
  ["test:line-width", ["scripts/check-line-width.mjs"], false],
  ["test:flag-clusters", ["scripts/check-flag-clusters.mjs"], false],
  ["test:stop-labels", ["scripts/check-stop-labels.mjs"], false],
  ["test:route-satellite", ["scripts/check-route-satellite.mjs"], false],
  ["test:satellite-seams", ["scripts/check-satellite-seams.mjs"], false],
  ["test:country-labels", ["scripts/check-country-labels.mjs"], false],
  ["test:gestures", ["scripts/check-globe-gestures.mjs"], false],
  ["test:zoom", ["scripts/check-globe-zoom.mjs"], false],
  ["test:zoom-coverage", ["scripts/check-zoom-coverage.mjs"], false],
  ["test:early-vacation", ["scripts/check-early-vacation.mjs"], false],
  ["test:footnote", ["scripts/check-footnote.mjs"], false],
  ["test:view-toggle", ["scripts/check-view-toggle.mjs"], false],
];

function run(command, args, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit", env });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

const results = [];
for (const [name, files, typed] of steps) {
  const elapsed = Date.now() - started;
  if (elapsed > budgetMs) {
    console.error(`Live suite exceeded 15 minutes before ${name}.`);
    results.push({ name, code: 1, skipped: true });
    continue;
  }
  console.log(`\n== ${name} ==`);
  const args = typed ? ["--experimental-strip-types", ...files] : files;
  const code = await run(process.execPath, args, {
    ...process.env,
    GLOBE_BASE_URL: baseUrl,
    GLOBE_LIVE: "1",
  });
  results.push({ name, code, skipped: false });
  if (code !== 0) console.error(`${name} failed.`);
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\nLive suite summary (${seconds}s):`);
for (const result of results) {
  const status = result.skipped ? "SKIP" : result.code === 0 ? "PASS" : "FAIL";
  console.log(`  ${status}  ${result.name}`);
}
const failed = results.some((result) => result.code !== 0);
if (failed) process.exit(1);
if (Date.now() - started > budgetMs) {
  console.error("Live suite exceeded 15 minutes.");
  process.exit(1);
}
