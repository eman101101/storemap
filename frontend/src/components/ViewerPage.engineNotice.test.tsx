/** What the store page says when the frame guard has switched this device to
 *  the classic engine: said once, dismissible, and retired by any choice the
 *  shopper makes for themselves. The map is on WebGL by stand-in here (jsdom
 *  has none) — the switch is the page's to show, not the guard's to make. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ViewerPage from './ViewerPage';
import { api } from '../api';
import { AuthContext, type AuthCtx } from '../contexts';
import { autoDowngradeEngine, setEnginePref } from '../lib/prefs';
import type { PublicStorePayload } from '../types';

vi.mock('../lib/threeScene', () => ({
  webglAvailable: () => true,
  GlScene: class {
    setGeometry() {}
    render() {}
    dispose() {}
  },
}));

const NOTICE = 'Switched to the classic 3D engine — WebGL ran slowly on this device. The WebGL button on the map switches it back.';

const payload = (): PublicStorePayload => ({
  store: {
    id: 's', name: 'Corner Store', slug: 'corner-store', address: '', description: '', phone: '', website: '', hours: '',
    logo_url: '', plan: 'free', created_at: '', updated_at: '',
  },
  floors: [{ id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' }],
  elements: [{
    id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Aisle 1', color: '', meta: '{}', z_index: 0,
    geometry: JSON.stringify({ x: 0, y: 2, w: 10, h: 1, rot: 0 }),
  }],
  categories: [],
  products: [],
  locations: [],
  catalog: null,
});

const auth: AuthCtx = { user: null, providers: { hanko: false }, loading: false, refresh: async () => {} };
const map = () => document.querySelector('.viewer-map canvas[aria-label="3D store map"]');
const notice = () => screen.queryByText(NOTICE);

/** The store page on its 3D map, the WebGL engine in. */
async function openStore() {
  render(
    <AuthContext.Provider value={auth}>
      <MemoryRouter initialEntries={['/s/corner-store']}>
        <Routes>
          <Route path="/s/:slug" element={<ViewerPage />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
  await screen.findByRole('combobox');
  await waitFor(() => expect(map()).toHaveAttribute('data-engine', 'webgl'));
}

beforeEach(() => {
  localStorage.clear(); // the 3D view, and no engine chosen: as a first visit
  // jsdom has neither a canvas nor a ResizeObserver
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  vi.spyOn(api, 'publicStore').mockResolvedValue(payload());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the store page — told that the frame guard switched the engine', () => {
  it('says so once the guard has: the map goes over to the classic engine, and the shopper is told why', async () => {
    await openStore();
    expect(notice()).toBeNull();
    act(() => {
      autoDowngradeEngine();
    });
    await waitFor(() => expect(map()).toHaveAttribute('data-engine', 'classic'));
    expect(notice()).not.toBeNull();
    expect(notice()).toHaveAttribute('role', 'status');
    expect(notice()).toHaveTextContent(NOTICE);
  });

  it('dismissed, it is gone for good — later choices do not bring it back', async () => {
    await openStore();
    act(() => {
      autoDowngradeEngine();
    });
    await screen.findByText(NOTICE);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(notice()).toBeNull();
    act(() => {
      setEnginePref('webgl');
    });
    act(() => {
      setEnginePref('classic');
    });
    await waitFor(() => expect(map()).toHaveAttribute('data-engine', 'classic'));
    expect(notice()).toBeNull();
  });

  it('the map’s own switch is a choice too: it takes the notice with it', async () => {
    await openStore();
    act(() => {
      autoDowngradeEngine();
    });
    await screen.findByText(NOTICE);
    fireEvent.click(screen.getByRole('button', { name: /Switch to the WebGL renderer/ }));
    await waitFor(() => expect(map()).toHaveAttribute('data-engine', 'webgl'));
    expect(notice()).toBeNull();
    expect(localStorage.getItem('storemap.engine.guard')).toBe('off');
  });

  it('a choice a person made is not announced as the guard’s doing', async () => {
    await openStore();
    act(() => {
      setEnginePref('classic');
    });
    await waitFor(() => expect(map()).toHaveAttribute('data-engine', 'classic'));
    expect(notice()).toBeNull();
  });

  it('the editor’s preview keeps quiet: that map is its owner’s to switch', async () => {
    render(
      <AuthContext.Provider value={auth}>
        <MemoryRouter>
          <ViewerPage preview={{ payload: payload(), onExit: vi.fn() }} />
        </MemoryRouter>
      </AuthContext.Provider>
    );
    await screen.findByRole('combobox');
    await waitFor(() => expect(map()).toHaveAttribute('data-engine', 'webgl'));
    act(() => {
      autoDowngradeEngine();
    });
    await waitFor(() => expect(map()).toHaveAttribute('data-engine', 'classic'));
    expect(notice()).toBeNull();
  });
});
