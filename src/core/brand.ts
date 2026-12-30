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

export function renderLoginPage(showError: boolean): string {
  return `${brandHead("Sign In · SE Travel Group")}
  <body>
    <div class="login-shell">
      ${bannerMarkup()}
      <main class="login-main">
        <section class="login-card">
          <h1>Sign In</h1>
          <p>SE Travel Group Interactive Globe</p>
          ${
            showError
              ? `<p class="form-error" role="alert">${escapeHtml(LOGIN_ERROR)}</p>`
              : ""
          }
          <form method="post" action="/api/auth/login" autocomplete="on">
            <div class="field">
              <label for="username">Username</label>
              <input id="username" name="username" type="text" autocomplete="username" required />
            </div>
            <div class="field">
              <label for="password">Password</label>
              <input id="password" name="password" type="password" autocomplete="current-password" required />
            </div>
            <button class="gold-button" type="submit">Sign In</button>
          </form>
        </section>
      </main>
    </div>
  </body>
</html>`;
}
