/** What Settings says of this device's WebGL: the engine it is on, and the
 *  frame guard's figure for it — read from the guard itself, so the line is
 *  the same on a page without a map as on one with it. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SettingsModal } from './Help';
import { AuthContext } from '../contexts';
import { ThemeProvider } from '../theme';
import { autoDowngradeEngine, setEnginePref } from '../lib/prefs';
import { getFrameStats, noteWebGLFrame, resetFrameGuard } from '../lib/frameGuard';

// jsdom has no matchMedia — the theme provider listens to the OS setting
beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })),
  });
  localStorage.clear();
  resetFrameGuard();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderSettings() {
  render(
    <AuthContext.Provider value={{ user: null, providers: { hanko: false }, loading: false, refresh: async () => {} }}>
      <ThemeProvider>
        <MemoryRouter>
          <SettingsModal onClose={vi.fn()} />
        </MemoryRouter>
      </ThemeProvider>
    </AuthContext.Provider>
  );
}

/** The line under the renderer switch: it starts with the engine this device is on. */
const readout = () => screen.getByText(/^(WebGL|Classic) · /);

/** `n` frames the map feeds the guard while someone drags, `ms` apart. */
function frames(n: number, ms: number) {
  let t = 1000;
  act(() => {
    for (let i = 0; i < n; i++) {
      t += ms;
      noteWebGLFrame(ms, t, true, true);
    }
  });
}
/** Three separate drags of 25 frames at 50 ms — and what the map does when the guard trips. */
function jankyDrags() {
  let t = 1000;
  for (let b = 0; b < 3; b++) {
    t += 1501;
    for (let i = 0; i < 25; i++) {
      t += 50;
      noteWebGLFrame(50, t, true, true);
    }
  }
  autoDowngradeEngine();
}

describe('Settings — the renderer line', () => {
  it('before a frame was ever measured, it says so', () => {
    renderSettings();
    expect(readout()).toHaveTextContent('WebGL · not measured yet');
  });

  it('with a figure in, it shows it — and keeps it current as the frames go on', () => {
    frames(10, 11);
    renderSettings();
    expect(readout()).toHaveTextContent('WebGL · 11 ms per frame');
    // more of the map is dragged while the dialog is open
    frames(30, 12.6);
    expect(readout()).toHaveTextContent('WebGL · 12 ms per frame');
  });

  it('on a device the guard switched, it says what WebGL managed there', () => {
    jankyDrags();
    expect(getFrameStats().tripped).toBe(true);
    renderSettings();
    expect(readout()).toHaveTextContent('Classic · WebGL averaged 50 ms per frame on this device, so the map switched to Classic');
  });

  it('the figure does not survive a reload — the reason for Classic does', () => {
    // what a reload leaves behind: nothing measured this time, and the guard's mark in storage
    localStorage.setItem('storemap.engine', 'classic');
    localStorage.setItem('storemap.engine.guard', 'auto');
    renderSettings();
    expect(readout()).toHaveTextContent('Classic · WebGL ran slowly on this device, so the map switched to Classic');
  });

  it('Classic by choice: nothing is claimed about WebGL', () => {
    setEnginePref('classic');
    renderSettings();
    expect(readout()).toHaveTextContent('Classic · WebGL not measured on this device');
  });

  it('the engine picked here is the one the line names', () => {
    frames(10, 11);
    renderSettings();
    fireEvent.click(screen.getByRole('radio', { name: 'Classic' }));
    expect(readout()).toHaveTextContent('Classic · WebGL not measured on this device');
    fireEvent.click(screen.getByRole('radio', { name: 'WebGL' }));
    expect(readout()).toHaveTextContent('WebGL · 11 ms per frame');
  });
});
