# SE Travel Group Interactive Globe

The interactive 3D wireframe globe sits behind an app-owned sign-in. It supports drag rotation, zoom, reset view, a gentle auto-rotate toggle, and sign-out.

Trip records are stored per customer in D1. Customers load only their own trips through `/api/trips`. A signed-in admin can preview any customer's trips with the read-only Preview Customer control; the Worker enforces that authorization. A removable sample Danube cruise can be seeded for the Demo Client. See `DEPLOY.md` for seed and removal commands. To add any other trip, follow `docs/itinerary-checklist.md`.

Map outlines use Natural Earth vector data: 50m country outlines when zoomed out, and a lazy-loaded 10m regional tile for coastlines, borders, and rivers when zoomed in. The sample cruise route is the OpenStreetMap Danube main-stream centerline from Budapest to Regensburg, credited as © OpenStreetMap contributors. Country names come from a simplified Natural Earth 10m polygon set: the globe intersects each trip route and its stops with those polygons at runtime, then labels every country that shares a land border with those route countries. Sources are in `data/MAP_SOURCES.md` and `data/DANUBE_ROUTE.md`. Close zoom fades in Esri World Imagery automatically. The browser loads those tiles through an authenticated Worker proxy, so the Esri key stays on the server. Admins always receive the imagery. Customers receive it when `SATELLITE_FOR_CUSTOMERS` is `"true"`.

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

Put `GLOBE_DEMO_PASSWORD`, `GLOBE_SCOTT_PASSWORD`, and `GLOBE_ERIEN_PASSWORD` in `.dev.vars`. Each login value must be at least 12 characters. `ESRI_API_KEY` is optional locally and is used only by the Worker imagery proxy. `SATELLITE_FOR_CUSTOMERS` defaults to `"true"` in `wrangler.toml`.

## Deploy

See `DEPLOY.md`.
