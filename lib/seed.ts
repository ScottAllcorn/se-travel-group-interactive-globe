import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { BOOTSTRAP_ACCOUNTS } from "./bootstrap";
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

type HashedAccount = {
  username: string;
  passwordHash: string;
  role: "customer" | "admin";
  displayName: string;
};

export async function userCount(): Promise<number> {
  const rows = await sql<{ count: string | number }>(
    "select count(*)::int as count from users",
  );
  return Number(rows[0]?.count ?? 0);
}

async function insertHashedAccounts(accounts: HashedAccount[]): Promise<void> {
  if ((await userCount()) > 0) {
    throw new Error("Seed already completed");
  }

  const demoCustomerId = randomUUID();
  await sql(
    "insert into customers (id, display_name) values ($1, $2)",
    [demoCustomerId, "Demo Client"],
  );

  for (const account of accounts) {
    const customerId =
      account.role === "customer" ? demoCustomerId : null;
    await sql(
      `insert into users (id, username, password_hash, role, customer_id, active)
       values ($1, $2, $3, $4, $5, true)`,
      [
        randomUUID(),
        account.username,
        account.passwordHash,
        account.role,
        customerId,
      ],
    );
  }

  await sql(
    `insert into app_meta (key, value) values ('seed_completed', '1')
     on conflict (key) do update set value = excluded.value`,
  );
}

export async function seedAccounts(accounts: SeedAccount[]): Promise<void> {
  const hashed: HashedAccount[] = [];
  for (const account of accounts) {
    hashed.push({
      username: account.username,
      passwordHash: await hashPassword(account.password),
      role: account.role,
      displayName: account.displayName,
    });
  }
  await insertHashedAccounts(hashed);
}

export async function seedBootstrapAccounts(): Promise<boolean> {
  if ((await userCount()) > 0) return false;
  await insertHashedAccounts([...BOOTSTRAP_ACCOUNTS]);
  return true;
}

export async function seedFromLocalCredentialsFile(): Promise<boolean> {
  if ((await userCount()) > 0) return false;
  let text = "";
  try {
    text = await readFile(LOCAL_CREDENTIALS, "utf8");
  } catch {
    return false;
  }
  const accounts = parseCredentialLines(text);
  if (accounts.length === 0) return false;
  await seedAccounts(accounts);
  return true;
}

export function parseCredentialLines(text: string): SeedAccount[] {
  const defaults: Record<string, Omit<SeedAccount, "password" | "username">> = {
    demo: { role: "customer", displayName: "Demo Client" },
    scott: { role: "admin", displayName: "Scott" },
    erien: { role: "admin", displayName: "Erien" },
  };
  const accounts: SeedAccount[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes(":")) continue;
    const idx = line.indexOf(":");
    const username = line.slice(0, idx).trim().toLowerCase();
    const password = line.slice(idx + 1).trim();
    const meta = defaults[username];
    if (!meta || password.length < 16) continue;
    accounts.push({ username, password, ...meta });
  }
  return accounts;
}
