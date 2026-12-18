/**
 * While shelf photos are off for now (`SHELF_STOCKING`, stocking.ts), a 3D map
 * has no Photos switch to turn them on with — whatever the store's size, and
 * whatever this device last chose. Nothing is drawn here (jsdom has no canvas):
 * what is looked for is the switch alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ViewerPage from './ViewerPage';
import { api } from '../api';
import { AuthContext, type AuthCtx } from '../contexts';
import { setStockingPref } from '../lib/prefs';
import { HEAVY_PINS, SHELF_STOCKING } from '../lib/stocking';
import type { Product, ProductLocation, PublicStorePayload } from '../types';

vi.mock('../lib/threeScene', async () => (await import('../test/fakeScene')).fakeSceneModule());

const count = HEAVY_PINS + 100;
/** One floor, one long shelf, more products pinned along it than a floor stocks as it is. */
const bigStore: PublicStorePayload = {
  store: { id: 's', name: 'Big Mart', slug: 'big-mart', address: '', description: '', phone: '', website: '', hours: '', logo_url: '', plan: 'free', created_at: '', updated_at: '' },
  floors: [{ id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' }],
  elements: [{
    id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Aisle 1', color: '', meta: '{}', z_index: 0,
    geometry: JSON.stringify({ x: 1, y: 4, w: 38, h: 1, rot: 0 }),
  }],
  categories: [],
  products: Array.from({ length: count }, (_, i): Product => ({
    id: `p${i}`, store_id: 's', category_id: null, name: `Item ${i}`, brand: '', sku: '', barcode: '', description: '', price: 1.5, image_url: `/media/p${i}.jpg`, image_crop_url: '',
  })),
  locations: Array.from({ length: count }, (_, i): ProductLocation => ({
    id: `l${i}`, product_id: `p${i}`, floor_id: 'f1', x: 2 + (36 * i) / count, y: 4.5, rot: 0, meta: '',
  })),
  catalog: null,
};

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
  vi.spyOn(api, 'publicStore').mockResolvedValue(bigStore);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the 3D map while shelf photos are off', () => {
  it('is off', () => {
    expect(SHELF_STOCKING).toBe(false);
  });

  it('a big store offers no Photos switch — not for a device that last chose every shelf, and not for a change made while the map is open', async () => {
    localStorage.setItem('storemap.stocking', 'all');
    await openMap();
    expect(switchButton()).toBeNull();
    act(() => setStockingPref('near'));
    expect(switchButton()).toBeNull();
  });
});
