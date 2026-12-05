/**
 * The store view of a store too big for its map (its payload says so in
 * `products_page`): the search goes to the server, the list shown while
 * nothing is searched offers more items one "Show more" at a time, and an
 * item the search finds past the map's own items still lands on its pin.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ViewerPage from './ViewerPage';
import { api, ApiError } from '../api';
import { AuthContext, type AuthCtx } from '../contexts';
import type { Product, ProductLocation, ProductsPage, PublicStorePayload, SearchResult, ShelfWindowSlot, User } from '../types';

const N = 45; // more than the list shows at a time, so one "Show more" reveals the rest without a page

const product = (id: string, name: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: 1.5, image_url: '', image_crop_url: '',
});
const pin = (id: string, of: string): ProductLocation => ({
  id, product_id: of, floor_id: 'f1', x: 3, y: 4, rot: 0, meta: JSON.stringify({ shelfId: 'sh1' }),
});
const name = (i: number) => `Item ${String(i).padStart(3, '0')}`;

/** A store of 120,045 items whose map carries its first 45, each pinned on one shelf. */
const payload = (): PagedPayload => ({
  store: {
    id: 's', name: 'Big Mart', slug: 'big-mart', address: '', description: '', phone: '', website: '', hours: '',
    logo_url: '', plan: 'free', created_at: '', updated_at: '',
  },
  floors: [{ id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' }],
  elements: [{
    id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Aisle 1', color: '', meta: '{}', z_index: 0,
    geometry: JSON.stringify({ x: 0, y: 2, w: 10, h: 1, rot: 0 }),
  }],
  categories: [],
  products: Array.from({ length: N }, (_, i) => product(`p${i}`, name(i))),
  locations: Array.from({ length: N }, (_, i) => pin(`l-p${i}`, `p${i}`)),
  catalog: null,
  products_page: { total: 120_045, page_size: 2000, next: 'cursor-1' },
});
type PagedPayload = PublicStorePayload & { products_page: { total: number; page_size: number; next: string | null } };

/** The page after the map's items: `n` more, each with its pin. */
const page = (from: number, n: number, next: string | null): ProductsPage => ({
  products: Array.from({ length: n }, (_, k) => product(`p${from + k}`, name(from + k))),
  locations: Array.from({ length: n }, (_, k) => pin(`l-p${from + k}`, `p${from + k}`)),
  next,
});

const searchPublic = vi.spyOn(api, 'searchPublic');
const publicProduct = vi.spyOn(api, 'publicProduct');
const publicProductsPage = vi.spyOn(api, 'publicProductsPage');
const searchEvent = vi.spyOn(api, 'searchEvent');
const publicStore = vi.spyOn(api, 'publicStore');

const options = () => screen.getAllByRole('option');
const search = () => screen.getByRole('combobox');
const more = () => screen.getByRole('button', { name: 'Show more products' });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A signed-in shopper — the report needs one. */
const shopper: User = { id: 'u1', email: 'shopper@example.com', name: 'Shopper', avatar_url: '', provider: 'email' };

async function openView(url = '/s/big-mart', user: User | null = null) {
  const auth: AuthCtx = { user, providers: { hanko: false }, loading: false, refresh: async () => {} };
  render(
    <AuthContext.Provider value={auth}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/s/:slug" element={<ViewerPage />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
  await screen.findByRole('combobox');
  // the list opens when the search field is given focus, as it does for a shopper
  fireEvent.focus(search());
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
  searchPublic.mockResolvedValue([]);
  searchEvent.mockImplementation(() => {});
  publicProductsPage.mockReset();
  publicProduct.mockReset();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('a store too big for its map', () => {
  it('asks the server once per settled search, as a catalogue store does — and leaves the search for the server to record', async () => {
    searchPublic.mockResolvedValue([]);
    await openView();
    // the keystrokes of one word, each before the last has settled
    for (const value of ['m', 'mi', 'mil']) fireEvent.change(search(), { target: { value } });
    await waitFor(() => expect(searchPublic).toHaveBeenCalledTimes(1));
    expect(searchPublic).toHaveBeenLastCalledWith('big-mart', 'mil');
    // past the search's debounce and the in-browser search's own report, which is not sent here: the server's search is the record
    await wait(650);
    expect(searchPublic).toHaveBeenCalledTimes(1);
    expect(searchEvent).not.toHaveBeenCalled();
  });

  it('keeps searching in the browser, and reporting each settled search itself, while the payload holds every item', async () => {
    const whole: PublicStorePayload = { ...payload(), products_page: undefined };
    publicStore.mockResolvedValue(whole);
    await openView();
    fireEvent.change(search(), { target: { value: 'item 00' } });
    await wait(650);
    expect(searchPublic).not.toHaveBeenCalled();
    expect(searchEvent).toHaveBeenCalledTimes(1);
    expect(searchEvent).toHaveBeenCalledWith('big-mart', { q: 'item 00', hits: 10 });
    // the list offers nothing more to load: everything is there
    expect(screen.queryByRole('button', { name: 'Show more products' })).toBeNull();
  });

  it('lists its loaded items while nothing is searched, and shows more of them before asking for a page', async () => {
    await openView();
    expect(options()).toHaveLength(40);
    expect(options()[0]).toHaveTextContent('Item 000');
    fireEvent.click(more());
    expect(options()).toHaveLength(N); // all that is loaded
    expect(options().at(-1)).toHaveTextContent(name(N - 1));
    expect(publicProductsPage).not.toHaveBeenCalled();
    // everything loaded is on show now: the next click is the one that asks
    fireEvent.click(more());
    await waitFor(() => expect(publicProductsPage).toHaveBeenCalledTimes(1));
    expect(publicProductsPage).toHaveBeenCalledWith('big-mart', 'cursor-1');
  });

  it('asks for one page at a time, and lists the page once it is in', async () => {
    let hand!: (page: ProductsPage) => void;
    publicProductsPage.mockImplementation(() => new Promise<ProductsPage>((resolve) => { hand = resolve; }));
    await openView();
    fireEvent.click(more());
    fireEvent.click(more());
    await waitFor(() => expect(publicProductsPage).toHaveBeenCalledTimes(1));
    // while the page is on its way, the control is busy and asks for nothing
    const busy = screen.getByRole('button', { name: 'Loading more…' });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    expect(publicProductsPage).toHaveBeenCalledTimes(1);
    expect(options()).toHaveLength(N);
    await act(async () => { hand(page(N, 5, 'cursor-2')); });
    // the next of the page's items is on show — not the whole page at once
    expect(options()).toHaveLength(N + 5);
    expect(options().at(-1)).toHaveTextContent(name(N + 4));
    // the control is back, and still not asking by itself
    expect(more()).toBeInTheDocument();
    expect(publicProductsPage).toHaveBeenCalledTimes(1);
  });

  it('keeps what is loaded and says so when a page cannot be loaded', async () => {
    publicProductsPage.mockRejectedValue(new TypeError('Failed to fetch'));
    await openView();
    fireEvent.click(more());
    fireEvent.click(more());
    expect(await screen.findByText("Couldn't load more products — check your connection and try again.")).toBeInTheDocument();
    expect(options()).toHaveLength(N);
    expect(more()).toBeInTheDocument(); // to try again
  });

  it('starts again from the map when the store has changed since it was loaded', async () => {
    publicProductsPage.mockRejectedValue(new ApiError(409, 'This store just changed — reload its map'));
    publicStore.mockResolvedValueOnce(payload()).mockResolvedValue({ ...payload(), products_page: { ...payload().products_page, next: 'cursor-fresh' } });
    await openView();
    fireEvent.click(more());
    fireEvent.click(more());
    expect(await screen.findByText('This store just changed — its list starts again from the top.')).toBeInTheDocument();
    await waitFor(() => expect(publicStore).toHaveBeenCalledTimes(2));
    expect(options()).toHaveLength(40); // from the top
    fireEvent.click(more());
    fireEvent.click(more());
    await waitFor(() => expect(publicProductsPage).toHaveBeenCalledTimes(2));
    // the fresh map's cursor is the one asked with now
    expect(publicProductsPage).toHaveBeenLastCalledWith('big-mart', 'cursor-fresh');
  });

  it("lands on an item's pin when the search found it past the map's own items", async () => {
    const beyond: SearchResult = {
      id: 'x9', name: 'Xylophone Gum', brand: '', sku: '', price: null, image_url: '', category_name: '', category_color: '',
      floor_id: 'f1', x: 3, y: 4, floor_name: 'Ground floor', location_meta: JSON.stringify({ shelfId: 'sh1' }), shelf_label: 'Aisle 1',
    };
    const found: Product = { ...product('x9', 'Xylophone Gum') };
    const facings: ShelfWindowSlot[] = [{ location: pin('l-x9', 'x9'), product: found }];
    searchPublic.mockResolvedValue([beyond]);
    publicProduct.mockResolvedValue({ product: found, facings });
    await openView();
    fireEvent.change(search(), { target: { value: 'xyl' } });
    const row = await screen.findByRole('option', { name: /Xylophone Gum/ });
    expect(row).toHaveTextContent('in Aisle 1');
    fireEvent.click(row);
    // the server is asked where it faces — its facings are not in the payload
    await waitFor(() => expect(publicProduct).toHaveBeenCalledWith('big-mart', 'x9'));
    const sheet = await screen.findByText('Xylophone Gum', { selector: '.product-sheet b' });
    expect(sheet).toBeInTheDocument();
  });

  it("follows a deep link to an item past the map's own items", async () => {
    const found: Product = { ...product('x9', 'Xylophone Gum') };
    publicProduct.mockResolvedValue({ product: found, facings: [{ location: pin('l-x9', 'x9'), product: found }] });
    await openView('/s/big-mart?p=x9');
    await waitFor(() => expect(publicProduct).toHaveBeenCalledWith('big-mart', 'x9'));
    expect(await screen.findByText('Xylophone Gum', { selector: '.product-sheet b' })).toBeInTheDocument();
  });

  it("opens the report on an item past the map's own items once the shopper is signed in", async () => {
    const found: Product = { ...product('x9', 'Xylophone Gum') };
    publicProduct.mockResolvedValue({ product: found, facings: [{ location: pin('l-x9', 'x9'), product: found }] });
    // the report sent the shopper to sign in, and back to the same link
    await openView('/s/big-mart?p=x9&report=1', shopper);
    expect(await screen.findByRole('dialog', { name: 'Report an item out of place' })).toBeInTheDocument();
    expect(publicProduct).toHaveBeenCalledWith('big-mart', 'x9');
  });

  it('asks the server for the items of a linked list that the map did not carry', async () => {
    const found: Product = { ...product('x9', 'Xylophone Gum') };
    publicProduct.mockResolvedValue({ product: found, facings: [{ location: pin('l-x9', 'x9'), product: found }] });
    await openView('/s/big-mart?list=p3,x9');
    await waitFor(() => expect(publicProduct).toHaveBeenCalledWith('big-mart', 'x9'));
    expect(publicProduct).toHaveBeenCalledTimes(1); // p3 was in the payload
    // both are on the trip
    expect(await screen.findByText(/Trip · 2 stops/)).toBeInTheDocument();
  });
});
