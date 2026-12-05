# KNUST Shuttle — Campus Transit Live

A live campus shuttle tracker for KNUST, Kumasi, built with React + TypeScript,
Leaflet, Supabase (auth + Postgres + realtime), and a Nitro server layer.

Three role-based apps share one platform:

- **Student** (`/tracker`) — live moving-shuttle map with arrival ETAs, nearest
  stop, saved stops with push alerts, ride comments, a trip planner, service
  announcements, and a ⌘K/⌃K (Ctrl+K) stop & route search.
- **Driver** (`/driver`) — pick an assigned shuttle, start a trip, broadcast live
  location + busyness, and get an in-app "+ vibration" alert when the final stop
  is coming up (with automatic lap counting on loop routes).
- **Admin** (`/admin`) — people & roles, stops, routes with road-snapping,
  shuttles, announcements, and fleet analytics.

The tracker is also installable as a **PWA** and supports **web push**
notifications so students can get alerted when their shuttle is approaching.

## Tech stack

| Layer       | Choice                                                        |
| ----------- | ------------------------------------------------------------- |
| UI          | React 19 + TypeScript + Vite                                  |
| Styling     | Tailwind CSS + shadcn/ui                                      |
| Map         | Leaflet with OpenFreeMap raster tiles (optional `VITE_MAP_TILE_URL`)  |
| Backend     | Supabase (Postgres + Auth + Realtime) + Nitro server routes   |
| Edge funcs  | Supabase Edge Functions (user ops, roles, push delivery)      |
| Push/PWA    | Web Push (VAPID) + a small service worker + web manifest       |

## Getting started

```bash
npm install
npm run dev
```

No `.env` is required to run — the app falls back to the connected KNUST
Supabase project. To override, copy `.env.example` to `.env` (see below).

## Environment variables

See `.env.example`. All are optional:

| Variable                   | Purpose                                                        |
| -------------------------- | -------------------------------------------------------------- |
| `VITE_SUPABASE_URL`        | Supabase project URL (browser-safe)                            |
| `VITE_SUPABASE_ANON_KEY`   | Supabase publishable key (browser-safe)                        |
| `VITE_MAP_TILE_URL`        | Optional raster tile URL template to replace the OpenFreeMap basemap |
| `VITE_SITE_URL`            | Public origin used for auth email links (reset/sign-up); must be allow-listed in Supabase Auth → URL Configuration |
| `SUPABASE_URL`             | Server-only (Nitro + edges): Supabase project URL              |
| `SUPABASE_SERVICE_ROLE_KEY`| Server-only secret client for backend writes                    |
| `NITRO_CRON_SECRET`        | Guards the saved-stop notification cron (Nitro layer)           |
| `VAPID_PUBLIC_KEY`         | Web-push public key (optional — a keypair is generated & persisted in `app_settings` on first use) |
| `VAPID_PRIVATE_KEY`        | Web-push private key (server-only)                              |
| `VAPID_SUBJECT`            | Web-push contact, default `mailto:ops@knustshuttle.app`         |

> Secrets (`service_role`, DB URL, VAPID private key) **never** live in the
> client bundle. They are only used inside the Nitro server layer and Edge
> Functions, which run pre-configured with `SUPABASE_URL`,
> `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_DB_URL`.

## Auth & routing

- `/login` — Supabase Auth UI (email + password, toggle sign-up). Redirects
  return to `/auth/callback`, which resolves the role and routes the user home
  (`/tracker`, `/driver`, or `/admin`).
- `/reset-password` — password-update screen for `type=recovery` links.
- `/` — landing page; authenticated users are smart-redirected by role.
- `ProtectedRoute` gates each app page; `/admin` requires the `admin` role,
  `/driver` requires `driver` or `admin`.

There is **no first-account-becomes-admin promotion.** The `handle_new_user`
trigger on `auth.users` assigns `student` to new sign-ups (or `admin` only when
the email is listed in `app_settings.admin_emails`) and rejects self-registration
from outside the campus email allowlist (`app_settings.signup_allowed_domains`,
default `st.knust.edu.gh,knust.edu.gh`). Admins are seeded **on purpose**:

- To seed an admin, add their email to `app_settings.admin_emails`:

  ```sql
  INSERT INTO public.app_settings (key, value)
  VALUES ('admin_emails', 'the.admin@knust.edu.gh')
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  ```

  or hand-run the equivalent profile insert with `role = 'admin'` for the
  existing auth user. The current admin account was seeded this way — no
  automatic promotion.

## Admin workflow

1. **People** — create a driver (name + email + temp password) or flip any
   user's role via the dropdown. Password resets email a recovery link.
   (Search the list by name/email.)
2. **Stops** — add stops by clicking the map (or your GPS location), rename,
   move, delete. Search available too.
3. **Routes** — draw a path on the map, click **Snap to roads**
   (`POST /api/snap-route`, OSRM), then order the stops the bus visits.
4. **Shuttles** — add buses, link them to a route and a driver, toggle live
   visibility.
5. **Overview** — fleet health: shuttles, live-now, routes, stops, drivers,
   and trips today.
6. **Announce** — publish service announcements shown on the tracker and driver
   console.
7. **Analytics** — historical activity (rides, comments, trips) for planning.

Adjacent capabilities: drivers broadcast live location + busyness while on a
trip, and students can save stops for push alerts — all surfaced on the
tracker's fleet overview.

## Backend notes

### Nitro routes (`server/routes/api/`)

- `POST /api/snap-route` — snaps a drawn polyline to campus roads via OSRM,
  returns the snapped `LineString` + `distance_m`.
- `POST /api/walk-distance` — straight-line walking distance from a point to a
  stop.
- `GET /api/push/vapid-key` — returns the VAPID public key so the browser can
  subscribe to push (generates + persists a keypair in `app_settings` if unset).
- `POST /api/cron/notify-saved-stops` — scans watched stops vs. live buses and
  delivers "shuttle approaching" web-push alerts (guarded by
  `NITRO_CRON_SECRET`). Mirrors the `notify-saved-stops` edge function so the
  preview works without extra secrets.
- `GET /api/hello` — health/smoke test.

Nitro is wired in `vite.config.ts` (`nitro()` last in plugins) and configured by
`nitro.config.ts` (`serverDir: "./server"`). h3 helpers are imported from
`nitro/h3`; `defineHandler`/`useRuntimeConfig` from `nitro`. Server-only helpers
live in `server/utils/` (`geo.ts`, `push.ts`).

### Edge Functions (`supabase/functions/`)

Admin-gated (JWT + `admin` role + `SUPABASE_SERVICE_ROLE_KEY`):

- `list-users` — all auth users joined with profile role/name (emails are not
  exposed via the Data API).
- `set-role` — update a user's role (blocks changing your own role).
- `create-driver` — create a confirmed user with the `driver` role
  (admins approve who holds the role rather than open sign-ups). The created
  user is marked `admin_created` in metadata so the `handle_new_user` trigger
  exempts it from the campus-domain allowlist (a driver may legitimately have a
  non-campus email) — the flag never grants a role on its own.

Registration + push delivery (server-to-server, no client JWT):

- `confirm-signup` — auto-confirms a freshly registered account after the caller
  proves it knows the password (so students needn't click an email link).
  **Tradeoff (documented in the function):** proving password possession is not
  the same as proving email-inbox ownership — only Supabase's built-in
  confirmation link proves that. The function is `verify_jwt: false` (anonymous
  by design: the pre-session caller has no JWT) and enforces the same campus
  email allowlist as the trigger, then confirms the email.
- `notify-saved-stops` — production cron: watches saved stops vs. live buses and
  sends web-push alerts via the shared push helper.
- `send-push` — delivers a one-off web-push notification to stored subscriptions
  (guarded by `CRON_SECRET`).

Shared server code lives in `supabase/functions/_shared/` (`push.ts`).

## Database

The schema is managed directly in **Supabase** (SQL editor / migrations are run
there, not as files in this repo — no `supabase/migrations/`). For a
reproducible fresh environment, a versioned snapshot of the full public schema
(tables, RLS policies, grants, indexes, functions, triggers and the seed rows)
is kept in [`docs/schema.sql`](docs/schema.sql) — apply it to a blank project to
recreate the app's backing store.

Tables:

| Table                 | Purpose                                              |
| --------------------- | ---------------------------------------------------- |
| `profiles`            | Per-user role + name (created on sign-up)            |
| `stops`               | Bus stops (name, lat, lng)                           |
| `routes`              | Routes (name, loop flag, road geometry, distance)    |
| `route_stops`         | Ordered stops per route                              |
| `buses`               | Shuttles (route + driver assignment)                 |
| `bus_locations`       | Latest live position/heading/speed/busyness per bus  |
| `trips`               | Driver trip records (start, end, distance)           |
| `ride_comments`       | Student remarks on a ride / bus                      |
| `saved_stops`         | Watched stops + lead-time per user (push alerts)     |
| `push_subscriptions`  | Browser web-push subscriptions per user              |
| `push_logs`           | Dedup/Audit log of delivered push alerts             |
| `announcements`       | Service announcements (title, message, window)       |
| `app_settings`        | Key/value store (e.g. generated VAPID keypair)       |

- **RLS is enabled on every table**; clients only see rows they own (plus admin
  visibility), and only drivers can write to their assigned bus's location via
  policies scoped to `buses.driver_id`.
- A trigger on `auth.users` creates a `profiles` row on sign-up. Roles are
  **never auto-promoted**: new sign-ups get `student` (or `admin` only when
  their email is in `app_settings.admin_emails`), and self-registration is
  limited to the campus-domains allowlist in `app_settings.signup_allowed_domains`.

## PWA, push & search

- **PWA** — `public/manifest.webmanifest` + `public/sw.js` (offline app shell +
  push + notification-click routing). The service worker is registered when the
  user opts into notifications; the manifest makes the tracker installable from
  the browser/OS share menu.
- **Web push** — students save stops with a lead-time (`saved_stops`):
  "Alert me X min before the shuttle arrives". The `notify-saved-stops` cron
  (edge function in production, Nitro route in dev/preview) computes ETAs from
  live GPS and sends a push through `send-push`/`server/utils/push.ts`,
  deduped via `push_logs`. VAPID keys auto-generate on first use if
  `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` aren't set.
- **⌘K / Ctrl+K search** — on the tracker, a command palette (`cmdk`) lets you
  jump to a stop (flies the map + opens arrivals) or filter to a route by
  typing its name. There's also a search button in the header on mobile.

To wire the production cron, add a scheduled call to
`notify-saved-stops` (Supabase scheduled functions or an external cron) every
minute or two, with `Authorization: Bearer <CRON_SECRET>`.

### Demo seed data

The connected project ships with seeded demo data so the tracker, admin
dashboard, and fleet views are populated instantly:

- **12 stops** around campus (Tech Junction, Great Hall, Commercial Area, …)
- **2 routes** — *Main Loop* (7 stops) and *University Link* (6 stops), each
  with road geometry + stop order
- **4 shuttles** (*Shuttle 1–4*) assigned across the two routes (one inactive)

No live `bus_locations` are seeded — shuttles appear on the tracker when a
driver starts a trip and broadcasts. Admins can edit or delete all of this from
the admin dashboard at any time.

## Deployment notes

- Client + Nitro deploy to Vercel (`vercel.json` provided); Edge Functions run
  in Supabase and deploy automatically with the project.
### Supabase Auth redirect + CORS configuration (required)

Supabase email flows return through URLs, so the project's **URL / Providers /
Redirect URLs** configuration must allow the app's origin paths:

- `/auth/callback` — used as the `emailRedirectTo` for sign-up and as the
  OAuth/magic-link callback.
- `/reset-password` — used as the `redirectTo` for password recovery.

Add **every** origin that will sign users in — the deployment origin and any
local preview origin-specific host — to the **Redirect URLs** allowlist in
Supabase → Authentication → URL Configuration (and to the OAuth provider's own
redirect allowlist if a provider is ever enabled). Do not hardcode `localhost`
in the code: the app builds these URLs from `window.location.origin` at runtime.

- Auth email links (password reset, sign-up confirmation) target `VITE_SITE_URL`.
  On Vercel the build derives it automatically from the project's production
  domain (`VERCEL_PROJECT_PRODUCTION_URL`), so resets sent from a preview or
  localhost session still land on production. Set `VITE_SITE_URL` explicitly
  (Vercel env vars or `.env`) to override — e.g. for a specific custom domain.
- Supabase Auth → URL Configuration must allow every redirect origin: set the
  **Site URL** to the production URL and add `https://<your-domain>/**` (plus
  localhost for dev) under **Redirect URLs**. A `redirect_to` that isn't
  allow-listed makes Supabase fall back to the Site URL instead.

Edge Functions that receive unauthenticated requests (notably `confirm-signup`,
`verify_jwt: false` so the just-registered caller without a session can reach it)
respond with `Access-Control-Allow-Origin: *`. That is intentional for this
public sign-up helper; if you deploy to a tightly locked-down domain, narrow the
exact origin instead.
- Road snap + walk distance depend on the Nitro API being reachable from the
  client (same origin in dev/preview).
- Push notifications need the `notify-saved-stops` cron to run in production and
  the manifest/service-worker to be served from the deployment origin
  (already the case — they live in `public/`).
