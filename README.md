# SE Travel Group Interactive Globe

The interactive 3D wireframe globe sits behind an app-owned sign-in. It supports drag rotation, zoom, reset view, a gentle auto-rotate toggle, and sign-out.

Trip records are stored per customer in D1. The globe loads only the signed-in user's own customer trips through `/api/trips`. A removable sample Danube cruise can be seeded for the Demo Client. See `DEPLOY.md` for seed and removal commands.

Map outlines use Natural Earth vector data: 50m country outlines when zoomed out, and a lazy-loaded 10m regional tile for coastlines, borders, and the Danube when zoomed in. Country names come from a simplified Natural Earth 10m polygon set: the globe intersects each trip route and its stops with those polygons at runtime. Sources and the public-domain license are in `data/MAP_SOURCES.md`.

## Access

The first page is the SE Travel Group sign-in. A valid session is required before the globe, country outlines, or trip data are served.

Admins manage customer logins at `/admin`: add a login, reset a password, deactivate a login, or remove a customer login.

## Local

```bash
npm run build
npx wrangler d1 migrations apply se-travel-group-globe --local
npx wrangler d1 execute se-travel-group-globe --local --file sql/seed-sample-danube.sql
npx wrangler dev --local --ip 127.0.0.1 --port 8787
```

Put `GLOBE_DEMO_PASSWORD`, `GLOBE_SCOTT_PASSWORD`, and `GLOBE_ERIEN_PASSWORD` in `.dev.vars`. Each value must be at least 12 characters.

## Deploy

See `DEPLOY.md`.
