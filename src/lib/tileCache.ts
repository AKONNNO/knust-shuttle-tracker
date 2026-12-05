/**
 * Fast viewport-based tile caching for offline map support.
 *
 * Caches vector tiles for BOTH basemaps the 3D view can use — OpenFreeMap's
 * light base (tiles.openfreemap.org) and CARTO's dark-matter GL base
 * (basemaps.cartocdn.com) — keyed by full tile URL, so light and dark mode
 * are both available offline. The store is bounded: once it exceeds MAX_TILES
 * the oldest entries (by cachedAt) are pruned, LRU-ish. All operations are
 * best-effort and non-blocking.
 */
const DB_NAME = "knust-shuttle-tiles-v2";
const DB_VERSION = 1;
const STORE_TILES = "tiles";

/** Hard cap on cached tiles — oldest (by cachedAt) are pruned past this. */
export const MAX_TILES = 2000;

// Vector tile origins: OpenFreeMap serves the OpenMapTiles schema at
// /data/openmaptiles; CARTO GL styles serve vector tiles from
// basemaps.cartocdn.com. transformRequest in the 3D view caches whatever tiles
// the active style actually fetches, so these bases just drive the viewport
// pre-warm below.
export const OPENFREEMAP_TILE_ORIGIN = "https://tiles.openfreemap.org";
export const CARTO_TILE_ORIGIN = "https://basemaps.cartocdn.com";
const TILE_ORIGINS = [OPENFREEMAP_TILE_ORIGIN, CARTO_TILE_ORIGIN] as const;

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
 * LRU-ish eviction: once the store exceeds `keep`, delete the oldest entries
 * (by the cachedAt index) in a fire-and-forget fashion. Non-blocking.
 */
async function pruneOldest(database: IDBDatabase, keep: number): Promise<void> {
  return new Promise((resolve) => {
    const countReq = database.transaction(STORE_TILES, "readonly").objectStore(STORE_TILES).count();
    countReq.onsuccess = () => {
      const count = countReq.result;
      if (count <= keep) return resolve();

      const toDelete = count - keep;
      const tx = database.transaction(STORE_TILES, "readwrite");
      const store = tx.objectStore(STORE_TILES);
      const index = store.index("cachedAt");
      let deleted = 0;
      const cursorReq = index.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor && deleted < toDelete) {
          store.delete(cursor.primaryKey);
          deleted++;
          cursor.continue();
        }
      };
      cursorReq.onerror = () => resolve();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    };
    countReq.onerror = () => resolve();
  });
}

/**
 * Store tile in cache (fire and forget, non-blocking). Also triggers eviction.
 */
export async function putTile(url: string, data: ArrayBuffer, zoom: number): Promise<void> {
  try {
    const database = await getDB();
    await new Promise<void>((resolve) => {
      const tx = database.transaction(STORE_TILES, "readwrite");
      tx.objectStore(STORE_TILES).put({ url, data, cachedAt: Date.now(), zoom });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve(); // Ignore errors
    });
    // Keep the store bounded without blocking the caller.
    void pruneOldest(database, MAX_TILES);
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
 * Derive the zoom level from a tile URL, e.g.
 * ".../data/openmaptiles/16/123/456.pbf" → 16, regardless of the origin.
 */
export function zoomForTileUrl(url: string): number {
  const m = url.match(/\/(\d+)\/\d+\/\d+\.(?:pbf|mvt)$/);
  return m ? Number(m[1]) : 0;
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
 * Vector-tile URL for a given origin/z/x/y. CARTO vector tiles live under
 * /vector/tiles; OpenFreeMap serves the OpenMapTiles schema at /data/openmaptiles.
 */
function tileUrlFor(origin: string, z: number, x: number, y: number): string {
  const prefix = origin === CARTO_TILE_ORIGIN ? "/vector/tiles" : `/data/${VECTOR_LAYER}`;
  return `${origin}${prefix}/${z}/${x}/${y}.pbf`;
}

/**
 * Get tile URLs for a bounding box at a specific zoom level, across every
 * supported basemap origin.
 */
function getTileUrls(bounds: [[number, number], [number, number]], zoom: number): string[] {
  const [[west, south], [east, north]] = bounds;
  const z = Math.floor(zoom);
  const maxTile = Math.pow(2, z) - 1;
  const urls: string[] = [];

  for (const origin of TILE_ORIGINS) {
    const [minX, minYTile] = latLngToTile(south, west, z);
    const [maxX, maxYTile] = latLngToTile(north, east, z);
    for (let x = Math.max(0, minX); x <= Math.min(maxTile, maxX); x++) {
      for (let y = Math.max(0, Math.min(maxTile, minYTile)); y <= Math.max(0, Math.min(maxTile, maxYTile)); y++) {
        urls.push(tileUrlFor(origin, z, x, y));
      }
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
