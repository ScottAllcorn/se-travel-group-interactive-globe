import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/josefin-sans/400.css";
import "@fontsource/josefin-sans/400-italic.css";
import "@fontsource/josefin-sans/500.css";
import "@fontsource/josefin-sans/600.css";
import "@fontsource/manrope/400.css";
import "@fontsource/manrope/500.css";
import "@fontsource/manrope/600.css";
import "../index.css";
import { App } from "../App";
import { signedInGreetingName } from "../core/greeting";

window.onerror = (message, source, lineno, colno, error) => {
  console.error("globe onerror", message, source, lineno, colno, error);
  return false;
};
window.addEventListener("unhandledrejection", (event) => {
  console.error("globe rejection", event.reason);
});

function GlobeRoot() {
  const [session, setSession] = useState<{
    username: string;
    displayName: string;
    role: "customer" | "admin";
    satellite: boolean;
  } | null>(null);

  useEffect(() => {
    void fetch("/api/me", { cache: "no-store" }).then(async (response) => {
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      const data = (await response.json()) as {
        username: string;
        customerName?: string | null;
        displayName?: string | null;
        role: "customer" | "admin";
        satellite?: boolean;
      };
      setSession({
        username: data.username,
        displayName: signedInGreetingName({
          role: data.role,
          username: data.username,
          displayName: data.displayName,
          customerName: data.customerName,
        }),
        role: data.role,
        satellite: Boolean(data.satellite),
      });
    });
  }, []);

  if (!session) return null;
  return (
    <App
      username={session.username}
      displayName={session.displayName}
      role={session.role}
      satellite={session.satellite}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <GlobeRoot />
  </StrictMode>,
);
