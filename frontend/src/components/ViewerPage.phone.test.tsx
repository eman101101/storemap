/** A15: the shopper view laid out for a phone — an item picked from the search
 *  opens as one row (its name, ＋ onto the list, the rest behind a turn), the
 *  list of stops is one row too, and each unfolds on request. The stylesheet
 *  folds them on a phone; what it reads is tested here. With prices off for
 *  now (A14), the sheet and the search carry none. A tapped shelf's sheet has no turn
 *  (A23): its way into the planogram stays on the row. */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ViewerPage from './ViewerPage';
import { api } from '../api';
import { AuthContext } from '../contexts';
import type { Product, ProductLocation, PublicStorePayload } from '../types';

const product = (id: string, name: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: 'Fresh', sku: '', barcode: '', description: '', price: 2.5, image_url: '', image_crop_url: '',
  category_name: 'Dairy',
});
const pin = (id: string, of: string): ProductLocation => ({
  id, product_id: of, floor_id: 'f1', x: 3, y: 4, rot: 0, meta: JSON.stringify({ shelfId: 'sh1' }),
});
const payload = (): PublicStorePayload => ({
  store: { id: 's', name: 'Corner Shop', slug: 'corner-shop', address: '', description: '', phone: '', website: '', hours: '', logo_url: '', plan: 'free', created_at: '', updated_at: '' },
  floors: [{ id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' }],
  elements: [{ id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Aisle 1', color: '', meta: '{}', z_index: 0, geometry: JSON.stringify({ x: 0, y: 2, w: 10, h: 1, rot: 0 }) }],
  categories: [],
  products: [product('p1', 'Milk 1L'), product('p2', 'Oat Cereal')],
  locations: [pin('l1', 'p1'), pin('l2', 'p2')],
  catalog: null,
});

const publicStore = vi.spyOn(api, 'publicStore');
const searchEvent = vi.spyOn(api, 'searchEvent');
const search = () => screen.getByRole('combobox');
const sheet = () => document.querySelector('.product-sheet') as HTMLElement;
const trip = () => document.querySelector('.trip-panel') as HTMLElement;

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

/** Search for `q` and take the first row, as a shopper does. */
async function pick(q: string) {
  fireEvent.focus(search());
  fireEvent.change(search(), { target: { value: q } });
  const row = await screen.findByRole('option', { name: new RegExp(q, 'i') });
  fireEvent.click(row);
  return screen.findByText(new RegExp(q, 'i'), { selector: '.product-sheet b' });
}

beforeEach(() => {
  localStorage.setItem('storemap.view', '2d'); // jsdom has no WebGL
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

describe('the shopper view on a phone (A15)', () => {
  it('the way into the editor is its glyph, still named for what it does', async () => {
    await openView();
    const edit = screen.getByRole('button', { name: 'Edit map' });
    expect(edit).toHaveClass('icon-only');
    expect(edit.querySelector('.edit-btn-word')).toHaveTextContent('Edit map');
  });

  it('an item picked from the search opens folded — its name, ＋ onto the list, a turn for the rest — and unfolds on request', async () => {
    await openView();
    await pick('Milk');
    expect(sheet()).not.toHaveClass('open');
    const turn = sheet().querySelector('.sheet-toggle') as HTMLButtonElement;
    expect(turn).toHaveAttribute('aria-expanded', 'false');
    expect(sheet().querySelector('.sheet-quick')).toHaveAccessibleName('Add to list');
    // what the turn holds is there to be unfolded: the line under the name, and the three actions
    expect(sheet().querySelector('.sheet-fine')).toHaveTextContent('Fresh · Dairy');
    expect([...sheet().querySelectorAll('.sheet-actions button')].map((b) => b.textContent?.trim())).toEqual(['＋ Add to list', '▦ View shelf', '⚑ Report']);
    // and no price anywhere on it, while prices are off for now (A14)
    expect(sheet().textContent).not.toContain('$');
    fireEvent.click(turn);
    expect(sheet()).toHaveClass('open');
    expect(turn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(turn);
    expect(sheet()).not.toHaveClass('open');
  });

  it('a new item starts folded again', async () => {
    await openView();
    await pick('Milk');
    fireEvent.click(sheet().querySelector('.sheet-toggle')!);
    expect(sheet()).toHaveClass('open');
    await pick('Cereal');
    expect(sheet()).not.toHaveClass('open');
  });

  it('several items are a list in one row — "Trip · 2 stops" — that unfolds to its steps and tools', async () => {
    await openView();
    await pick('Milk');
    fireEvent.click(sheet().querySelector('.sheet-quick')!);
    await waitFor(() => expect(trip()).toBeTruthy());
    await pick('Cereal');
    fireEvent.click(sheet().querySelector('.sheet-quick')!);
    expect(trip().textContent).toMatch(/Trip · 2 stops/);
    // folded: one row; the steps and the tools wait behind the turn
    expect(trip()).not.toHaveClass('open');
    const turn = trip().querySelector('.trip-toggle') as HTMLButtonElement;
    expect(turn).toHaveAttribute('aria-expanded', 'false');
    expect(trip().querySelectorAll('.trip-steps li')).toHaveLength(2);
    expect(trip().querySelector('.trip-tools')).toBeTruthy();
    fireEvent.click(turn);
    expect(trip()).toHaveClass('open');
    expect(turn).toHaveAttribute('aria-expanded', 'true');
    // a stop can still be taken off, and the whole list cleared
    fireEvent.click(trip().querySelector('button[aria-label="Remove Milk 1L"]')!);
    await waitFor(() => expect(trip().querySelectorAll('.trip-steps li')).toHaveLength(1));
    fireEvent.click(trip().querySelector('button[aria-label="Clear trip"]')!);
    await waitFor(() => expect(trip()).toBeNull());
  });

  it('a tapped shelf keeps its one way in on the row — its sheet has no turn for the action to wait behind', async () => {
    await openView();
    fireEvent.focus(search());
    fireEvent.change(search(), { target: { value: 'Aisle' } });
    fireEvent.click(await screen.findByRole('option', { name: /Aisle 1/i }));
    // a place picked in the search lists its shelves behind a turn; one of them, tapped, is a shelf's own sheet
    await waitFor(() => expect(sheet()).toBeTruthy());
    const inside = sheet().querySelector('.sheet-groups button');
    if (inside) fireEvent.click(inside);
    const shelf = document.querySelector('.product-sheet.group-sheet:not(.section-sheet)') as HTMLElement;
    expect(shelf).toBeTruthy();
    expect(shelf.querySelector('.sheet-toggle')).toBeNull();
    expect([...shelf.querySelectorAll('.sheet-actions button')].map((b) => b.textContent?.trim())).toEqual(['▦ View shelf']);
    // the stylesheet folds what waits behind a turn; the rule that hides it is not to reach this sheet's action,
    // which stays on the row (from the folding of the sheets until 2026-12-20 it did, and a phone could not open
    // the planogram of a shelf it had tapped)
    const css = fs.readFileSync(path.join(process.cwd(), 'src', 'styles.css'), 'utf8');
    const hidden = css.indexOf('.product-sheet:not(.open) .sheet-actions');
    const kept = css.indexOf('.product-sheet.group-sheet:not(.section-sheet) .sheet-actions { display: flex; }');
    expect(hidden).toBeGreaterThan(-1);
    expect(kept).toBeGreaterThan(hidden);
  });
});
