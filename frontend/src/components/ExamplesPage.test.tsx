/** The examples page: the stores the homepage shows, each a card — its plan
 *  drawn from its map, and the way into the map itself. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ExamplesPage, { MiniPlan } from './ExamplesPage';
import { EXAMPLES } from '../lib/examples';
import { makeElement, type Floor } from '../types';
import type { ExampleLoad } from './useExamplePayloads';
import type { PublicStorePayload } from '../types';

const fetched = vi.hoisted(() => ({ loads: {} as Record<string, ExampleLoad>, retry: vi.fn() }));
vi.mock('./useExamplePayloads', () => ({ useExamplePayloads: () => ({ loads: fetched.loads, retry: fetched.retry }) }));

/** An example, loaded: a store whose one floor has a wall and a shelf. */
const loaded = (index: number): ExampleLoad => ({
  status: 'ready',
  data: {
    store: { name: `${EXAMPLES[index]!.name} Example` },
    catalog: { products: 1000 * (index + 1) },
    floors: [{ id: 'f1', store_id: 's', name: 'Ground', level: 0, width_m: 24, height_m: 16, background_url: '' }],
    elements: [
      { id: 'w1', floor_id: 'f1', type: 'wall', shape: 'polyline', geometry: JSON.stringify([[0, 0], [24, 0]]), label: '', color: '', meta: '', z_index: 1 },
      { id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: JSON.stringify({ x: 12, y: 8, w: 4, h: 0.6, rot: 0 }), label: 'Shelf', color: '#c8b08a', meta: '', z_index: 1 },
    ],
    locations: [],
    products: [],
  } as unknown as PublicStorePayload,
});

beforeEach(() => {
  fetched.retry.mockReset();
});
afterEach(() => cleanup());

function renderPage() {
  return render(
    <MemoryRouter>
      <ExamplesPage />
    </MemoryRouter>
  );
}

describe('the examples page', () => {
  it('has a card for each — named as the site names them, without "Example" — and the card goes to the map', () => {
    fetched.loads = Object.fromEntries(EXAMPLES.map((ex, i) => [ex.slug, loaded(i)]));
    renderPage();
    const cards = [...document.querySelectorAll<HTMLAnchorElement>('.example-card')];
    expect(cards.map((c) => c.querySelector('h2')?.textContent)).toEqual(['Walmart', 'Home Depot']);
    expect(cards.map((c) => c.getAttribute('href'))).toEqual(['/s/walmart-example', '/s/home-depot-example']);
    expect(cards[0]).toHaveTextContent('1,000 products');
    expect(cards[1]).toHaveTextContent('2,000 products');
    expect(screen.getAllByText('Open the map →')).toHaveLength(2);
    // A24: the Convenience Store left the examples on 2026-12-29 — the page offers two, and never it
    expect(screen.getByText(/^Two example stores, drawn shelf by shelf\./)).toBeInTheDocument();
    expect(document.querySelector('.examples')!.textContent).not.toMatch(/Convenience/i);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('See it on a real map');
    expect(screen.getByRole('link', { name: '← Back to the start' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('draws each plan from the store’s own map', () => {
    fetched.loads = Object.fromEntries(EXAMPLES.map((ex, i) => [ex.slug, loaded(i)]));
    renderPage();
    const plans = [...document.querySelectorAll('.mini-plan')];
    expect(plans).toHaveLength(EXAMPLES.length);
    // the shelf is a filled polygon in its colour; the wall a line over everything
    const shelf = plans[0]!.querySelector('polygon[fill="#c8b08a"]');
    expect(shelf).toBeInTheDocument();
    expect(shelf!.getAttribute('points')).toBe('12,8 16,8 16,8.6 12,8.6');
    expect(plans[0]!.querySelector('polyline')).toHaveAttribute('points', '0,0 24,0');
    // the wall comes after the shelf: it is drawn over it
    const order = [...plans[0]!.children].map((el) => el.tagName);
    expect(order.indexOf('polyline')).toBeGreaterThan(order.indexOf('polygon'));
  });

  it('says so while an example loads, and offers another go when one fails', () => {
    fetched.loads = { [EXAMPLES[0]!.slug]: { status: 'loading' }, [EXAMPLES[1]!.slug]: { status: 'failed' } };
    renderPage();
    const cards = [...document.querySelectorAll('.example-card')];
    expect(cards[0]).toHaveTextContent('Loading…');
    expect(cards[1]).toHaveTextContent('Its map didn’t load');
    // a card is named all the same — from the list, where the map is not there to name it
    expect(cards[1]!.querySelector('h2')?.textContent).toBe('Home Depot');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(fetched.retry).toHaveBeenCalledOnce();
    // and one that failed keeps the others from nothing: a map that loads is drawn beside it
    cleanup();
    fetched.retry.mockReset();
    fetched.loads = { [EXAMPLES[0]!.slug]: { status: 'failed' }, [EXAMPLES[1]!.slug]: loaded(1) };
    renderPage();
    const again = [...document.querySelectorAll('.example-card')];
    expect(again[0]).toHaveTextContent('Its map didn’t load');
    expect(again[0]!.querySelector('h2')?.textContent).toBe('Walmart');
    expect(again[1]!.querySelector('.mini-plan')).toBeInTheDocument();
  });
});

describe('MiniPlan', () => {
  it('keeps a rect’s turn: its corners come from the same place the map’s do', () => {
    const floor: Floor = { id: 'f1', store_id: 's', name: 'Ground', level: 0, width_m: 20, height_m: 10, background_url: '' };
    const turned = makeElement(
      { id: 'a', floor_id: 'f1', type: 'shelf', label: '', color: '#123456', meta: '', z_index: 1 }, 'rect', { x: 10, y: 5, w: 4, h: 1, rot: 90 }
    );
    const { container } = render(
      <svg>
        <MiniPlan floor={floor} elements={[turned]} />
      </svg>
    );
    const points = container.querySelector('polygon')!.getAttribute('points')!.split(' ').map((p) => p.split(',').map(Number));
    // 4 m long and 1 m deep, turned a quarter (a rect's turn is in degrees): 1 m along x and 4 m along y
    const xs = points.map((p) => p[0]!);
    const ys = points.map((p) => p[1]!);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(1);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(4);
  });
});
