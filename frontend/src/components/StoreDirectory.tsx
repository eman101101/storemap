import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import type { DirectoryStore } from '../types';

/**
 * "Maps in your area": the public directory of verified stores. Asks for the
 * shopper's location (or takes a typed place), then lists every verified
 * store within the radius, nearest first.
 */

/** A typed place → coordinates. The server asks the geocoder, so the
 *  browser only ever talks to its own origin. Best-effort; `label` is the
 *  text the user typed. */
async function geocodePlace(q: string): Promise<{ lat: number; lng: number; label: string } | null> {
  try {
    const hit = await api.geocode(q);
    return { ...hit, label: q };
  } catch {
    return null;
  }
}

function askLocation(): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This browser cannot ask for your location'));
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => reject(new Error(err.code === 1 ? 'Location was blocked — you can type a place instead' : 'Could not get your location')),
      { timeout: 8000, maximumAge: 300_000 }
    );
  });
}

const RADII = [5, 25, 100];

export default function StoreDirectory() {
  const [stores, setStores] = useState<DirectoryStore[] | null>(null);
  const [place, setPlace] = useState<{ lat: number; lng: number; label: string } | null>(null);
  const [typed, setTyped] = useState('');
  const [radius, setRadius] = useState(25);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = 'Find a store near you · StoreMap';
  }, []);

  const search = async (at: { lat: number; lng: number; label: string }, r = radius) => {
    setBusy(true);
    setError('');
    try {
      const { stores: rows } = await api.directory({ lat: at.lat, lng: at.lng, radius: r });
      setStores(rows);
      setPlace(at);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not search');
    } finally {
      setBusy(false);
    }
  };

  const useMyLocation = async () => {
    setBusy(true);
    setError('');
    try {
      const at = await askLocation();
      await search({ ...at, label: 'your location' });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not get your location');
    } finally {
      setBusy(false);
    }
  };

  const searchTyped = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!typed.trim()) return;
    setBusy(true);
    setError('');
    const at = await geocodePlace(typed.trim());
    if (!at) {
      setError('Could not find that place — try a city or postal code.');
      setBusy(false);
      return;
    }
    await search(at);
  };

  const changeRadius = (r: number) => {
    setRadius(r);
    if (place) void search(place, r);
  };

  return (
    <main className="container directory">
      <h1>Find a store near you</h1>
      <p className="muted" style={{ marginTop: -6 }}>
        Every store here has proved it owns its website — so the map you open is the business's own.
      </p>

      <div className="directory-controls">
        <button className="btn primary" onClick={useMyLocation} disabled={busy}>
          {busy ? 'Locating…' : '📍 Use my location'}
        </button>
        <div className="divider" style={{ margin: '0 4px' }}>or</div>
        <form onSubmit={searchTyped} className="directory-form">
          <input
            className="input"
            placeholder="City, postal code or address…"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-label="Search a place"
          />
          <button className="btn" disabled={busy || !typed.trim()}>Search</button>
        </form>
      </div>

      {place && (
        <div className="directory-radius">
          <span className="muted">Within</span>
          {RADII.map((r) => (
            <button key={r} className={`chip ${radius === r ? 'active' : ''}`} onClick={() => changeRadius(r)}>{r} km</button>
          ))}
          <span className="muted">of {place.label}</span>
        </div>
      )}
      {error && <div className="error-note">{error}</div>}

      {stores !== null && !busy && stores.length === 0 && (
        <div className="empty-state card">
          <div className="empty-art" aria-hidden>🗺️</div>
          <h2 style={{ margin: '0 0 6px' }}>No stores here yet</h2>
          <p style={{ margin: 0 }}>
            No verified store is listed within {radius} km of {place?.label}. Widen the radius, or check back soon.
          </p>
        </div>
      )}
      {stores && stores.length > 0 && (
        <ul className="directory-list">
          {stores.map((s) => (
            <li key={s.id} className="card directory-card">
              <div className="directory-main">
                <b>{s.name}</b>
                <span className="badge verified" title="Ownership verified">✓ Verified</span>
                {s.address && <span className="muted">{s.address}</span>}
                {s.description && <span className="muted" style={{ fontSize: 12.5 }}>{s.description.slice(0, 120)}</span>}
              </div>
              <div className="directory-side">
                {s.distance_km !== undefined && <b>{s.distance_km < 1 ? '<1' : Math.round(s.distance_km)} km</b>}
                <span className="muted" style={{ fontSize: 12 }}>{s.product_count.toLocaleString()} items</span>
                <Link to={`/s/${s.slug}`} className="btn sm primary">Open map</Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
