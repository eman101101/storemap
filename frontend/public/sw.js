/* StoreMap's service worker (registered by a production build only — see
 * src/main.tsx). What it keeps, and when each copy is used:
 * - App shell: network-first, cached fallback (instant offline reload).
 * - Public store payloads: network-first, the saved map as the fallback when
 *   there is no signal — the QR flow works offline after the first view;
 *   routes/flights are pure client-side math and run offline.
 * - Demo product photos (/media/*) come from the database and can be
 *   re-picked under the same url: stale-while-revalidate, so a changed photo
 *   still comes through.
 * - Never caches /api/* except public stores; uploads are immutable (1y).
 */
const SHELL_CACHE = 'storemap-shell-v2';
const DATA_CACHE = 'storemap-data-v2';
const CACHE_PREFIX = 'storemap-';
const ASSETS_MAX = 200;
const ASSETS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // ~30 days
/** How long a saved map waits for the server before it answers on its own. */
const OFFLINE_AFTER_MS = 4000;

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL_CACHE)
      .then((c) => c.addAll(['/', '/manifest.webmanifest', '/icon.svg']))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      // prune our own caches from older deployments (versioned names only —
      // never touch caches this app doesn't own)
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith(CACHE_PREFIX) && k !== SHELL_CACHE && k !== DATA_CACHE)
          .map((k) => caches.delete(k))
      );
      // best-effort housekeeping on the shell cache: hashed /assets/ entries
      // accumulate across deployments — evict stale ones, cap the rest
      try {
        const c = await caches.open(SHELL_CACHE);
        const dated = [];
        for (const req of await c.keys()) {
          if (!new URL(req.url).pathname.startsWith('/assets/')) continue;
          const res = await c.match(req);
          dated.push([req, Date.parse(res?.headers.get('date') || '') || 0]);
        }
        const now = Date.now();
        for (const [req, when] of dated) {
          if (when && when < now - ASSETS_MAX_AGE_MS) await c.delete(req);
        }
        if (dated.length > ASSETS_MAX) {
          dated.sort((a, b) => a[1] - b[1]); // oldest (undated first) go
          for (const [req] of dated.slice(0, dated.length - ASSETS_MAX)) await c.delete(req);
        }
      } catch {
        /* housekeeping is best-effort */
      }
      await self.clients.claim();
    })()
  );
});

/** Does a public store payload carry a map? (Anything that is not one does.) */
async function hasMap(res) {
  try {
    const body = await res.json();
    return !Array.isArray(body.elements) || body.elements.length > 0;
  } catch {
    return true;
  }
}

/** The server's answer to a public store request, kept for the next time there is no signal. */
async function fetched(request) {
  const res = await fetch(request, { cache: 'no-cache' });
  // a payload with no map in it is a store caught mid-update (its old
  // rows gone, its new ones not yet in). It may be shown if that is all
  // there is, but it is never kept: an offline copy of it is "0 items"
  // for as long as the copy lasts.
  if (res.ok && (await hasMap(res.clone()))) {
    const cache = await caches.open(DATA_CACHE);
    await cache.put(request, res.clone());
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/uploads/')) {
    e.respondWith(
      caches.open(SHELL_CACHE).then((c) =>
        c.match(e.request).then((hit) =>
          hit || fetch(e.request).then((res) => { c.put(e.request, res.clone()); return res; })
        )
      )
    );
    return;
  }

  if (/^\/media\/(?:gen\/)?[a-z0-9-]+\.(?:jpe?g|png|webp|svg)$/.test(url.pathname)) {
    e.respondWith(
      caches.open(SHELL_CACHE).then((c) =>
        c.match(e.request).then((hit) => {
          const net = fetch(e.request)
            .then((res) => { if (res.ok) c.put(e.request, res.clone()); return res; })
            .catch(() => hit);
          return hit || net;
        })
      )
    );
    return;
  }

  if (/^\/api\/public\/stores\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
    // Network first: a shopper coming back sees the map as it is now. (The
    // saved copy used to answer first, which left every returning shopper one
    // visit behind the owner's edits.) The answer is asked for past the
    // browser's own cache too — cache: 'no-cache' — because the site lets a
    // browser keep one for hours. With no signal, or none within
    // OFFLINE_AFTER_MS, the saved map answers: the QR flow still works offline
    // after a first view.
    const net = fetched(e.request);
    e.waitUntil(net.catch(() => {})); // a late answer is still kept for next time
    e.respondWith(
      caches.open(DATA_CACHE).then((c) => c.match(e.request)).then((hit) => {
        if (!hit) return net;
        return new Promise((resolve) => {
          const timer = setTimeout(() => resolve(hit), OFFLINE_AFTER_MS);
          net.then(
            (res) => { clearTimeout(timer); resolve(res); },
            () => { clearTimeout(timer); resolve(hit); },
          );
        });
      })
    );
    return;
  }

  if (!url.pathname.startsWith('/api/')) {
    // only HTML navigations maintain the offline shell — other same-origin
    // GETs (manifest, icons, misc files) are served from their own cache
    // entries and must never overwrite the '/' shell key
    if (e.request.mode !== 'navigate') {
      e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
      return;
    }
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/'))
    );
  }
});
