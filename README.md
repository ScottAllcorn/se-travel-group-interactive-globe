# SE Travel Group Interactive Globe

Phase 1 is a bare interactive 3D wireframe globe behind an app-owned sign-in. It supports drag rotation, zoom, reset view, a gentle auto-rotate toggle, and sign-out.

Destination pins, route arcs, location cards, and itinerary data stay hidden until a later phase. Trip records are stored per customer and are empty for now.

## Access

The first page is the SE Travel Group sign-in. A valid session is required before the globe, country outlines, or trip data are served.

Admins manage customer logins at `/admin`: add a login, reset a password, deactivate a login, or remove a customer login.

## Scripts

- `npm run dev` — local development server
- `npm run build` — production build and database migrations
- `npm run preview` — serve the production build
