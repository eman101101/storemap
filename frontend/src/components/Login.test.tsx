/** The sign-in modal and the Hanko widget mount. The SDK is mocked — the
 *  real widget needs a Hanko tenant and a browser WebAuthn flow. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LoginModal from './Login';
import { AuthContext, type AuthCtx } from '../contexts';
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
    renderModal({ providers: { hanko: true, hankoApiUrl: TENANT } });
    await waitFor(() => expect(sessionListener).toHaveBeenCalled());
    expect(sessionListener.mock.calls[0][1]).toBe(true); // once: a session is a one-shot
    expect(document.querySelector('hanko-auth')).toBeTruthy();
  });

  it('explains that sign-in is unconfigured when there is no tenant', () => {
    renderModal({ providers: { hanko: false } });
    expect(screen.getByText(/isn't configured on this instance yet/)).toBeInTheDocument();
    expect(document.querySelector('hanko-auth')).toBeNull();
  });

  it('shows the email form alone where the instance keeps its own sign-in — and no widget', async () => {
    const signin = vi.spyOn(api, 'emailSignin').mockResolvedValue({ user: { id: 'u1', email: 'a@b.co', name: 'A' } });
    const { onClose, refresh } = renderModal({ providers: { hanko: false, email: true }, next: '/dashboard/stores/s1' });
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(document.querySelector('hanko-auth')).toBeNull();
    // signed in by the form: the destination is parked, the account is heard, the window closes and goes there
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a password of mine' } });
    fireEvent.submit(document.querySelector('form.email-auth')!);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(signin).toHaveBeenCalledWith('a@b.co', 'a password of mine');
    expect(refresh).toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem('storemap:oauth-next') || 'null')?.next).toBe('/dashboard/stores/s1');
  });

  it('asks which sign-in to use where the instance offers both, and shows the one chosen', async () => {
    renderModal({ providers: { hanko: true, hankoApiUrl: TENANT, email: true } });
    // neither, until one is chosen
    expect(document.querySelector('hanko-auth')).toBeNull();
    expect(screen.queryByLabelText('Email')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue with email and password' }));
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(document.querySelector('hanko-auth')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Other ways to sign in' }));
    expect(screen.queryByLabelText('Email')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue with a passkey or a one-time code' }));
    await waitFor(() => expect(sessionListener).toHaveBeenCalled());
    expect(document.querySelector('hanko-auth')).toBeTruthy();
    expect(screen.queryByLabelText('Email')).toBeNull();
  });

  it('offers no local login — Hanko is the only way in', () => {
    // with or without a tenant, there is no form that signs in on an email alone: the email-and-password
    // sign-in is the instance's to switch on (providers.email), and is nothing here until it is
    renderModal({ providers: { hanko: false } });
    expect(screen.queryByRole('button', { name: /without a code/i })).toBeNull();
    expect(screen.queryByLabelText('Email')).toBeNull();
    cleanup();
    renderModal({ providers: { hanko: true, hankoApiUrl: TENANT } });
    expect(screen.queryByRole('button', { name: /without a code/i })).toBeNull();
    expect(screen.queryByText(/local instance login/i)).toBeNull();
  });

  it('a widget session is exchanged for an app session and lands on the dashboard', async () => {
    const exchange = vi.spyOn(api, 'hankoExchange').mockResolvedValue({ user: { id: 'u1', email: 'a@b.co', name: 'A' } });
    const { onClose, refresh } = renderModal({ providers: { hanko: true, hankoApiUrl: TENANT } });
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
    const { onClose } = renderModal({ providers: { hanko: true, hankoApiUrl: TENANT } });
    await waitFor(() => expect(sessionListener).toHaveBeenCalled());
    await (sessionListener.mock.calls[0][0] as () => Promise<void>)();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('could not be verified'));
    expect(onClose).not.toHaveBeenCalled();
    exchange.mockRestore();
  });

  it('parks a ?next= destination so App can finish the navigation after sign-in', async () => {
    vi.spyOn(api, 'hankoExchange').mockResolvedValue({ user: { id: 'u1', email: 'a@b.co', name: 'A' } });
    renderModal({ providers: { hanko: true, hankoApiUrl: TENANT }, next: '/dashboard/stores/s1' });
    await waitFor(() => expect(sessionListener).toHaveBeenCalled());
    await (sessionListener.mock.calls[0][0] as () => Promise<void>)();
    const parked = JSON.parse(sessionStorage.getItem('storemap:oauth-next') || 'null');
    expect(parked?.next).toBe('/dashboard/stores/s1');
  });

  it('a next= that is not an in-app path is never parked (open redirect)', async () => {
    vi.spyOn(api, 'hankoExchange').mockResolvedValue({ user: { id: 'u1', email: 'a@b.co', name: 'A' } });
    renderModal({ providers: { hanko: true, hankoApiUrl: TENANT }, next: 'https://evil.example.com' });
    await waitFor(() => expect(sessionListener).toHaveBeenCalled());
    await (sessionListener.mock.calls[0][0] as () => Promise<void>)();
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
