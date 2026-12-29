export const LOGIN_ERROR = "Sign-in failed. Check your details and try again.";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function brandHead(title: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="theme-color" content="#080808" />
    <meta name="robots" content="noindex" />
    <title>${escapeHtml(title)}</title>
    <link rel="icon" href="/favicon.ico" sizes="any" />
    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/site.webmanifest" />
    <link rel="stylesheet" href="/login.css" />
  </head>`;
}

export function bannerMarkup(): string {
  return `<header class="brand-banner">
      <picture>
        <source srcset="/se-travel-group-page-banner-primary-left-dark-solid.svg" type="image/svg+xml" />
        <img
          src="/se-travel-group-page-banner-primary-left-dark-solid-2400x300.png"
          alt="SE Travel Group"
          width="2400"
          height="300"
        />
      </picture>
    </header>`;
}
