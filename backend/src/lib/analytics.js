/**
 * Search analytics: what shoppers looked for, whether the store had it, and
 * what they clicked. Written by the public beacon endpoint (and by the
 * server-side search), read by the owner's Analytics tab.
 */
import { db } from '../db.js';
import { newId } from '../db.js';

/** Store the query as typed, normalised: trimmed, lower-cased, ≤100 chars.
 *  Anything that is not a string (a number, an object) is not a search. */
export function normalizeQuery(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 100);
}

/** Record one search event. `clicked` is a product id for a click event. */
export function recordSearch(storeId, { q, hits = 0, clicked = null }) {
  const term = normalizeQuery(q);
  if (!term) return null;
  const id = newId();
  db.prepare(
    'INSERT INTO search_events (id, store_id, q, hits, clicked_product_id) VALUES (?, ?, ?, ?, ?)'
  ).run(id, storeId, term, Number.isFinite(hits) ? Math.max(0, Math.min(1e6, Math.round(hits))) : 0, clicked || null);
  return id;
}

/**
 * Aggregate a store's searches over the last N days: top queries, the
 * queries that found nothing ("searched and not in store"), daily counts,
 * and how often a search led to a click.
 */
export function searchAnalytics(storeId, days = 30) {
  const since = new Date(Date.now() - Math.min(365, Math.max(1, days)) * 86400_000).toISOString();
  const searches = db
    .prepare(
      `SELECT q, hits, COUNT(*) AS n, SUM(clicked_product_id IS NOT NULL) AS clicks
       FROM search_events
       WHERE store_id = ? AND created_at >= ? AND clicked_product_id IS NULL
       GROUP BY q ORDER BY n DESC, q LIMIT 200`
    )
    .all(storeId, since);
  // clicks arrive as their own rows (clicked_product_id set, no query text
  // worth grouping) — count them per query
  const clickRows = db
    .prepare(
      `SELECT q, COUNT(*) AS c FROM search_events
       WHERE store_id = ? AND created_at >= ? AND clicked_product_id IS NOT NULL GROUP BY q`
    )
    .all(storeId, since);
  const clicksByQ = new Map(clickRows.map((r) => [r.q, r.c]));
  const daily = db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS searches,
              SUM(hits = 0 AND clicked_product_id IS NULL) AS misses
       FROM search_events WHERE store_id = ? AND created_at >= ? AND clicked_product_id IS NULL
       GROUP BY day ORDER BY day`
    )
    .all(storeId, since);
  const top = searches.slice(0, 25).map((r) => ({
    q: r.q,
    searches: r.n,
    hits: r.hits,
    clicks: clicksByQ.get(r.q) ?? 0,
  }));
  const notFound = searches
    .filter((r) => r.hits === 0)
    .slice(0, 50)
    .map((r) => ({ q: r.q, searches: r.n }));
  const totalSearches = searches.reduce((a, r) => a + r.n, 0);
  const totalClicks = [...clicksByQ.values()].reduce((a, c) => a + c, 0);
  return {
    days,
    totalSearches,
    totalClicks,
    clickRate: totalSearches ? Math.round((totalClicks / totalSearches) * 100) : 0,
    top,
    notFound,
    daily: daily.map((d) => ({ day: d.day, searches: d.searches, misses: d.misses ?? 0 })),
  };
}
