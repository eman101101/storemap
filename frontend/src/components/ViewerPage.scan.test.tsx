/**
 * Scan on the store view: the button by the search opens the camera dialog; a
 * code the camera reads, or the digits typed where there is none, goes to the
 * server, and the item it names is gone to as if it had been searched for. A
 * barcode the store does not carry is said so under the search — nothing else
 * moves.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ViewerPage from './ViewerPage';
import { api, ApiError } from '../api';
import { AuthContext } from '../contexts';
import type { Product, ProductLocation, PublicStorePayload, ShelfWindowSlot } from '../types';

// the decoder, stood in for: no camera is asked for in jsdom — it refuses, and the digits are the way
const zxing = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
vi.mock('@zxing/browser', () => ({
  BrowserMultiFormatReader: class {
    decodeFromVideoDevice = zxing.start;
  },
}));
vi.mock('@zxing/library', () => ({
  BarcodeFormat: new Proxy({}, { get: (_target, name) => String(name) }),
  DecodeHintType: new Proxy({}, { get: (_target, name) => String(name) }),
}));

const product = (id: string, name: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: 1.5, image_url: '', image_crop_url: '',
});
const pin = (id: string, of: string): ProductLocation => ({
  id, product_id: of, floor_id: 'f1', x: 3, y: 4, rot: 0, meta: JSON.stringify({ shelfId: 'sh1' }),
});

/** A small shop: three items on one shelf, all of them in the map's payload. */
const payload = (): PublicStorePayload => ({
  store: {
    id: 's', name: 'Corner Shop', slug: 'corner-shop', address: '', description: '', phone: '', website: '', hours: '',
    logo_url: '', plan: 'free', created_at: '', updated_at: '',
  },
  floors: [{ id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' }],
  elements: [{
    id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Aisle 1', color: '', meta: '{}', z_index: 0,
    geometry: JSON.stringify({ x: 0, y: 2, w: 10, h: 1, rot: 0 }),
  }],
  categories: [],
  products: [product('p1', 'Whole Milk 1L'), product('p2', 'Bread'), product('p3', 'Eggs')],
  locations: [pin('l-p1', 'p1'), pin('l-p2', 'p2'), pin('l-p3', 'p3')],
  catalog: null,
});

const publicStore = vi.spyOn(api, 'publicStore');
const publicLookup = vi.spyOn(api, 'publicLookup');
const publicProduct = vi.spyOn(api, 'publicProduct');
const searchEvent = vi.spyOn(api, 'searchEvent');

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


/** A camera that opens and reads: what it hands the dialog is `seen`'s to say. */
function cameraReading() {
  let seen!: (result: { getText: () => string }) => void;
  zxing.start.mockImplementation(async (_device, _video, onSeen) => {
    seen = onSeen;
    return { stop: zxing.stop };
  });
  return (code: string) => seen({ getText: () => code });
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
  publicLookup.mockReset();
  publicProduct.mockReset();
  // the camera opens by default; a test that needs it refused says so
  zxing.start.mockResolvedValue({ stop: zxing.stop });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('scanning a barcode on the store view', () => {
  it('a code the camera reads is looked up, and the item it names is gone to — without asking the server twice', async () => {
    const seen = cameraReading();
    const found: Product = product('x9', 'Xylophone Gum'); // not in the map's payload: the server says where it faces
    const facings: ShelfWindowSlot[] = [{ location: pin('l-x9', 'x9'), product: found }];
    publicLookup.mockResolvedValue({ product: found, facings });
    await openView();
    fireEvent.click(screen.getByRole('button', { name: 'Scan a barcode' }));
    await waitFor(() => expect(document.querySelector('.scan-line')).toBeTruthy());
    expect(zxing.start).toHaveBeenCalledTimes(1);

    await act(async () => { seen('5012345678900'); });
    expect(publicLookup).toHaveBeenCalledWith('corner-shop', '5012345678900');
    expect(screen.queryByRole('dialog', { name: 'Scan the barcode' })).toBeNull();
    expect(await screen.findByText('Xylophone Gum', { selector: '.product-sheet b' })).toBeInTheDocument();
    // where it faces came with the lookup: the map did not ask for it again
    expect(publicProduct).not.toHaveBeenCalled();
    expect(screen.queryByText(/has that barcode/)).toBeNull();
  });

  it('where the camera cannot be had, the digits typed are looked up the same way — and an item of the map is focused on its own pin', async () => {
    zxing.start.mockRejectedValue(Object.assign(new Error('refused'), { name: 'NotAllowedError' }));
    const { products } = payload();
    publicLookup.mockResolvedValue({ product: products[0]!, facings: [{ location: pin('l-p1', 'p1'), product: products[0]! }] });
    await openView();
    fireEvent.click(screen.getByRole('button', { name: 'Scan a barcode' }));
    const digits = await screen.findByLabelText('Or type the digits under it');
    expect(screen.getByText(/The camera was not allowed/)).toBeInTheDocument();
    fireEvent.change(digits, { target: { value: '0 36000 29145 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find it' }));
    expect(publicLookup).toHaveBeenCalledWith('corner-shop', '036000291452');
    expect(await screen.findByText('Whole Milk 1L', { selector: '.product-sheet b' })).toBeInTheDocument();
  });

  it('a barcode the store does not carry is said so under the search — and nothing else moves', async () => {
    publicLookup.mockRejectedValue(new ApiError(404, 'Product not found'));
    await openView();
    fireEvent.click(screen.getByRole('button', { name: 'Scan a barcode' }));
    const digits = await screen.findByLabelText('Or type the digits under it');
    fireEvent.change(digits, { target: { value: '9999999999999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find it' }));
    expect(await screen.findByText('No product here has that barcode.')).toBeInTheDocument(); // the store's own word for an item
    expect(screen.queryByRole('dialog', { name: 'Scan the barcode' })).toBeNull();
    expect(document.querySelector('.product-sheet')).toBeNull();
    // said once: it goes when the shopper dismisses it
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/has that barcode/)).toBeNull();
  });
});
