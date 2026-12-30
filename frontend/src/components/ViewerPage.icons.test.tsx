/**
 * A24 on the store view: the 3D map is shown as the homepage's hero shows it —
 * the ways in alone among the floating icons — and the hint under it says only
 * how to see a route, now that no aisle mark is left to hover. The 2D map's
 * hint is as it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ViewerPage from './ViewerPage';
import { api } from '../api';
import { AuthContext } from '../contexts';
import type { Product, ProductLocation, PublicStorePayload } from '../types';

// jsdom has no WebGL: a stand-in for the 3D map — one button, saying what it was asked to draw
vi.mock('./Map3D', () => ({
  default: ({ floatingIcons }: { floatingIcons?: string }) => (
    <button type="button" data-floating-icons={floatingIcons}>
      the 3D map
    </button>
  ),
}));

const product = (id: string, name: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: 1.5, image_url: '', image_crop_url: '',
});
const pin = (id: string, of: string): ProductLocation => ({
  id, product_id: of, floor_id: 'f1', x: 3, y: 2.4, rot: 0, meta: JSON.stringify({ shelfId: 'sh1' }),
});

/** A small shop: a shelf with two items, and a way in. */
const payload = (): PublicStorePayload => ({
  store: {
    id: 's', name: 'Corner Shop', slug: 'corner-shop', address: '', description: '', phone: '', website: '', hours: '',
    logo_url: '', plan: 'free', created_at: '', updated_at: '',
  },
  floors: [{ id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' }],
  elements: [
    {
      id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Milk & Cream', color: '', z_index: 0,
      meta: JSON.stringify({ department: 'Dairy' }),
      geometry: JSON.stringify({ x: 0, y: 2, w: 10, h: 1, rot: 0 }),
    },
    {
      id: 'en1', floor_id: 'f1', type: 'entrance', shape: 'point', label: 'Entrance', color: '', z_index: 0,
      meta: '{}', geometry: JSON.stringify({ x: 20, y: 29 }),
    },
  ],
  categories: [],
  products: [product('p1', 'Whole Milk 1L'), product('p2', 'Bread')],
  locations: [pin('l-p1', 'p1'), pin('l-p2', 'p2')],
  catalog: null,
});

const publicStore = vi.spyOn(api, 'publicStore');
const searchEvent = vi.spyOn(api, 'searchEvent');

/** The hint under the map, as a mouse is told it and as a finger is. */
const hint = () => ({
  fine: document.querySelector('.map-hint-center .hint-fine')?.textContent ?? '',
  coarse: document.querySelector('.map-hint-center .hint-coarse')?.textContent ?? '',
});

async function openView() {
  render(
    <AuthContext.Provider value={{ user: null, providers: { hanko: false }, loading: false, refresh: async () => {} }}>
      <MemoryRouter initialEntries={['/s/corner-shop']}>
        <Routes>
          <Route path="/s/:slug" element={<ViewerPage />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
  await screen.findByRole('combobox');
}

beforeEach(() => {
  // jsdom has no ResizeObserver, which the map sizes itself with
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  publicStore.mockResolvedValue(payload());
  searchEvent.mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  localStorage.removeItem('storemap.view');
});

describe('the floating icons and the hint on the store view (A24)', () => {
  it('in 3D the map has the ways in alone among its floating icons, and the hint says only how to see a route', async () => {
    localStorage.removeItem('storemap.view'); // a shopper's map opens in 3D
    await openView();
    expect(document.querySelector('[data-floating-icons="entrances"]')).toBeInTheDocument();
    // no aisle mark is left to hover, so nothing asks for it: a mouse is told what a finger always was
    expect(hint()).toEqual({ fine: 'Search for a product to see the route', coarse: 'Search for a product to see the route' });
    expect(document.body.textContent).not.toMatch(/peek inside/i);
  });

  it('in 2D the map is not asked, and the hint is as it was — what a shelf shows, and how to zoom', async () => {
    localStorage.setItem('storemap.view', '2d'); // the canvas map
    await openView();
    expect(document.querySelector('[data-floating-icons]')).toBeNull();
    expect(hint()).toEqual({
      fine: "Hover or tap a shelf to see what's on it · pinch or scroll to zoom",
      coarse: "Tap a shelf to see what's on it · pinch to zoom",
    });
  });
});
