import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const dest = "/cursor/stores/bot/se-travel-group/globe/credentials/initial-logins.txt";
const alphabet =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";

function generatePassword(length = 20) {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

const lines = [
  "# SE Travel Group Interactive Globe initial logins",
  "# Change these passwords after first login.",
  `demo: ${generatePassword(20)}`,
  `scott: ${generatePassword(20)}`,
  `erien: ${generatePassword(20)}`,
  "",
];

await mkdir(path.dirname(dest), { recursive: true });
await writeFile(dest, lines.join("\n"), { mode: 0o600 });
console.log(`wrote credentials file: ${dest}`);
