import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "./db";
import { hashPassword, verifyPassword } from "./passwords";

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

type UserSecretRow = {
  id: string;
  password_hash: string;
  secret_fingerprint: string | null;
};

export async function userCount(): Promise<number> {
  const rows = await sql<{ count: string | number }>(
    "select count(*)::int as count from users",
  );
  return Number(rows[0]?.count ?? 0);
}

function fingerprintSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

async function findUser(username: string): Promise<UserSecretRow | null> {
  const rows = await sql<UserSecretRow>(
    `select id, password_hash, secret_fingerprint
       from users
      where lower(username) = $1`,
    [username],
  );
  return rows[0] ?? null;
}

async function usernameExists(username: string): Promise<boolean> {
  return Boolean(await findUser(username));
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

async function syncAccountFromSecret(account: SeedAccount): Promise<void> {
  const fingerprint = fingerprintSecret(account.password);
  const existing = await findUser(account.username);

  if (!existing) {
    const customerId =
      account.role === "customer" ? await ensureDemoCustomer() : null;
    await sql(
      `insert into users (id, username, password_hash, role, customer_id, active, secret_fingerprint)
       values ($1, $2, $3, $4, $5, true, $6)`,
      [
        randomUUID(),
        account.username,
        await hashPassword(account.password),
        account.role,
        customerId,
        fingerprint,
      ],
    );
    return;
  }

  if (existing.secret_fingerprint === fingerprint) {
    return;
  }

  if (
    !existing.secret_fingerprint &&
    (await verifyPassword(existing.password_hash, account.password))
  ) {
    await sql("update users set secret_fingerprint = $1 where id = $2", [
      fingerprint,
      existing.id,
    ]);
    return;
  }

  await sql(
    "update users set password_hash = $1, secret_fingerprint = $2 where id = $3",
    [await hashPassword(account.password), fingerprint, existing.id],
  );
  await sql("delete from sessions where user_id = $1", [existing.id]);
}

export async function seedFromSecrets(): Promise<void> {
  for (const [username, meta] of Object.entries(ACCOUNT_META)) {
    const password = process.env[meta.secretName]?.trim() ?? "";
    if (password.length < 12) {
      console.warn(
        `Skipping login seed for ${meta.secretName}: secret is missing or shorter than 12 characters.`,
      );
      continue;
    }
    await syncAccountFromSecret({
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
