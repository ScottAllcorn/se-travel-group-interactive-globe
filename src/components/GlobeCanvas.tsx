import { useEffect, useRef } from "react";
import {
  GlobeEngine,
  type ProjectedCountry,
  type ProjectedMarker,
  type ScreenPoint,
  type TripOverlay,
} from "../globe/GlobeEngine";

type GlobeCanvasProps = {
  autoRotate: boolean;
  resetToken: number;
  trip: TripOverlay | null;
  satelliteEnabled?: boolean;
  imageryMode?: "auto" | "satellite" | "map";
  onReady: () => void;
  onError: (message: string) => void;
  onMarkers: (
    markers: ProjectedMarker[],
    route: ScreenPoint[],
    countries: ProjectedCountry[],
  ) => void;
  onImagery?: (visible: boolean) => void;
  onView?: (mode: "world" | "flying" | "trip" | "manual") => void;
  flyToken?: number;
};

export function GlobeCanvas({
  autoRotate,
  resetToken,
  trip,
  satelliteEnabled = false,
  imageryMode = "auto",
  onReady,
  onError,
  onMarkers,
  onImagery,
  onView,
  flyToken = 0,
}: GlobeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GlobeEngine | null>(null);
  const tripRef = useRef(trip);
  tripRef.current = trip;
  const pendingFly = useRef(false);
  const satelliteEnabledRef = useRef(satelliteEnabled);
  satelliteEnabledRef.current = satelliteEnabled;
  const imageryModeRef = useRef(imageryMode);
  imageryModeRef.current = imageryMode;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let engine: GlobeEngine;
    try {
      engine = new GlobeEngine(canvas, { onReady, onError, onMarkers, onImagery, onView });
    } catch (error) {
      onError(error instanceof Error ? error.message : "WebGL failed to start.");
      return;
    }

    engineRef.current = engine;
    if (pendingFly.current) {
      pendingFly.current = false;
      engine.flyToTrip();
    }
    const surface = canvas as HTMLCanvasElement & {
      globeSurface?: {
        pick: (clientX: number, clientY: number) => { lon: number; lat: number } | null;
        project: (lon: number, lat: number, radius?: number) => { x: number; y: number } | null;
        distance: () => number;
        center: () => { lon: number; lat: number };
        moving: () => boolean;
        setCamera: (lon: number, lat: number, distance: number) => void;
        inertia: () => boolean;
        flyToTrip: () => void;
        viewMode: () => string;
        flagLockDebug: (enabled: boolean) => void;
        hold: (enabled: boolean) => void;
        panByPixels: (dx: number, dy: number) => void;
        panContentBy: (dx: number, dy: number) => void;
        savePhoneView: () => void;
        restorePhoneView: () => void;
        drawFrame: () => void;
      };
    };
    surface.globeSurface = {
      pick: (clientX, clientY) => engine.pickSurface(clientX, clientY),
      project: (lon, lat, radius) => engine.projectSurface(lon, lat, radius),
      distance: () => engine.cameraDistance(),
      center: () => engine.cameraCenter(),
      moving: () => engine.cameraMoving(),
      setCamera: (lon, lat, distance) => engine.setCameraView(lon, lat, distance),
      inertia: () => engine.inertiaActive(),
      flyToTrip: () => engine.flyToTrip(),
      viewMode: () => engine.viewModeName(),
      flagLockDebug: (enabled) => engine.setFlagLockDebug(enabled),
      hold: (enabled) => engine.setMeasurementHold(enabled),
      panByPixels: (dx, dy) => engine.panByPixels(dx, dy),
      panContentBy: (dx, dy) => engine.panContentBy(dx, dy),
      savePhoneView: () => engine.savePhoneView(),
      restorePhoneView: () => engine.restorePhoneView(),
      drawFrame: () => engine.drawFrame(),
    };
    void engine.start().then(() => {
      engine.setTripOverlay(tripRef.current);
      engine.setSatellitePreview(Boolean(satelliteEnabledRef.current));
      engine.setImageryMode(imageryModeRef.current);
    });

    return () => {
      engine.dispose();
      engineRef.current = null;
      delete surface.globeSurface;
    };
  }, [onReady, onError, onMarkers, onImagery, onView]);

  useEffect(() => {
    engineRef.current?.setAutoRotate(autoRotate);
  }, [autoRotate]);

  useEffect(() => {
    if (resetToken === 0) return;
    pendingFly.current = false;
    engineRef.current?.resetView();
  }, [resetToken]);

  useEffect(() => {
    if (flyToken === 0) return;
    if (engineRef.current) engineRef.current.flyToTrip();
    else pendingFly.current = true;
  }, [flyToken]);

  useEffect(() => {
    engineRef.current?.setTripOverlay(trip);
  }, [trip]);

  useEffect(() => {
    engineRef.current?.setSatellitePreview(Boolean(satelliteEnabled));
  }, [satelliteEnabled]);

  useEffect(() => {
    engineRef.current?.setImageryMode(imageryMode);
  }, [imageryMode]);

  return (
    <canvas
      ref={canvasRef}
      className="globe-canvas"
      aria-label="Interactive 3D wireframe globe. Drag to rotate, scroll or pinch to zoom."
    />
  );
}
