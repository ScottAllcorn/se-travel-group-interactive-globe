import { hashPassword, sha256Hex, verifyPassword } from "./passwords";
import type { SqlDb } from "./sql";

export type SecretMap = {
  GLOBE_DEMO_PASSWORD?: string;
  GLOBE_SCOTT_PASSWORD?: string;
  GLOBE_ERIEN_PASSWORD?: string;
};

type SeedAccount = {
  username: string;
  password: string;
  role: "customer" | "admin";
  displayName: string;
};

const DEMO_CUSTOMER_ID = "00000000-0000-4000-8000-000000000001";

const ACCOUNT_META: Record<
  string,
  { role: "customer" | "admin"; displayName: string; secretName: keyof SecretMap }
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

async function findUser(
  db: SqlDb,
  username: string,
): Promise<UserSecretRow | null> {
  const rows = await db.all<UserSecretRow>(
    `select id, password_hash, secret_fingerprint
       from users
      where lower(username) = ?`,
    [username],
  );
  return rows[0] ?? null;
}

async function ensureDemoCustomer(db: SqlDb): Promise<string> {
  await db.run(
    `insert or ignore into customers (id, display_name) values (?, ?)`,
    [DEMO_CUSTOMER_ID, "Demo Client"],
  );
  return DEMO_CUSTOMER_ID;
}

async function syncAccountFromSecret(
  db: SqlDb,
  account: SeedAccount,
): Promise<void> {
  const fingerprint = await sha256Hex(account.password);
  const existing = await findUser(db, account.username);

  if (!existing) {
    const customerId =
      account.role === "customer" ? await ensureDemoCustomer(db) : null;
    try {
      await db.run(
        `insert into users (id, username, password_hash, role, customer_id, active, secret_fingerprint, display_name)
         values (?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          crypto.randomUUID(),
          account.username,
          await hashPassword(account.password),
          account.role,
          customerId,
          fingerprint,
          account.displayName,
        ],
      );
    } catch {
      // Concurrent isolate insert: unique username keeps a single row.
    }
    return;
  }

  await db.run("update users set display_name = ? where id = ?", [
    account.displayName,
    existing.id,
  ]);

  if (existing.secret_fingerprint === fingerprint) {
    return;
  }

  if (
    !existing.secret_fingerprint &&
    (await verifyPassword(existing.password_hash, account.password))
  ) {
    await db.run("update users set secret_fingerprint = ? where id = ?", [
      fingerprint,
      existing.id,
    ]);
    return;
  }

  await db.run(
    "update users set password_hash = ?, secret_fingerprint = ? where id = ?",
    [await hashPassword(account.password), fingerprint, existing.id],
  );
  await db.run("delete from sessions where user_id = ?", [existing.id]);
}

export async function seedFromSecrets(
  db: SqlDb,
  secrets: SecretMap,
): Promise<void> {
  for (const [username, meta] of Object.entries(ACCOUNT_META)) {
    const password = secrets[meta.secretName]?.trim() ?? "";
    if (password.length < 12) {
      console.warn(
        `Skipping login seed for ${meta.secretName}: secret is missing or shorter than 12 characters.`,
      );
      continue;
    }
    await syncAccountFromSecret(db, {
      username,
      password,
      role: meta.role,
      displayName: meta.displayName,
    });
  }
}

export async function existingLoginNames(db: SqlDb): Promise<string[]> {
  const rows = await db.all<{ username: string }>(
    "select username from users where lower(username) in ('demo', 'scott', 'erien') order by username",
  );
  return rows.map((row) => row.username);
}
