import { LOGIN_ERROR, bannerMarkup, brandHead, escapeHtml } from "./brand";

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
