import {
  authenticate,
  clearFailures,
  clearSessionCookie,
  clientKey,
  createSession,
  destroySession,
  getSessionUser,
  isLocked,
  readCookie,
  recordFailure,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  sessionCookie,
  type Role,
} from "./core/auth";
import { listAdminUsers, mutateAdminUsers } from "./core/admin";
import { renderLoginPage } from "./core/brand";
import { handleSampleData } from "./core/sample";
import { existingLoginNames, seedFromSecrets, type SecretMap } from "./core/seed";
import type { SqlDb } from "./core/sql";
import { listPreviewCustomers, listTrips } from "./core/trips";

export interface Env extends SecretMap {
  DB: D1Database;
  ASSETS: Fetcher;
  ESRI_API_KEY?: string;
  SATELLITE_FOR_CUSTOMERS?: string;
}

const TILE_PATH = /^\/api\/tiles\/imagery\/([^/]+)\/([^/]+)\/([^/]+)$/;
const ESRI_TILE_HOST =
  "https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile";
const CACHE_HEADER_NAMES = [
  "cache-control",
  "etag",
  "last-modified",
  "expires",
  "age",
  "content-type",
  "content-length",
];

const PUBLIC_EXACT = new Set([
  "/login",
  "/api/auth/login",
  "/api/health",
  "/login.css",
  "/favicon.ico",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/favicon-48x48.png",
  "/apple-touch-icon.png",
  "/android-chrome-192x192.png",
  "/android-chrome-512x512.png",
  "/site.webmanifest",
  "/og-image-1200x630.png",
  "/se-travel-group-page-banner-primary-left-dark-solid.svg",
  "/se-travel-group-page-banner-primary-left-dark-solid-2400x300.png",
]);

let seedPromise: Promise<void> | null = null;

function d1(db: D1Database): SqlDb {
  return {
    async all<T>(query: string, params: unknown[] = []) {
      const result = await db.prepare(query).bind(...params).all<T>();
      return result.results ?? [];
    },
    async run(query: string, params: unknown[] = []) {
      await db.prepare(query).bind(...params).run();
    },
  };
}

function isPublic(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  if (pathname.startsWith("/fonts/")) return true;
  return false;
}

function noStore(headers?: HeadersInit): Headers {
  const next = new Headers(headers);
  next.set("Cache-Control", "private, no-store");
  return next;
}

function redirect(location: string, headers?: HeadersInit): Response {
  const next = noStore(headers);
  next.set("Location", location);
  return new Response(null, { status: 302, headers: next });
}

async function ensureSeeded(env: Env, db: SqlDb): Promise<void> {
  if (!seedPromise) {
    seedPromise = seedFromSecrets(db, env).catch((error: unknown) => {
      seedPromise = null;
      throw error;
    });
  }
  await seedPromise;
}

async function serveAsset(env: Env, request: Request): Promise<Response> {
  return env.ASSETS.fetch(request);
}

function hashedAsset(pathname: string): boolean {
  return /^\/assets\/.+-[A-Za-z0-9_-]+\.(js|css)$/.test(pathname);
}

async function serveCachedAsset(
  env: Env,
  request: Request,
  cacheControl: string,
): Promise<Response> {
  const asset = await serveAsset(env, request);
  const headers = new Headers(asset.headers);
  headers.set("Cache-Control", cacheControl);
  return new Response(asset.body, { status: asset.status, headers });
}

async function serveHtmlAsset(
  env: Env,
  request: Request,
  assetPath: string,
): Promise<Response> {
  const url = new URL(request.url);
  url.pathname = assetPath;
  let response = await env.ASSETS.fetch(new Request(url, request));
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("Location");
    if (location) {
      response = await env.ASSETS.fetch(new URL(location, request.url));
    }
  }
  const headers = noStore(response.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  return new Response(response.body, { status: response.status, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const db = d1(env.DB);
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      await ensureSeeded(env, db);
    } catch {
      // Login stays closed until accounts exist.
    }

    if (pathname === "/login" && request.method === "GET") {
      const user = await getSessionUser(db, request);
      if (user) return redirect("/");
      return new Response(renderLoginPage(url.searchParams.get("error") === "1"), {
        headers: noStore({ "content-type": "text/html; charset=utf-8" }),
      });
    }

    if (pathname === "/api/auth/login" && request.method === "POST") {
      const form = await request.formData();
      const username = String(form.get("username") ?? "").trim();
      const password = String(form.get("password") ?? "");
      if (!username || !password) return redirect("/login?error=1");

      const attemptKey = clientKey(request, username);
      if (await isLocked(db, attemptKey)) return redirect("/login?error=1");

      const user = await authenticate(db, username, password);
      if (!user) {
        await recordFailure(db, attemptKey);
        return redirect("/login?error=1");
      }

      await clearFailures(db, attemptKey);
      const token = await createSession(db, user.id);
      return redirect("/", {
        "Set-Cookie": sessionCookie(
          token,
          request,
          Math.floor(SESSION_TTL_MS / 1000),
        ),
      });
    }

    if (pathname === "/api/auth/logout" && request.method === "POST") {
      const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
      await destroySession(db, token);
      return redirect("/login", {
        "Set-Cookie": clearSessionCookie(request),
      });
    }

    if (pathname === "/api/health" && request.method === "GET") {
      const names = await existingLoginNames(db);
      return Response.json(
        {
          ok: true,
          logins: {
            demo: names.includes("demo"),
            scott: names.includes("scott"),
            erien: names.includes("erien"),
          },
        },
        { headers: noStore() },
      );
    }

    if (isPublic(pathname)) {
      return serveAsset(env, request);
    }

    const user = await getSessionUser(db, request);
    if (!user) {
      if (
        pathname.startsWith("/api/") ||
        pathname.startsWith("/geo/") ||
        pathname.startsWith("/assets/")
      ) {
        return Response.json(
          { error: "unauthorized" },
          { status: 401, headers: noStore() },
        );
      }
      return redirect("/login");
    }

    if (pathname === "/api/me" && request.method === "GET") {
      return Response.json(
        {
          username: user.username,
          role: user.role,
          customerName: user.customerName,
          satellite: satelliteAllowed(user.role, env),
        },
        { headers: noStore() },
      );
    }

    if (pathname === "/api/trips" && request.method === "GET") {
      return listTrips(db, user, request);
    }

    if (pathname === "/api/preview-customers" && request.method === "GET") {
      return listPreviewCustomers(db, user);
    }

    if (pathname === "/api/satellite-key") {
      return Response.json({ error: "not found" }, { status: 404, headers: noStore() });
    }

    const tileMatch = TILE_PATH.exec(pathname);
    if (tileMatch) {
      return proxyImageryTile(request, user.role, env, tileMatch[1], tileMatch[2], tileMatch[3]);
    }

    if (pathname === "/api/admin/users") {
      if (user.role !== "admin") {
        return Response.json(
          { error: "forbidden" },
          { status: 403, headers: noStore() },
        );
      }
      if (request.method === "GET") return listAdminUsers(db);
      if (request.method === "POST") return mutateAdminUsers(db, request);
      return new Response("Method Not Allowed", { status: 405, headers: noStore() });
    }

    if (pathname === "/api/admin/sample-data") {
      if (user.role !== "admin") {
        return Response.json(
          { error: "forbidden" },
          { status: 403, headers: noStore() },
        );
      }
      return handleSampleData(db, request);
    }

    if (
      (pathname === "/geo/countries-110m.geojson" ||
        pathname === "/geo/rivers-110m.json" ||
        pathname === "/geo/countries-50m.geojson" ||
        pathname === "/geo/rivers-50m.json" ||
        pathname === "/geo/countries-10m.json" ||
        pathname === "/geo/danube-region-10m.json" ||
        pathname === "/geo/detail-tiles.json" ||
        pathname === "/geo/country-label-overrides.json") &&
      request.method === "GET"
    ) {
      const asset = await serveAsset(env, request);
      const headers = new Headers(asset.headers);
      const version = url.searchParams.get("v") || "";
      headers.set(
        "Cache-Control",
        /^[a-f0-9]{8,64}$/.test(version) ? "private, max-age=31536000, immutable" : "private, no-store",
      );
      headers.set("content-type", "application/geo+json; charset=utf-8");
      return new Response(asset.body, { status: asset.status, headers });
    }

    if ((pathname === "/" || pathname === "/globe") && request.method === "GET") {
      return serveHtmlAsset(env, request, "/globe.html");
    }

    if (pathname === "/admin" && request.method === "GET") {
      if (user.role !== "admin") return redirect("/");
      return serveHtmlAsset(env, request, "/admin.html");
    }

    if (hashedAsset(pathname) && request.method === "GET") {
      return serveCachedAsset(env, request, "private, max-age=31536000, immutable");
    }

    return serveAsset(env, request);
  },
};

function satelliteAllowed(role: Role, env: Env): boolean {
  if (role === "admin") return true;
  return env.SATELLITE_FOR_CUSTOMERS === "true";
}

function parseTileIndex(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return null;
  return parsed;
}

async function proxyImageryTile(
  request: Request,
  role: Role,
  env: Env,
  zRaw: string,
  yRaw: string,
  xRaw: string,
): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", { status: 405, headers: noStore() });
  }
  if (!satelliteAllowed(role, env)) {
    return Response.json({ error: "forbidden" }, { status: 403, headers: noStore() });
  }
  const z = parseTileIndex(zRaw);
  const y = parseTileIndex(yRaw);
  const x = parseTileIndex(xRaw);
  if (z == null || y == null || x == null || z > 19) {
    return Response.json({ error: "invalid tile" }, { status: 400, headers: noStore() });
  }
  const limit = 2 ** z;
  if (x >= limit || y >= limit) {
    return Response.json({ error: "invalid tile" }, { status: 400, headers: noStore() });
  }
  const key = env.ESRI_API_KEY?.trim();
  if (!key) {
    return Response.json(
      { error: "satellite imagery is not configured" },
      { status: 503, headers: noStore() },
    );
  }
  const upstreamUrl = `${ESRI_TILE_HOST}/${z}/${y}/${x}?token=${encodeURIComponent(key)}`;
  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl);
  } catch {
    console.error("Esri imagery tile fetch failed");
    return Response.json({ error: "imagery unavailable" }, { status: 502, headers: noStore() });
  }
  if (upstream.status === 498 || upstream.status === 499 || upstream.status === 403) {
    console.error(`Esri imagery tile error ${upstream.status}`);
  }
  if (!upstream.ok) {
    const status = upstream.status === 404 ? 404 : 502;
    return Response.json({ error: "imagery unavailable" }, { status, headers: noStore() });
  }
  const headers = new Headers();
  for (const name of CACHE_HEADER_NAMES) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has("content-type")) headers.set("content-type", "image/jpeg");
  if (!headers.has("cache-control")) headers.set("Cache-Control", "private, max-age=86400");
  return new Response(upstream.body, { status: 200, headers });
}
