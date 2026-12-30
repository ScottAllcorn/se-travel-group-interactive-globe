import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AdminApp } from "./AdminApp";

function AdminRoot() {
  const [username, setUsername] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/me", { cache: "no-store" }).then(async (response) => {
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      const data = (await response.json()) as {
        username: string;
        role: "customer" | "admin";
      };
      if (data.role !== "admin") {
        window.location.href = "/";
        return;
      }
      setUsername(data.username);
    });
  }, []);

  if (!username) return null;
  return <AdminApp username={username} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AdminRoot />
  </StrictMode>,
);
