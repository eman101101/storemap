/** The two pages a mailed link opens: /verify confirms the address and signs
 *  the browser in; /reset sets a password. A link that is spent says so and
 *  points back to the sign-in window, and an instance that does not offer the
 *  email sign-in says that. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ConfirmEmailPage, SetPasswordPage, LINK_SPENT } from './EmailLinkPage';
import { AuthContext } from '../contexts';
import { api } from '../api';

const TOKEN = 'a-link-of-32-bytes-in-base64url-is-43-chars-x';
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const alert = () => screen.queryByRole('alert')?.textContent ?? '';

/** The link page at `at`, on an instance offering what `email` says. */
function renderPage(at: string, email = true) {
  const refresh = vi.fn(async () => {});
  render(
    <AuthContext.Provider value={{ user: null, providers: { hanko: !email, email }, loading: false, refresh }}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/verify" element={<ConfirmEmailPage />} />
          <Route path="/reset" element={<SetPasswordPage />} />
          <Route path="/dashboard" element={<p>the dashboard</p>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
  return { refresh };
}

beforeEach(() => {
  vi.restoreAllMocks();
});
afterEach(() => cleanup());

describe('/verify — the link that confirms an address', () => {
  it('opens the link once, hears the account, and lands on the dashboard', async () => {
    const verify = vi.spyOn(api, 'emailVerify').mockResolvedValue({ user: { id: 'u1', email: 'ana@example.com', name: 'ana' } });
    const { refresh } = renderPage(`/verify?token=${TOKEN}`);
    expect(screen.getByRole('status')).toHaveTextContent('Confirming your email…');
    await waitFor(() => expect(screen.getByText('the dashboard')).toBeInTheDocument());
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith(TOKEN);
    expect(refresh).toHaveBeenCalledOnce();
    expect(document.title).toBe('Confirm your email · item.place');
  });

  it('says of a spent link what the server says, and points back to the sign-in window — without trying the link again', async () => {
    const verify = vi.spyOn(api, 'emailVerify').mockRejectedValue(new Error(LINK_SPENT));
    renderPage(`/verify?token=${TOKEN}`);
    await waitFor(() => expect(alert()).toBe(LINK_SPENT));
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
    expect(screen.queryByText('the dashboard')).toBeNull();
    expect(verify).toHaveBeenCalledTimes(1);
    // nothing in the address to open
    cleanup();
    verify.mockClear();
    renderPage('/verify');
    await waitFor(() => expect(alert()).toBe(LINK_SPENT));
    expect(verify).toHaveBeenCalledWith('');
  });

  it('is not a page of the sign-in on an instance that does not offer it', async () => {
    const verify = vi.spyOn(api, 'emailVerify');
    renderPage(`/verify?token=${TOKEN}`, false);
    expect(alert()).toBe('Email sign-in isn’t on for this site.');
    expect(screen.getByRole('link', { name: 'Back to the start' })).toHaveAttribute('href', '/');
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('/reset — the link that sets a password', () => {
  it('sets the password from the two fields, hears the account, and lands on the dashboard', async () => {
    const reset = vi.spyOn(api, 'emailReset').mockResolvedValue({ user: { id: 'u1', email: 'ana@example.com', name: 'ana' } });
    const { refresh } = renderPage(`/reset?token=${TOKEN}`);
    type('New password', 'a new password');
    type('Again', 'a new password');
    fireEvent.click(screen.getByRole('button', { name: 'Set password' }));
    await waitFor(() => expect(screen.getByText('the dashboard')).toBeInTheDocument());
    expect(reset).toHaveBeenCalledWith(TOKEN, 'a new password');
    expect(refresh).toHaveBeenCalledOnce();
    expect(document.title).toBe('Set your password · item.place');
  });

  it('refuses two passwords that differ before it asks, and shows the server’s own refusal after', async () => {
    const reset = vi.spyOn(api, 'emailReset').mockRejectedValue(new Error('A password needs at least 8 characters.'));
    renderPage(`/reset?token=${TOKEN}`);
    type('New password', 'a new password');
    type('Again', 'another one');
    fireEvent.click(screen.getByRole('button', { name: 'Set password' }));
    expect(alert()).toBe('The two passwords don’t match.');
    expect(reset).not.toHaveBeenCalled();
    type('New password', 'short');
    type('Again', 'short');
    fireEvent.click(screen.getByRole('button', { name: 'Set password' }));
    await waitFor(() => expect(alert()).toBe('A password needs at least 8 characters.'));
    expect(reset).toHaveBeenCalledWith(TOKEN, 'short');
    // the form is still here to be put right
    expect(screen.getByLabelText('New password')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back to sign in' })).toBeNull();
  });

  it('gives up the form for a spent link: the words, and the way back', async () => {
    vi.spyOn(api, 'emailReset').mockRejectedValue(new Error(LINK_SPENT));
    renderPage(`/reset?token=${TOKEN}`);
    type('New password', 'a new password');
    type('Again', 'a new password');
    fireEvent.click(screen.getByRole('button', { name: 'Set password' }));
    await waitFor(() => expect(alert()).toBe(LINK_SPENT));
    expect(screen.queryByLabelText('New password')).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
  });

  it('is not a page of the sign-in on an instance that does not offer it', () => {
    renderPage(`/reset?token=${TOKEN}`, false);
    expect(alert()).toBe('Email sign-in isn’t on for this site.');
    expect(screen.queryByLabelText('New password')).toBeNull();
  });
});
