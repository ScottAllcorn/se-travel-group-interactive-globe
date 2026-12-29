import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "SE Travel Group Interactive Globe",
  description:
    "SE Travel Group Interactive Globe — a bare luxury 3D wireframe globe for inspecting rotation, drag, and zoom.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta name="color-scheme" content="dark" />
        <meta name="theme-color" content="#080808" />
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png" />
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
        <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48x48.png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="manifest" href="/site.webmanifest" />
        <meta property="og:title" content="SE Travel Group Interactive Globe" />
        <meta
          property="og:description"
          content="SE Travel Group Interactive Globe — a bare luxury 3D wireframe globe for inspecting rotation, drag, and zoom."
        />
        <meta property="og:image" content="/og-image-1200x630.png" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta property="og:type" content="website" />
        <meta name="twitter:card" content="summary_large_image" />
      </head>
      <body>{children}</body>
    </html>
  );
}
