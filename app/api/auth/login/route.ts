import {
  clearFailures,
  clientKey,
  createSession,
  findUserByUsername,
  isLocked,
  recordFailure,
  sessionCookie,
  SESSION_TTL_MS,
} from "@/lib/auth";
import { verifyPassword } from "@/lib/passwords";

export const dynamic = "force-dynamic";

function failRedirect(): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/login?error=1",
      "Cache-Control": "private, no-store",
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  const form = await request.formData();
  const username = String(form.get("username") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!username || !password) return failRedirect();

  const attemptKey = clientKey(request, username);
  if (await isLocked(attemptKey)) return failRedirect();

  const user = await findUserByUsername(username);
  const passwordOk =
    !!user && user.active && (await verifyPassword(user.password_hash, password));

  if (!user || !passwordOk) {
    await recordFailure(attemptKey);
    return failRedirect();
  }

  await clearFailures(attemptKey);
  const token = await createSession(user.id);
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/",
      "Set-Cookie": sessionCookie(
        token,
        request,
        Math.floor(SESSION_TTL_MS / 1000),
      ),
      "Cache-Control": "private, no-store",
    },
  });
}
