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
  onReady: () => void;
  onError: (message: string) => void;
  onMarkers: (
    markers: ProjectedMarker[],
    route: ScreenPoint[],
    countries: ProjectedCountry[],
  ) => void;
};

export function GlobeCanvas({
  autoRotate,
  resetToken,
  trip,
  onReady,
  onError,
  onMarkers,
}: GlobeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GlobeEngine | null>(null);
  const tripRef = useRef(trip);
  tripRef.current = trip;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let engine: GlobeEngine;
    try {
      engine = new GlobeEngine(canvas, { onReady, onError, onMarkers });
    } catch (error) {
      onError(error instanceof Error ? error.message : "WebGL failed to start.");
      return;
    }

    engineRef.current = engine;
    void engine.start().then(() => {
      engine.setTripOverlay(tripRef.current);
    });

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [onReady, onError, onMarkers]);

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

  return (
    <canvas
      ref={canvasRef}
      className="globe-canvas"
      aria-label="Interactive 3D wireframe globe. Drag to rotate, scroll or pinch to zoom."
    />
  );
}
