# Deploy to Cloudflare

Do not deploy until `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are present. Never print secret values.

## One-time setup

```bash
npx wrangler d1 create se-travel-group-globe
```

Copy the returned `database_id` into `wrangler.toml`, replacing the placeholder `00000000-0000-0000-0000-000000000000`.

## Apply schema and publish

```bash
npm run build
npx wrangler d1 migrations apply se-travel-group-globe --remote
printf '%s' "$GLOBE_DEMO_PASSWORD" | npx wrangler secret put GLOBE_DEMO_PASSWORD
printf '%s' "$GLOBE_SCOTT_PASSWORD" | npx wrangler secret put GLOBE_SCOTT_PASSWORD
printf '%s' "$GLOBE_ERIEN_PASSWORD" | npx wrangler secret put GLOBE_ERIEN_PASSWORD
npx wrangler deploy
```

Each Worker secret must be at least 12 characters. On boot, a changed secret replaces that login's current password.

## Local

```bash
npm run build
npx wrangler d1 migrations apply se-travel-group-globe --local
npx wrangler dev --local --ip 127.0.0.1 --port 8787
```

Local secrets belong in `.dev.vars`, which is gitignored.
