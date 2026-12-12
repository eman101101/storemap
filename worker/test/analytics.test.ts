/**
 * Search analytics on D1 (src/analytics.ts): what becomes of a query as it is
 * recorded, and what the owner's aggregate makes of the rows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config';
import { migrate } from '../src/migrate';
import { normalizeQuery, recordSearch, searchAnalytics } from '../src/analytics';
import { sqliteEnv, insertUser } from './helpers/d1';

interface EventRow {
  id: string;
  q: string;
  hits: number;
  clicked_product_id: string | null;
  created_at: string;
}

/** A migrated database with two stores, `s1` and `s2`. */
async function fresh() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  await insertUser(env, 'u1');
  await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'u1', 'One', 'one'), ('s2', 'u1', 'Two', 'two')").run();
  const events = (storeId = 's1') =>
    env.DB.prepare('SELECT id, q, hits, clicked_product_id, created_at FROM search_events WHERE store_id = ? ORDER BY rowid').bind(storeId).all<EventRow>().then((r) => r.results);
  return { env, close, events };
}

/** One event, written straight to the table at a time of the test's choosing. */
let sequence = 0;
const written = (env: Env, storeId: string, q: string, hits: number, clicked: string | null, createdAt: string) =>
  env.DB.prepare('INSERT INTO search_events (id, store_id, q, hits, clicked_product_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(`e-${++sequence}`, storeId, q, hits, clicked, createdAt)
    .run();

/** A fixed "now" for the aggregate's window; the rows are placed around it. */
const NOW = new Date('2026-12-11T12:00:00Z');

afterEach(() => vi.useRealTimers());

describe('normalizeQuery', () => {
  it('trims, lower-cases and folds runs of whitespace into one space', () => {
    expect(normalizeQuery('  Oat   MILK\n\t2% ')).toBe('oat milk 2%');
    expect(normalizeQuery('milk')).toBe('milk');
  });

  it('is no search at all for anything that is not a string, or only whitespace', () => {
    for (const raw of [null, undefined, 42, {}, [], true, '   ', '\n\t ']) expect(normalizeQuery(raw), String(raw)).toBe('');
  });

  it('keeps the first 100 characters — counted once runs of whitespace are folded', () => {
    expect(normalizeQuery(`${'a'.repeat(60)}     ${'b'.repeat(60)}`)).toBe(`${'a'.repeat(60)} ${'b'.repeat(39)}`);
    expect(normalizeQuery('x'.repeat(100))).toHaveLength(100);
    expect(normalizeQuery('x'.repeat(101))).toBe('x'.repeat(100));
  });
});

describe('recordSearch', () => {
  it('stores the query normalised, and hands back the id of its row', async () => {
    const { env, close, events } = await fresh();
    const id = await recordSearch(env, 's1', { q: '  Oat   Milk ', hits: 2, clicked: 'p1' });
    expect(id).toEqual(expect.any(String));
    expect(await events()).toEqual([{ id, q: 'oat milk', hits: 2, clicked_product_id: 'p1', created_at: expect.any(String) }]);
    close();
  });

  it('writes nothing, and answers null, for a query that is nothing', async () => {
    const { env, close, events } = await fresh();
    for (const q of ['', '   ', 42, null, undefined]) expect(await recordSearch(env, 's1', { q }), String(q)).toBeNull();
    expect(await events()).toEqual([]);
    close();
  });

  it('keeps `hits` whole and between 0 and a million; anything that is not a number is none', async () => {
    const { env, close, events } = await fresh();
    const at = [2.6, 2.4, -5, 2e6, NaN, Infinity, '7', null, undefined];
    for (const hits of at) await recordSearch(env, 's1', { q: `q${at.indexOf(hits)}`, hits: hits as number });
    expect((await events()).map((e) => e.hits)).toEqual([3, 2, 0, 1e6, 0, 0, 0, 0, 0]);
    close();
  });

  it('records a click as the product clicked — and no click as none', async () => {
    const { env, close, events } = await fresh();
    await recordSearch(env, 's1', { q: 'oat', clicked: 'p1' });
    await recordSearch(env, 's1', { q: 'rye', clicked: '' });
    await recordSearch(env, 's1', { q: 'rice' });
    expect((await events()).map((e) => [e.q, e.clicked_product_id])).toEqual([['oat', 'p1'], ['rye', null], ['rice', null]]);
    close();
  });
});

describe('searchAnalytics', () => {
  it('is all zeros and nothing listed for a store nobody has searched', async () => {
    const { env, close } = await fresh();
    expect(await searchAnalytics(env, 's1')).toEqual({ days: 30, totalSearches: 0, totalClicks: 0, clickRate: 0, top: [], notFound: [], daily: [] });
    close();
  });

  it('counts the searches a query at a time, the clicks on them, and the ones that found nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { env, close } = await fresh();
    const today = '2026-12-11 10:00:00';
    for (const _ of [1, 2, 3]) await written(env, 's1', 'oat milk', 2, null, today);
    await written(env, 's1', 'oat milk', 0, 'p1', today); // the click: not a search
    await written(env, 's1', 'beans', 5, null, today);
    await written(env, 's1', 'bread', 0, null, today);

    expect(await searchAnalytics(env, 's1')).toEqual({
      days: 30,
      totalSearches: 5,
      totalClicks: 1,
      clickRate: 20, // one click in five searches, as a whole percentage
      // most searched first, ties in alphabetical order
      top: [
        { q: 'oat milk', searches: 3, hits: 2, clicks: 1 },
        { q: 'beans', searches: 1, hits: 5, clicks: 0 },
        { q: 'bread', searches: 1, hits: 0, clicks: 0 },
      ],
      notFound: [{ q: 'bread', searches: 1 }],
      daily: [{ day: '2026-12-11', searches: 5, misses: 1 }],
    });
    close();
  });

  it('counts each day on its own, a miss being a search that found nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { env, close } = await fresh();
    await written(env, 's1', 'milk', 1, null, '2026-12-11 10:00:00');
    await written(env, 's1', 'x', 0, null, '2026-12-11 11:00:00');
    await written(env, 's1', 'milk', 0, null, '2026-12-10 08:00:00');
    await written(env, 's1', 'milk', 3, null, '2026-12-10 09:00:00');
    await written(env, 's1', 'milk', 0, 'p1', '2026-12-10 10:00:00'); // a click is in neither number
    expect((await searchAnalytics(env, 's1')).daily).toEqual([
      { day: '2026-12-10', searches: 2, misses: 1 },
      { day: '2026-12-11', searches: 2, misses: 1 },
    ]);
    close();
  });

  it('counts a store’s own searches alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { env, close } = await fresh();
    await written(env, 's1', 'milk', 1, null, '2026-12-11 10:00:00');
    await written(env, 's2', 'milk', 0, null, '2026-12-11 10:00:00');
    await written(env, 's2', 'bread', 0, 'p2', '2026-12-11 10:00:00');
    expect(await searchAnalytics(env, 's1')).toMatchObject({ totalSearches: 1, totalClicks: 0, notFound: [] });
    expect(await searchAnalytics(env, 's2')).toMatchObject({ totalSearches: 1, totalClicks: 1, notFound: [{ q: 'milk', searches: 1 }] });
    close();
  });

  it('looks back `days` days — and no further than a year, nor less than one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { env, close } = await fresh();
    await written(env, 's1', 'half-an-hour-ago', 1, null, '2026-12-11 11:30:00');
    await written(env, 's1', 'twenty-nine-days-ago', 1, null, '2026-11-12 09:00:00');
    await written(env, 's1', 'thirty-one-days-ago', 1, null, '2026-11-10 09:00:00');
    await written(env, 's1', 'ten-months-ago', 1, null, '2026-02-11 09:00:00');
    await written(env, 's1', 'thirteen-months-ago', 1, null, '2025-11-10 09:00:00');
    await written(env, 's1', 'two-days-ago', 1, null, '2026-12-09 09:00:00');
    const found = async (days: number) => (await searchAnalytics(env, 's1', days)).top.map((t) => t.q);
    expect(await found(30)).toEqual(['half-an-hour-ago', 'twenty-nine-days-ago', 'two-days-ago']);
    // 400 days is a year, no more: ten months back is in, thirteen is out
    expect(await found(400)).toEqual(['half-an-hour-ago', 'ten-months-ago', 'thirty-one-days-ago', 'twenty-nine-days-ago', 'two-days-ago']);
    // and nothing at all is one day
    expect(await found(0)).toEqual(['half-an-hour-ago']);
    close();
  });

  it('lists the 25 most searched queries and the 50 that found nothing, however many there are', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { env, close } = await fresh();
    const at = '2026-12-11 10:00:00';
    for (let i = 1; i <= 30; i++) await written(env, 's1', `found-${String(i).padStart(2, '0')}`, 1, null, at);
    for (let i = 1; i <= 60; i++) await written(env, 's1', `miss-${String(i).padStart(2, '0')}`, 0, null, at);
    const summary = await searchAnalytics(env, 's1');
    expect(summary.top).toHaveLength(25);
    expect(summary.top.at(-1)).toEqual({ q: 'found-25', searches: 1, hits: 1, clicks: 0 });
    expect(summary.notFound).toHaveLength(50);
    expect(summary.notFound.at(-1)).toEqual({ q: 'miss-50', searches: 1 });
    // the totals are of everything: the lists are what is cut
    expect(summary).toMatchObject({ totalSearches: 90, daily: [{ day: '2026-12-11', searches: 90, misses: 60 }] });
    close();
  });

  it('counts a click on its query, and never as a search of its own', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { env, close } = await fresh();
    await written(env, 's1', 'milk', 0, 'p1', '2026-12-11 10:00:00');
    await written(env, 's1', 'bread', 0, 'p2', '2025-12-11 10:00:00'); // a year old: out of the window
    expect(await searchAnalytics(env, 's1')).toEqual({ days: 30, totalSearches: 0, totalClicks: 1, clickRate: 0, top: [], notFound: [], daily: [] });
    close();
  });
});
