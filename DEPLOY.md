# Deploy to Cloudflare

Live URL: https://interactive-globe.setravelgroup.workers.dev

Worker name: `interactive-globe`

D1 database: `se-travel-group-globe` (`ebd78950-b2fb-475f-986f-54e460eabc85`)

Deploys need `CLOUDFLARE_API_TOKEN` plus `CLOUDFLARE_ACCOUNT_ID=8a7fef0132e3c21079eb12185fe0b531`. Never print secret values.

## Apply schema, seed sample data, and publish

```bash
npm run build
npx wrangler d1 migrations apply se-travel-group-globe --remote
npx wrangler d1 execute se-travel-group-globe --remote --file sql/seed-sample-danube.sql
printf '%s' "$GLOBE_DEMO_PASSWORD" | npx wrangler secret put GLOBE_DEMO_PASSWORD
printf '%s' "$GLOBE_SCOTT_PASSWORD" | npx wrangler secret put GLOBE_SCOTT_PASSWORD
printf '%s' "$GLOBE_ERIEN_PASSWORD" | npx wrangler secret put GLOBE_ERIEN_PASSWORD
npx wrangler secret put ESRI_API_KEY
npx wrangler deploy
```

Each Worker secret must be at least 12 characters. On boot, a changed secret replaces that login's current password.

The sample seed is idempotent. Re-running `sql/seed-sample-danube.sql` replaces the sample trip and restores it after removal. It attaches the cruise to the Demo Client customer and marks every sample row `is_sample = 1`.

## Update the live sample trip

After a code deploy, refresh the sample trip already stored in D1 with the same idempotent seed:

```bash
npx wrangler d1 execute se-travel-group-globe --remote --file sql/seed-sample-danube.sql
```

Local updates use `--local` instead of `--remote`. Re-running the file deletes the existing sample rows and inserts the current sample trip, including the port Major Industries bullets.

## Remove sample data

Admins can open `/admin` and use **Remove Sample Data**. The control asks for confirmation, then deletes every `is_sample` row.

The same removal is available as SQL:

```bash
npx wrangler d1 execute se-travel-group-globe --remote --file sql/remove-sample-data.sql
```

Local removal uses `--local` instead of `--remote`.

## Local

```bash
npm run build
npx wrangler d1 migrations apply se-travel-group-globe --local
npx wrangler d1 execute se-travel-group-globe --local --file sql/seed-sample-danube.sql
npx wrangler dev --local --ip 127.0.0.1 --port 8787
```

Local secrets belong in `.dev.vars`, which is gitignored. For a local satellite preview, add `ESRI_API_KEY` to that file. The Esri key is referrer-locked to `https://interactive-globe.setravelgroup.workers.dev` and `http://localhost:8787`. Only a signed-in admin can read it, through `/api/satellite-key`. Customers never receive the key.

After deploying a route update, re-run the sample seed so the live Demo Client trip picks up the new Danube coordinates:

```bash
npx wrangler d1 execute se-travel-group-globe --remote --file sql/seed-sample-danube.sql
```
