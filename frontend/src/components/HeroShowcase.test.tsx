/** The homepage's hero: one example store after another — its map, the search
 *  as it is typed, the walk to the item, the shelf it is on — then the other.
 *  What a visitor's touch does to it, what it says while the examples load,
 *  and that it never names a store. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import HeroShowcase, { BEAT_MS, FADE_MS, HOLD_MS, facingsPerRow, nextExample } from './HeroShowcase';
import { EXAMPLES } from '../lib/examples';
import type { ExampleLoad } from './useExamplePayloads';
import type { PublicStorePayload } from '../types';

// jsdom has no WebGL: a stand-in for the map — one button, and a press on it is a
// visitor's hand on the camera. It says what it was asked to draw (A24)
vi.mock('./Map3D', () => ({
  default: ({ camera, onCamera, floatingIcons }: { camera: { yaw: number } | null; onCamera: (c: unknown) => void; floatingIcons?: string }) => (
    <button type="button" data-floating-icons={floatingIcons} onClick={() => camera && onCamera({ ...camera, yaw: camera.yaw + 0.1 })}>
      drive the camera
    </button>
  ),
}));

/** One example, loaded: a store with one shelf, and the item the hero looks for on it. */
function loaded(index: number, item = EXAMPLES[index]!.item): ExampleLoad {
  return {
    status: 'ready',
    data: {
      store: { name: `${index} Store Example` },
      catalog: { products: 3 },
      floors: [{ id: 'f1', store_id: 's', name: 'Ground', level: 0, width_m: 24, height_m: 16, background_url: '' }],
      elements: [
        {
          id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: `Shelf ${index}`, color: '#c8b08a', meta: '', z_index: 1,
          geometry: JSON.stringify({ x: 12, y: 8, w: 4, h: 0.6, rot: 0 }),
        },
      ],
      locations: [
        { id: `loc${index}`, product_id: item.id, floor_id: 'f1', x: 12, y: 8, rot: 0, meta: JSON.stringify({ shelfId: 'sh1', shelf_level: 2, u: 0.5 }) },
      ],
      products: [
        { id: item.id, store_id: 's', category_id: null, name: item.name, brand: 'Fresh', sku: '', barcode: '', description: '', price: 2, image_url: '', image_crop_url: '' },
      ],
    } as unknown as PublicStorePayload,
  };
}
const loading: ExampleLoad = { status: 'loading' };
const failed: ExampleLoad = { status: 'failed' };
const allLoaded = () => Object.fromEntries(EXAMPLES.map((ex, i) => [ex.slug, loaded(i)])) as Record<string, ExampleLoad>;

beforeAll(() => {
  // jsdom has no ResizeObserver, and gives every element a box of nothing: the hero
  // measures its frame with one, and fits its camera to what it measures
  globalThis.ResizeObserver = class {
    constructor(private readonly cb: () => void) {}
    observe() {
      this.cb();
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { width: 520, height: 400, top: 0, left: 0, right: 520, bottom: 400, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  );
  // the camera's flights ask for frames; a frame is a timer here
  globalThis.requestAnimationFrame = ((cb: (t: number) => void) => window.setTimeout(() => cb(performance.now()), 16)) as unknown as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => window.clearTimeout(id)) as unknown as typeof cancelAnimationFrame;
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function show(loads: Record<string, ExampleLoad>) {
  const onRetry = vi.fn();
  const { container } = render(
    <MemoryRouter>
      <HeroShowcase loads={loads} onRetry={onRetry} />
    </MemoryRouter>
  );
  const root = container.querySelector<HTMLElement>('.hero-visual')!;
  return { root, onRetry };
}
const tick = async (ms: number) => {
  await act(() => {
    vi.advanceTimersByTime(ms);
  });
};
/** Lets the clock run, a little at a time, until something is so. */
const until = async (so: () => boolean) => {
  for (let i = 0; i < 2000 && !so(); i++) await tick(20);
  expect(so()).toBe(true);
};

describe('nextExample', () => {
  const ready = [{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }];
  it('is one of the others — never the same one twice while another is there', () => {
    expect(nextExample('a', ready, () => 0)).toEqual({ slug: 'b' });
    expect(nextExample('a', ready, () => 0.99)).toEqual({ slug: 'c' });
    expect(nextExample('c', ready, () => 0.5)).toEqual({ slug: 'b' });
    expect(nextExample('c', ready, () => 0)).toEqual({ slug: 'a' });
  });
  it('is the same one again when it is alone, and nothing when even it is not loaded', () => {
    expect(nextExample('a', [{ slug: 'a' }], () => 0)).toEqual({ slug: 'a' });
    expect(nextExample('a', [{ slug: 'b' }], () => 0)).toEqual({ slug: 'b' });
    expect(nextExample('a', [], () => 0)).toBeNull();
  });
});

describe('the hero’s showcase', () => {
  // the journey runs two examples' clocks, a frame at a time — better than a thousand turns of
  // the event loop, a render in each. Under a second on a machine at rest; several while the rest
  // of the suite has every core busy, past the default five — and a journey cut off there goes on
  // ticking the clock of the test after it, which fails in its turn. So it keeps a while of its own.
  it('shows an example the way a shopper uses it, then goes on to one of the others — naming no store at any point', async () => {
    const { root } = show(allLoaded());
    const phase = () => root.dataset.phase;
    const typed = () => document.querySelector('.hero-search-text')?.textContent ?? '';
    await until(() => phase() === 'type');
    const first = root.dataset.example!;
    const item = EXAMPLES.find((ex) => ex.slug === first)!.item;
    // the search is typed a letter at a time, and it is the item's name
    await until(() => typed().length >= 3);
    expect(typed()).toBe(item.name.slice(0, 3));
    await until(() => phase() === 'pick');
    expect(typed()).toBe(item.name);
    expect(document.querySelector('.hero-result')).toHaveTextContent(item.name);
    expect(document.querySelector('.hero-result')).toHaveTextContent('in Shelf');
    await until(() => phase() === 'route');
    expect(document.querySelector('.hero-demo-chip')).toHaveTextContent(item.name);
    expect(document.querySelector('.hero-demo-chip')).toHaveTextContent('→ Shelf');
    await until(() => phase() === 'shelf');
    const shelf = document.querySelector<HTMLElement>('.hero-shelf')!;
    expect(shelf).toHaveTextContent(item.name);
    expect(shelf).toHaveTextContent('on the'); // where on the shelf, in words
    expect(shelf.querySelector('.planogram-svg')).toBeInTheDocument();
    // the sheet carries the way out, in its header — and the frame's corner is free of it meanwhile
    expect(shelf.querySelector('a')).toHaveAttribute('href', '/examples');
    expect(root.querySelector('.hero-view')).toBeNull();
    await until(() => root.classList.contains('is-leaving'));
    await until(() => root.dataset.example !== first);
    expect(phase()).toBe('map');
    // and so on: never the same one twice running (the first may come round again — A, B, A)
    const second = root.dataset.example!;
    await until(() => root.classList.contains('is-leaving'));
    await until(() => root.dataset.example !== second);
    expect(EXAMPLES.map((ex) => ex.slug)).toContain(root.dataset.example);
    expect(root.textContent).not.toMatch(/Example/);
    expect(root.textContent).not.toMatch(/Store/);
  }, 20_000);

  it('keeps each beat its own while — the map, the typed search, the answer, the walk, the shelf', async () => {
    const { root } = show(allLoaded());
    const phase = () => root.dataset.phase;
    const typed = () => document.querySelector('.hero-search-text')?.textContent ?? '';
    await tick(0);
    expect(phase()).toBe('map');
    await tick(BEAT_MS.map - 1);
    expect(phase()).toBe('map');
    await tick(1);
    expect(phase()).toBe('type');
    // a letter at a time (each lands a frame after the one before it, so the
    // test steps short: a long jump would skip the chain of them)
    const name = EXAMPLES.find((ex) => ex.slug === root.dataset.example)!.item.name;
    await until(() => typed() === name);
    // the last letter has just landed: the answer is a beat away
    await tick(BEAT_MS.type - 1);
    expect(phase()).toBe('type');
    await tick(1);
    expect(phase()).toBe('pick');
    await tick(BEAT_MS.pick - 1);
    expect(phase()).toBe('pick');
    await tick(1);
    expect(phase()).toBe('route');
    await tick(BEAT_MS.route - 1);
    expect(phase()).toBe('route');
    await tick(1);
    expect(phase()).toBe('shelf');
    await tick(BEAT_MS.shelf - 1);
    expect(root.classList.contains('is-leaving')).toBe(false);
    await tick(1);
    expect(root.classList.contains('is-leaving')).toBe(true);
    await tick(FADE_MS - 1);
    expect(root.classList.contains('is-leaving')).toBe(true);
    await tick(1);
    expect(root.classList.contains('is-leaving')).toBe(false);
  });

  it('holds while the visitor has the camera, and goes on from the next example once they have let it be', async () => {
    const { root } = show(allLoaded());
    const phase = () => root.dataset.phase;
    await until(() => phase() === 'type');
    const first = root.dataset.example!;
    fireEvent.click(screen.getByRole('button', { name: 'drive the camera' }));
    // a long while, by the demo's clock: nothing has moved on
    await tick(BEAT_MS.type + BEAT_MS.pick + BEAT_MS.route);
    expect(phase()).toBe('type');
    expect(root.dataset.example).toBe(first);
    // they let it be: the demo takes the next example
    await until(() => root.dataset.example !== first);
    expect(phase()).toBe('map');
  });

  it('keeps holding while the visitor keeps at the camera — the wait starts again at each touch', async () => {
    const { root } = show(allLoaded());
    await until(() => root.dataset.phase === 'type');
    const first = root.dataset.example!;
    fireEvent.click(screen.getByRole('button', { name: 'drive the camera' }));
    await tick(HOLD_MS - 500);
    fireEvent.click(screen.getByRole('button', { name: 'drive the camera' }));
    await tick(HOLD_MS - 500);
    expect(root.dataset.example).toBe(first);
    await until(() => root.dataset.example !== first);
  });

  it('rests while it is off the screen, and goes on where it was when it is looked at again', async () => {
    // one observer stands in for the browser's: the test says whether the hero is in view
    let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
    globalThis.IntersectionObserver = class {
      constructor(private readonly cb: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        seen = this.cb;
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    try {
      const { root } = show(allLoaded());
      const phase = () => root.dataset.phase;
      await act(() => {
        seen!([{ isIntersecting: false }]);
      });
      await tick(BEAT_MS.map * 4);
      expect(phase()).toBe('map');
      await act(() => {
        seen!([{ isIntersecting: true }]);
      });
      await until(() => phase() === 'type');
    } finally {
      delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    }
  });

  it('shows its map the way a shopper’s map is shown — the ways in alone among the floating icons (A24)', async () => {
    const { root } = show(allLoaded());
    await until(() => root.dataset.phase === 'type');
    expect(root.querySelector('[data-floating-icons="entrances"]')).toBeInTheDocument();
    expect(root.querySelectorAll('[data-floating-icons]')).toHaveLength(1);
  });

  it('looks for another item when the one it knows is gone from the example', async () => {
    const other = { id: 'another', name: 'Torch Batteries' };
    const { root } = show({ [EXAMPLES[0]!.slug]: loaded(0, other), [EXAMPLES[1]!.slug]: loading });
    await until(() => root.dataset.phase === 'pick');
    expect(document.querySelector('.hero-result')).toHaveTextContent('Torch Batteries');
  });

  it('says so while the examples load, has the one way out all the while, and offers another go if they fail', () => {
    const { root } = show(Object.fromEntries(EXAMPLES.map((ex) => [ex.slug, loading])));
    expect(root.querySelector('[role=status]')).toHaveTextContent('Loading an example…');
    expect([...root.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['See the examples', '/examples']]);
    cleanup();
    const gone = show(Object.fromEntries(EXAMPLES.map((ex) => [ex.slug, failed])));
    expect(gone.root.querySelector('[role=status]')).toHaveTextContent('The examples didn’t load.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(gone.onRetry).toHaveBeenCalledOnce();
  });
});

describe('the shelf’s planogram', () => {
  it('is sized to the frame: a row holds as many facings as fit across the sheet at about 62 px each — and the board follows', async () => {
    expect(facingsPerRow(563)).toBe(8); // a desktop’s frame
    expect(facingsPerRow(342)).toBe(5); // a phone’s
    expect(facingsPerRow(200)).toBe(4); // never under four…
    expect(facingsPerRow(1400)).toBe(10); // …nor over ten
    // the frame the hero measures here is 520 px wide: the shelf beat draws a row of eight
    const loads = Object.fromEntries(EXAMPLES.map((ex, i) => [ex.slug, i === 0 ? loaded(i) : loading]));
    const { root } = show(loads);
    await until(() => root.dataset.phase === 'shelf');
    const facings = [...document.querySelectorAll('.planogram-svg title')].map((t) => t.textContent);
    expect(facings).toHaveLength(8);
    expect(facings.every((name) => name === EXAMPLES[0]!.item.name)).toBe(true);
  });
});

