# SE Travel Group Interactive Globe

Phase 1 is a bare interactive 3D wireframe globe behind an app-owned sign-in. It supports drag rotation, zoom, reset view, a gentle auto-rotate toggle, and sign-out.

Destination pins, route arcs, location cards, and itinerary data stay hidden until a later phase. Trip records are stored per customer and are empty for now.

## Access

The first page is the SE Travel Group sign-in. A valid session is required before the globe, country outlines, or trip data are served.

Admins manage customer logins at `/admin`: add a login, reset a password, deactivate a login, or remove a customer login.

## Local

```bash
npm run build
npx wrangler d1 migrations apply se-travel-group-globe --local
npx wrangler dev --local --ip 127.0.0.1 --port 8787
```

Put `GLOBE_DEMO_PASSWORD`, `GLOBE_SCOTT_PASSWORD`, and `GLOBE_ERIEN_PASSWORD` in `.dev.vars`. Each value must be at least 12 characters.

## Deploy

See `DEPLOY.md`.
