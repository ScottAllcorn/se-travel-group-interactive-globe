import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "./db";
import { hashPassword } from "./passwords";

const LOCAL_CREDENTIALS =
  "/cursor/stores/bot/se-travel-group/globe/credentials/initial-logins.txt";

type SeedAccount = {
  username: string;
  password: string;
  role: "customer" | "admin";
  displayName: string;
};

const ACCOUNT_META: Record<
  string,
  { role: "customer" | "admin"; displayName: string; secretName: string }
> = {
  demo: {
    role: "customer",
    displayName: "Demo Client",
    secretName: "GLOBE_DEMO_PASSWORD",
  },
  scott: {
    role: "admin",
    displayName: "Scott",
    secretName: "GLOBE_SCOTT_PASSWORD",
  },
  erien: {
    role: "admin",
    displayName: "Erien",
    secretName: "GLOBE_ERIEN_PASSWORD",
  },
};

export async function userCount(): Promise<number> {
  const rows = await sql<{ count: string | number }>(
    "select count(*)::int as count from users",
  );
  return Number(rows[0]?.count ?? 0);
}

async function usernameExists(username: string): Promise<boolean> {
  const rows = await sql("select id from users where lower(username) = $1", [
    username,
  ]);
  return Boolean(rows[0]);
}

async function ensureDemoCustomer(): Promise<string> {
  const existing = await sql<{ id: string }>(
    "select id from customers where display_name = $1",
    ["Demo Client"],
  );
  if (existing[0]) return existing[0].id;
  const id = randomUUID();
  await sql("insert into customers (id, display_name) values ($1, $2)", [
    id,
    "Demo Client",
  ]);
  return id;
}

export async function ensureAccount(account: SeedAccount): Promise<boolean> {
  if (await usernameExists(account.username)) {
    return false;
  }
  const customerId =
    account.role === "customer" ? await ensureDemoCustomer() : null;
  await sql(
    `insert into users (id, username, password_hash, role, customer_id, active)
     values ($1, $2, $3, $4, $5, true)`,
    [
      randomUUID(),
      account.username,
      await hashPassword(account.password),
      account.role,
      customerId,
    ],
  );
  return true;
}

export async function seedFromSecrets(): Promise<void> {
  for (const [username, meta] of Object.entries(ACCOUNT_META)) {
    const password = process.env[meta.secretName]?.trim() ?? "";
    if (password.length < 16) continue;
    await ensureAccount({
      username,
      password,
      role: meta.role,
      displayName: meta.displayName,
    });
  }
}

export async function seedFromLocalCredentialsFile(): Promise<void> {
  let text = "";
  try {
    text = await readFile(LOCAL_CREDENTIALS, "utf8");
  } catch {
    return;
  }
  for (const account of parseCredentialLines(text)) {
    await ensureAccount(account);
  }
}

export function parseCredentialLines(text: string): SeedAccount[] {
  const accounts: SeedAccount[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes(":")) continue;
    const idx = line.indexOf(":");
    const username = line.slice(0, idx).trim().toLowerCase();
    const password = line.slice(idx + 1).trim();
    const meta = ACCOUNT_META[username];
    if (!meta || password.length < 16) continue;
    accounts.push({
      username,
      password,
      role: meta.role,
      displayName: meta.displayName,
    });
  }
  return accounts;
}

export async function existingLoginNames(): Promise<string[]> {
  const rows = await sql<{ username: string }>(
    "select username from users where lower(username) in ('demo', 'scott', 'erien') order by username",
  );
  return rows.map((row) => row.username);
}
