/** The FAQ and Settings dialogs behind the Account menu. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { FaqModal, SettingsModal } from './Help';
import { AuthContext, type AuthCtx } from '../contexts';
import { ThemeProvider } from '../theme';
import { api } from '../api';
import * as hankoSession from '../lib/hankoSession';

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
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderSettings(auth: Partial<AuthCtx>) {
  const refresh = vi.fn(async () => {});
  render(
    <AuthContext.Provider value={{ user: null, providers: { hanko: false }, loading: false, refresh, ...auth }}>
      <ThemeProvider>
        <MemoryRouter>
          <SettingsModal onClose={vi.fn()} />
        </MemoryRouter>
      </ThemeProvider>
    </AuthContext.Provider>
  );
  return { refresh };
}

describe('FAQ', () => {
  it('explains the free plan and the membership, and no longer sends anyone to a self-host page', () => {
    render(<FaqModal onClose={vi.fn()} />);
    expect(screen.getByText('What is free, and what does the membership add?')).toBeInTheDocument();
    expect(screen.getByText(/10 GB/)).toBeInTheDocument();
    expect(screen.getByText(/30 days free, no card/)).toBeInTheDocument();
    expect(screen.getByText(/\$20 a year/)).toBeInTheDocument();
    expect(screen.queryByText(/host it yourself/i)).toBeNull();
  });
});

describe('Settings', () => {
  it('signed out: no account section', () => {
    renderSettings({ user: null });
    expect(screen.getByRole('radio', { name: 'System' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign out on every device/ })).toBeNull();
  });

  it('signed in: "Sign out on every device" ends every session, then refreshes the account', async () => {
    const everywhere = vi.spyOn(api, 'logoutEverywhere').mockResolvedValue({ ok: true });
    const thisDeviceOnly = vi.spyOn(api, 'logout').mockResolvedValue({ ok: true });
    vi.spyOn(hankoSession, 'logoutHanko').mockResolvedValue(undefined);
    const user = { id: 'u1', email: 'ana@shop.com', name: 'Ana', avatar_url: '', provider: 'email' };
    const { refresh } = renderSettings({ user });
    expect(screen.getByText(/Signed in as ana@shop.com/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out on every device' }));
    await waitFor(() => expect(everywhere).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(thisDeviceOnly).not.toHaveBeenCalled(); // one call ends them all
  });
});
