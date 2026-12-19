/**
 * The search's switch for the map's labels (A17) on the store view: aisle
 * names, shelf titles, areas' names and departments go off with it, and come
 * back; what the search itself puts on the map — the item looked up — stays,
 * on a ground of its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ViewerPage from './ViewerPage';
import { api } from '../api';
import { AuthContext } from '../contexts';
import type { Product, ProductLocation, PublicStorePayload } from '../types';

const product = (id: string, name: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: 1.5, image_url: '', image_crop_url: '',
});
const pin = (id: string, of: string): ProductLocation => ({
  id, product_id: of, floor_id: 'f1', x: 3, y: 2.4, rot: 0, meta: JSON.stringify({ shelfId: 'sh1' }),
});

/** A small shop: a shelf in a department, an area with a name, and two items on the shelf. */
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
      id: 'z1', floor_id: 'f1', type: 'zone', shape: 'rect', label: 'Restrooms', color: '#9aa0a6', meta: '{}', z_index: 0,
      geometry: JSON.stringify({ x: 20, y: 2, w: 6, h: 5, rot: 0 }),
    },
  ],
  categories: [],
  products: [product('p1', 'Whole Milk 1L'), product('p2', 'Bread')],
  locations: [pin('l-p1', 'p1'), pin('l-p2', 'p2')],
  catalog: null,
});

const publicStore = vi.spyOn(api, 'publicStore');
const searchEvent = vi.spyOn(api, 'searchEvent');

/** Every text the map writes. */
const mapTexts = () => [...document.querySelectorAll<SVGTextElement>('.viewer-map svg text')].map((t) => t.textContent);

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
  localStorage.setItem('storemap.view', '2d'); // the canvas map: jsdom has no WebGL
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
  vi.clearAllMocks();
});

describe('the search’s switch for the map’s labels', () => {
  it('takes the map’s own labels off and brings them back', async () => {
    await openView();
    const toggle = screen.getByRole('button', { name: 'Hide the map’s labels' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    await waitFor(() => expect(mapTexts()).toContain('Restrooms'));
    expect(mapTexts()).toContain('Milk & Cream');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.textContent).toContain('Hidden');
    expect(mapTexts()).not.toContain('Restrooms');
    expect(mapTexts()).not.toContain('Milk & Cream');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(mapTexts()).toContain('Restrooms');
    expect(mapTexts()).toContain('Milk & Cream');
  });

  it('leaves what the search puts on the map — the item looked up keeps its name, on a ground of its own', async () => {
    await openView();
    fireEvent.click(screen.getByRole('button', { name: 'Hide the map’s labels' }));
    const field = screen.getByRole('combobox');
    fireEvent.change(field, { target: { value: 'milk' } });
    fireEvent.click(await screen.findByRole('option', { name: /Whole Milk 1L/ }));
    expect(await screen.findByText('Whole Milk 1L', { selector: '.product-sheet b' })).toBeInTheDocument();
    await waitFor(() => expect(mapTexts().filter((t) => t === 'Whole Milk 1L')).toHaveLength(2)); // the name, and its ground under it
    expect(mapTexts()).not.toContain('Milk & Cream');
    expect(mapTexts()).not.toContain('Restrooms');
  });
});
