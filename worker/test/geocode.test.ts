/**
 * The geocoder (src/geocode.ts) — best-effort, failure-safe — against a
 * stand-in for Nominatim. Its cache lives in the module's closure, one per
 * isolate: a fresh module per test is a fresh isolate, so nothing one test
 * looked up is remembered by the next.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrate } from '../src/migrate';
import { sqliteEnv, insertUser } from './helpers/d1';

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
/** What the module says it is when it asks — Nominatim's polite tier wants to know who is calling. */
const AGENT = 'StoreMap/1.0 (store mapping; contact: site owner)';

/** A fresh module — and so a fresh cache. */
async function freshGeocode() {
  vi.resetModules();
  return import('../src/geocode');
}

/** Nominatim, answering every request with `reply`. It notes what it was asked. */
function nominatim(reply: () => Response | Promise<Response>) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      asked.push({ url: String(input), headers: init?.headers as Record<string, string> });
      return reply();
    }),
  );
  return asked;
}

/** The one result Nominatim holds for a place. */
const found = (lat: string, lon: string) => new Response(JSON.stringify([{ lat, lon }]), { status: 200 });
const notFound = () => new Response('[]', { status: 200 });

afterEach(() => vi.unstubAllGlobals());

describe('geocode', () => {
  it('asks Nominatim for the address as trimmed, saying who it is, and answers the result', async () => {
    const asked = nominatim(() => found('51.5033', '-0.1276'));
    const { geocode } = await freshGeocode();
    expect(await geocode('  10 Downing Street, London  ')).toEqual({ lat: 51.5033, lng: -0.1276 });
    expect(asked).toEqual([
      {
        url: `${NOMINATIM}?format=json&limit=1&q=${encodeURIComponent('10 Downing Street, London')}`,
        headers: { 'User-Agent': AGENT },
      },
    ]);
  });

  it('is nothing for an empty address, and asks nobody', async () => {
    const asked = nominatim(() => found('1', '2'));
    const { geocode } = await freshGeocode();
    for (const address of ['', '   ', '\n']) expect(await geocode(address), JSON.stringify(address)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('remembers a place once it has looked it up: the same answer, and nobody asked again', async () => {
    const asked = nominatim(() => found('48.8566', '2.3522'));
    const { geocode } = await freshGeocode();
    expect(await geocode('Paris')).toEqual({ lat: 48.8566, lng: 2.3522 });
    expect(await geocode('Paris')).toEqual({ lat: 48.8566, lng: 2.3522 });
    // the key is the address as trimmed: a little more or less space is the same place
    expect(await geocode('  Paris ')).toEqual({ lat: 48.8566, lng: 2.3522 });
    expect(asked).toHaveLength(1);
  });

  it('is nothing for a place Nominatim does not know — and it is remembered as nothing', async () => {
    const asked = nominatim(notFound);
    const { geocode } = await freshGeocode();
    expect(await geocode('Middle of the Atlantic')).toBeNull();
    expect(await geocode('Middle of the Atlantic')).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it('is nothing when Nominatim cannot answer, and never throws', async () => {
    const { geocode } = await freshGeocode();
    const troubles: [string, () => Response | Promise<Response>][] = [
      ['rate limited', () => new Response('Too Many Requests', { status: 429 })],
      ['down', () => new Response('Bad Gateway', { status: 502 })],
      ['cut off', () => Promise.reject(new Error('fetch failed'))],
      ['talking nonsense', () => new Response('<html>Gateway Timeout</html>', { status: 200 })],
      ['an empty answer', () => new Response('', { status: 200 })],
    ];
    for (const [place, reply] of troubles) {
      nominatim(reply);
      expect(await geocode(`somewhere ${place}`), place).toBeNull();
    }
  });

  it('takes the first result of the one it asked for', async () => {
    nominatim(() => new Response(JSON.stringify([{ lat: '1.5', lon: '2.5' }, { lat: '9', lon: '9' }]), { status: 200 }));
    const { geocode } = await freshGeocode();
    expect(await geocode('First of many')).toEqual({ lat: 1.5, lng: 2.5 });
  });
});

describe('maybeGeocode', () => {
  /** A migrated database with one store, `s1`, and its coordinates. */
  async function fresh() {
    const { env, close } = sqliteEnv();
    await migrate(env);
    await insertUser(env, 'u1');
    await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'u1', 'Corner Shop', 'corner-shop')").run();
    const where = async () =>
      (await env.DB.prepare('SELECT lat, lng FROM stores WHERE id = ?').bind('s1').first<{ lat: number | null; lng: number | null }>())!;
    const place = async (lat: number | null, lng: number | null) =>
      env.DB.prepare('UPDATE stores SET lat = ?, lng = ? WHERE id = ?').bind(lat, lng, 's1').run();
    return { env, close, where, place };
  }

  it('stores the coordinates it finds on the store', async () => {
    const { env, close, where } = await fresh();
    nominatim(() => found('51.5', '-0.12'));
    const { maybeGeocode } = await freshGeocode();
    await maybeGeocode(env, 's1', '1 Main Street');
    expect(await where()).toEqual({ lat: 51.5, lng: -0.12 });
    close();
  });

  it('does nothing, and asks nobody, without an address', async () => {
    const { env, close, where, place } = await fresh();
    await place(4, 5);
    const asked = nominatim(() => found('51.5', '-0.12'));
    const { maybeGeocode } = await freshGeocode();
    await maybeGeocode(env, 's1', '');
    expect(await where()).toEqual({ lat: 4, lng: 5 });
    expect(asked).toEqual([]);
    close();
  });

  it('leaves the coordinates a store already has when the place is not found', async () => {
    const { env, close, where, place } = await fresh();
    await place(4, 5);
    nominatim(notFound);
    const { maybeGeocode } = await freshGeocode();
    await maybeGeocode(env, 's1', 'Nowhere in particular');
    expect(await where()).toEqual({ lat: 4, lng: 5 });
    close();
  });

  it('swallows a write that fails: a lookup never blocks a store save', async () => {
    const { env, close, where } = await fresh();
    nominatim(() => found('51.5', '-0.12'));
    const { maybeGeocode } = await freshGeocode();
    // from here on the database refuses every write, as it would during an outage
    await env.DB.prepare('PRAGMA query_only = ON').run();
    await expect(maybeGeocode(env, 's1', '1 Main Street')).resolves.toBeUndefined();
    expect(await where()).toEqual({ lat: null, lng: null }); // nothing was written
    close();
  });
});
