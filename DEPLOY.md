# Deploy to Cloudflare

Live URL: https://interactive-globe.setravelgroup.workers.dev

Worker name: `interactive-globe`

D1 database: `se-travel-group-globe` (`ebd78950-b2fb-475f-986f-54e460eabc85`)

Deploys need `CLOUDFLARE_API_TOKEN` plus `CLOUDFLARE_ACCOUNT_ID=8a7fef0132e3c21079eb12185fe0b531`. Never print secret values.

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
