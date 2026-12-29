import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql } from "./db";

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
};

type UserRow = {
  id: string;
  username: string;
  password_hash: string;
  role: Role;
  customer_id: string | null;
  active: boolean;
  display_name: string | null;
};

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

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
  const ip = forwarded || request.headers.get("x-real-ip") || "local";
  return `${ip}|${username.toLowerCase()}`;
}

export function cookieSecure(request: Request): boolean {
  if ((process.env.CURSOR_APP_ID?.trim() ?? "") !== "") return true;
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

export async function isLocked(attemptKey: string): Promise<boolean> {
  const rows = await sql<{ locked_until: string | Date | null }>(
    "select locked_until from login_attempts where attempt_key = $1",
    [attemptKey],
  );
  const lockedUntil = rows[0]?.locked_until;
  if (!lockedUntil) return false;
  return new Date(lockedUntil).getTime() > Date.now();
}

export async function recordFailure(attemptKey: string): Promise<void> {
  const rows = await sql<{ failed_count: number }>(
    "select failed_count from login_attempts where attempt_key = $1",
    [attemptKey],
  );
  const next = (rows[0]?.failed_count ?? 0) + 1;
  const lockedUntil =
    next >= MAX_FAILURES ? new Date(Date.now() + LOCK_MS).toISOString() : null;
  await sql(
    `insert into login_attempts (attempt_key, failed_count, locked_until, updated_at)
     values ($1, $2, $3, now())
     on conflict (attempt_key) do update
       set failed_count = $2, locked_until = $3, updated_at = now()`,
    [attemptKey, next, lockedUntil],
  );
}

export async function clearFailures(attemptKey: string): Promise<void> {
  await sql("delete from login_attempts where attempt_key = $1", [attemptKey]);
}

export async function findUserByUsername(
  username: string,
): Promise<UserRow | null> {
  const rows = await sql<UserRow>(
    `select u.id, u.username, u.password_hash, u.role, u.customer_id, u.active,
            c.display_name
       from users u
       left join customers c on c.id = u.customer_id
      where lower(u.username) = lower($1)`,
    [username],
  );
  return rows[0] ?? null;
}

export async function createSession(userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await sql(
    `insert into sessions (id, user_id, token_hash, expires_at)
     values ($1, $2, $3, $4)`,
    [randomUUID(), userId, hashToken(token), expires],
  );
  return token;
}

export async function destroySession(token: string | null): Promise<void> {
  if (!token) return;
  await sql("delete from sessions where token_hash = $1", [hashToken(token)]);
}

export async function getSessionUser(
  request: Request,
): Promise<SessionUser | null> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  if (!token) return null;
  const rows = await sql<{
    id: string;
    username: string;
    role: Role;
    customer_id: string | null;
    display_name: string | null;
    active: boolean;
    expires_at: string | Date;
  }>(
    `select u.id, u.username, u.role, u.customer_id, u.active, c.display_name, s.expires_at
       from sessions s
       join users u on u.id = s.user_id
       left join customers c on c.id = u.customer_id
      where s.token_hash = $1`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row || !row.active) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await destroySession(token);
    return null;
  }
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    customerId: row.customer_id,
    customerName: row.display_name,
  };
}

export async function requireSession(
  request: Request,
): Promise<SessionUser | Response> {
  const user = await getSessionUser(request);
  if (!user) {
    return new Response(null, {
      status: 302,
      headers: { Location: "/login", "Cache-Control": "private, no-store" },
    });
  }
  return user;
}

export async function requireAdmin(
  request: Request,
): Promise<SessionUser | Response> {
  const user = await getSessionUser(request);
  if (!user) {
    return new Response(null, {
      status: 302,
      headers: { Location: "/login", "Cache-Control": "private, no-store" },
    });
  }
  if (user.role !== "admin") {
    return new Response("Forbidden", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  return user;
}

export function scopedCustomerId(user: SessionUser): string | null {
  if (user.role === "admin") return null;
  return user.customerId;
}
