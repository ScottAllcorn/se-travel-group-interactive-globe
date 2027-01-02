# Itinerary Checklist

Use this list for every new trip. The globe reads the trip record only. Do not add city names, coordinates, or bounds in the engine.

## Stop Coordinates

Verify every stop against map data at the actual dock or port, not the city centre. Record the source beside the coordinate.

## Route Data

Take the route from OpenStreetMap. Record the relation id, which members were used, how the line was fetched, and how it was simplified. `data/DANUBE_ROUTE.md` is the example.

## Country Labels

The globe labels every country the route passes through, plus every country that shares a land border with those countries. Anchors are computed from the country polygons, with any per-country override kept in `data/country-label-overrides.json`.

Check the route-country labels and the neighbor labels. Each anchor must sit inside its country and clear of the borders. On a 390 px phone in Map View at the default trip view, every visible country label stays at least 8 px from its border. `npm run test:country-labels` covers that phone case. Country names stay locked to the outline radius while the globe is dragged. `npm run test:label-lock` checks that lock at 430 px, 390 px, and desktop.

## Pop-Up Facts

Every pop-up fact must be real. Record the source and the year.

## Screenshot Tests

Run these against the live URL after deploy. Set `GLOBE_BASE_URL` to that URL and `GLOBE_DEMO_PASSWORD` to the demo login.

```bash
export GLOBE_BASE_URL=https://interactive-globe.setravelgroup.workers.dev
npm run test:flag-lock
npm run test:label-lock
npm run test:zoom
npm run test:zoom-coverage
npm run test:satellite
npm run test:view-toggle
npm run test:flag-clusters
npm run test:country-labels
npm run test:gestures
```

`test:flag-lock` requires each visible flag to stay under 2 px from the rendered route. `test:label-lock` requires each visible country label to stay under 2 px from its outline-radius anchor during drag and inertia. `test:frame-time` records drag, the coast after release, and wheel zoom in Map View and Satellite at 1440 px and 1024 px. Under headless software GL it requires 0 long tasks during drag and during wheel zoom, a max frame at most 2.5 times the idle-globe p95 frame time from the same run, and p95 at most 1.5 times that idle frame time. After the ready signal, a fresh load must show no long task over 200 ms while the mid outlines and the detail layer arrive. The idle sample draws frames explicitly, because a still globe no longer redraws. A GPU-disabled SwiftShader run requires drag p50 under 250 ms and no single frame over 1 s. On real hardware the targets stay 50 ms for the slowest frame and 20 ms for p95. `test:gestures` covers the phone widths, including 390 px and a small phone at 360 px. Also check a 430 px phone view for flags, labels, and the trip framing.

## Seed, Deploy, And Sample Removal

Seed and deploy commands are in `DEPLOY.md`.

```bash
npm run build
npx wrangler d1 migrations apply se-travel-group-globe --remote
npx wrangler d1 execute se-travel-group-globe --remote --file sql/seed-sample-danube.sql
npx wrangler deploy
```

Remove the sample trip from `/admin`, or with:

```bash
npx wrangler d1 execute se-travel-group-globe --remote --file sql/remove-sample-data.sql
```

The Loire fixture in `fixtures/loire-test-trip.json` is test-only. Load it locally with `node scripts/use-test-trip.mjs load` and remove it with `node scripts/use-test-trip.mjs clear`. Do not seed it on the live database.
