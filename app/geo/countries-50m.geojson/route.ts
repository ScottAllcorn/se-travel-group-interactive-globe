import { readFile } from "node:fs/promises";
import path from "node:path";
import { getSessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const user = await getSessionUser(request);
  if (!user) {
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const file = await readFile(
    path.join(process.cwd(), "data", "countries-50m.geojson"),
  );
  return new Response(file, {
    headers: {
      "content-type": "application/geo+json; charset=utf-8",
      "cache-control": "private, no-store",
    },
  });
}
