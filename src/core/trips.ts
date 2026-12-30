import type { SessionUser } from "./auth";
import type { SqlDb } from "./sql";

type TripRow = {
  id: string;
  customer_id: string;
  title: string | null;
  is_sample: number;
  footnote: string | null;
  route_json: string | null;
  created_at: string;
};

type StopRow = {
  id: string;
  trip_id: string;
  kind: "port" | "scenic";
  name: string;
  country: string | null;
  days_label: string;
  lon: number;
  lat: number;
  sort_order: number;
  itinerary_json: string;
  about_json: string;
};

type SegmentRow = {
  id: string;
  trip_id: string;
  name: string;
  style: "cruise" | "scenic";
  coordinates_json: string;
  sort_order: number;
};

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

const DEMO_CUSTOMER_ID = "00000000-0000-4000-8000-000000000001";

function noStoreJson(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function listPreviewCustomers(
  db: SqlDb,
  user: SessionUser,
): Promise<Response> {
  if (user.role !== "admin") {
    return noStoreJson({ error: "forbidden" }, 403);
  }
  const customers = await db.all<{ id: string; display_name: string; trip_count: number }>(
    `select c.id, c.display_name, count(t.id) as trip_count
       from customers c
       left join trips t on t.customer_id = c.id
      group by c.id, c.display_name
      order by c.display_name asc`,
  );
  return noStoreJson({
    customers: customers.map((customer) => ({
      id: customer.id,
      name: customer.display_name,
      tripCount: Number(customer.trip_count) || 0,
    })),
  });
}

async function adminPreviewCustomerId(
  db: SqlDb,
  requested: string | null,
): Promise<string | null> {
  if (requested) {
    const match = await db.all<{ id: string }>(
      "select id from customers where id = ?",
      [requested],
    );
    return match[0]?.id ?? null;
  }
  const withTrips = await db.all<{ customer_id: string; trip_count: number }>(
    `select customer_id, count(*) as trip_count
       from trips
      group by customer_id`,
  );
  if (withTrips.length === 1) return withTrips[0].customer_id;
  const demo = withTrips.find((row) => row.customer_id === DEMO_CUSTOMER_ID);
  if (demo) return DEMO_CUSTOMER_ID;
  return withTrips[0]?.customer_id ?? null;
}

export async function listTrips(
  db: SqlDb,
  user: SessionUser,
  request: Request,
): Promise<Response> {
  const requested = new URL(request.url).searchParams.get("customerId");
  let customerId = user.customerId;

  if (user.role === "admin") {
    customerId = await adminPreviewCustomerId(db, requested);
    if (requested && !customerId) {
      return noStoreJson({ error: "customer not found" }, 404);
    }
  } else if (requested && requested !== user.customerId) {
    return noStoreJson({ error: "forbidden" }, 403);
  }

  // Customers stay scoped to their own customer. Admins may preview one customer.
  if (!customerId) {
    return noStoreJson({ trips: [], customerId: null });
  }

  const trips = await db.all<TripRow>(
    `select id, customer_id, title, is_sample, footnote, route_json, created_at
       from trips
      where customer_id = ?
      order by created_at desc`,
    [customerId],
  );

  const payload = [];
  for (const trip of trips) {
    const stops = await db.all<StopRow>(
      `select id, trip_id, kind, name, country, days_label, lon, lat, sort_order,
              itinerary_json, about_json
         from trip_stops
        where trip_id = ?
        order by sort_order asc`,
      [trip.id],
    );
    const segments = await db.all<SegmentRow>(
      `select id, trip_id, name, style, coordinates_json, sort_order
         from trip_segments
        where trip_id = ?
        order by sort_order asc`,
      [trip.id],
    );

    payload.push({
      id: trip.id,
      title: trip.title,
      isSample: trip.is_sample === 1,
      footnote: trip.footnote,
      route: parseJson<[number, number][]>(trip.route_json, []),
      stops: stops.map((stop) => ({
        id: stop.id,
        kind: stop.kind,
        name: stop.name,
        country: stop.country,
        daysLabel: stop.days_label,
        lon: stop.lon,
        lat: stop.lat,
        sortOrder: stop.sort_order,
        itinerary: parseJson(stop.itinerary_json, []),
        about: parseJson(stop.about_json, {}),
      })),
      segments: segments.map((segment) => ({
        id: segment.id,
        name: segment.name,
        style: segment.style,
        coordinates: parseJson<[number, number][]>(segment.coordinates_json, []),
      })),
    });
  }

  return noStoreJson({ trips: payload, customerId });
}
