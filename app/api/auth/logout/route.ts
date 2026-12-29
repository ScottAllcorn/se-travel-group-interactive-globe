import {
  clearSessionCookie,
  destroySession,
  readCookie,
  SESSION_COOKIE,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  await destroySession(token);
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/login",
      "Set-Cookie": clearSessionCookie(request),
      "Cache-Control": "private, no-store",
    },
  });
}
