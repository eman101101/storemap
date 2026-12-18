/** The homepage's first screen and its case: what the product is for, one example
 *  store with the one way into it, the three actions, the four reasons as tiles
 *  — and "Create a Map" in ordinary letters. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Landing from './Landing';
import { WHY_STEPS } from './WhyMap';
import { AuthContext } from '../contexts';
import type { ExampleLoad } from './useExamplePayloads';
import type { PublicStorePayload, User } from '../types';

// what the page hears about the examples, and the retry it can ask for
const fetched = vi.hoisted(() => ({ loads: {} as Record<string, ExampleLoad>, retry: vi.fn() }));
vi.mock('./useExamplePayloads', () => ({ useExamplePayloads: () => fetched }));
// jsdom has no WebGL: the hero's map is not drawn here
vi.mock('./Map3D', () => ({ default: () => null }));

/** The hero's example, loaded: a store with one empty floor — enough for the
 *  hero to name it, with no map to draw and no shelf to show below. */
const loaded: ExampleLoad = {
  status: 'ready',
  data: {
    store: { name: 'Convenience Store Example' },
    floors: [{ id: 'f1', store_id: 's', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' }],
    elements: [],
    locations: [],
    products: [],
  } as unknown as PublicStorePayload,
};
const loading: ExampleLoad = { status: 'loading' };
const failed: ExampleLoad = { status: 'failed' };

function renderPage(user: User | null = null) {
  render(
    <AuthContext.Provider value={{ user, providers: { hanko: false }, loading: false, refresh: async () => {} }}>
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

/** Every link inside the hero's frame: its words, and where it goes. */
const heroLinks = () =>
  [...document.querySelectorAll('.hero-visual a')].map((a) => [a.textContent, a.getAttribute('href')]);

// jsdom has no ResizeObserver — the hero measures its box with one
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  fetched.loads = { 'convenience-store-example': loading };
  fetched.retry.mockReset();
});
afterEach(() => cleanup());

describe('the homepage hero', () => {
  it('is the convenience store — one example, and the one way into it, its store view: no tabs, no arrows, no second button', () => {
    fetched.loads = { 'convenience-store-example': loaded, 'walmart-example': loading, 'home-depot-example': loading };
    renderPage();
    expect(screen.getByText('Convenience Store Example')).toBeInTheDocument();
    expect(heroLinks()).toEqual([['▶ View live', '/s/convenience-store-example']]);
    // the other examples are not offered here, as tabs or as names
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('button', { name: /example/i })).toBeNull();
    expect(screen.queryByText('Walmart Example')).toBeNull();
  });

  it('says what the product is for before it asks for anything: a headline, and the three actions', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Put your store on a map your customers can search.');
    expect(document.querySelector('.hero-pitch .hero-tagline')).toHaveTextContent('Customer facing maps and planograms.');
    expect([...document.querySelectorAll('.hero-cta > *')].map((el) => (el.textContent || '').trim())).toEqual([
      'Create a Map',
      'Why map a Store?',
      'See plans — there’s a free one',
    ]);
  });

  it('makes the case in four tiles — the Why page’s own titles, each leading to the page — and the last one opens the plans', () => {
    renderPage();
    const tiles = [...document.querySelectorAll<HTMLElement>('.home-why-tile')];
    expect(tiles).toHaveLength(4);
    expect(tiles.map((tile) => tile.querySelector('h3')?.textContent)).toEqual([...WHY_STEPS.map((step) => step.title)]);
    // the three reasons lead to the page; the plan stays here and shows the plans
    expect(tiles.slice(0, 3).map((tile) => tile.tagName)).toEqual(['A', 'A', 'A']);
    expect(tiles.slice(0, 3).every((tile) => tile.getAttribute('href') === '/why')).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(within(tiles[3]!).getByRole('button', { name: 'See the plans' }));
    expect(screen.getByRole('dialog', { name: 'Plans' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'The four reasons in full' })).toHaveAttribute('href', '/why');
  });

  it('has nothing to press while the example loads; if it fails, it says so and offers another go', () => {
    renderPage();
    expect(document.querySelector('.hero-visual [role=status]')).toHaveTextContent('Loading Convenience Store Example…');
    expect(heroLinks()).toEqual([]);
    cleanup();
    fetched.loads = { 'convenience-store-example': failed };
    renderPage();
    expect(document.querySelector('.hero-visual [role=status]')).toHaveTextContent("This example didn't load.");
    expect(heroLinks()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(fetched.retry).toHaveBeenCalledOnce();
  });
});

describe('the homepage’s Create a Map button', () => {
  it('is its name in ordinary letters — none of the wordmark’s blocks — and starts a map without an account, or from the dashboard once signed in', () => {
    renderPage();
    const button = screen.getByRole('link', { name: 'Create a Map' });
    expect(button).toHaveAttribute('href', '/try/blank');
    expect(button.textContent).toBe('Create a Map');
    expect(button.querySelector('svg')).toBeNull();
    cleanup();
    renderPage({ id: 'u1', email: 'a@b.co', name: 'Ana', avatar_url: '', provider: 'email' });
    expect(screen.getByRole('link', { name: 'Create a Map' })).toHaveAttribute('href', '/dashboard');
  });
});
