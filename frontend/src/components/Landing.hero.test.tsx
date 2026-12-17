/** The homepage's hero and its calls to action: one example store with the
 *  one way into it — and "Create a Map" in ordinary letters. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Landing from './Landing';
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
    store: { name: 'Walmart Example' },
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
  fetched.loads = { 'walmart-example': loading };
  fetched.retry.mockReset();
});
afterEach(() => cleanup());

describe('the homepage hero', () => {
  it('shows one example and offers the one way into it, its store view — no tabs, no arrows, no second button', () => {
    fetched.loads = { 'walmart-example': loaded, 'home-depot-example': loading, 'convenience-store-example': loading };
    renderPage();
    expect(screen.getByText('Walmart Example')).toBeInTheDocument();
    expect(heroLinks()).toEqual([['▶ View live', '/s/walmart-example']]);
    // the other examples are not offered here, as tabs or as names
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('button', { name: /example/i })).toBeNull();
    expect(screen.queryByText('Home Depot Example')).toBeNull();
  });

  it('has nothing to press while the example loads; if it fails, it says so and offers another go', () => {
    renderPage();
    expect(screen.getByRole('status')).toHaveTextContent('Loading Walmart Example…');
    expect(heroLinks()).toEqual([]);
    cleanup();
    fetched.loads = { 'walmart-example': failed };
    renderPage();
    expect(screen.getByRole('status')).toHaveTextContent("This example didn't load.");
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
