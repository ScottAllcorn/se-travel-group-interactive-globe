import type { SqlDb } from "./sql";

export async function sampleDataPresent(db: SqlDb): Promise<boolean> {
  const rows = await db.all<{ n: number }>(
    "select count(*) as n from trips where is_sample = 1",
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

export async function removeSampleData(db: SqlDb): Promise<void> {
  await db.run(
    `delete from trip_segments
      where is_sample = 1
         or trip_id in (select id from trips where is_sample = 1)`,
  );
  await db.run(
    `delete from trip_stops
      where is_sample = 1
         or trip_id in (select id from trips where is_sample = 1)`,
  );
  await db.run("delete from trips where is_sample = 1");
}

export async function handleSampleData(
  db: SqlDb,
  request: Request,
): Promise<Response> {
  if (request.method === "GET") {
    return Response.json(
      { present: await sampleDataPresent(db) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  let body: { action?: string; confirm?: boolean };
  try {
    body = (await request.json()) as { action?: string; confirm?: boolean };
  } catch {
    return Response.json(
      { error: "Confirm sample data removal before continuing." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (body.action !== "remove" || body.confirm !== true) {
    return Response.json(
      { error: "Confirm sample data removal before continuing." },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  await removeSampleData(db);
  return Response.json(
    { ok: true, present: false },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
