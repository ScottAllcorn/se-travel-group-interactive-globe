import { useCallback, useState } from "react";
import { GlobeCanvas } from "./components/GlobeCanvas";

export function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRotate, setAutoRotate] = useState(false);
  const [resetToken, setResetToken] = useState(0);

  const handleReady = useCallback(() => {
    setReady(true);
    setError(null);
  }, []);

  const handleError = useCallback((message: string) => {
    setError(message);
  }, []);

  return (
    <div className="app-shell">
      <div className="globe-stage">
        <GlobeCanvas
          autoRotate={autoRotate}
          resetToken={resetToken}
          onReady={handleReady}
          onError={handleError}
        />
      </div>

      <header className="app-header">
        <div className="brand-lockup">
          <img
            className="brand-logo"
            src="/se-travel-group-logo-lockup.png"
            alt="SE Travel Group"
            width={933}
            height={465}
          />
          <div className="brand-copy">
            <p className="brand-kicker">SE Travel Group</p>
            <h1>SE Travel Group Interactive Globe</h1>
          </div>
        </div>
      </header>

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
      </div>

      <p className="interaction-hint">Drag to rotate · Scroll or pinch to zoom</p>
      <p className="phase-note">Phase 1 · Bare 3D Globe</p>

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
