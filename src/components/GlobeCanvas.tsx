"use client";

import { useEffect, useRef } from "react";
import { GlobeEngine } from "../globe/GlobeEngine";

type GlobeCanvasProps = {
  autoRotate: boolean;
  resetToken: number;
  onReady: () => void;
  onError: (message: string) => void;
};

export function GlobeCanvas({
  autoRotate,
  resetToken,
  onReady,
  onError,
}: GlobeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GlobeEngine | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let engine: GlobeEngine;
    try {
      engine = new GlobeEngine(canvas, { onReady, onError });
    } catch (error) {
      onError(error instanceof Error ? error.message : "WebGL failed to start.");
      return;
    }

    engineRef.current = engine;
    void engine.start();

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [onReady, onError]);

  useEffect(() => {
    engineRef.current?.setAutoRotate(autoRotate);
  }, [autoRotate]);

  useEffect(() => {
    if (resetToken === 0) return;
    engineRef.current?.resetView();
  }, [resetToken]);

  return (
    <canvas
      ref={canvasRef}
      className="globe-canvas"
      aria-label="Interactive 3D wireframe globe. Drag to rotate, scroll or pinch to zoom."
    />
  );
}
