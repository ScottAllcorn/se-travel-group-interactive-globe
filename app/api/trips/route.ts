import { getSessionUser, scopedCustomerId } from "@/lib/auth";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const user = await getSessionUser(request);
  if (!user) {
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const customerId = scopedCustomerId(user);
  const rows =
    customerId === null && user.role === "admin"
      ? await sql(
          "select id, customer_id, title, created_at from trips order by created_at desc",
        )
      : await sql(
          "select id, customer_id, title, created_at from trips where customer_id = $1 order by created_at desc",
          [customerId],
        );

  return Response.json(
    { trips: rows },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
