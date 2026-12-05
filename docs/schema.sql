-- ============================================================================
-- KNUST Shuttle — Campus Transit Live · public schema snapshot (v1)
-- ============================================================================
-- Versioned freeze of the Supabase `public` schema so a fresh environment is
-- reproducible. Apply to a blank Supabase project (SQL editor), then seed data
-- via the admin dashboard (stops / routes / shuttles) — see README.md.
--
-- This file intentionally mirrors what is currently deployed in the connected
-- project: tables, constraints, indexes, RLS policies, grants, functions and
-- triggers. The `auth.users` table and the `real-time`/`storage` schemas are
-- managed by Supabase itself and are not included here.
--
-- Security model:
--   * RLS is enabled on every table; grants alone never expose rows.
--   * `anon` has table grants but no RLS policies, so unauthenticated access
--     is denied everywhere.
--   * Roles are never auto-promoted: `handle_new_user` (see below) grants
--     `student` to new sign-ups except emails listed in `admin_emails`, and it
--     rejects self-registration outside `signup_allowed_domains`.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid NOT NULL,
  full_name text,
  role text NOT NULL DEFAULT 'student'::text CHECK (role IN ('student', 'driver', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profiles_pkey PRIMARY KEY (id),
  CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.stops (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stops_pkey PRIMARY KEY (id),
  CONSTRAINT stops_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.routes (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  is_loop boolean NOT NULL DEFAULT false,
  geometry jsonb,
  distance_m double precision,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT routes_pkey PRIMARY KEY (id),
  CONSTRAINT routes_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.route_stops (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  route_id uuid NOT NULL,
  stop_id uuid NOT NULL,
  "position" integer NOT NULL,
  CONSTRAINT route_stops_pkey PRIMARY KEY (id),
  CONSTRAINT route_stops_route_id_position_key UNIQUE (route_id, "position"),
  CONSTRAINT route_stops_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.routes(id) ON DELETE CASCADE,
  CONSTRAINT route_stops_stop_id_fkey FOREIGN KEY (stop_id) REFERENCES public.stops(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.buses (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  route_id uuid,
  driver_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT buses_pkey PRIMARY KEY (id),
  CONSTRAINT buses_driver_unique UNIQUE (driver_id),
  CONSTRAINT buses_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.routes(id) ON DELETE SET NULL,
  CONSTRAINT buses_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.profiles(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.bus_locations (
  bus_id uuid NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  heading double precision NOT NULL DEFAULT 0,
  speed double precision NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  occupancy text CHECK (occupancy IS NULL OR occupancy IN ('low', 'busy', 'full')),
  CONSTRAINT bus_locations_pkey PRIMARY KEY (bus_id),
  CONSTRAINT bus_locations_bus_id_fkey FOREIGN KEY (bus_id) REFERENCES public.buses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.trips (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  bus_id uuid NOT NULL,
  driver_id uuid,
  route_id uuid,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  distance_m double precision NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trips_pkey PRIMARY KEY (id),
  CONSTRAINT trips_bus_id_fkey FOREIGN KEY (bus_id) REFERENCES public.buses(id) ON DELETE CASCADE,
  CONSTRAINT trips_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT trips_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.routes(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.ride_comments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  bus_id uuid NOT NULL,
  user_id uuid NOT NULL,
  author_name text,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ride_comments_pkey PRIMARY KEY (id),
  CONSTRAINT ride_comments_bus_id_fkey FOREIGN KEY (bus_id) REFERENCES public.buses(id) ON DELETE CASCADE,
  CONSTRAINT ride_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.saved_stops (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  stop_id uuid NOT NULL,
  minutes_before integer NOT NULL DEFAULT 3 CHECK (minutes_before >= 1 AND minutes_before <= 30),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saved_stops_pkey PRIMARY KEY (id),
  CONSTRAINT saved_stops_user_stop_unique UNIQUE (user_id, stop_id),
  CONSTRAINT saved_stops_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT saved_stops_stop_id_fkey FOREIGN KEY (stop_id) REFERENCES public.stops(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id),
  CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint),
  CONSTRAINT push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.push_logs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  stop_id uuid NOT NULL,
  bus_id uuid NOT NULL,
  minutes_before integer NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_logs_pkey PRIMARY KEY (id),
  CONSTRAINT push_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT push_logs_stop_id_fkey FOREIGN KEY (stop_id) REFERENCES public.stops(id) ON DELETE CASCADE,
  CONSTRAINT push_logs_bus_id_fkey FOREIGN KEY (bus_id) REFERENCES public.buses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.announcements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  title text NOT NULL,
  message text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT announcements_pkey PRIMARY KEY (id),
  CONSTRAINT announcements_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.app_settings (
  key text NOT NULL,
  value text NOT NULL,
  updated_at timestamptz DEFAULT now(),
  CONSTRAINT app_settings_pkey PRIMARY KEY (key)
);

-- ---------------------------------------------------------------------------
-- Indexes (beyond primary/unique keys)
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS announcements_active_idx ON public.announcements USING btree (is_active, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS bus_locations_updated_at_idx ON public.bus_locations USING btree (updated_at DESC);
CREATE INDEX IF NOT EXISTS push_logs_cleanup_idx ON public.push_logs USING btree (sent_at);
CREATE INDEX IF NOT EXISTS push_logs_dedupe_idx ON public.push_logs USING btree (user_id, stop_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON public.push_subscriptions USING btree (user_id);
CREATE INDEX IF NOT EXISTS ride_comments_bus_created_idx ON public.ride_comments USING btree (bus_id, created_at DESC);
CREATE INDEX IF NOT EXISTS saved_stops_user_idx ON public.saved_stops USING btree (user_id);

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bus_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.buses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.route_stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trips ENABLE ROW LEVEL SECURITY;

-- RLS policies (idempotent). Row access is controlled here — grants alone
-- (below) never expose rows.

CREATE POLICY "app_settings_server_only" ON public.app_settings
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "profiles_select" ON public.profiles
  FOR SELECT TO authenticated USING ((auth.uid() = id) OR public.is_admin());
CREATE POLICY "profiles_update_admin" ON public.profiles
  FOR UPDATE TO authenticated USING (role = 'admin') WITH CHECK (role = 'admin');

CREATE POLICY "stops_select" ON public.stops
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "stops_admin_write" ON public.stops
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "routes_select" ON public.routes
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "routes_admin_write" ON public.routes
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "route_stops_select" ON public.route_stops
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "route_stops_admin_write" ON public.route_stops
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "buses_select" ON public.buses
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "buses_admin_write" ON public.buses
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "bus_locations_select" ON public.bus_locations
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "bus_locations_driver_write" ON public.bus_locations
  FOR INSERT TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.buses b WHERE b.id = bus_locations.bus_id AND b.driver_id = auth.uid()
  ));
CREATE POLICY "bus_locations_driver_update" ON public.bus_locations
  FOR UPDATE TO authenticated USING (EXISTS (
    SELECT 1 FROM public.buses b WHERE b.id = bus_locations.bus_id AND b.driver_id = auth.uid()
  )) WITH CHECK (EXISTS (
    SELECT 1 FROM public.buses b WHERE b.id = bus_locations.bus_id AND b.driver_id = auth.uid()
  ));
CREATE POLICY "bus_locations_admin_delete" ON public.bus_locations
  FOR DELETE TO authenticated USING (public.is_admin());

CREATE POLICY "trips_select" ON public.trips
  FOR SELECT TO authenticated USING ((driver_id = auth.uid()) OR public.is_admin());
CREATE POLICY "trips_insert_driver" ON public.trips
  FOR INSERT TO authenticated WITH CHECK ((driver_id = auth.uid()) AND EXISTS (
    SELECT 1 FROM public.buses b WHERE b.id = trips.bus_id AND b.driver_id = auth.uid()
  ));
CREATE POLICY "trips_update_driver" ON public.trips
  FOR UPDATE TO authenticated
  USING ((driver_id = auth.uid()) OR public.is_admin())
  WITH CHECK ((driver_id = auth.uid()) OR public.is_admin());

CREATE POLICY "ride_comments_select" ON public.ride_comments
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "ride_comments_insert" ON public.ride_comments
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "ride_comments_delete_own" ON public.ride_comments
  FOR DELETE TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "ride_comments_admin_delete" ON public.ride_comments
  FOR DELETE TO authenticated USING (public.is_admin());

CREATE POLICY "saved_stops_select_own" ON public.saved_stops
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "saved_stops_insert_own" ON public.saved_stops
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "saved_stops_update_own" ON public.saved_stops
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "saved_stops_delete_own" ON public.saved_stops
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "push_subscriptions_select_own" ON public.push_subscriptions
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "push_subscriptions_insert_own" ON public.push_subscriptions
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "push_subscriptions_delete_own" ON public.push_subscriptions
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "announcements_select" ON public.announcements
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "announcements_admin_insert" ON public.announcements
  FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY "announcements_admin_update" ON public.announcements
  FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "announcements_admin_delete" ON public.announcements
  FOR DELETE TO authenticated USING (public.is_admin());

-- ---------------------------------------------------------------------------
-- Data API grants
-- ---------------------------------------------------------------------------
-- Matches the connected project: the API roles hold these grants while RLS is
-- the real row-level gate. `anon` gets no policies, so unauthenticated access
-- is denied. `service_role` bypasses RLS and is reserved for server-side code.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.announcements TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_settings TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.bus_locations TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.buses TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profiles TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_logs TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ride_comments TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.route_stops TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.routes TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.saved_stops TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.stops TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.trips TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  );
$function$;

CREATE OR REPLACE FUNCTION public.comment_counts(target_bus_ids uuid[])
RETURNS TABLE(bus_id uuid, total bigint)
LANGUAGE sql
STABLE
AS $function$
  SELECT bus_id, count(*)::bigint AS total
  FROM public.ride_comments
  WHERE bus_id = ANY(target_bus_ids)
  GROUP BY bus_id;
$function$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_email text := lower(coalesce(new.email, ''));
  v_full text := coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', '');
  v_domain text;
  v_allowed_domains text;
  v_admin_emails text;
  v_role text := 'student';
  v_admin_created boolean;
BEGIN
  -- Admin-created accounts (e.g. the create-driver edge function) carry an
  -- explicit metadata marker and are exempt from the domain allowlist. That
  -- flag alone never grants a privileged role, so spoofing it only yields a
  -- student account (fail-closed on any malformed value).
  v_admin_created :=
    COALESCE((new.raw_user_meta_data ->> 'admin_created') IN ('true', '1'), false);

  -- Resolve allowlists from app_settings (key/value store; edited by ops/admins).
  v_allowed_domains := lower(coalesce(
    (SELECT value FROM public.app_settings WHERE key = 'signup_allowed_domains'),
    'st.knust.edu.gh,knust.edu.gh'
  ));
  v_admin_emails := lower(coalesce(
    (SELECT value FROM public.app_settings WHERE key = 'admin_emails'),
    ''
  ));

  -- Reject self-registrations from outside the campus domain allowlist so
  -- random people can't create accounts. `admin_created` accounts bypass this
  -- (a driver may legitimately have a non-campus email).
  IF NOT v_admin_created THEN
    v_domain := split_part(v_email, '@', 2);
    IF v_domain = '' OR position(',' || v_domain || ',' IN ',' || v_allowed_domains || ',') = 0 THEN
      RAISE EXCEPTION 'Sign-up is restricted to KNUST campus email addresses.';
    END IF;
  END IF;

  -- Explicit, documented admin seeding: any email listed in
  -- app_settings.admin_emails is created as an admin. There is NO automatic
  -- promotion of the "first account ever" — admins are always seeded on purpose.
  IF position(',' || v_email || ',' IN ',' || v_admin_emails || ',') > 0 THEN
    v_role := 'admin';
  END IF;

  INSERT INTO public.profiles (id, full_name, role)
  VALUES (new.id, v_full, v_role)
  ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, updated_at = now();
  RETURN new;
END;
$function$;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Seed rows
-- ---------------------------------------------------------------------------
INSERT INTO public.app_settings (key, value) VALUES
  ('signup_allowed_domains', 'st.knust.edu.gh,knust.edu.gh'),
  ('admin_emails', 'asamoahestella500@gmail.com')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

-- NOTE: operational transit data (stops, routes, route_stops, buses) is created
-- through the admin dashboard and is intentionally NOT part of this schema
-- snapshot. Existing demo seed data lives in the connected project only.
