import { getSessionUser } from "@/lib/auth";
import { renderLoginPage } from "@/lib/login-page";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const user = await getSessionUser(request);
  if (user) {
    return new Response(null, {
      status: 302,
      headers: { Location: "/", "Cache-Control": "private, no-store" },
    });
  }
  const url = new URL(request.url);
  const html = renderLoginPage(url.searchParams.get("error") === "1");
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
    },
  });
}
