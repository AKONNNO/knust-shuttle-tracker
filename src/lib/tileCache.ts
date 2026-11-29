/**
 * Tile caching system for offline map support.
 * Uses IndexedDB to store vector tiles and style assets.
 */
import { CAMPUS_CENTER, CAMPUS_BOUNDS } from "./constants";

const DB_NAME = "knust-shuttle-tiles";
const DB_VERSION = 1;
const STORE_TILES = "tiles";
const STORE_STYLES = "styles";
const STORE_META = "meta";
const TILE_ORIGIN = "https://tiles.openfreemap.org";

// Tile URLs follow pattern: /data/{layer}/{z}/{x}/{y}.pbf
const VECTOR_LAYER = "openmaptiles";

interface CacheMeta {
  version: number;
  lastCached: string | null;
  bounds: typeof CAMPUS_BOUNDS;
  cachedTiles: number;
}

/**
 * Open/initialize the IndexedDB database.
 */
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (e) => {
      const db = (e.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_TILES)) {
        db.createObjectStore(STORE_TILES, { keyPath: "url" });
      }
      if (!db.objectStoreNames.contains(STORE_STYLES)) {
        db.createObjectStore(STORE_STYLES, { keyPath: "url" });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "key" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Get a tile from cache.
 */
export async function getCachedTile(url: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_TILES, "readonly");
      const store = tx.objectStore(STORE_TILES);
      const req = store.get(url);
      req.onsuccess = () => {
        const result = req.result;
        resolve(result ? result.data : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

/**
 * Store a tile in cache.
 */
export async function cacheTile(url: string, data: ArrayBuffer): Promise<void> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_TILES, "readwrite");
      const store = tx.objectStore(STORE_TILES);
      const req = store.put({ url, data, cachedAt: Date.now() });
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Silently fail - caching is best-effort
  }
}

/**
 * Get a style asset from cache (sprites, fonts, icons).
 */
export async function getCachedStyle(url: string): Promise<string | null> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_STYLES, "readonly");
      const store = tx.objectStore(STORE_STYLES);
      const req = store.get(url);
      req.onsuccess = () => {
        const result = req.result;
        resolve(result ? result.data : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

/**
 * Store a style asset in cache.
 */
export async function cacheStyle(url: string, data: string): Promise<void> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_STYLES, "readwrite");
      const store = tx.objectStore(STORE_STYLES);
      const req = store.put({ url, data, cachedAt: Date.now() });
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Silently fail
  }
}

/**
 * Get cache metadata.
 */
export async function getCacheMeta(): Promise<CacheMeta | null> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readonly");
      const store = tx.objectStore(STORE_META);
      const req = store.get("cache-meta");
      req.onsuccess = () => {
        const result = req.result;
        resolve(result ? result.meta : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

/**
 * Update cache metadata.
 */
export async function updateCacheMeta(meta: CacheMeta): Promise<void> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readwrite");
      const store = tx.objectStore(STORE_META);
      const req = store.put({ key: "cache-meta", meta });
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Silently fail
  }
}

/**
 * Generate tile URLs for a bounding box at a given zoom level.
 */
function getTileUrlsForBounds(
  bounds: [[number, number], [number, number]],
  zoom: number
): string[] {
  const [[minLng, minLat], [maxLng, maxLat]] = bounds;

  // Convert lat/lng to tile coordinates
  const lat2tile = (lat: number, z: number) =>
    Math.floor(
      ((1 -
        Math.log(
          Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)
        ) /
          Math.PI) /
        2) *
        Math.pow(2, z)
    );
  const lng2tile = (lng: number, z: number) =>
    Math.floor(((lng + 180) / 360) * Math.pow(2, z));

  const z = Math.floor(zoom);
  const minX = lng2tile(minLng, z);
  const maxX = lng2tile(maxLng, z);
  const minY = lat2tile(maxLat, z);
  const maxY = lat2tile(minLat, z);

  const urls: string[] = [];
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      // Clamp to valid tile range
      const maxTile = Math.pow(2, z) - 1;
      const clampedX = Math.max(0, Math.min(maxTile, x));
      const clampedY = Math.max(0, Math.min(maxTile, y));
      urls.push(`${TILE_ORIGIN}/data/${VECTOR_LAYER}/${z}/${clampedX}/${clampedY}.pbf`);
    }
  }
  return urls;
}

/**
 * Pre-cache tiles for the campus area at zoom levels 14-18.
 * Returns progress callbacks.
 */
export interface CacheProgress {
  onProgress: (loaded: number, total: number) => void;
  onComplete: () => void;
  onError: (err: Error) => void;
}

export async function precacheCampusTiles(progress?: {
  onProgress?: (loaded: number, total: number) => void;
  onComplete?: () => void;
  onError?: (err: Error) => void;
}): Promise<{ cached: number; total: number }> {
  const zoomLevels = [14, 15, 16, 17, 18];
  const allUrls: string[] = [];

  // Generate URLs for each zoom level
  for (const z of zoomLevels) {
    allUrls.push(...getTileUrlsForBounds(CAMPUS_BOUNDS, z));
  }

  const total = allUrls.length;
  let cached = 0;
  const batchSize = 10; // Fetch 10 tiles at a time to avoid overwhelming the server

  for (let i = 0; i < allUrls.length; i += batchSize) {
    const batch = allUrls.slice(i, i + batchSize);

    try {
      const results = await Promise.allSettled(
        batch.map(async (url) => {
          // Check if already cached
          const existing = await getCachedTile(url);
          if (existing) {
            cached++;
            return;
          }

          // Fetch and cache
          const response = await fetch(url);
          if (response.ok) {
            const data = await response.arrayBuffer();
            await cacheTile(url, data);
            cached++;
          }
        })
      );

      // Report any errors
      const errors = results.filter((r) => r.status === "rejected");
      if (errors.length > 0 && errors.length === batch.length) {
        throw new Error("Failed to fetch tile batch");
      }

      progress?.onProgress?.(cached, total);
    } catch (err) {
      progress?.onError?.(err as Error);
    }
  }

  // Update metadata
  const existingMeta = await getCacheMeta();
  await updateCacheMeta({
    version: existingMeta?.version ?? 1,
    lastCached: new Date().toISOString(),
    bounds: CAMPUS_BOUNDS,
    cachedTiles: cached,
  });

  progress?.onComplete?.();

  return { cached, total };
}

/**
 * Check if tiles are already cached.
 */
export async function hasCachedTiles(): Promise<boolean> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_TILES, "readonly");
      const store = tx.objectStore(STORE_TILES);
      const req = store.count();
      req.onsuccess = () => resolve(req.result > 0);
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

/**
 * Get count of cached tiles.
 */
export async function getCachedTileCount(): Promise<number> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_TILES, "readonly");
      const store = tx.objectStore(STORE_TILES);
      const req = store.count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(0);
    });
  } catch {
    return 0;
  }
}

/**
 * Clear all cached tiles.
 */
export async function clearTileCache(): Promise<void> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_TILES, STORE_STYLES, STORE_META], "readwrite");
      tx.objectStore(STORE_TILES).clear();
      tx.objectStore(STORE_STYLES).clear();
      tx.objectStore(STORE_META).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Silently fail
  }
}

/**
 * Create a fetch interceptor that serves from cache when available.
 * Returns cleanup function.
 */
export function setupTileCaching(): () => void {
  const originalFetch = window.fetch.bind(window);

  const interceptor = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();

    // Only intercept OpenFreeMap tile requests
    if (!url.startsWith(TILE_ORIGIN)) {
      return originalFetch(input, init);
    }

    // Try cache first (cache-first strategy)
    const cached = await getCachedTile(url);
    if (cached) {
      return new Response(cached, {
        status: 200,
        headers: {
          "Content-Type": "application/x-protobuf",
          "Cache-Control": "public, max-age=31536000",
        },
      });
    }

    // Not in cache, fetch from network
    try {
      const response = await originalFetch(input, init);
      if (response.ok) {
        // Clone and cache in background
        const data = await response.clone().arrayBuffer();
        cacheTile(url, data).catch(() => {
          // Silently fail
        });
      }
      return response;
    } catch {
      // Network failed, return empty response for tiles
      return new Response(new ArrayBuffer(0), { status: 503 });
    }
  };

  window.fetch = interceptor;

  return () => {
    window.fetch = originalFetch;
  };
}

/**
 * Create a fetch interceptor for style assets (sprites, fonts).
 * Returns cleanup function.
 */
export function setupStyleCaching(): () => void {
  const originalFetch = window.fetch.bind(window);

  const interceptor = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();

    // Only intercept tile server requests
    if (!url.startsWith(TILE_ORIGIN)) {
      return originalFetch(input, init);
    }

    // Try cache first
    const cached = await getCachedStyle(url);
    if (cached) {
      const contentType = url.endsWith(".json") ? "application/json" : "text/plain";
      return new Response(cached, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=31536000",
        },
      });
    }

    // Fetch and cache
    try {
      const response = await originalFetch(input, init);
      if (response.ok) {
        const data = await response.clone().text();
        cacheStyle(url, data).catch(() => {
          // Silently fail
        });
      }
      return response;
    } catch {
      return new Response("", { status: 503 });
    }
  };

  window.fetch = interceptor;

  return () => {
    window.fetch = originalFetch;
  };
}
