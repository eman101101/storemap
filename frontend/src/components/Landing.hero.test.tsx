/** The homepage's first screen and its case: what the product is for, the demo
 *  of it, the two actions — and the case in one paragraph under them, with
 *  nothing to click. The demo itself has its own file (HeroShowcase.test.tsx). */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Landing, { WHY_PARAGRAPH } from './Landing';
import { AuthContext } from '../contexts';
import type { ExampleLoad } from './useExamplePayloads';
import type { PublicStorePayload, User } from '../types';

// what the page hears about the examples, and the retry it can ask for
const fetched = vi.hoisted(() => ({ loads: {} as Record<string, ExampleLoad>, retry: vi.fn() }));
vi.mock('./useExamplePayloads', () => ({ useExamplePayloads: () => fetched }));
// jsdom has no WebGL: the hero's map is not drawn here
vi.mock('./Map3D', () => ({ default: () => null }));

/** The hero's example, loaded: a store with one empty floor — enough for the
 *  hero to have something to show, with no map to draw. */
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

function renderPage(user: User | null = null, at = '/') {
  return render(
    <AuthContext.Provider value={{ user, providers: { hanko: false }, loading: false, refresh: async () => {} }}>
      <MemoryRouter initialEntries={[at]}>
        <Landing />
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

/** Every link inside the hero's frame: its words, and where it goes. */
const heroLinks = () =>
  [...document.querySelectorAll('.hero-visual a')].map((a) => [a.textContent, a.getAttribute('href')]);

// jsdom has no ResizeObserver — the hero measures its frame with one
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the homepage hero', () => {
  it('says what the product is for before it asks for anything: a headline, and the two actions', () => {
    fetched.loads = { 'walmart-example': loading };
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Put your store on a map your customers can search.');
    expect(document.querySelector('.hero-pitch .hero-tagline')).toHaveTextContent('Customer facing maps and planograms.');
    // A24: the tagline and the title are the whole of the pitch — no paragraph under the title says how a map
    // is drawn or what a shopper sees on it; the demo beside it shows that
    expect([...document.querySelectorAll('.hero-pitch > *')].map((el) => el.tagName)).toEqual(['P', 'H1']);
    expect(document.querySelector('.hero')).not.toHaveTextContent('Draw it yourself in an afternoon');
    expect([...document.querySelectorAll('.hero-cta > *')].map((el) => (el.textContent || '').trim())).toEqual([
      'Create a Map',
      'See plans — there’s a free one',
    ]);
    // the case is made just under it now: no button leads anywhere for it
    expect(screen.queryByRole('link', { name: /Why map/ })).toBeNull();
  });

  it('names no example, and has the one way out of the demo: to the examples', () => {
    fetched.loads = {
      'walmart-example': loaded,
      'home-depot-example': loading,
    };
    renderPage();
    expect(document.querySelector('.hero-visual')).not.toHaveTextContent('Walmart Example');
    expect(heroLinks()).toEqual([['See the examples', '/examples']]);
  });

  it('has the way out while the examples load; if they all fail, it says so and offers another go', () => {
    fetched.loads = { 'walmart-example': loading };
    renderPage();
    expect(document.querySelector('.hero-visual [role=status]')).toHaveTextContent('Loading an example…');
    expect(heroLinks()).toEqual([['See the examples', '/examples']]);
    cleanup();
    fetched.loads = { 'walmart-example': failed };
    fetched.retry.mockReset();
    renderPage();
    expect(document.querySelector('.hero-visual [role=status]')).toHaveTextContent('The examples didn’t load.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(fetched.retry).toHaveBeenCalledOnce();
  });
});

describe('the homepage’s case for mapping a shop', () => {
  it('is one paragraph under the hero — a heading and the paragraph, and nothing in it to click', () => {
    fetched.loads = { 'walmart-example': loading };
    renderPage();
    const section = document.querySelector<HTMLElement>('.home-why')!;
    expect(section.id).toBe('why');
    expect(section.querySelector('h2')).toHaveTextContent('Why map a store?');
    expect(section.querySelectorAll('p')).toHaveLength(1);
    expect(section.querySelector('p')).toHaveTextContent(WHY_PARAGRAPH);
    expect(section.querySelector('a, button')).toBeNull();
    // and nothing on the page leads to a Why page any more
    expect(screen.queryByRole('link', { name: /Why map/ })).toBeNull();
    expect([...document.querySelectorAll('a[href="/why"]')]).toEqual([]);
  });

  it('is where an old link to the Why page lands', () => {
    fetched.loads = { 'walmart-example': loading };
    // jsdom has no scrollIntoView: a stand-in that remembers what was asked to scroll
    const scroll = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
    try {
      renderPage(null, '/#why');
      expect(screen.getByRole('heading', { level: 2, name: 'Why map a store?' })).toBeInTheDocument();
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.instances[0]).toBe(document.querySelector('.home-why'));
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});

describe('the homepage’s Create a Map button', () => {
  it('is its name in ordinary letters — none of the wordmark’s blocks — and starts a map without an account, or from the dashboard once signed in', () => {
    fetched.loads = { 'walmart-example': loading };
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
