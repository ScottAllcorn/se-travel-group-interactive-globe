import { readFile } from "node:fs/promises";

const credentialsPath =
  "/cursor/stores/bot/se-travel-group/globe/credentials/initial-logins.txt";
const target = process.argv[2];
if (!target) {
  console.error("usage: node scripts/seed-live.mjs <base-url>");
  process.exit(1);
}

const text = await readFile(credentialsPath, "utf8");
const accounts = [];
const meta = {
  demo: { role: "customer", displayName: "Demo Client" },
  scott: { role: "admin", displayName: "Scott" },
  erien: { role: "admin", displayName: "Erien" },
};

for (const raw of text.split(/\r?\n/)) {
  const line = raw.trim();
  if (!line || line.startsWith("#") || !line.includes(":")) continue;
  const idx = line.indexOf(":");
  const username = line.slice(0, idx).trim().toLowerCase();
  const password = line.slice(idx + 1).trim();
  if (!meta[username] || password.length < 16) continue;
  accounts.push({ username, password, ...meta[username] });
}

const response = await fetch(new URL("/api/setup/seed", target), {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ accounts }),
});

console.log(`seed status ${response.status}`);
if (!response.ok && response.status !== 404) {
  process.exit(1);
}
