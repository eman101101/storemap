/** The homepage's planogram card: a shelf stocked the way a real one is, and
 *  its local edit mode — including the quarter-turn for a facing's photo. */
import { afterEach, describe, expect, it, vi, beforeAll, afterAll } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShelfCard, type PlanogramPick } from './Landing';
import { LoadedImage } from '../test/loadedImage';
import type { Product } from '../types';
import type { ShelfLayout } from '../lib/shelfLayout';

// A14: prices and stock are off for now (lib/features.ts). This file is a test of
// them, so they are turned on for this file by name — the off state has its own tests.
import { FEATURES } from '../lib/features';

beforeAll(() => {
  FEATURES.price = true;
  FEATURES.stock = true;
});
afterAll(() => {
  FEATURES.price = false;
  FEATURES.stock = false;
});

const product = (id: string, name: string, photo = ''): Product =>
  ({ id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: 3.5, image_url: photo, image_crop_url: '' }) as Product;

/** A compact board as the homepage picks it — one row of items per argument. */
const boardOf = (...rows: Product[][]): ShelfLayout => ({
  shelfId: 's', label: 'Hand Tools', width: 1.7, depth: 0.6, levels: rows.length, outside: [],
  meta: { bays: 2, levels: rows.length, planWidth: 1.7, planDepth: 0.6, rowH: 112 },
  bays: [{
    index: 0, from: 0, to: 1.7,
    slots: rows.flatMap((row, r) =>
      row.map((p, i) => ({ product: p, locationId: `l-${p.id}`, u: (i + 0.5) / row.length, level: r + 1, facingWidth: 1, rot: 0 }))
    ),
  }],
});
const pickOf = (board: ShelfLayout): PlanogramPick => ({
  layout: board, board, label: board.label, store: 'Home Depot', slug: 'home-depot-example',
  total: board.bays[0]!.slots.length, coverage: 1, cols: 2, score: 100,
});

/** Every facing drawn, with its item's name, its photo and the photo's turn. */
const facings = (container: HTMLElement) =>
  [...container.querySelectorAll('svg g[style*="cursor"]')].map((g) => ({
    g,
    name: g.querySelector('title')!.textContent ?? '',
    photo: g.querySelector('image'),
    turned: g.querySelector('image')?.getAttribute('transform') ?? null,
  }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the homepage planogram card', () => {
  it('opens stocked: every item in a run of facings, priced on the shelf edge, nothing to edit until asked', () => {
    const board = boardOf([product('p1', 'Drill', '/media/drill.jpg'), product('p2', 'Level', '/media/level.jpg')]);
    const { container } = render(<ShelfCard pick={pickOf(board)} />);
    expect(container.textContent).toContain('Hand Tools · Home Depot — shelf planogram');
    expect(container.textContent).toContain('2 products in 12 facings · 1 rows · 1.7 m');
    // one price label under each run of an item
    expect([...container.querySelectorAll('text')].map((t) => t.textContent)).toEqual(['$3.50', '$3.50']);
    expect(facings(container).map((f) => f.name)).toEqual([
      ...Array<string>(5).fill('Drill'),
      ...Array<string>(7).fill('Level'),
    ]);
    expect(screen.queryByRole('button', { name: /Rotate/ })).toBeNull();
    expect(screen.queryByLabelText('Length')).toBeNull();
  });

  it('turns a photo a quarter at a time for its item’s whole run — and offers no turn for an item without one', async () => {
    vi.stubGlobal('Image', LoadedImage);
    // urls of this test's own: a photo's size is read once per url for the
    // whole page, and the first test already asked about its urls with
    // jsdom's own Image — which never loads
    const board = boardOf(
      [product('p1', 'Drill', '/media/bit-driver.jpg'), product('p2', 'Level', '/media/torque-wrench.jpg')],
      [product('p3', 'Tape Measure'), product('p4', 'Glue', '/media/glue.jpg')]
    );
    const { container } = render(<ShelfCard pick={pickOf(board)} />);
    fireEvent.click(screen.getByRole('button', { name: '✎ Edit planogram' }));
    // the photos' sizes are read (a sized photo is drawn exact — no "meet"):
    // every photo facing is drawn, unturned
    const sized = (f: ReturnType<typeof facings>[number]) => f.photo?.getAttribute('preserveAspectRatio') === 'none';
    await waitFor(() => expect(facings(container).filter((f) => f.name === 'Drill' && sized(f))).toHaveLength(5));
    expect(facings(container).filter((f) => f.photo).every(sized)).toBe(true);
    expect(facings(container).every((f) => f.turned === null)).toBe(true);

    fireEvent.click(facings(container).find((f) => f.name === 'Drill')!.g);
    const rotate = () => screen.getByRole('button', { name: /Rotate/ });
    expect(rotate().textContent).toBe('⟳ Rotate');

    // 90°: every facing of the item turns with it — the other items stay put
    fireEvent.click(rotate());
    expect(rotate().textContent).toBe('⟳ Rotate 90°');
    /** The turn of each of an item's facings, in drawing order. */
    const turnOf = (name: string) => facings(container).filter((f) => f.name === name).map((f) => f.turned?.split(' ')[0] ?? null);
    const run = (n: number, at: string | null) => Array<string | null>(n).fill(at);
    expect(turnOf('Drill')).toEqual(run(5, 'rotate(90'));
    expect(turnOf('Level')).toEqual(run(7, null));
    expect(turnOf('Glue')).toEqual(run(7, null));

    fireEvent.click(rotate());
    expect(rotate().textContent).toBe('⟳ Rotate 180°');
    expect(turnOf('Drill')).toEqual(run(5, 'rotate(180'));
    fireEvent.click(rotate());
    expect(rotate().textContent).toBe('⟳ Rotate 270°');
    // a full turn brings it back to upright
    fireEvent.click(rotate());
    expect(rotate().textContent).toBe('⟳ Rotate');
    expect(turnOf('Drill')).toEqual(run(5, null));

    // an item without a photo can be resized but not turned
    fireEvent.click(facings(container).find((f) => f.name === 'Tape Measure')!.g);
    expect(screen.queryByRole('button', { name: /Rotate/ })).toBeNull();
    expect(screen.getByText('Photo W')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '✓ Done' }));
    expect(screen.queryByRole('button', { name: /Rotate/ })).toBeNull();
    expect(screen.getByRole('button', { name: '✎ Edit planogram' })).toBeInTheDocument();
  });
});
