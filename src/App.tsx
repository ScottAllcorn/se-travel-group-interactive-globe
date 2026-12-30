import { useCallback, useEffect, useMemo, useState } from "react";
import { GlobeCanvas } from "./components/GlobeCanvas";
import type { ProjectedMarker, TripOverlay } from "./globe/GlobeEngine";

type SourceLink = { name: string; url: string };

type StopAbout = {
  population?: string;
  industries?: string;
  facts?: string[];
  sources?: SourceLink[];
};

type ItineraryDay = {
  day: number;
  heading: string;
  text: string;
};

type TripStop = {
  id: string;
  kind: "port" | "scenic";
  name: string;
  country: string | null;
  daysLabel: string;
  lon: number;
  lat: number;
  itinerary: ItineraryDay[];
  about: StopAbout;
};

type TripSegment = {
  id: string;
  name: string;
  style: "cruise" | "scenic";
  coordinates: [number, number][];
};

type TripRecord = {
  id: string;
  title: string | null;
  isSample: boolean;
  footnote: string | null;
  route: [number, number][];
  stops: TripStop[];
  segments: TripSegment[];
};

export function App({
  username,
  role,
}: {
  username?: string;
  role?: "customer" | "admin";
}) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRotate, setAutoRotate] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const [trips, setTrips] = useState<TripRecord[]>([]);
  const [markers, setMarkers] = useState<ProjectedMarker[]>([]);
  const [openStopId, setOpenStopId] = useState<string | null>(null);

  const handleReady = useCallback(() => {
    setReady(true);
    setError(null);
  }, []);

  const handleError = useCallback((message: string) => {
    setError(message);
  }, []);

  const handleMarkers = useCallback((next: ProjectedMarker[]) => {
    setMarkers(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/trips", { cache: "no-store" }).then(async (response) => {
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (!response.ok) return;
      const data = (await response.json()) as { trips: TripRecord[] };
      if (!cancelled) setTrips(data.trips ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const trip = trips[0] ?? null;
  const overlay = useMemo<TripOverlay | null>(() => {
    if (!trip) return null;
    return {
      route: trip.route,
      segments: trip.segments,
      stops: trip.stops.map((stop) => ({
        id: stop.id,
        lon: stop.lon,
        lat: stop.lat,
      })),
    };
  }, [trip]);

  const openStop = trip?.stops.find((stop) => stop.id === openStopId) ?? null;
  const laidOutMarkers = useMemo(() => {
    const stageWidth =
      typeof window === "undefined" ? 1440 : Math.max(window.innerWidth, 1);
    const labelWidth = stageWidth < 760 ? 156 : 188;
    const labelHeight = 46;
    const placed = markers
      .filter((marker) => marker.visible)
      .map((marker) => ({
        id: marker.id,
        x: Math.min(Math.max(marker.x, 8), Math.max(8, stageWidth - labelWidth - 8)),
        y: marker.y,
        visible: true,
      }));

    for (let pass = 0; pass < 8; pass += 1) {
      for (let i = 0; i < placed.length; i += 1) {
        for (let j = i + 1; j < placed.length; j += 1) {
          const a = placed[i];
          const b = placed[j];
          const overlapX = Math.abs(a.x - b.x) < labelWidth - 12;
          const overlapY = Math.abs(a.y - b.y) < labelHeight;
          if (!overlapX || !overlapY) continue;
          const push = labelHeight - Math.abs(a.y - b.y) + 4;
          if (b.y >= a.y) b.y += push;
          else b.y -= push;
        }
      }
    }

    const stageHeight =
      typeof document === "undefined"
        ? 800
        : (document.querySelector(".globe-stage")?.clientHeight ?? window.innerHeight);
    const maxY = stageHeight - (stageWidth < 760 ? 150 : 72);
    const lowest = placed.reduce((max, marker) => Math.max(max, marker.y), 0);
    if (lowest > maxY) {
      const shift = lowest - maxY;
      for (const marker of placed) marker.y -= shift;
    }
    for (const marker of placed) {
      marker.y = Math.max(marker.y, 28);
    }

    return new Map(placed.map((marker) => [marker.id, marker]));
  }, [markers]);

  const sampleLoaded = trips.some((entry) => entry.isSample);

  return (
    <div className="app-shell">
      <div className="globe-stage">
        <GlobeCanvas
          autoRotate={autoRotate}
          resetToken={resetToken}
          trip={overlay}
          onReady={handleReady}
          onError={handleError}
          onMarkers={handleMarkers}
        />
        <div className="flag-layer">
          {trip?.stops.map((stop) => {
            const marker = laidOutMarkers.get(stop.id);
            if (!marker?.visible) return null;
            return (
              <button
                key={stop.id}
                type="button"
                className={`flag-marker${stop.kind === "scenic" ? " is-scenic" : ""}`}
                style={{ left: marker.x, top: marker.y }}
                onClick={() => setOpenStopId(stop.id)}
              >
                <span className="flag-pin" aria-hidden="true" />
                <span className="flag-label">
                  {stop.name} · {stop.daysLabel}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <header className="app-header">
        <picture>
          <source
            srcSet="/se-travel-group-page-banner-primary-left-dark-solid.svg"
            type="image/svg+xml"
          />
          <img
            className="page-banner"
            src="/se-travel-group-page-banner-primary-left-dark-solid-2400x300.png"
            alt="SE Travel Group"
            width={2400}
            height={300}
          />
        </picture>
        <h1>SE Travel Group Interactive Globe</h1>
      </header>

      {sampleLoaded ? (
        <div className="sample-badge" role="status">
          Sample Data
        </div>
      ) : null}

      <div className="control-dock" role="toolbar" aria-label="Globe controls">
        <button
          type="button"
          className="control-button"
          onClick={() => setResetToken((value) => value + 1)}
        >
          Reset View
        </button>
        <button
          type="button"
          className={`control-button${autoRotate ? " is-active" : ""}`}
          aria-pressed={autoRotate}
          onClick={() => setAutoRotate((value) => !value)}
        >
          {autoRotate ? "Auto-Rotate On" : "Auto-Rotate"}
        </button>
        {role === "admin" ? (
          <a className="control-button" href="/admin">
            Admin
          </a>
        ) : null}
        <form method="post" action="/api/auth/logout">
          <button type="submit" className="control-button">
            Sign Out
          </button>
        </form>
      </div>
      {username ? <p className="session-user">{username}</p> : null}

      <p className="interaction-hint">Drag to rotate · Scroll or pinch to zoom</p>
      {trip?.footnote ? <p className="trip-footnote">{trip.footnote}</p> : null}

      {openStop ? (
        <div
          className="stop-sheet-backdrop"
          onClick={() => setOpenStopId(null)}
        >
          <article
            className="stop-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="stop-sheet-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="stop-sheet-close"
              onClick={() => setOpenStopId(null)}
            >
              Close
            </button>
            <p className="stop-sheet-kicker">
              {openStop.daysLabel}
              {openStop.country ? ` · ${openStop.country}` : ""}
            </p>
            <h2 id="stop-sheet-title">
              {openStop.name}
              {openStop.country ? `, ${openStop.country}` : ""}
            </h2>
            <section>
              <h3>Itinerary</h3>
              {openStop.itinerary.map((entry) => (
                <div key={`${openStop.id}-${entry.day}-${entry.heading}`} className="itinerary-day">
                  <h4>{entry.heading}</h4>
                  <p>{entry.text}</p>
                </div>
              ))}
            </section>
            <section>
              <h3>About The Area</h3>
              {openStop.about.population ? <p>{openStop.about.population}</p> : null}
              {openStop.about.industries ? <p>{openStop.about.industries}</p> : null}
              {openStop.about.facts?.length ? (
                <ul>
                  {openStop.about.facts.map((fact) => (
                    <li key={fact}>{fact}</li>
                  ))}
                </ul>
              ) : null}
            </section>
            {openStop.about.sources?.length ? (
              <p className="stop-sources">
                Sources:{" "}
                {openStop.about.sources.map((source, index) => (
                  <span key={source.url}>
                    {index > 0 ? " · " : ""}
                    <a href={source.url} target="_blank" rel="noreferrer">
                      {source.name}
                    </a>
                  </span>
                ))}
              </p>
            ) : null}
          </article>
        </div>
      ) : null}

      {!ready && !error ? (
        <div className="status-veil" role="status">
          Drawing the globe
        </div>
      ) : null}

      {error ? (
        <div className="status-veil is-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
