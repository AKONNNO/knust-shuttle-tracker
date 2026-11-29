/**
 * Fast IndexedDB cache for OSM buildings data.
 * Allows instant loading from cache on revisit.
 */
import { CAMPUS_CENTER, CORE_CAMPUS_BBOX } from "./constants";

const DB_NAME = "knust-shuttle-buildings-v1";
const DB_VERSION = 1;
const STORE_NAME = "campus-buildings";

const TILE_ORIGIN = "https://tiles.openfreemap.org";
const CORE_BBOX_KEY = CORE_CAMPUS_BBOX.join(",");

interface BuildingsCacheEntry {
  key: string;
  data: unknown;
  cachedAt: number;
}

let db: IDBDatabase | null = null;

function getDB(): Promise<IDBDatabase> {
  if (db) return Promise.resolve(db);

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (e) => {
      const database = (e.target as IDBOpenDBRequest).result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: "key" });
        store.createIndex("cachedAt", "cachedAt", { unique: false });
      }
    };

    request.onsuccess = () => {
      db = request.result;
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Get cached buildings data instantly.
 */
export async function getCachedBuildings(): Promise<unknown | null> {
  try {
    const database = await getDB();
    return new Promise((resolve) => {
      const tx = database.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(CORE_BBOX_KEY);
      req.onsuccess = () => {
        const entry = req.result as BuildingsCacheEntry | undefined;
        if (entry) {
          // Check if cache is still valid (7 days)
          const age = Date.now() - entry.cachedAt;
          const maxAge = 7 * 24 * 60 * 60 * 1000;
          if (age < maxAge) {
            resolve(entry.data);
            return;
          }
        }
        resolve(null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/**
 * Store buildings data in cache (fire and forget).
 */
export async function cacheBuildings(data: unknown): Promise<void> {
  try {
    const database = await getDB();
    return new Promise((resolve) => {
      const tx = database.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({
        key: CORE_BBOX_KEY,
        data,
        cachedAt: Date.now(),
      } as BuildingsCacheEntry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Non-blocking
  }
}

/**
 * Pre-fetch buildings data in background.
 * Returns immediately, fetches asynchronously.
 */
export function prefetchBuildings(): () => void {
  let cancelled = false;

  // Use requestIdleCallback for non-blocking fetch
  const doFetch = () => {
    if (cancelled) return;
    
    // First check cache
    getCachedBuildings().then((cached) => {
      if (cancelled) return;
      
      if (cached) {
        // Already have valid cache, refresh in background
        fetchAndCache();
      } else {
        // No cache, fetch immediately
        fetchAndCache();
      }
    });
  };

  const fetchAndCache = async () => {
    if (cancelled) return;
    
    try {
      const res = await fetch(`/api/osm-buildings?bbox=${CORE_BBOX_KEY}`);
      if (res.ok && !cancelled) {
        const data = await res.json();
        await cacheBuildings(data);
      }
    } catch {
      // Ignore network errors
    }
  };

  if ("requestIdleCallback" in window) {
    requestIdleCallback(doFetch, { timeout: 2000 });
  } else {
    setTimeout(doFetch, 100);
  }

  return () => {
    cancelled = true;
  };
}

/**
 * Pre-cache tiles for the campus area at zoom levels 14-18.
 * This makes the 3D map load instantly after first visit.
 */
export function prefetchCampusTiles(): () => void {
  let cancelled = false;
  const batchSize = 10;

  // Calculate tile coordinates for campus center
  function latLngToTile(lat: number, lng: number, z: number): [number, number] {
    const n = Math.pow(2, z);
    const x = Math.floor(((lng + 180) / 360) * n);
    const latRad = (lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
    return [x, y];
  }

  function getTileUrls(bounds: [[number, number], [number, number]], zoom: number): string[] {
    const [[west, south], [east, north]] = bounds;
    const z = Math.floor(zoom);
    const [minX, minYTile] = latLngToTile(south, west, z);
    const [maxX, maxYTile] = latLngToTile(north, east, z);
    const maxTile = Math.pow(2, z) - 1;
    const urls: string[] = [];

    for (let x = Math.max(0, minX); x <= Math.min(maxTile, maxX); x++) {
      for (let y = Math.max(0, Math.min(maxTile, minYTile)); y <= Math.max(0, Math.min(maxTile, maxYTile)); y++) {
        urls.push(`${TILE_ORIGIN}/data/openmaptiles/${z}/${x}/${y}.pbf`);
      }
    }
    return urls;
  }

  function getViewportBounds(center: [number, number], zoom: number): [[number, number], [number, number]] {
    const [lng, lat] = center;
    const z = Math.floor(zoom);
    const latRad = (lat * Math.PI) / 180;
    const latDelta = (256 / 2 / 256) * (360 / Math.pow(2, z)) / Math.cos(latRad);
    const lngDelta = (256 / 2 / 256) * (360 / Math.pow(2, z));

    return [
      [lng - lngDelta * 1.5, lat - latDelta * 1.5],
      [lng + lngDelta * 1.5, lat + latDelta * 1.5],
    ];
  }

  const fetchTile = async (url: string) => {
    // Try to get from tile cache first
    const { getTile, putTile } = await import("./tileCache");
    const cached = await getTile(url);
    if (cached) return; // Already cached

    try {
      const res = await fetch(url);
      if (res.ok && !cancelled) {
        const data = await res.arrayBuffer();
        await putTile(url, data, parseInt(url.split("/")[5]) || 0);
      }
    } catch {
      // Ignore errors
    }
  };

  const doFetch = () => {
    if (cancelled) return;

    const bounds = getViewportBounds([CAMPUS_CENTER.lng, CAMPUS_CENTER.lat], 17);
    const allUrls: string[] = [];

    // Get tiles for zoom levels 15-18 (critical for 3D map)
    for (let z = 15; z <= 18; z++) {
      allUrls.push(...getTileUrls(bounds, z));
    }

    // Deduplicate
    const uniqueUrls = [...new Set(allUrls)];

    let index = 0;
    const processBatch = () => {
      if (cancelled || index >= uniqueUrls.length) return;

      const batch = uniqueUrls.slice(index, index + batchSize);
      index += batchSize;

      Promise.all(batch.map(fetchTile)).then(() => {
        if (!cancelled && index < uniqueUrls.length) {
          if ("requestIdleCallback" in window) {
            requestIdleCallback(processBatch, { timeout: 500 });
          } else {
            setTimeout(processBatch, 16);
          }
        }
      });
    };

    // Start processing
    if ("requestIdleCallback" in window) {
      requestIdleCallback(processBatch, { timeout: 1000 });
    } else {
      setTimeout(processBatch, 500);
    }
  };

  // Start with a small delay to not compete with initial page load
  if ("requestIdleCallback" in window) {
    requestIdleCallback(doFetch, { timeout: 3000 });
  } else {
    setTimeout(doFetch, 2000);
  }

  return () => {
    cancelled = true;
  };
}
