import { capitalisedUsername } from "./greeting";
import { randomToken, sha256Hex, verifyPassword } from "./passwords";
import type { SqlDb } from "./sql";

export const SESSION_COOKIE = "stg_session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

export type Role = "customer" | "admin";

export type SessionUser = {
  id: string;
  username: string;
  role: Role;
  customerId: string | null;
  customerName: string | null;
  displayName: string | null;
};

type UserRow = {
  id: string;
  username: string;
  password_hash: string;
  role: Role;
  customer_id: string | null;
  active: number | boolean;
  display_name: string | null;
};

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === name) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return null;
}

export function clientKey(request: Request, username: string): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip =
    forwarded ||
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-real-ip") ||
    "local";
  return `${ip}|${username.toLowerCase()}`;
}

export function cookieSecure(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0]?.trim() === "https";
  return new URL(request.url).protocol === "https:";
}

export function sessionCookie(
  token: string,
  request: Request,
  maxAgeSeconds: number,
): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (cookieSecure(request)) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(request: Request): string {
  const parts = [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (cookieSecure(request)) parts.push("Secure");
  return parts.join("; ");
}

function isActive(value: number | boolean): boolean {
  return value === true || value === 1;
}

export async function isLocked(db: SqlDb, attemptKey: string): Promise<boolean> {
  const rows = await db.all<{ locked_until: string | null }>(
    "select locked_until from login_attempts where attempt_key = ?",
    [attemptKey],
  );
  const lockedUntil = rows[0]?.locked_until;
  if (!lockedUntil) return false;
  return new Date(lockedUntil).getTime() > Date.now();
}

export async function recordFailure(
  db: SqlDb,
  attemptKey: string,
): Promise<void> {
  const rows = await db.all<{ failed_count: number }>(
    "select failed_count from login_attempts where attempt_key = ?",
    [attemptKey],
  );
  const next = (rows[0]?.failed_count ?? 0) + 1;
  const lockedUntil =
    next >= MAX_FAILURES ? new Date(Date.now() + LOCK_MS).toISOString() : null;
  await db.run(
    `insert into login_attempts (attempt_key, failed_count, locked_until, updated_at)
     values (?, ?, ?, ?)
     on conflict (attempt_key) do update
       set failed_count = excluded.failed_count,
           locked_until = excluded.locked_until,
           updated_at = excluded.updated_at`,
    [attemptKey, next, lockedUntil, new Date().toISOString()],
  );
}

export async function clearFailures(
  db: SqlDb,
  attemptKey: string,
): Promise<void> {
  await db.run("delete from login_attempts where attempt_key = ?", [attemptKey]);
}

export async function findUserByUsername(
  db: SqlDb,
  username: string,
): Promise<UserRow | null> {
  const rows = await db.all<UserRow>(
    `select u.id, u.username, u.password_hash, u.role, u.customer_id, u.active,
            c.display_name
       from users u
       left join customers c on c.id = u.customer_id
      where lower(u.username) = lower(?)`,
    [username],
  );
  return rows[0] ?? null;
}

export async function authenticate(
  db: SqlDb,
  username: string,
  password: string,
): Promise<UserRow | null> {
  const user = await findUserByUsername(db, username);
  if (!user || !isActive(user.active)) return null;
  const ok = await verifyPassword(user.password_hash, password);
  return ok ? user : null;
}

export async function createSession(db: SqlDb, userId: string): Promise<string> {
  const token = randomToken(32);
  const expires = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await db.run(
    `insert into sessions (id, user_id, token_hash, expires_at)
     values (?, ?, ?, ?)`,
    [crypto.randomUUID(), userId, await sha256Hex(token), expires],
  );
  return token;
}

export async function destroySession(
  db: SqlDb,
  token: string | null,
): Promise<void> {
  if (!token) return;
  await db.run("delete from sessions where token_hash = ?", [
    await sha256Hex(token),
  ]);
}

export async function getSessionUser(
  db: SqlDb,
  request: Request,
): Promise<SessionUser | null> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  if (!token) return null;
  const rows = await db.all<{
    id: string;
    username: string;
    role: Role;
    customer_id: string | null;
    display_name: string | null;
    user_display_name: string | null;
    active: number | boolean;
    expires_at: string;
  }>(
    `select u.id, u.username, u.role, u.customer_id, u.active, u.display_name as user_display_name, c.display_name, s.expires_at
       from sessions s
       join users u on u.id = s.user_id
       left join customers c on c.id = u.customer_id
      where s.token_hash = ?`,
    [await sha256Hex(token)],
  );
  const row = rows[0];
  if (!row || !isActive(row.active)) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await destroySession(db, token);
    return null;
  }
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    customerId: row.customer_id,
    customerName: row.display_name,
    displayName:
      row.user_display_name?.trim() || capitalisedUsername(row.username),
  };
}

export function scopedCustomerId(user: SessionUser): string | null {
  if (user.role === "admin") return null;
  return user.customerId;
}
