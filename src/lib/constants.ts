// Campus + app-wide configuration.

export interface LngLat {
  lat: number;
  lng: number;
}

/** KNUST campus, Kumasi, Ghana. */
export const CAMPUS_CENTER: LngLat = { lat: 6.6745, lng: -1.5716 };

/** Sensible campus panning box: [[minLng, minLat], [maxLng, maxLat]]. */
export const CAMPUS_BOUNDS: [[number, number], [number, number]] = [
  [-1.605, 6.648],
  [-1.535, 6.705],
];

/**
 * Core campus AOI for the 3D OSM block map: a ~1.5 × 1.5 km box centred on
 * CAMPUS_CENTER. Formatted as [minLon, minLat, maxLon, maxLat] (Overpass
 * bbox ordering).
 */
export const CORE_CAMPUS_BBOX: [number, number, number, number] = [
  -1.5875,
  6.6665,
  -1.5557,
  6.6825,
];

export const DEFAULT_ZOOM = 15.3;
export const DEFAULT_MIN_ZOOM = 14;
export const DEFAULT_MAX_ZOOM = 18.5;

/** A bus with no update within this window is considered offline. */
export const OFFLINE_THRESHOLD_MS = 45_000;

/** Driver pushes a fresh location every ~4s. */
export const DRIVER_LOCATION_INTERVAL_MS = 4_000;

/** Distance (m) from the final stop at which the driver is alerted to wrap up. */
export const FINAL_STOP_RADIUS_M = 150;

/** Distance travelled along the route that counts as crossing the loop start. */
export const LOOP_WRAP_HYSTERESIS_M = 200;

/** Default campus shuttle cruise speed used for ETA fallback (m/s). */
export const FALLBACK_SPEED_MPS = 8;

/**
 * localStorage flag marking that the user has opened the 3D view at least once.
 * The idle campus-tile pre-cache (main.tsx) only runs once this is set, so
 * first-load bandwidth isn't spent on tiles nobody has asked for yet.
 */
export const THREED_VIEW_USED_KEY = "knust-shuttle-3d-used";

/**
 * Default campus email domains accepted for self-registration. Mirrors
 * app_settings.signup_allowed_domains — the server-side trigger is the source
 * of truth; this is only used for a friendly client-side pre-check on the
 * signup form so off-domain users get a clear message instead of a generic
 * database error.
 */
export const SIGNUP_ALLOWED_DOMAINS = ["st.knust.edu.gh", "knust.edu.gh"];

/**
 * Public origin used for auth email links (reset + sign-up confirmation).
 * Set `VITE_SITE_URL` to the deployed site so links sent from a preview or
 * localhost session point at the real site — the URL must also be
 * allow-listed in Supabase (Auth → URL Configuration → Redirect URLs).
 */
export const appOrigin = () =>
  (import.meta.env.VITE_SITE_URL as string | undefined)?.trim() || window.location.origin;

/** Stable auth redirect targets (built at runtime from the origin). */
export const authUrls = (origin: string) => ({
  callback: new URL("/auth/callback", origin).href,
  reset: new URL("/reset-password", origin).href,
});
