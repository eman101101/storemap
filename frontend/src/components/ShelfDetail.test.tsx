/** Component tests: shelf detail modal, CSV-free unit paths of the types module. */
import { useState } from 'react';
import { describe, it, expect, afterEach, vi, beforeAll, afterAll } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import ShelfDetail from './ShelfDetail';
import { LoadedImage } from '../test/loadedImage';
import type { ShelfStrip } from '../lib/shelfWindow';
import { parseElement, elementToRow, isRect, isPoint, isPoly } from '../types';
import type { MapElementRow, Product, ProductLocation, ShelfWindowSlot } from '../types';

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

const row: MapElementRow = {
  id: 'shelf-1', floor_id: 'f1', type: 'shelf', shape: 'rect',
  geometry: JSON.stringify({ x: 0, y: 0, w: 5, h: 1, rot: 0 }),
  label: 'Aisle 1', color: '', meta: JSON.stringify({ bays: 2, levels: 2 }), z_index: 0,
};

const product = (id: string, name: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '',
  description: '', price: 1.5, image_url: '', image_crop_url: '',
});

const pin = (id: string, productId: string, x: number, y: number, meta = '{}') =>
  ({ id, product_id: productId, floor_id: 'f1', x, y, rot: 0, meta }) as ProductLocation;

describe('types helpers', () => {
  it('parses and serialises element geometry losslessly', () => {
    const el = parseElement(row);
    expect(isRect(el.geom)).toBe(true);
    expect(elementToRow(el).geometry).toBe(row.geometry);
    const pt = parseElement({ ...row, shape: 'point', geometry: '{"x":1,"y":2}' });
    expect(isPoint(pt.geom)).toBe(true);
    expect(isRect(pt.geom)).toBe(false);
    const poly = parseElement({ ...row, shape: 'polygon', geometry: '[[0,0],[1,1]]' });
    expect(isPoly(poly.geom)).toBe(true);
  });

  it('survives corrupt geometry', () => {
    const el = parseElement({ ...row, geometry: 'not json' });
    expect(el.geom).toEqual({ x: 0, y: 0 });
  });
});

describe('ShelfDetail', () => {
  it('renders the shelf with bays, levels and product facings', () => {
    const shelf = parseElement(row);
    const pins = [
      { location: pin('l1', 'p1', 0.5, 0.5), product: product('p1', 'Oat Milk') },
      { location: pin('l2', 'p2', 4, 0.5), product: product('p2', 'Rye Bread') },
    ];
    const { container } = render(<ShelfDetail shelf={shelf} pins={pins} onClose={() => {}} />);
    expect(screen.getByRole('dialog')).toHaveTextContent('Aisle 1 — planogram');
    expect(screen.getByRole('dialog')).toHaveTextContent('2 bays × 2 rows');
    expect(screen.getByRole('dialog')).toHaveTextContent('Bay 1: Oat Milk');
    expect(screen.getByRole('dialog')).toHaveTextContent('Bay 2: Rye Bread');
    // fixtures have no photos → schematic view with no view toggle
    expect(screen.queryByRole('button', { name: 'Photos' })).toBeNull();
    expect(container!.querySelectorAll('image')).toHaveLength(0);
  });

  it('closing via Escape works', () => {
    const shelf = parseElement(row);
    let closed = false;
    render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => (closed = true)} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closed).toBe(true);
  });

  it('…and keeps the one Escape listener it started with, however often the page re-renders it with a new onClose', () => {
    // The store page has an Escape shortcut of its own: it runs first, and
    // commits a render before the next listener is called. A listener swapped
    // for a newer one in that commit is never called for the Escape in flight,
    // so in a browser the planogram stayed open. (jsdom dispatches differently:
    // this watches the swapping itself.)
    const shelf = parseElement(row);
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    const keydowns = (spy: typeof added) => spy.mock.calls.filter(([type]) => type === 'keydown').length;
    const first = vi.fn();
    const latest = vi.fn();
    const view = render(<ShelfDetail shelf={shelf} pins={[]} onClose={first} />);
    expect(keydowns(added)).toBe(1);
    view.rerender(<ShelfDetail shelf={shelf} pins={[]} onClose={latest} />);
    view.rerender(<ShelfDetail shelf={shelf} pins={[]} onClose={() => latest()} />);
    // the listener of the first render is still the one listening…
    expect(keydowns(added)).toBe(1);
    expect(keydowns(removed)).toBe(0);
    // …and it closes with the latest onClose
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    added.mockRestore();
    removed.mockRestore();
  });

  it('clicking a facing selects it and the bottom panel shows its details; onPickProduct fires from "Show on map"', () => {
    const shelf = parseElement(row);
    let picked: string | null = null;
    let listed: string | null = null;
    const { container } = render(
      <ShelfDetail
        shelf={shelf}
        pins={[{ location: pin('l1', 'p1', 1, 0.5), product: product('p1', 'Choc Bar') }]}
        onClose={() => {}}
        onPickProduct={(p) => (picked = p.id)}
        onAddToList={(p) => (listed = p.id)}
      />
    );
    // the click selects — it no longer jumps straight out to the map
    fireEvent.click(container.querySelector('g[style*="cursor"]')!);
    expect(picked).toBeNull();
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Choc Bar');
    expect(dialog.textContent).toContain('$1.50');
    expect(dialog.textContent).toContain('Bay 1 · Row 1');
    // panel actions keep their old semantics
    fireEvent.click(screen.getByRole('button', { name: /Add to list/ }));
    expect(listed).toBe('p1');
    fireEvent.click(screen.getByRole('button', { name: /Show on map/ }));
    expect(picked).toBe('p1');
  });

  it('persists the image view: the whole product stands on its shelf board, no label strip', () => {
    const imageShelf = parseElement({ ...row, meta: JSON.stringify({ bays: 2, levels: 2, planogramView: 'images' }) });
    const withPhoto = { ...product('p1', 'Oat Milk'), image_url: 'data:image/png;base64,abc' };
    const { container } = render(
      <ShelfDetail
        shelf={imageShelf}
        pins={[{ location: pin('l1', 'p1', 1, 0.5), product: withPhoto }]}
        onClose={() => {}}
      />
    );
    const images = container.querySelectorAll('image');
    expect(images).toHaveLength(1);
    // never cropped to the tile ("slice" cut bottles down to slivers): the
    // photo keeps its own proportions and sits on the board, like stock
    expect(images[0]!.getAttribute('preserveAspectRatio')).toBe('xMidYMax meet');
    // image tiles carry no <text> — details moved to the bottom panel
    expect(container.querySelectorAll('text')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Image' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('degrades a stored image/photos default to the diagram when nothing has a photo', () => {
    const imageShelf = parseElement({ ...row, meta: JSON.stringify({ bays: 2, levels: 2, planogramView: 'images' }) });
    const { container } = render(
      <ShelfDetail
        shelf={imageShelf}
        pins={[{ location: pin('l1', 'p1', 1, 0.5), product: product('p1', 'Choc Bar') }]}
        onClose={() => {}}
      />
    );
    expect(container.querySelectorAll('image')).toHaveLength(0);
    expect(container.querySelector('rect[fill-opacity="0.16"]')).toBeTruthy();
    // the Diagram/Image toggle is always offered now (planogram starts on Image)
    expect(screen.getByRole('button', { name: 'Image' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('draws the pulsing highlight border around the searched facing', () => {
    const shelf = parseElement(row);
    const withPhoto = { ...product('p1', 'Oat Milk'), image_url: 'data:image/png;base64,abc' };
    const { container } = render(
      <ShelfDetail
        shelf={shelf}
        pins={[{ location: pin('l1', 'p1', 1, 0.5), product: withPhoto }]}
        onClose={() => {}}
        highlightLocationId="l1"
      />
    );
    expect(container.querySelector('.facing-highlight')).toBeTruthy();
    // and nothing is highlighted when the focused pin is on another shelf
    const { container: plain } = render(
      <ShelfDetail
        shelf={shelf}
        pins={[{ location: pin('l1', 'p1', 1, 0.5), product: withPhoto }]}
        onClose={() => {}}
      />
    );
    expect(plain.querySelector('.facing-highlight')).toBeNull();
  });

  it('editor: switching the view toggle persists the choice via onViewModeChange', () => {
    const shelf = parseElement(row);
    let stored: string | null = null;
    render(
      <ShelfDetail
        shelf={shelf}
        pins={[]}
        onClose={() => {}}
        editing
        onViewModeChange={(m) => (stored = m)}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Image' }));
    expect(stored).toBe('images');
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }));
    expect(stored).toBe('diagram');
  });

  it('defaults to the image planogram when products carry images', () => {
    const shelf = parseElement(row);
    const withPhoto = { ...product('p1', 'Oat Milk'), image_url: 'data:image/png;base64,abc' };
    const pins = [
      { location: pin('l1', 'p1', 0.5, 0.5), product: withPhoto },
      { location: pin('l2', 'p2', 4, 0.5), product: product('p2', 'Rye Bread') },
    ];
    const { container } = render(<ShelfDetail shelf={shelf} pins={pins} onClose={() => {}} />);
    // one photo facing (the product with an image), one diagram fallback
    const images = container.querySelectorAll('image');
    expect(images).toHaveLength(1);
    expect(images[0]!.getAttribute('href')).toBe('data:image/png;base64,abc');
    expect(images[0]!.getAttribute('preserveAspectRatio')).toBe('xMidYMax meet');
    expect(container.textContent).toContain('Rye Bread');
    // Image is the active view of the toggle pair (the planogram starts on Image)
    expect(screen.getByRole('button', { name: 'Image' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Diagram' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('toggles back to the diagram view', () => {
    const shelf = parseElement(row);
    const withPhoto = { ...product('p1', 'Oat Milk'), image_url: 'data:image/png;base64,abc' };
    const pins = [{ location: pin('l1', 'p1', 0.5, 0.5), product: withPhoto }];
    const { container } = render(<ShelfDetail shelf={shelf} pins={pins} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }));
    expect(container.querySelectorAll('image')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Diagram' }).getAttribute('aria-pressed')).toBe('true');
    // the schematic facing (colored box + name text) is drawn again
    expect(container.querySelector('rect[fill-opacity="0.16"]')).toBeTruthy();
    expect(container.textContent).toContain('Oat Milk');
  });

  it('shows one shelf face — every pin renders, no side selector', () => {
    // planograms no longer split front/back: both items are on the one face
    const shelf = parseElement(row);
    const pins = [
      { location: pin('l1', 'p1', 1, 0.2), product: product('p1', 'Front Item') },
      { location: pin('l2', 'p2', 3, 0.8), product: product('p2', 'Back Item') },
    ];
    const { container } = render(<ShelfDetail shelf={shelf} pins={pins} onClose={() => {}} />);
    expect(screen.queryByLabelText('Shelf side')).toBeNull();
    expect(container.textContent).toContain('Front Item');
    expect(container.textContent).toContain('Back Item');
  });

  it('diagram and image modes render the SAME-size planogram', () => {
    const shelf = parseElement(row);
    const withPhoto = { ...product('p1', 'Oat Milk'), image_url: 'data:image/png;base64,abc' };
    const pins = [{ location: pin('l1', 'p1', 1, 0.5), product: withPhoto }];
    const { container } = render(<ShelfDetail shelf={shelf} pins={pins} onClose={() => {}} />);
    // the drawing's own size lives in its viewBox (CSS scales the whole svg)
    const heightAt = () => container.querySelector('svg')!.getAttribute('viewBox')!.split(' ')[3];
    const photosH = heightAt();
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }));
    expect(heightAt()).toBe(photosH);
    fireEvent.click(screen.getByRole('button', { name: 'Image' }));
    expect(heightAt()).toBe(photosH);
  });

  it('planogram tiles default to the CROPPED photo when one exists', () => {
    const shelf = parseElement(row);
    const cropped = {
      ...product('p1', 'Oat Milk'),
      image_url: 'data:image/png;base64,full',
      image_crop_url: 'data:image/png;base64,crop',
    };
    const { container } = render(
      <ShelfDetail shelf={shelf} pins={[{ location: pin('l1', 'p1', 1, 0.5), product: cropped }]} onClose={() => {}} />
    );
    expect(container.querySelector('image')!.getAttribute('href')).toBe('data:image/png;base64,crop');
  });

  /* ── drawing size: a planogram is never squashed ────────────────────────
     The drawing is laid out at its own size (one scale per metre, rows at a
     fixed height) and CSS scales the whole svg to fit. A densely stocked
     row must make the drawing LONGER, not squeeze its facings together. */
  const viewBoxOf = (container: HTMLElement) =>
    container.querySelector('svg.planogram-svg')!.getAttribute('viewBox')!.split(' ').map(Number);
  /** Every facing's rectangle in drawing units — its outline, which both
   *  views draw (a photo's own frame, a tile's slot). */
  const facingRects = (container: HTMLElement) =>
    [...container.querySelectorAll('rect.facing-frame')].map((r) => ({
      x: Number(r.getAttribute('x')), w: Number(r.getAttribute('width')),
    }));
  const stocked = (n: number) => {
    const shelf = parseElement({ ...row, meta: JSON.stringify({ planWidth: 2, levels: 4 }) });
    const pins = Array.from({ length: n }, (_, i) => ({
      location: pin(`l${i}`, `p${i}`, (i + 0.5) * (5 / n), 0.5, `{"w":${(2 / n).toFixed(3)}}`),
      product: { ...product(`p${i}`, `Item ${i}`), image_url: 'data:image/png;base64,abc' },
    }));
    return render(<ShelfDetail shelf={shelf} pins={pins} onClose={() => {}} />);
  };

  it('a densely stocked shelf is drawn longer, not squashed (80 items on a 2 m planogram)', () => {
    const { container } = stocked(80);
    const [, , w, h] = viewBoxOf(container);
    // 4 rows of 20: each facing keeps a readable width in the drawing itself
    expect(w).toBeGreaterThanOrEqual(20 * 56);
    // rows keep their fixed height — the drawing is wide, not a tall sliver
    expect(h).toBe(4 * 112 + 20);
    // and it tells CSS its own size, so scaling is the same factor both ways
    expect(container.querySelector('svg')!.style.getPropertyValue('--planogram-w')).toBe(`${w}px`);
  });

  it('facings in the fullest row never overlap', () => {
    const { container } = stocked(40);
    const row = facingRects(container).filter((r) => r.x >= 0);
    // group by row (same y) and check each row left-to-right
    const byY = new Map<number, number[]>();
    for (const r of [...container.querySelectorAll('rect.facing-frame')]) {
      const y = Number(r.getAttribute('y'));
      byY.set(y, [...(byY.get(y) ?? []), Number(r.getAttribute('x')) + Number(r.getAttribute('width'))]);
    }
    for (const ends of byY.values()) {
      const starts = [...container.querySelectorAll('rect.facing-frame')]
        .filter((r) => byY.has(Number(r.getAttribute('y'))))
        .map((r) => Number(r.getAttribute('x')));
      ends.forEach((end, i) => {
        for (const start of starts) if (start > ends[i] - 0.001 && start < end - 0.5) throw new Error(`facings overlap at x=${start}`);
      });
    }
    expect(row.length).toBeGreaterThan(0);
  });

  it('three facings on a short shelf still get the readable tile width', () => {
    const { container } = stocked(3);
    const [, , w] = viewBoxOf(container);
    // one row of three on 2 m: 46 px/m would give 30 px tiles, so the scale
    // rises to fit three 56 px tiles
    expect(w).toBe(3 * 56 + 20);
  });

  it('long tile labels wrap onto two lines instead of being cut to a stub', () => {
    const shelf = parseElement({ ...row, meta: JSON.stringify({ planWidth: 2 }) });
    const long = { ...product('p1', 'Organic Whole Milk 1L Family Pack') };
    const { container } = render(<ShelfDetail shelf={shelf} pins={[{ location: pin('l1', 'p1', 1, 0.5), product: long }]} onClose={() => {}} />);
    const lines = [...container.querySelectorAll('svg tspan')].map((t) => t.textContent ?? '');
    expect(lines.length).toBe(2);
    expect(lines.join(' ')).toContain('Organic Whole');
  });

  it('fits its dialog to the drawing: a small shelf gets a snug dialog', () => {
    const shelf = parseElement(row);
    render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} />);
    // 2 m planogram × 46 px/m + frame = 112 px, grown up to 1.9×, plus the dialog's padding
    expect(screen.getByRole('dialog').style.maxWidth).toBe('281px');
  });

  it('"outside" means within reach of the shelf — not the rest of the store', () => {
    const shelf = parseElement(row); // 5 m × 1 m at the origin
    const near = pin('near', 'p1', 5.8, 0.5); // just past the right-hand end
    const far = pin('far', 'p2', 30, 20); // somewhere else entirely
    const { container, unmount } = render(
      <ShelfDetail
        shelf={shelf}
        pins={[
          { location: near, product: product('p1', 'Near Item') },
          { location: far, product: product('p2', 'Far Item') },
        ]}
        onClose={() => {}}
        editing
      />
    );
    expect(container.textContent).toContain('1 pinned product just outside this shelf');
    expect(container.textContent).not.toContain('2 pinned products');
    unmount();
    const { container: alone } = render(
      <ShelfDetail shelf={shelf} pins={[{ location: far, product: product('p2', 'Far Item') }]} onClose={() => {}} editing />
    );
    expect(alone.textContent).not.toContain('just outside');
    // …and it is the editor's alone: a shopper, who can drag nothing, is not
    // told about pins that are not on the shelf
    cleanup();
    const { container: shopped } = render(
      <ShelfDetail shelf={shelf} pins={[{ location: near, product: product('p1', 'Near Item') }]} onClose={() => {}} />
    );
    expect(shopped.textContent).not.toContain('just outside');
  });

  it('editor: the Row height and Length sliders report through their callbacks — and a drag of either is one gesture: it begins, streams, and is filed once at release', () => {
    const shelf = parseElement(row);
    const rowHeights: [number, string | undefined][] = [];
    const lengths: [number, string | undefined][] = [];
    const { container } = render(
      <ShelfDetail
        shelf={shelf} pins={[]} onClose={() => {}} editing
        onRowHeightChange={(v, mode) => rowHeights.push([v, mode])}
        onShelfResize={(v, mode) => lengths.push([v, mode])}
      />
    );
    const rowHeight = container.querySelector('input[type="range"][min="64"]') as HTMLInputElement;
    const length = container.querySelector('input[type="range"][min="0.5"]') as HTMLInputElement;
    expect(rowHeight).toBeTruthy();
    expect(length).toBeTruthy();
    fireEvent.change(rowHeight, { target: { value: '160' } });
    fireEvent.change(rowHeight, { target: { value: '180' } });
    fireEvent.pointerUp(window);
    expect(rowHeights).toEqual([[160, 'begin'], [180, 'live'], [180, 'push']]);
    fireEvent.change(length, { target: { value: '12.3' } });
    fireEvent.change(length, { target: { value: '14' } });
    fireEvent.keyUp(window);
    expect(lengths).toEqual([[12.3, 'begin'], [14, 'live'], [14, 'push']]);
  });

  it('editor: the toolbar offers ＋ Add item and the facing panel has no add-another button', () => {
    const shelf = parseElement(row);
    let picked = false;
    const { container } = render(
      <ShelfDetail
        shelf={shelf}
        pins={[{ location: pin('l1', 'p1', 1, 0.5), product: product('p1', 'Choc Bar') }]}
        onClose={() => {}}
        editing
        onAddItem={() => (picked = true)}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '＋ Add item' }));
    expect(picked).toBe(true);
    // open the facing editor — the per-facing "＋ Add another item" is gone
    fireEvent.click(container.querySelector('g[style*="cursor"]')!);
    expect(screen.queryByRole('button', { name: '＋ Add another item' })).toBeNull();
    expect(screen.getByRole('button', { name: '＋ Add copy' })).toBeTruthy();
  });

  it('editor: Rotate hands the facing’s next quarter-turn to onEditFacing — only for a facing with a photo', () => {
    const shelf = parseElement(row);
    const turned = { ...product('p1', 'Oat Milk'), image_url: 'data:image/png;base64,abc' };
    const bare = product('p2', 'Rye Bread');
    const edits: [string, number | undefined][] = [];
    // the editor keeps the facings: a turn comes back as the facing's new meta
    const Editor = () => {
      const [pins, setPins] = useState([
        // this facing was turned a quarter already
        { location: pin('l1', 'p1', 1, 0.5, '{"imgRot":90}'), product: turned },
        { location: pin('l2', 'p2', 4, 0.5), product: bare },
      ]);
      return (
        <ShelfDetail
          shelf={shelf}
          pins={pins}
          onClose={() => {}}
          editing
          onEditFacing={(id, patch) => {
            edits.push([id, patch.imgRot]);
            if (patch.imgRot === undefined) return;
            setPins((prev) => prev.map(({ location, product: p }) => (location.id === id
              ? { location: { ...location, meta: JSON.stringify({ imgRot: patch.imgRot }) }, product: p }
              : { location, product: p })));
          }}
        />
      );
    };
    const { container } = render(<Editor />);
    const facingOf = (name: string) => [...container.querySelectorAll('svg g[style*="cursor"]')].find((g) => g.querySelector('title')!.textContent === name)!;
    fireEvent.click(facingOf('Rye Bread'));
    expect(screen.queryByRole('button', { name: /Rotate/ })).toBeNull();
    fireEvent.click(facingOf('Oat Milk'));
    fireEvent.click(screen.getByRole('button', { name: '⟳ Rotate 90°' }));
    expect(screen.getByRole('button', { name: '⟳ Rotate 180°' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '⟳ Rotate 180°' }));
    expect(edits).toEqual([['l1', 180], ['l1', 270]]);
  });

  it('a turned photo is clipped to its upright frame — the clip itself is never turned (it cut off top and bottom)', async () => {
    vi.stubGlobal('Image', LoadedImage); // every photo 400×200
    const shelf = parseElement(row);
    const turned = { ...product('p1', 'Oat Milk'), image_url: '/media/turned-oat.jpg' };
    const { container } = render(
      <ShelfDetail
        shelf={shelf}
        pins={[{ location: pin('l1', 'p1', 1, 0.5, '{"imgRot":90}'), product: turned }]}
        onClose={() => {}}
      />
    );
    // the photo's size is read: a sized photo is drawn exact (no "meet")
    await waitFor(() => expect(container.querySelector('image')?.getAttribute('preserveAspectRatio')).toBe('none'));
    const image = container.querySelector('image')!;
    expect(image.getAttribute('transform')).toMatch(/^rotate\(90 /);
    // the turn is the image's own; the clip belongs to a wrapper that does not turn
    expect(image.hasAttribute('clip-path')).toBe(false);
    const wrapper = image.parentElement!;
    expect(wrapper.getAttribute('clip-path')).toMatch(/^url\(#.+\)$/);
    const clipId = wrapper.getAttribute('clip-path')!.slice(5, -1);
    const cut = container.getElementsByTagName('clipPath')[0]!.querySelector('rect')!;
    expect(cut.parentElement!.id).toBe(clipId);
    // …and the clip is exactly the frame the turned photo stands in: tall, as the photo is upright now
    const frame = container.querySelector('rect[stroke-width="1.6"]')!;
    for (const attr of ['x', 'y', 'width', 'height']) expect(cut.getAttribute(attr)).toBe(frame.getAttribute(attr));
    expect(Number(frame.getAttribute('height'))).toBeGreaterThan(Number(frame.getAttribute('width')));
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('ShelfDetail: what the planogram looks like, and how it arrives', () => {
  const classOf = (el: Element) => el.getAttribute('class') ?? '';
  const entering = (container: HTMLElement) => container.querySelector('svg.planogram-svg')!.getAttribute('data-entering');

  it('puts what the shelf is and the choice of view on one row', () => {
    const shelf = parseElement(row);
    const { container } = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} />);
    const head = container.querySelector('.planogram-head')!;
    expect(head).toHaveTextContent('2 bays × 2 rows');
    expect(head.querySelector('.planogram-views [aria-pressed="true"]')).toHaveTextContent('Image');
    expect(head.querySelector('.planogram-views [aria-pressed="false"]')).toHaveTextContent('Diagram');
  });

  it('a photo is the facing: it stands in its own frame, with no tinted box and no outline of its own', () => {
    const imageShelf = parseElement({ ...row, meta: JSON.stringify({ bays: 2, levels: 2, planogramView: 'images' }) });
    const withPhoto = { ...product('p1', 'Oat Milk'), image_url: 'data:image/png;base64,abc', category_color: '#c2453a' };
    const { container } = render(
      <ShelfDetail shelf={imageShelf} pins={[{ location: pin('l1', 'p1', 1, 0.5), product: withPhoto }]} onClose={() => {}} />
    );
    const facing = container.querySelector('g.facing.facing-photo')!;
    // nothing is drawn round the photo until it is pointed at or chosen
    expect(facing.querySelector('rect.facing-frame')!.getAttribute('stroke')).toBe('transparent');
    expect(facing.querySelector('rect[fill-opacity]')).toBeNull();
    expect(facing.querySelector('rect[stroke="#c2453a"]')).toBeNull();
    // a photo facing can be picked, and says so the way a tile does
    expect(classOf(facing)).toContain('is-interactive');
  });

  it('the diagram tile keeps its category: a tinted box in its colour', () => {
    const shelf = parseElement(row);
    const tea = { ...product('p1', 'Chai Tea'), category_color: '#3b6fd4' };
    const { container } = render(
      <ShelfDetail shelf={shelf} pins={[{ location: pin('l1', 'p1', 1, 0.5), product: tea }]} onClose={() => {}} />
    );
    const box = container.querySelector('g.facing.facing-tile rect[fill-opacity="0.16"]')!;
    expect(box.getAttribute('fill')).toBe('#3b6fd4');
    expect(box.getAttribute('stroke')).toBe('#3b6fd4');
  });

  it('a photo is held back until its size is read, then shown in the place it keeps', async () => {
    vi.stubGlobal('Image', LoadedImage); // 400×200, a moment after its url is set
    const shelf = parseElement(row);
    const withPhoto = { ...product('p1', 'Oat Milk'), image_url: '/media/held-back.jpg' };
    const { container } = render(
      <ShelfDetail shelf={shelf} pins={[{ location: pin('l1', 'p1', 1, 0.5), product: withPhoto }]} onClose={() => {}} />
    );
    // the size is not read yet: the photo is not shown in its letterboxed first guess
    expect(classOf(container.querySelector('g.facing-photo')!)).not.toContain('is-ready');
    await waitFor(() => expect(container.querySelector('image')?.getAttribute('preserveAspectRatio')).toBe('none'));
    expect(classOf(container.querySelector('g.facing-photo')!)).toContain('is-ready');
  });

  it('rises in the once: the drawing is entering while its facings first appear, and stops — and another shelf rises in again', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const shelf = parseElement(row);
      const pins = [{ location: pin('l1', 'p1', 1, 0.5), product: product('p1', 'Choc Bar') }];
      const { container } = render(<ShelfDetail shelf={shelf} pins={pins} onClose={() => {}} />);
      expect(entering(container)).toBe('true');
      // every facing carries its place in the drawing — what staggers its rise
      expect([...container.querySelectorAll<SVGGElement>('g.facing')].map((g) => g.style.getPropertyValue('--i'))).toEqual(['0']);
      act(() => { vi.advanceTimersByTime(559); });
      expect(entering(container)).toBe('true');
      act(() => { vi.advanceTimersByTime(1); }); // ENTER_MS
      expect(entering(container)).toBeNull();
      cleanup();
      const other = parseElement({ ...row, id: 'shelf-2', label: 'Aisle 2' });
      const again = render(<ShelfDetail shelf={other} pins={pins} onClose={() => {}} />).container;
      expect(entering(again)).toBe('true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a long shelf keeps rising in until its first stretch is drawn — and a facing scrolled to later is not greeted again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 10000 } as DOMRect);
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 1000, configurable: true });
    try {
      const shelf = parseElement({ ...row, meta: JSON.stringify({ bays: 2, levels: 3 }) });
      const facing = (id: string, u: number): ShelfWindowSlot => ({
        location: { ...pin(id, id, 2.5, 0.5), meta: JSON.stringify({ shelfId: 'shelf-1', shelf_level: 1, w: 1, groupOnly: 1, u }) },
        product: product(id, `${id} Flakes`),
      });
      const strip: ShelfStrip = {
        shelfId: 'shelf-1', levels: [{ level: 1, count: 230 }], loaded: [[0, 1]],
        slots: new Map([facing('a', 0.05), facing('b', 0.6)].map((s) => [s.location.id, s])),
      };
      const { container } = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip} />);
      // the first stretch is on screen: the entrance is under way
      expect(container.textContent).toContain('a Flakes');
      expect(entering(container)).toBe('true');
      act(() => { vi.advanceTimersByTime(560); });
      expect(entering(container)).toBeNull();
      // scrolled along to the rest: it is drawn, under a drawing that is no longer entering
      const scroll = container.querySelector('.planogram-scroll')!;
      scroll.scrollLeft = 10000 * 0.55;
      fireEvent.scroll(scroll);
      await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
      expect(container.textContent).toContain('b Flakes');
      expect(entering(container)).toBeNull();
    } finally {
      vi.useRealTimers();
      rect.mockRestore();
      if (was) Object.defineProperty(HTMLElement.prototype, 'clientWidth', was);
    }
  });
});

describe('ShelfDetail: a shelf of a store with a loaded catalogue — one long planogram and a scroll bar', () => {
  // three boards; the server sends the shelf a stretch at a time
  const shelf = parseElement({ ...row, meta: JSON.stringify({ bays: 2, levels: 3 }) });
  const facing = (id: string, level: number, u: number, photo = ''): ShelfWindowSlot => ({
    location: {
      ...pin(id, id, 2.5, 0.5),
      meta: JSON.stringify({ shelfId: 'shelf-1', shelf_level: level, w: 1, groupOnly: 1, u }),
    },
    product: { ...product(id, `${id} Flakes`), brand: 'Kellogg\'s', category_name: 'Cereal', image_url: photo },
  });
  // the shelf's fullest level has 230 columns: its drawing is that wide, fetched or not
  const LEVELS = [{ level: 1, count: 220 }, { level: 2, count: 230 }, { level: 3, count: 226 }];
  /** what has been fetched of the shelf: its levels, and these facings */
  const strip = (slots: ShelfWindowSlot[], levels = LEVELS): ShelfStrip => ({
    shelfId: 'shelf-1', levels, loaded: [[0, 1]], slots: new Map(slots.map((s) => [s.location.id, s])),
  });
  /** every facing drawn, in order: its item's name and the group that draws it */
  const drawn = (container: HTMLElement) =>
    [...container.querySelectorAll('svg g[style*="cursor"]')].map((g) => [g.querySelector('title')!.textContent, g] as const);
  const names = (container: HTMLElement) => drawn(container).map(([name]) => name);
  const clickFacing = (container: HTMLElement) => fireEvent.click(container.querySelector('svg g[style*="cursor"]')!);
  /** the scroll box and its drawing */
  const box = (container: HTMLElement) => {
    const el = container.querySelector('.planogram-scroll') as HTMLElement;
    return { el, svg: el.querySelector('svg') as SVGSVGElement };
  };
  /**
   * Every scroll box now measures a drawing `full` px wide with `shown` of it
   * on screen — from before it is drawn, the way a browser would (jsdom
   * measures nothing). Returns what puts the page back.
   */
  function sized(full: number, shown: number) {
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: full } as DOMRect);
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => shown, configurable: true });
    return () => {
      rect.mockRestore();
      if (was) Object.defineProperty(HTMLElement.prototype, 'clientWidth', was);
    };
  }
  /** Let the frame that reads a scroll run. */
  const nextFrame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

  it('draws the whole shelf, each fetched facing on its own board, and says where the item is', () => {
    const { container } = render(
      <ShelfDetail
        shelf={shelf}
        pins={[]}
        onClose={() => {}}
        shelfStrip={strip([facing('a', 3, 0.23), facing('b', 1, 0.23)])}
        highlightLocationId="a"
        elsewhere="Also in 1 other place — this is the closest."
      />
    );
    const dialog = screen.getByRole('dialog');
    // the shelf's name, and the size of the whole shelf
    expect(dialog).toHaveTextContent('Aisle 1');
    expect(dialog).not.toHaveTextContent('— planogram');
    expect(dialog).toHaveTextContent('676 products on this shelf · 3 rows');
    // 23% along the shelf is "toward the left end", on board 3 of 3 "the top shelf"
    expect(dialog).toHaveTextContent("a Flakes is on the top shelf, toward the left end. Also in 1 other place — this is the closest.");
    expect(dialog).not.toHaveTextContent('b Flakes is');
    // both facings are drawn, at their real boards: the bottom one sits lower than the top one
    expect(names(container)).toEqual(['a Flakes', 'b Flakes']);
    const [, top] = drawn(container)[0];
    const [, bottom] = drawn(container)[1];
    const y = (g: Element) => Number(g.querySelector('rect')!.getAttribute('y'));
    expect(y(top)).toBeLessThan(y(bottom));
    // the highlighted one wears the ring
    expect(top.querySelector('.facing-highlight')).not.toBeNull();
    expect(bottom.querySelector('.facing-highlight')).toBeNull();
  });

  it('is one long drawing with a scroll bar: no pages, no note, and no "further" buttons', () => {
    const { container } = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip([])} />);
    expect(screen.queryByRole('button', { name: /Further/ })).toBeNull();
    expect(screen.getByRole('dialog')).not.toHaveTextContent('a stretch of a long shelf');
    // as wide as the whole shelf, fetched stretches or not: 230 columns, never narrower than 56 px each
    const width = Number(box(container).svg.getAttribute('viewBox')!.split(' ')[2]);
    expect(width).toBeGreaterThanOrEqual(230 * 56);
  });

  it('is sized by height alone, so a facing is as large as on any other shelf however long this one is', () => {
    const { container } = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip([facing('a', 1, 0.23)])} />);
    const svg = box(container).svg;
    // (jsdom lays nothing out: the drawing names itself for the style sheet — .planogram-strip — and says how tall it is)
    expect(svg).toHaveClass('planogram-svg', 'planogram-strip');
    const [, , width, height] = svg.getAttribute('viewBox')!.split(' ').map(Number);
    expect(svg.style.getPropertyValue('--planogram-h')).toBe(`${height}px`);
    expect(svg.style.getPropertyValue('--planogram-w')).toBe(`${width}px`);
    // a shelf drawn the ordinary way is fitted to its box, as before
    const plain = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} />);
    expect(box(plain.container).svg).toHaveClass('planogram-svg');
    expect(box(plain.container).svg).not.toHaveClass('planogram-strip');
  });

  it('draws only the stretch on screen, and asks for no photo outside it', async () => {
    /** An image that only notes its url: what the planogram asked for. */
    const asked: string[] = [];
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(url: string) { asked.push(url); }
    });
    // a photographed facing in every column of the bottom board
    const facings = Array.from({ length: 230 }, (_, c) => facing(`f${c}`, 1, (c + 0.5) / 230, `/media/lazy-${c}.jpg`));
    const restore = sized(23000, 2300); // a tenth of the drawing on screen
    try {
      const { container } = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip(facings)} />);
      const { el } = box(container);
      // at the left end: the first tenth of the shelf, and half a screen's worth more — columns 0 to 34
      expect(names(container)).toHaveLength(35);
      expect(names(container)[34]).toBe('f34 Flakes');
      expect(asked).toHaveLength(35);
      // …scrolled to 40% of the way along: columns 81 to 126, the same margin either side
      el.scrollLeft = 23000 * 0.403;
      fireEvent.scroll(el);
      await nextFrame();
      expect(names(container)).toHaveLength(46);
      expect(names(container)[0]).toBe('f81 Flakes');
      expect(names(container)[45]).toBe('f126 Flakes');
      // the 46 that came into view were asked for; the other 184 columns' photos never were
      expect(asked).toHaveLength(35 + 46);
      expect(asked.every((url) => /^\/media\/lazy-\d+\.jpg$/.test(url))).toBe(true);
    } finally {
      restore();
    }
  });

  it('tells the viewer what is on screen as the shelf scrolls — that is what gets fetched', async () => {
    const restore = sized(10000, 1000); // a tenth of the drawing on screen
    try {
      const seen: [number, number][] = [];
      const { container } = render(
        <ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip([facing('a', 1, 0.23)])} onVisibleStretch={(from, to) => seen.push([from, to])} />
      );
      // at the left end: 0 to 15% — the tenth on screen and half a screen's worth more
      expect(seen[seen.length - 1]).toEqual([0, expect.closeTo(0.15, 4)]);
      const { el } = box(container);
      el.scrollLeft = 10000 * 0.6;
      fireEvent.scroll(el);
      await nextFrame();
      expect(seen[seen.length - 1]).toEqual([expect.closeTo(0.55, 4), expect.closeTo(0.75, 4)]);
    } finally {
      restore();
    }
  });

  it('never reports, for the shelf\'s strip, a reading taken of the narrower drawing it replaces', () => {
    let width = 1000; // the shelf's own facings, drawn while its strip is fetched: a short drawing, all of it on screen
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width }) as DOMRect);
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 1000, configurable: true });
    try {
      const seen: [number, number][] = [];
      const report = (from: number, to: number) => seen.push([from, to]);
      const { rerender } = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={null} windowLoading onVisibleStretch={report} />);
      // nothing is reported for a drawing that is not the strip
      expect(seen).toEqual([]);
      // the strip arrives: ten times the drawing, a tenth of it on screen
      width = 10000;
      rerender(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip([facing('a', 1, 0.8)])} onVisibleStretch={report} />);
      // its one reading is of where it opens — never "all of it", which would fetch a stretch far off screen for nothing
      expect(seen).toEqual([[0, expect.closeTo(0.15, 4)]]);
    } finally {
      rect.mockRestore();
      if (was) Object.defineProperty(HTMLElement.prototype, 'clientWidth', was);
    }
  });

  it('opens on the item the shopper is being sent to', () => {
    const restore = sized(10000, 1000);
    try {
      // 80% of the way along the shelf, centred in a box that shows a tenth of it
      const { container } = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip([facing('a', 1, 0.8)])} openAt={0.8} />);
      expect(box(container).el.scrollLeft).toBe(10000 * 0.8 - 500);
    } finally {
      restore();
    }
  });

  it('…and with no place given, on the highlighted item if it is on this shelf — else at the left end', () => {
    const restore = sized(10000, 1000);
    try {
      const sent = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip([facing('a', 1, 0.8)])} highlightLocationId="a" />).container;
      expect(box(sent).el.scrollLeft).toBe(10000 * 0.8 - 500);
      cleanup();
      const plain = render(<ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip([facing('a', 1, 0.8)])} />).container;
      expect(box(plain).el.scrollLeft).toBe(0);
    } finally {
      restore();
    }
  });

  it('says where a picked item sits in the shelf, not where the drawing puts it', () => {
    const { container } = render(
      <ShelfDetail shelf={shelf} pins={[]} onClose={() => {}} shelfStrip={strip([facing('a', 2, 0.03)])} />
    );
    clickFacing(container);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Cereal · On the middle shelf, toward the left end');
    expect(dialog).not.toHaveTextContent('Bay 1 · Row');
  });

  it('hands the picked facing back with the item, for the map and the trip', () => {
    let placed: ProductLocation | undefined;
    const { container } = render(
      <ShelfDetail
        shelf={shelf}
        pins={[]}
        onClose={() => {}}
        shelfStrip={strip([facing('a', 2, 0.03)])}
        onAddToList={(_p, f) => (placed = f)}
      />
    );
    clickFacing(container);
    fireEvent.click(screen.getByRole('button', { name: /Add to list/ }));
    expect(placed?.id).toBe('a');
    expect(JSON.parse(placed!.meta)).toMatchObject({ shelfId: 'shelf-1', shelf_level: 2, u: 0.03 });
  });

  it('a strip that could not be fetched leaves the store\'s own items and says so', () => {
    render(
      <ShelfDetail
        shelf={shelf}
        pins={[{ location: pin('l1', 'p1', 1, 0.5), product: product('p1', 'Oat Milk') }]}
        onClose={() => {}}
        shelfStrip={null}
      />
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Oat Milk');
    expect(dialog).toHaveTextContent('could not be reached');
    expect(screen.queryByRole('button', { name: /Further/ })).toBeNull();
  });

  it('while the strip is still coming says that, and not that it failed', () => {
    render(
      <ShelfDetail
        shelf={shelf}
        pins={[{ location: pin('l1', 'p1', 1, 0.5), product: product('p1', 'Oat Milk') }]}
        onClose={() => {}}
        shelfStrip={null}
        windowLoading
      />
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Oat Milk');
    expect(dialog).toHaveTextContent('loading the rest');
    expect(dialog).not.toHaveTextContent('could not be reached');
  });
});

describe('the planogram\'s own tools', () => {
  const shelf = parseElement(row);
  const pins = [pin('l1', 'p1', 1, 0.5), pin('l2', 'p2', 3, 0.5)].map((location) => ({ location, product: product(location.product_id, `Item ${location.product_id}`) }));

  it('"Auto arrange" is the editor\'s: it asks for the shelf to be arranged, once there are two facings to arrange', () => {
    const onAutoArrange = vi.fn();
    const { rerender } = render(<ShelfDetail shelf={shelf} pins={pins} onClose={() => {}} editing onAutoArrange={onAutoArrange} />);
    fireEvent.click(screen.getByRole('button', { name: '✨ Auto arrange' }));
    expect(onAutoArrange).toHaveBeenCalledTimes(1);
    // one facing is already "arranged"
    rerender(<ShelfDetail shelf={shelf} pins={pins.slice(0, 1)} onClose={() => {}} editing onAutoArrange={onAutoArrange} />);
    expect(screen.getByRole('button', { name: '✨ Auto arrange' })).toBeDisabled();
  });

  it('a shopper\'s planogram has no arranging to do', () => {
    render(<ShelfDetail shelf={shelf} pins={pins} onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: /Auto arrange/ })).toBeNull();
  });
});

