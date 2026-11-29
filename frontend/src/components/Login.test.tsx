/** The sign-in modal and the Hanko widget mount. The SDK is mocked — the
 *  real widget needs a Hanko tenant and a browser WebAuthn flow. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LoginModal from './Login';
import { AuthContext, type AuthCtx } from '../App';
import { api } from '../api';
import { logoutHanko, setHankoInstance } from '../lib/hankoSession';

const sessionListener = vi.fn();
const hankoLogout = vi.fn(async () => {});
vi.mock('@teamhanko/hanko-elements', () => ({
  register: vi.fn(async () => ({
    hanko: {
      onSessionCreated: (cb: (detail: unknown) => void, once?: boolean) => {
        sessionListener(cb, once);
        return () => {};
      },
      logout: hankoLogout,
    },
  })),
}));

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => cleanup());

const TENANT = 'https://12345678-abcd.hanko.io';

function renderModal({
  providers, user = null, next, onClose = vi.fn(), refresh = vi.fn(async () => {}),
}: {
  providers: AuthCtx['providers']; user?: AuthCtx['user']; next?: string;
  onClose?: () => void; refresh?: AuthCtx['refresh'];
}) {
  const auth: AuthCtx = { user, providers, loading: false, refresh };
  render(
    <AuthContext.Provider value={auth}>
      <MemoryRouter>
        <LoginModal open onClose={onClose} next={next} />
      </MemoryRouter>
    </AuthContext.Provider>
  );
  return { onClose, refresh };
}

describe('sign-in modal', () => {
  it('mounts the widget only when a Hanko tenant is configured', async () => {
    renderModal({ providers: { hanko: true, hankoApiUrl: TENANT, dev: false } });
    await waitFor(() => expect(sessionListener).toHaveBeenCalled());
    expect(sessionListener.mock.calls[0][1]).toBe(true); // once: a session is a one-shot
    expect(document.querySelector('hanko-auth')).toBeTruthy();
  });

  it('explains that sign-in is unconfigured when there is no tenant and no dev login', () => {
    renderModal({ providers: { hanko: false, dev: false } });
    expect(screen.getByText(/isn't configured on this instance yet/)).toBeInTheDocument();
    expect(document.querySelector('hanko-auth')).toBeNull();
  });

  it('offers the local-instance login when dev login is enabled', () => {
    renderModal({ providers: { hanko: false, dev: true } });
    expect(screen.getByRole('button', { name: /Sign in without a code/ })).toBeInTheDocument();
  });

  it('a widget session is exchanged for an app session and lands on the dashboard', async () => {
    const exchange = vi.spyOn(api, 'hankoExchange').mockResolvedValue({ user: { id: 'u1', email: 'a@b.co', name: 'A' } });
    const { onClose, refresh } = renderModal({ providers: { hanko: true, hankoApiUrl: TENANT, dev: false } });
    await waitFor(() => expect(sessionListener).toHaveBeenCalled());
    const onSession = sessionListener.mock.calls[0][0] as () => Promise<void>;
    await onSession();
    await waitFor(() => expect(exchange).toHaveBeenCalledTimes(1));
    expect(exchange.mock.calls[0][0]).toBeUndefined(); // the hanko cookie rides along; no token in the body
    expect(refresh).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    exchange.mockRestore();
  });

  it('a failed exchange surfaces the error and does not close the modal', async () => {
    const exchange = vi.spyOn(api, 'hankoExchange').mockRejectedValue(new Error('Sign-in could not be verified. Please try again.'));
    const { onClose } = renderModal({ providers: { hanko: true, hankoApiUrl: TENANT, dev: false } });
    await waitFor(() => expect(sessionListener).toHaveBeenCalled());
    await (sessionListener.mock.calls[0][0] as () => Promise<void>)();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('could not be verified'));
    expect(onClose).not.toHaveBeenCalled();
    exchange.mockRestore();
  });

  it('parks a ?next= destination so App can finish the navigation after sign-in', async () => {
    vi.spyOn(api, 'hankoExchange').mockResolvedValue({ user: { id: 'u1', email: 'a@b.co', name: 'A' } });
    renderModal({ providers: { hanko: true, hankoApiUrl: TENANT, dev: false }, next: '/dashboard/stores/s1' });
    await waitFor(() => expect(sessionListener).toHaveBeenCalled());
    await (sessionListener.mock.calls[0][0] as () => Promise<void>)();
    const parked = JSON.parse(sessionStorage.getItem('storemap:oauth-next') || 'null');
    expect(parked?.next).toBe('/dashboard/stores/s1');
  });

  it('a next= that is not an in-app path is never parked (open redirect)', () => {
    renderModal({ providers: { hanko: false, dev: true }, next: 'https://evil.example.com' });
    fireEvent.click(screen.getByRole('button', { name: /Sign in without a code/ }));
    expect(sessionStorage.getItem('storemap:oauth-next')).toBeNull();
  });
});

describe('Hanko session on logout', () => {
  it('ends the Hanko session through the registered instance', async () => {
    setHankoInstance({ logout: hankoLogout } as never);
    await logoutHanko();
    expect(hankoLogout).toHaveBeenCalledTimes(1);
    setHankoInstance(null);
  });

  it('is a no-op when the widget never loaded (or already signed out)', async () => {
    setHankoInstance(null);
    await expect(logoutHanko()).resolves.toBeUndefined();
    setHankoInstance({ logout: vi.fn().mockRejectedValue(new Error('gone')) } as never);
    await expect(logoutHanko()).resolves.toBeUndefined(); // a failing logout must not block the app logout
    setHankoInstance(null);
  });
});
