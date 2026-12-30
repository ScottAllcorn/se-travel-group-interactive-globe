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
  satelliteKey?: string | null;
  onReady: () => void;
  onError: (message: string) => void;
  onMarkers: (
    markers: ProjectedMarker[],
    route: ScreenPoint[],
    countries: ProjectedCountry[],
  ) => void;
  onImagery?: (visible: boolean) => void;
};

export function GlobeCanvas({
  autoRotate,
  resetToken,
  trip,
  satelliteEnabled = false,
  satelliteKey = null,
  onReady,
  onError,
  onMarkers,
  onImagery,
}: GlobeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GlobeEngine | null>(null);
  const tripRef = useRef(trip);
  tripRef.current = trip;
  const satelliteEnabledRef = useRef(satelliteEnabled);
  const satelliteKeyRef = useRef(satelliteKey);
  satelliteEnabledRef.current = satelliteEnabled;
  satelliteKeyRef.current = satelliteKey;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let engine: GlobeEngine;
    try {
      engine = new GlobeEngine(canvas, { onReady, onError, onMarkers, onImagery });
    } catch (error) {
      onError(error instanceof Error ? error.message : "WebGL failed to start.");
      return;
    }

    engineRef.current = engine;
    const surface = canvas as HTMLCanvasElement & {
      globeSurface?: {
        pick: (clientX: number, clientY: number) => { lon: number; lat: number } | null;
        project: (lon: number, lat: number, radius?: number) => { x: number; y: number } | null;
        distance: () => number;
        inertia: () => boolean;
      };
    };
    surface.globeSurface = {
      pick: (clientX, clientY) => engine.pickSurface(clientX, clientY),
      project: (lon, lat, radius) => engine.projectSurface(lon, lat, radius),
      distance: () => engine.cameraDistance(),
      inertia: () => engine.inertiaActive(),
    };
    void engine.start().then(() => {
      engine.setTripOverlay(tripRef.current);
      engine.setSatellitePreview(
        Boolean(satelliteEnabledRef.current),
        satelliteKeyRef.current ?? null,
      );
    });

    return () => {
      engine.dispose();
      engineRef.current = null;
      delete surface.globeSurface;
    };
  }, [onReady, onError, onMarkers, onImagery]);

  useEffect(() => {
    engineRef.current?.setAutoRotate(autoRotate);
  }, [autoRotate]);

  useEffect(() => {
    if (resetToken === 0) return;
    engineRef.current?.resetView();
  }, [resetToken]);

  useEffect(() => {
    engineRef.current?.setTripOverlay(trip);
  }, [trip]);

  useEffect(() => {
    engineRef.current?.setSatellitePreview(Boolean(satelliteEnabled), satelliteKey ?? null);
  }, [satelliteEnabled, satelliteKey]);

  return (
    <canvas
      ref={canvasRef}
      className="globe-canvas"
      aria-label="Interactive 3D wireframe globe. Drag to rotate, scroll or pinch to zoom."
    />
  );
}
