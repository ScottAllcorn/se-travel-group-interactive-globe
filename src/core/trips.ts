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

export async function listTrips(
  db: SqlDb,
  user: SessionUser,
): Promise<Response> {
  // Admins without a customer see no trips. The globe shows only the
  // signed-in user's own customer records.
  if (!user.customerId) {
    return Response.json(
      { trips: [] },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const trips = await db.all<TripRow>(
    `select id, customer_id, title, is_sample, footnote, route_json, created_at
       from trips
      where customer_id = ?
      order by created_at desc`,
    [user.customerId],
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

  return Response.json(
    { trips: payload },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
