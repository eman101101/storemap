/** Address → coordinates via OSM Nominatim (free, 1 req/s polite tier).
 *  Port of backend/src/lib/geocode.js, for "maps in your area": results land
 *  in stores.lat/lng. Best-effort and failure-safe — a lookup that fails
 *  never blocks a store save. */
import type { Env } from './config';

const cache = new Map<string, { lat: number; lng: number } | null>(); // per isolate

export async function geocode(address: string): Promise<{ lat: number; lng: number } | null> {
  const key = String(address || '').trim();
  if (!key) return null;
  if (cache.has(key)) return cache.get(key) ?? null;
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(key)}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'StoreMap/1.0 (store mapping; contact: site owner)' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`nominatim ${res.status}`);
    const rows = (await res.json()) as { lat: string; lon: string }[];
    const hit = rows?.[0] ? { lat: Number(rows[0].lat), lng: Number(rows[0].lon) } : null;
    cache.set(key, hit);
    return hit;
  } catch {
    cache.set(key, null);
    return null;
  }
}

/** Best-effort: resolve and store, swallowing every failure. */
export async function maybeGeocode(env: Env, storeId: string, address: string): Promise<void> {
  if (!address) return;
  const hit = await geocode(address);
  if (hit) {
    const { run } = await import('./db');
    await run(env, 'UPDATE stores SET lat = ?, lng = ? WHERE id = ?', hit.lat, hit.lng, storeId).catch(() => {});
  }
}
