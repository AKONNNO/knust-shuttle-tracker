/**
 * Fast viewport-based tile caching for offline map support.
 * Only caches tiles currently visible + a small buffer around viewport.
 * Uses cache-first strategy for instant loading.
 */
import { CAMPUS_CENTER, CAMPUS_BOUNDS } from "./constants";

const DB_NAME = "knust-shuttle-tiles-v2";
const DB_VERSION = 1;
const STORE_TILES = "tiles";
const TILE_ORIGIN = "https://tiles.openfreemap.org";

// OpenFreeMap tile URL pattern
const VECTOR_LAYER = "openmaptiles";

interface TileEntry {
  url: string;
  data: ArrayBuffer;
  cachedAt: number;
  zoom: number;
}

let db: IDBDatabase | null = null;

function getDB(): Promise<IDBDatabase> {
  if (db) return Promise.resolve(db);

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (e) => {
      const database = (e.target as IDBOpenDBRequest).result;
      if (!database.objectStoreNames.contains(STORE_TILES)) {
        const store = database.createObjectStore(STORE_TILES, { keyPath: "url" });
        store.createIndex("zoom", "zoom", { unique: false });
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
 * Get tile from cache instantly.
 */
export async function getTile(url: string): Promise<ArrayBuffer | null> {
  try {
    const database = await getDB();
    return new Promise((resolve) => {
      const tx = database.transaction(STORE_TILES, "readonly");
      const req = tx.objectStore(STORE_TILES).get(url);
      req.onsuccess = () => resolve(req.result?.data ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/**
 * Store tile in cache (fire and forget, non-blocking).
 */
export async function putTile(url: string, data: ArrayBuffer, zoom: number): Promise<void> {
  try {
    const database = await getDB();
    return new Promise((resolve) => {
      const tx = database.transaction(STORE_TILES, "readwrite");
      tx.objectStore(STORE_TILES).put({ url, data, cachedAt: Date.now(), zoom });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve(); // Ignore errors
    });
  } catch {
    // Non-blocking
  }
}

/**
 * Get cached tile count.
 */
export async function getCachedCount(): Promise<number> {
  try {
    const database = await getDB();
    return new Promise((resolve) => {
      const tx = database.transaction(STORE_TILES, "readonly");
      const req = tx.objectStore(STORE_TILES).count();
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
export async function clearCache(): Promise<void> {
  try {
    const database = await getDB();
    return new Promise((resolve) => {
      const tx = database.transaction(STORE_TILES, "readwrite");
      tx.objectStore(STORE_TILES).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Non-blocking
  }
}

/**
 * Calculate tile coordinates from lat/lng.
 */
function latLngToTile(lat: number, lng: number, z: number): [number, number] {
  const n = Math.pow(2, z);
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [x, y];
}

/**
 * Get tile URLs for a bounding box at a specific zoom level.
 */
function getTileUrls(
  bounds: [[number, number], [number, number]],
  zoom: number
): string[] {
  const [[west, south], [east, north]] = bounds;
  const z = Math.floor(zoom);

  const [minX, minYTile] = latLngToTile(south, west, z);
  const [maxX, maxYTile] = latLngToTile(north, east, z);

  const maxTile = Math.pow(2, z) - 1;
  const urls: string[] = [];

  for (let x = Math.max(0, minX); x <= Math.min(maxTile, maxX); x++) {
    for (let y = Math.max(0, Math.min(maxTile, minYTile)); y <= Math.max(0, Math.min(maxTile, maxYTile)); y++) {
      urls.push(`${TILE_ORIGIN}/data/${VECTOR_LAYER}/${z}/${x}/${y}.pbf`);
    }
  }
  return urls;
}

/**
 * Get all tile URLs visible in the current map viewport.
 * Includes a buffer around the viewport for smoother panning.
 */
export function getViewportTiles(
  center: [number, number],
  zoom: number,
  width: number,
  height: number,
  buffer: number = 1
): { url: string; zoom: number }[] {
  const z = Math.floor(zoom);
  const tiles: { url: string; zoom: number }[] = [];

  // Calculate viewport bounds with buffer
  const latRad = (center[1] * Math.PI) / 180;
  const latDelta = (height / 2 / 256) * (360 / Math.pow(2, z)) / Math.cos(latRad);
  const lngDelta = ((width / 2 / 256) * (360 / Math.pow(2, z))) + buffer * (360 / Math.pow(2, z));

  const bounds: [[number, number], [number, number]] = [
    [center[0] - lngDelta, center[1] - latDelta],
    [center[0] + lngDelta, center[1] + latDelta],
  ];

  // Get tiles for current zoom
  for (const url of getTileUrls(bounds, zoom)) {
    tiles.push({ url, zoom: z });
  }

  // Also get tiles for adjacent zoom levels (better detail when zooming)
  if (z > 12) {
    for (const url of getTileUrls(bounds, z - 1)) {
      tiles.push({ url, zoom: z - 1 });
    }
  }
  if (z < 18) {
    for (const url of getTileUrls(bounds, z + 1)) {
      tiles.push({ url, zoom: z + 1 });
    }
  }

  return tiles;
}

/**
 * Cache visible tiles quickly using requestIdleCallback.
 * Returns immediately, caches in background.
 */
export function cacheViewportTiles(
  tiles: { url: string; zoom: number }[],
  onCacheHit?: (url: string) => void
): () => void {
  let cancelled = false;
  let pending = tiles.length;
  const batchSize = 5; // Small batches for speed

  function processBatch(startIndex: number) {
    if (cancelled || startIndex >= tiles.length) return;

    const batch = tiles.slice(startIndex, startIndex + batchSize);

    Promise.all(
      batch.map(async (tile) => {
        if (cancelled) return;

        // Check cache first
        const cached = await getTile(tile.url);
        if (cached) {
          onCacheHit?.(tile.url);
          return;
        }

        // Fetch and cache
        try {
          const response = await fetch(tile.url);
          if (response.ok && !cancelled) {
            const data = await response.arrayBuffer();
            await putTile(tile.url, data, tile.zoom);
          }
        } catch {
          // Ignore network errors silently
        }
      })
    ).then(() => {
      pending -= batch.length;
      if (!cancelled && pending > 0 && !cancelled) {
        // Use requestIdleCallback for non-blocking caching
        if ("requestIdleCallback" in window) {
          requestIdleCallback(() => processBatch(startIndex + batchSize), { timeout: 1000 });
        } else {
          setTimeout(() => processBatch(startIndex + batchSize), 16);
        }
      }
    });
  }

  // Start caching immediately for visible tiles, lazy for others
  processBatch(0);

  return () => {
    cancelled = true;
  };
}

/**
 * Pre-cache tiles for a style (sprites, fonts).
 * Non-blocking.
 */
export function prefetchStyleAssets(styleUrl: string): void {
  // Fetch style JSON to find asset URLs
  fetch(styleUrl)
    .then((r) => r.json())
    .then((style) => {
      const baseUrl = styleUrl.replace(/\/[^/]+$/, "");

      // Prefetch sprite images
      if (style.sprite) {
        const spriteUrl = style.sprite.startsWith("http")
          ? style.sprite
          : `${baseUrl}/${style.sprite}`;

        // Just trigger the fetch to cache it
        fetch(spriteUrl + ".png").catch(() => {});
        fetch(spriteUrl + "@2x.png").catch(() => {});
        fetch(spriteUrl + ".json").catch(() => {});
      }

      // Prefetch glyphs (fonts)
      if (style.glyphs) {
        const glyphBase = style.glyphs.replace("{fontstack}/{range}.pbf", "");
        // Prefetch common font ranges
        for (let i = 0; i <= 6; i++) {
          fetch(`${glyphBase}/Open%20Sans%20Regular/${i * 256}-${(i + 1) * 256 - 1}.pbf`).catch(() => {});
        }
      }
    })
    .catch(() => {});
}
