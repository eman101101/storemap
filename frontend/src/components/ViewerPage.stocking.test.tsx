/**
 * The experimental switch on the 3D map of a big store (ViewerPage): shown
 * only where it changes something — a floor past the cut-back limit — kept for
 * this device, and followed while the map is open. Nothing is drawn here (jsdom
 * has no canvas): the 3D map's scene stands in as a blank one, and what the
 * switch does to the shelves is stocking.ts.
 *
 * Shelf photos are off for now (`SHELF_STOCKING`, stocking.ts), and with them
 * the switch; so that the switch's own behaviour stays covered for the day they
 * come back, it is turned on for this file — and its absence, while it is off,
 * is ViewerPage.stockingOff.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ViewerPage from './ViewerPage';
import { api } from '../api';
import { AuthContext, type AuthCtx } from '../contexts';
import { setStockingPref } from '../lib/prefs';
import { HEAVY_PINS } from '../lib/stocking';
import type { Product, ProductLocation, PublicStorePayload } from '../types';

vi.mock('../lib/threeScene', async () => (await import('../test/fakeScene')).fakeSceneModule());
vi.mock('../lib/stocking', async (load) => ({ ...(await load<typeof import('../lib/stocking')>()), SHELF_STOCKING: true }));

const product = (id: string, name: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: 1.5,
  image_url: `/media/${id}.jpg`, image_crop_url: '',
});
const pin = (id: string, of: string, i: number, ofN: number): ProductLocation => ({
  id, product_id: of, floor_id: 'f1', x: 2 + (36 * i) / ofN, y: 4.5, rot: 0, meta: '',
});

/** One floor, one long shelf, `count` products pinned along it — each with a photo. */
const store = (count: number): PublicStorePayload => ({
  store: {
    id: 's', name: 'Big Mart', slug: 'big-mart', address: '', description: '', phone: '', website: '', hours: '',
    logo_url: '', plan: 'free', created_at: '', updated_at: '',
  },
  floors: [{ id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' }],
  elements: [{
    id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Aisle 1', color: '', meta: '{}', z_index: 0,
    geometry: JSON.stringify({ x: 1, y: 4, w: 38, h: 1, rot: 0 }),
  }],
  categories: [],
  products: Array.from({ length: count }, (_, i) => product(`p${i}`, `Item ${i}`)),
  locations: Array.from({ length: count }, (_, i) => pin(`l${i}`, `p${i}`, i, count)),
  catalog: null,
});

const STOCKING = 'storemap.stocking';
const switchButton = () => screen.queryByRole('button', { name: /Shelf photos/ });

async function openMap() {
  const auth: AuthCtx = { user: null, providers: { hanko: false }, loading: false, refresh: async () => {} };
  render(
    <AuthContext.Provider value={auth}>
      <MemoryRouter initialEntries={['/s/big-mart']}>
        <Routes>
          <Route path="/s/:slug" element={<ViewerPage />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
  await screen.findByRole('combobox');
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('storemap.view', '3d');
  // jsdom has neither a canvas nor a ResizeObserver
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  vi.spyOn(api, 'searchEvent').mockImplementation(() => {});
  vi.spyOn(api, 'publicStore').mockResolvedValue(store(HEAVY_PINS + 100));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the shelf-photos switch on the 3D map', () => {
  it('is not shown on a store that stocks every shelf as it is', async () => {
    vi.mocked(api.publicStore).mockResolvedValue(store(160));
    await openMap();
    expect(switchButton()).toBeNull();
  });

  it('on a store past the cut-back limit it is off, and one click stocks every shelf — for this device, until clicked again', async () => {
    await openMap();
    expect(switchButton()).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem(STOCKING)).toBeNull();

    fireEvent.click(switchButton()!);
    expect(switchButton()).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(STOCKING)).toBe('all');

    fireEvent.click(switchButton()!);
    expect(switchButton()).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem(STOCKING)).toBeNull();
  });

  it('is as this device last left it', async () => {
    localStorage.setItem(STOCKING, 'all');
    await openMap();
    expect(switchButton()).toHaveAttribute('aria-pressed', 'true');
  });

  it('follows a change made elsewhere while the map is open', async () => {
    await openMap();
    expect(switchButton()).toHaveAttribute('aria-pressed', 'false');
    act(() => setStockingPref('all'));
    expect(switchButton()).toHaveAttribute('aria-pressed', 'true');
  });
});
