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

type LabelLayout = {
  id: string;
  pinX: number;
  pinY: number;
  labelX: number;
  labelY: number;
  visible: boolean;
  showLabels: boolean;
};

function layoutLabels(
  markers: ProjectedMarker[],
  stageWidth: number,
  stageHeight: number,
): Map<string, LabelLayout> {
  const compact = stageWidth < 760;
  const labelWidth = compact ? 136 : 168;
  const labelHeight = compact ? 26 : 28;
  const placed: LabelLayout[] = [];
  const visibleMarkers = markers
    .filter((marker) => marker.visible)
    .slice()
    .sort((a, b) => a.x - b.x);

  const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(value, min), Math.max(min, max));

  visibleMarkers.forEach((marker, index) => {
    const preferAbove = index % 2 === 0;
    let labelX = marker.x - labelWidth / 2;
    let labelY = preferAbove ? marker.y - labelHeight - 18 : marker.y + 16;

    if (marker.showLabels) {
      const candidates = [
        { x: marker.x - labelWidth / 2, y: marker.y - labelHeight - 18 },
        { x: marker.x - labelWidth / 2, y: marker.y + 16 },
        { x: marker.x + 14, y: marker.y - labelHeight - 10 },
        { x: marker.x - labelWidth - 14, y: marker.y - labelHeight - 10 },
        { x: marker.x + 14, y: marker.y + 12 },
        { x: marker.x - labelWidth - 14, y: marker.y + 12 },
        { x: marker.x - labelWidth / 2, y: marker.y - labelHeight - 46 },
        { x: marker.x - labelWidth / 2, y: marker.y + 44 },
      ];
      if (!preferAbove) {
        candidates.unshift(candidates.splice(1, 1)[0]);
      }
      const extraCandidates = [
        { x: marker.x + 18, y: marker.y - labelHeight - 36 },
        { x: marker.x - labelWidth - 18, y: marker.y - labelHeight - 36 },
        { x: marker.x + 18, y: marker.y + 34 },
        { x: marker.x - labelWidth - 18, y: marker.y + 34 },
        { x: marker.x - labelWidth / 2, y: marker.y - labelHeight - 68 },
        { x: marker.x - labelWidth / 2, y: marker.y + 66 },
      ];
      const allCandidates = [...candidates, ...extraCandidates];
      const penalty = (x: number, y: number) => {
        let score = 0;
        for (const other of placed) {
          if (!other.showLabels) continue;
          const overlapX = Math.max(
            0,
            labelWidth - 10 - Math.abs(other.labelX - x),
          );
          const overlapY = Math.max(
            0,
            labelHeight + 4 - Math.abs(other.labelY - y),
          );
          score += overlapX * overlapY;
        }
        for (const other of visibleMarkers) {
          if (other.id === marker.id) continue;
          if (
            other.x >= x - 4 &&
            other.x <= x + labelWidth + 4 &&
            other.y >= y - 4 &&
            other.y <= y + labelHeight + 4
          ) {
            score += 400;
          }
        }
        return score;
      };
      let best = {
        x: clamp(allCandidates[0].x, 8, stageWidth - labelWidth - 8),
        y: clamp(allCandidates[0].y, 8, stageHeight - labelHeight - 8),
        score: Number.POSITIVE_INFINITY,
      };
      for (const candidate of allCandidates) {
        const x = clamp(candidate.x, 8, stageWidth - labelWidth - 8);
        const y = clamp(candidate.y, 8, stageHeight - labelHeight - 8);
        const score = penalty(x, y);
        if (score < best.score) best = { x, y, score };
        if (score === 0) break;
      }
      labelX = best.x;
      labelY = best.y;
    } else {
      labelX = clamp(labelX, 8, stageWidth - labelWidth - 8);
      labelY = clamp(labelY, 8, stageHeight - labelHeight - 8);
    }

    placed.push({
      id: marker.id,
      pinX: marker.x,
      pinY: marker.y,
      labelX,
      labelY,
      visible: true,
      showLabels: marker.showLabels,
    });
  });

  return new Map(placed.map((entry) => [entry.id, entry]));
}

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
  const [stageSize, setStageSize] = useState({ width: 1440, height: 900 });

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
  useEffect(() => {
    const stage = document.querySelector(".globe-stage");
    if (!stage) return;
    const update = () => {
      setStageSize({
        width: stage.clientWidth || window.innerWidth,
        height: stage.clientHeight || window.innerHeight,
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const laidOutMarkers = useMemo(
    () => layoutLabels(markers, stageSize.width, stageSize.height),
    [markers, stageSize],
  );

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
          <svg className="flag-leaders" aria-hidden="true">
            {trip?.stops.map((stop) => {
              const marker = laidOutMarkers.get(stop.id);
              if (!marker?.visible || !marker.showLabels) return null;
              return (
                <line
                  key={`leader-${stop.id}`}
                  x1={marker.pinX}
                  y1={marker.pinY}
                  x2={marker.labelX + 10}
                  y2={marker.labelY + 14}
                  stroke={stop.kind === "scenic" ? "#ffd27a" : "#f3a84f"}
                  strokeWidth="1"
                />
              );
            })}
          </svg>
          {trip?.stops.map((stop) => {
            const marker = laidOutMarkers.get(stop.id);
            if (!marker?.visible) return null;
            return (
              <div key={stop.id}>
                <button
                  type="button"
                  className={`flag-pin-button${stop.kind === "scenic" ? " is-scenic" : ""}`}
                  style={{ left: marker.pinX, top: marker.pinY }}
                  aria-label={`${stop.name} · ${stop.daysLabel}`}
                  data-stop-id={stop.id}
                  data-lon={stop.lon}
                  data-lat={stop.lat}
                  onClick={() => setOpenStopId(stop.id)}
                >
                  <span className="flag-pin" aria-hidden="true" />
                </button>
                {marker.showLabels ? (
                  <button
                    type="button"
                    className={`flag-label-button${stop.kind === "scenic" ? " is-scenic" : ""}`}
                    style={{ left: marker.labelX, top: marker.labelY }}
                    onClick={() => setOpenStopId(stop.id)}
                  >
                    {stop.name} · {stop.daysLabel}
                  </button>
                ) : null}
              </div>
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

      {trip ? (
        <div className="route-legend" aria-label="Map legend">
          <span className="legend-route">Route</span>
          <span className="legend-scenic">Scenic Sailing</span>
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
              {openStop.kind === "port" && openStop.about.industries ? (
                <>
                  <h4>Major Industries</h4>
                  <p>{openStop.about.industries}</p>
                </>
              ) : openStop.about.industries ? (
                <p>{openStop.about.industries}</p>
              ) : null}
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
