import { useCallback, useEffect, useMemo, useState } from "react";
import { GlobeCanvas } from "./components/GlobeCanvas";
import type { ProjectedMarker, ScreenPoint, TripOverlay } from "./globe/GlobeEngine";

type SourceLink = { name: string; url: string };

type StopAbout = {
  population?: string;
  industries?: string | string[];
  industrySource?: string;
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
  leaderX: number;
  leaderY: number;
  visible: boolean;
  showLabels: boolean;
};

type Rect = { x: number; y: number; w: number; h: number };

function industryItems(industries: string | string[] | undefined): string[] {
  if (!industries) return [];
  return Array.isArray(industries) ? industries : [industries];
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

function overlapArea(a: Rect, b: Rect): number {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const det = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (Math.abs(det) < 1e-6) return false;
  const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / det;
  const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / det;
  return t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98;
}

function lineHitsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rect: Rect,
): boolean {
  const edges: [number, number, number, number][] = [
    [rect.x, rect.y, rect.x + rect.w, rect.y],
    [rect.x + rect.w, rect.y, rect.x + rect.w, rect.y + rect.h],
    [rect.x + rect.w, rect.y + rect.h, rect.x, rect.y + rect.h],
    [rect.x, rect.y + rect.h, rect.x, rect.y],
  ];
  return edges.some(([ax, ay, bx, by]) =>
    segmentsIntersect(x1, y1, x2, y2, ax, ay, bx, by),
  );
}

function nearestOnRect(px: number, py: number, rect: Rect): ScreenPoint {
  return {
    x: clamp(px, rect.x, rect.x + rect.w),
    y: clamp(py, rect.y, rect.y + rect.h),
  };
}

function leaderCrossesRoute(
  pinX: number,
  pinY: number,
  endX: number,
  endY: number,
  route: ScreenPoint[],
): boolean {
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i];
    const b = route[i + 1];
    if (!segmentsIntersect(pinX, pinY, endX, endY, a.x, a.y, b.x, b.y)) continue;
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const distPin = Math.hypot(midX - pinX, midY - pinY);
    if (distPin < 16) continue;
    return true;
  }
  return false;
}

function layoutLabels(
  markers: ProjectedMarker[],
  route: ScreenPoint[],
  stageWidth: number,
  stageHeight: number,
): Map<string, LabelLayout> {
  const compact = stageWidth < 760;
  const labelWidth = compact ? 128 : 164;
  const labelHeight = compact ? 28 : 28;
  const placed: LabelLayout[] = [];
  const visibleMarkers = markers
    .filter((marker) => marker.visible)
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.x - b.x);

  visibleMarkers.forEach((marker, index) => {
    const preferAbove = index % 2 === 0;
    const flagHeight = 34;
    const aboveY = marker.y - flagHeight - labelHeight - 8;
    const belowY = marker.y + 10;
    let labelX = marker.x - labelWidth / 2;
    let labelY = preferAbove ? aboveY : belowY;

    if (marker.showLabels) {
      const side = preferAbove ? -1 : 1;
      const candidates = [
        { x: marker.x - labelWidth / 2, y: preferAbove ? aboveY : belowY },
        { x: marker.x - labelWidth / 2, y: preferAbove ? belowY : aboveY },
        { x: marker.x + 16, y: marker.y - labelHeight / 2 + side * 18 },
        { x: marker.x - labelWidth - 16, y: marker.y - labelHeight / 2 + side * 18 },
        { x: marker.x - labelWidth / 2, y: preferAbove ? aboveY - 28 : belowY + 28 },
        { x: marker.x + 18, y: preferAbove ? aboveY - 8 : belowY + 8 },
        { x: marker.x - labelWidth - 18, y: preferAbove ? aboveY - 8 : belowY + 8 },
        { x: marker.x - labelWidth / 2, y: preferAbove ? aboveY - 52 : belowY + 52 },
        { x: marker.x + 22, y: preferAbove ? belowY : aboveY },
        { x: marker.x - labelWidth - 22, y: preferAbove ? belowY : aboveY },
      ];

      const scoreCandidate = (x: number, y: number) => {
        const rect = { x, y, w: labelWidth, h: labelHeight };
        const anchor = nearestOnRect(marker.x, marker.y, rect);
        let score = 0;
        if (preferAbove && y + labelHeight > marker.y - 4) score += 80;
        if (!preferAbove && y < marker.y + 4) score += 80;
        for (const other of placed) {
          if (!other.showLabels) continue;
          const otherRect = {
            x: other.labelX,
            y: other.labelY,
            w: labelWidth,
            h: labelHeight,
          };
          score += overlapArea(rect, otherRect) * 4;
          if (
            segmentsIntersect(
              marker.x,
              marker.y,
              anchor.x,
              anchor.y,
              other.pinX,
              other.pinY,
              other.leaderX,
              other.leaderY,
            )
          ) {
            score += 220;
          }
          if (lineHitsRect(marker.x, marker.y, anchor.x, anchor.y, otherRect)) {
            score += 260;
          }
          if (
            lineHitsRect(other.pinX, other.pinY, other.leaderX, other.leaderY, rect)
          ) {
            score += 260;
          }
        }
        for (const other of visibleMarkers) {
          if (other.id === marker.id) continue;
          const pinRect = { x: other.x - 10, y: other.y - 10, w: 20, h: 20 };
          if (rectsOverlap(rect, pinRect, 2)) score += 400;
        }
        if (leaderCrossesRoute(marker.x, marker.y, anchor.x, anchor.y, route)) {
          score += 180;
        }
        const overflow =
          Math.max(0, 8 - x) +
          Math.max(0, x + labelWidth - (stageWidth - 8)) +
          Math.max(0, 8 - y) +
          Math.max(0, y + labelHeight - (stageHeight - 8));
        score += overflow * 12;
        return score;
      };

      let best = {
        x: clamp(candidates[0].x, 8, stageWidth - labelWidth - 8),
        y: clamp(candidates[0].y, 8, stageHeight - labelHeight - 8),
        score: Number.POSITIVE_INFINITY,
      };
      for (const candidate of candidates) {
        const x = clamp(candidate.x, 8, stageWidth - labelWidth - 8);
        const y = clamp(candidate.y, 8, stageHeight - labelHeight - 8);
        const score = scoreCandidate(x, y);
        if (score < best.score) best = { x, y, score };
        if (score === 0) break;
      }
      labelX = best.x;
      labelY = best.y;
    } else {
      labelX = clamp(labelX, 8, stageWidth - labelWidth - 8);
      labelY = clamp(labelY, 8, stageHeight - labelHeight - 8);
    }

    const rect = { x: labelX, y: labelY, w: labelWidth, h: labelHeight };
    const anchor = nearestOnRect(marker.x, marker.y, rect);
    placed.push({
      id: marker.id,
      pinX: marker.x,
      pinY: marker.y,
      labelX,
      labelY,
      leaderX: anchor.x,
      leaderY: anchor.y,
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
  const [routeScreen, setRouteScreen] = useState<ScreenPoint[]>([]);
  const [openStopId, setOpenStopId] = useState<string | null>(null);
  const [stageSize, setStageSize] = useState({ width: 1440, height: 900 });

  const handleReady = useCallback(() => {
    setReady(true);
    setError(null);
  }, []);

  const handleError = useCallback((message: string) => {
    setError(message);
  }, []);

  const handleMarkers = useCallback((next: ProjectedMarker[], route: ScreenPoint[]) => {
    setMarkers(next);
    setRouteScreen(route);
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
      stops: trip.stops.map((stop, index) => ({
        id: stop.id,
        lon: stop.lon,
        lat: stop.lat,
        kind: stop.kind,
        sortOrder: index + 1,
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
    () => layoutLabels(markers, routeScreen, stageSize.width, stageSize.height),
    [markers, routeScreen, stageSize],
  );

  const sampleLoaded = trips.some((entry) => entry.isSample);
  const openIndustries = industryItems(openStop?.about.industries);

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
                  x2={marker.leaderX}
                  y2={marker.leaderY}
                  stroke={stop.kind === "scenic" ? "#fff4d2" : "#f3a84f"}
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
                  <span className="flag-pole" aria-hidden="true" />
                  <span className="flag-cloth" aria-hidden="true" />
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
            <header className="stop-sheet-header">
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
            </header>
            <div className="stop-sheet-body">
              <section>
                <h3>About The Area</h3>
                {openStop.about.population ? <p>{openStop.about.population}</p> : null}
                {openIndustries.length ? (
                  <>
                    {openStop.kind === "port" ? <h4>Major Industries</h4> : null}
                    <ul className="industry-list">
                      {openIndustries.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    {openStop.about.industrySource ? (
                      <p className="industry-source">{openStop.about.industrySource}</p>
                    ) : null}
                  </>
                ) : null}
                {openStop.about.facts?.length ? (
                  <ul>
                    {openStop.about.facts.map((fact) => (
                      <li key={fact}>{fact}</li>
                    ))}
                  </ul>
                ) : null}
              </section>
              <section>
                <h3>Itinerary</h3>
                {openStop.itinerary.map((entry) => (
                  <div key={`${openStop.id}-${entry.day}-${entry.heading}`} className="itinerary-day">
                    <h4>{entry.heading}</h4>
                    <p>{entry.text}</p>
                  </div>
                ))}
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
            </div>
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
