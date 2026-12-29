"use client";

import "@fontsource/manrope/400.css";
import "@fontsource/manrope/500.css";
import "@fontsource/manrope/600.css";
import { App } from "@/src/App";

export function GlobeApp({
  username,
  role,
}: {
  username: string;
  role: "customer" | "admin";
}) {
  return <App username={username} role={role} />;
}
