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
import type { Product, ProductLocation, ProductsPage, PublicStorePayload, SearchResult, ShelfWindow, ShelfWindowSlot, User } from '../types';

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
const shelfWindow = vi.spyOn(api, 'shelfWindow');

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

  it('A22: the list changes once for a query — the last answer stays on show until the next one lands, and the store’s own items never go up first to be replaced', async () => {
    // the store's own item answers a query of one letter from the payload; the server answers a longer one
    const base = payload();
    // …and "Mild Cheddar 800g" is in the payload too: it has the letters "mi", so a list that first
    // showed the store's own items would put it up, to take it down again for the server's answer
    publicStore.mockResolvedValue({
      ...base,
      products: [...base.products, product('p-own', 'Zesty Relish 300g'), product('p-own2', 'Mild Cheddar 800g')],
      locations: [...base.locations, pin('l-own', 'p-own'), pin('l-own2', 'p-own2')],
    });
    const found = (q: string, names: string[]): SearchResult[] =>
      names.map((name, i) => ({
        id: `${q}-${i}`, name, brand: '', sku: '', price: 1, image_url: '', category_name: 'Dairy', category_color: '#3b6fd4',
        floor_id: 'f1', x: 3, y: 4, floor_name: 'Ground floor', location_meta: JSON.stringify({ shelfId: 'sh1', shelf_level: 1, u: 0.5 }),
      }));
    searchPublic.mockImplementation(async (_slug: string, q: string) => (q === 'mi' ? found(q, ['Milk 2L', 'Mild Cheddar 400g']) : q === 'mil' ? found(q, ['Milk Chocolate 200g']) : []));
    await openView();
    // the rows on show, by name — all of them, or none
    const rows = () => screen.queryAllByRole('option').map((o) => o.querySelector('b')!.textContent);
    const looking = () => screen.queryByText('Searching…');

    // one letter: answered from the payload at once — the store's own item that has it
    fireEvent.change(search(), { target: { value: 'z' } });
    expect(rows()).toEqual(['Zesty Relish 300g']);
    expect(looking()).toBeNull();

    // two letters, nothing on show for them: the server is asked, and until it answers nothing is put up in its place
    fireEvent.change(search(), { target: { value: 'mi' } });
    expect(looking()).not.toBeNull();
    expect(rows()).toEqual([]);
    expect(screen.queryByText(/Nothing found/)).toBeNull();
    await waitFor(() => expect(rows()).toEqual(['Milk 2L', 'Mild Cheddar 400g']));
    expect(looking()).toBeNull();

    // a third letter: that answer stays until the next one lands — never the store's own items, never "nothing found"
    fireEvent.change(search(), { target: { value: 'mil' } });
    expect(rows()).toEqual(['Milk 2L', 'Mild Cheddar 400g']);
    expect(looking()).not.toBeNull();
    expect(screen.queryByText(/Nothing found/)).toBeNull();
    await waitFor(() => expect(rows()).toEqual(['Milk Chocolate 200g']));
    expect(looking()).toBeNull();
    await wait(400);
    expect(rows()).toEqual(['Milk Chocolate 200g']); // once for that query, and no more

    // back to one letter: answered from the payload, at once
    fireEvent.change(search(), { target: { value: 'z' } });
    expect(rows()).toEqual(['Zesty Relish 300g']);
    expect(looking()).toBeNull();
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

  it('a search waiting in the link (?q=) is in the box when the map opens, with its answers under it — as a printed category label leaves it', async () => {
    const hit: SearchResult = {
      id: 'p7', name: name(7), brand: '', sku: '', price: null, image_url: '', category_name: '', category_color: '',
      floor_id: 'f1', x: 3, y: 4, floor_name: 'Ground floor', location_meta: JSON.stringify({ shelfId: 'sh1' }), shelf_label: 'Aisle 1',
    };
    searchPublic.mockResolvedValue([hit]);
    await openView('/s/big-mart?q=Item%20007');
    await waitFor(() => expect(search()).toHaveValue('Item 007'));
    // the words are searched as if typed — once the keystrokes settle
    await waitFor(() => expect(searchPublic).toHaveBeenCalledWith('big-mart', 'item 007')); // as a typed search goes out: settled and lower-case
    expect(await screen.findByRole('option', { name: new RegExp(name(7)) })).toBeInTheDocument();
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

describe('a shelf of a store with a loaded catalogue: one planogram, scrolled along and fetched as it goes', () => {
  // the shelf has 100 columns on each of its two boards: one facing in each
  const COLUMNS = 100;
  /** What the server answers a window asked for around `u`: the columns within `each` + ½ of it, cut as the Worker cuts them. */
  const windowAround = (u: number, each: number): ShelfWindow => {
    const span = (each + 0.5) / COLUMNS;
    const from = Math.max(0, u - span);
    const to = Math.min(1, u + span);
    const slots: ShelfWindowSlot[] = [];
    for (let c = 0; c < COLUMNS; c++) {
      const at = (c + 0.5) / COLUMNS;
      if (at < from || at > to) continue;
      for (const level of [1, 2]) {
        slots.push({
          location: { ...pin(`l-${c}-${level}`, `c${c}`), meta: JSON.stringify({ shelfId: 'sh1', shelf_level: level, w: 1, groupOnly: 1, u: at }) },
          product: product(`c${c}`, `Item ${c}`),
        });
      }
    }
    return { shelfId: 'sh1', u, from, to, levels: [{ level: 1, count: COLUMNS }, { level: 2, count: COLUMNS }], slots };
  };
  /** A store whose items live on the server: the shelf's one pin is its group's. */
  const catalogStore = (): PublicStorePayload => ({
    store: {
      id: 's', name: 'Big Mart', slug: 'big-mart', address: '', description: '', phone: '', website: '', hours: '',
      logo_url: '', plan: 'free', created_at: '', updated_at: '',
    },
    floors: [{ id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' }],
    elements: [{
      id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Aisle 1', color: '', meta: '{"levels":2}', z_index: 0,
      geometry: JSON.stringify({ x: 0, y: 2, w: 10, h: 1, rot: 0 }),
    }],
    categories: [],
    products: [product('g1', 'Aisle 1')],
    locations: [{ ...pin('l-g1', 'g1'), x: 3, y: 4, meta: JSON.stringify({ shelfId: 'sh1', groupPin: 1, pinW: 6, pinH: 0.3 }) }],
    catalog: { products: 120_000, fromSku: 'WMX-001101', locations: 138_764, version: 3 },
  });
  /**
   * jsdom measures nothing. The 2D map is given a size — it draws only what
   * fits on screen — and the planogram's scroll box measures a drawing
   * 10,000 px wide with a tenth of it on screen. Returns what puts the page back.
   */
  function planogramBox() {
    const original = SVGSVGElement.prototype.getBoundingClientRect;
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: SVGSVGElement) {
      const box = (width: number, height: number) => ({ width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
      if (this.classList.contains('planogram-svg')) return box(10000, 300);
      if (this.parentElement?.classList.contains('viewer-map')) return box(800, 600);
      return original.call(this);
    });
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 1000, configurable: true });
    return () => {
      rect.mockRestore();
      if (was) Object.defineProperty(HTMLElement.prototype, 'clientWidth', was);
    };
  }
  const nextFrame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
  /** A tap on the 2D map at a point of the floor — placed by the map's own transform. */
  function tapMap(x: number, y: number) {
    const svg = document.querySelector('.viewer-map svg')!;
    const [, tx, ty, scale] = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(svg.querySelector('g[transform]')!.getAttribute('transform')!)!.map(Number);
    const at = { pointerId: 1, clientX: x * scale + tx, clientY: y * scale + ty };
    fireEvent.pointerDown(svg, at);
    fireEvent.pointerUp(svg, at);
  }
  /** The items drawn on the open planogram — the name on each facing, in order. */
  const facings = () => [...document.querySelectorAll('.planogram-svg g > title')].map((t) => t.textContent);

  beforeEach(() => {
    shelfWindow.mockReset();
    shelfWindow.mockImplementation(async (_slug, _id, u, each = 8) => windowAround(u, each));
  });

  it('is fetched where it opens, then as the planogram scrolls along it — and never twice for one stretch', async () => {
    publicStore.mockResolvedValue(catalogStore());
    const restore = planogramBox();
    try {
      await openView();
      // a tap on the shelf opens its group's card…
      tapMap(5, 2.5);
      // …whose planogram's start is fetched at once: the shelf's left end, as the widest window there is
      await waitFor(() => expect(shelfWindow).toHaveBeenCalledTimes(1));
      expect(shelfWindow.mock.calls[0]).toEqual(['big-mart', 'sh1', 0, 30]);
      fireEvent.click(await screen.findByRole('button', { name: /View shelf/ }));
      const dialog = await screen.findByRole('dialog');
      expect(dialog).toHaveTextContent('200 products on this shelf · 2 rows');
      // open at the left end: its first 15 columns are drawn, twice each — one facing to a board
      expect(facings()).toHaveLength(15 * 2);
      expect(facings().filter((name) => name === 'Item 5')).toHaveLength(2);

      // …scrolled to 60% of the way along: the tenth of the shelf on screen, and half a screen either side, is fetched…
      const el = document.querySelector('.planogram-scroll') as HTMLElement;
      el.scrollLeft = 10000 * 0.6;
      fireEvent.scroll(el);
      await nextFrame();
      await waitFor(() => expect(shelfWindow).toHaveBeenCalledTimes(2));
      // …by the widest window, centred on the stretch on screen that is not fetched
      // yet (the first window reached 30.5%): 34.5% to 95.5% of the shelf is now in hand
      expect(shelfWindow.mock.calls[1]!.slice(1)).toEqual(['sh1', expect.closeTo(0.65, 6), 30]);
      // …and drawn — columns 55 to 74 — while the start's facings are gone from the drawing
      await waitFor(() => expect(facings()).toHaveLength(20 * 2));
      expect(facings()[0]).toBe('Item 55');
      expect(facings()[39]).toBe('Item 74');
      expect(facings().some((name) => name === 'Item 5')).toBe(false);

      // …and back over the start, a little further in than it opened (columns 0 to 19 now): drawn
      // from what was fetched before, and asked for again not
      el.scrollLeft = 10000 * 0.05;
      fireEvent.scroll(el);
      await nextFrame();
      await waitFor(() => expect(facings()).toHaveLength(20 * 2));
      expect(facings()[0]).toBe('Item 0');
      expect(facings()[39]).toBe('Item 19');
      expect(shelfWindow).toHaveBeenCalledTimes(2);

      // …and on past what the second window fetched, to 93%: the stretch on screen that is not fetched
      // (95.5% to the end) is fetched by a window laid on from where the shelf is fetched to — clipped
      // at the shelf's end
      el.scrollLeft = 10000 * 0.93;
      fireEvent.scroll(el);
      await nextFrame();
      await waitFor(() => expect(shelfWindow).toHaveBeenCalledTimes(3));
      expect(shelfWindow.mock.calls[2]!.slice(1)).toEqual(['sh1', 1, 30]);
      await waitFor(() => expect(facings()[0]).toBe('Item 88'));
      expect(facings()[23]).toBe('Item 99');
    } finally {
      restore();
    }
  });
});

describe('the keyboard shortcuts where there is no map', () => {
  function mount() {
    const auth: AuthCtx = { user: null, providers: { hanko: false }, loading: false, refresh: async () => {} };
    render(
      <AuthContext.Provider value={auth}>
        <MemoryRouter initialEntries={['/s/no-such-store']}>
          <Routes>
            <Route path="/s/:slug" element={<ViewerPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );
  }

  it('Escape on "Store not found" throws nothing', async () => {
    publicStore.mockRejectedValue(new ApiError(404, 'Store not found'));
    // what the browser would have reported: an error that reaches the window
    const uncaught: unknown[] = [];
    window.addEventListener('error', (event) => uncaught.push((event as ErrorEvent).error));
    mount();
    await screen.findByRole('heading', { name: 'Store not found' });
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.getByRole('heading', { name: 'Store not found' })).toBeInTheDocument();
    expect(uncaught).toEqual([]);
  });
});
