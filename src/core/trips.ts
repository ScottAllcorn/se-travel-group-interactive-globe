import { scopedCustomerId, type SessionUser } from "./auth";
import type { SqlDb } from "./sql";

export async function listTrips(
  db: SqlDb,
  user: SessionUser,
): Promise<Response> {
  const customerId = scopedCustomerId(user);
  const rows =
    customerId === null && user.role === "admin"
      ? await db.all(
          "select id, customer_id, title, created_at from trips order by created_at desc",
        )
      : await db.all(
          "select id, customer_id, title, created_at from trips where customer_id = ? order by created_at desc",
          [customerId],
        );

  return Response.json(
    { trips: rows },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
