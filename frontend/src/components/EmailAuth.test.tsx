/** The email-and-password form of the sign-in window (an instance that keeps
 *  its own sign-in): signing in, signing up by a mailed link, asking for the
 *  link again — and that none of its words say whether an address has an
 *  account. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EmailAuth from './EmailAuth';
import { api } from '../api';

const ANA = 'ana@example.com';
const PASSWORD = 'a password of mine';

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.submit(document.querySelector('form.email-auth')!);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const alert = () => screen.queryByRole('alert')?.textContent ?? '';
/** The sentence that a link is on its way — its address stands in the middle of it, in bold. */
const LINK_ON_ITS_WAY = /has an account, a link is on its way/;

beforeEach(() => {
  vi.restoreAllMocks();
});
afterEach(() => cleanup());

describe('signing in with an email and a password', () => {
  it('sends the pair, and is signed in when the server agrees', async () => {
    const signin = vi.spyOn(api, 'emailSignin').mockResolvedValue({ user: { id: 'u1', email: ANA, name: 'ana' } });
    const onSignedIn = vi.fn();
    render(<EmailAuth onSignedIn={onSignedIn} />);
    type('Email', ANA);
    type('Password', PASSWORD);
    submit();
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
    expect(signin).toHaveBeenCalledWith(ANA, PASSWORD);
    expect(alert()).toBe('');
  });

  it('shows the server’s refusal — a wrong password in the words an unknown address gets — and stays', async () => {
    vi.spyOn(api, 'emailSignin').mockRejectedValue(new Error('Email or password is not right.'));
    const onSignedIn = vi.fn();
    render(<EmailAuth onSignedIn={onSignedIn} />);
    type('Email', ANA);
    type('Password', 'not-it-not-it');
    submit();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Email or password is not right.'));
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('has the two ways out of it: to an account of one’s own, and to a forgotten password', () => {
    render(<EmailAuth onSignedIn={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create an account' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forgot password?' })).toBeInTheDocument();
    // and nothing of a sign-up on the screen until one of them is chosen
    expect(screen.queryByText(/already has an account/)).toBeNull();
  });
});

describe('signing up', () => {
  it('sends the pair, and says a link is on its way — nothing is signed in until it is opened', async () => {
    const signup = vi.spyOn(api, 'emailSignup').mockResolvedValue({ ok: true, sent: true });
    const onSignedIn = vi.fn();
    render(<EmailAuth onSignedIn={onSignedIn} />);
    click('Create an account');
    type('Email', ANA);
    type('Password', PASSWORD);
    submit();
    await waitFor(() => expect(screen.getByText(/We’ve sent a link to/)).toBeInTheDocument());
    expect(signup).toHaveBeenCalledWith(ANA, PASSWORD);
    expect(screen.getByText(/We’ve sent a link to/)).toHaveTextContent(ANA);
    // the same words for every sign-up: an address that already has an account is not told apart here
    expect(screen.getByText(/We’ve sent a link to/)).toHaveTextContent('if that email already has an account, to set its password');
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Email')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send it again' })).toBeInTheDocument();
  });

  it('says when nothing could be sent — and sends it again when asked', async () => {
    vi.spyOn(api, 'emailSignup').mockResolvedValue({ ok: true, sent: false });
    const link = vi.spyOn(api, 'emailLink').mockResolvedValue({ ok: true });
    render(<EmailAuth onSignedIn={vi.fn()} />);
    click('Create an account');
    type('Email', ANA);
    type('Password', PASSWORD);
    submit();
    await waitFor(() => expect(screen.getByText('Nothing was sent just now. Wait a minute, then ask for it again.')).toBeInTheDocument());
    click('Send it again');
    await waitFor(() => expect(link).toHaveBeenCalledWith(ANA));
    await waitFor(() => expect(screen.queryByText('Nothing was sent just now. Wait a minute, then ask for it again.')).toBeNull());
    expect(screen.getByText(LINK_ON_ITS_WAY)).toBeInTheDocument();
  });

  it('shows the server’s refusal of the pair, and stays on the form', async () => {
    const signup = vi.spyOn(api, 'emailSignup').mockRejectedValue(new Error('A password needs at least 8 characters.'));
    render(<EmailAuth onSignedIn={vi.fn()} />);
    click('Create an account');
    type('Email', ANA);
    type('Password', 'short');
    submit();
    await waitFor(() => expect(alert()).toBe('A password needs at least 8 characters.'));
    expect(signup).toHaveBeenCalledWith(ANA, 'short');
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });
});

describe('a forgotten password', () => {
  it('asks for the address alone — and says the same whether or not it has an account', async () => {
    const link = vi.spyOn(api, 'emailLink').mockResolvedValue({ ok: true });
    render(<EmailAuth onSignedIn={vi.fn()} />);
    type('Email', ANA);
    click('Forgot password?');
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.getByLabelText('Email')).toHaveValue(ANA); // the address typed before is kept
    submit();
    await waitFor(() => expect(link).toHaveBeenCalledWith(ANA));
    expect(screen.getByText(LINK_ON_ITS_WAY)).toHaveTextContent(ANA);
    expect(screen.getByText(LINK_ON_ITS_WAY)).toHaveTextContent('It sets a new password, and works once, for half an hour.');
  });

  it('is asked again from the sent screen', async () => {
    const link = vi.spyOn(api, 'emailLink').mockResolvedValue({ ok: true });
    render(<EmailAuth onSignedIn={vi.fn()} />);
    click('Forgot password?');
    type('Email', ANA);
    submit();
    await waitFor(() => expect(link).toHaveBeenCalledTimes(1));
    click('Send it again');
    await waitFor(() => expect(link).toHaveBeenCalledTimes(2));
    expect(link).toHaveBeenLastCalledWith(ANA);
  });
});

describe('the ways back', () => {
  it('lead to the sign-in form from every other screen, with the address kept', async () => {
    render(<EmailAuth onSignedIn={vi.fn()} />);
    type('Email', ANA);
    click('Create an account');
    click('I have an account — sign in');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue(ANA);
    click('Forgot password?');
    click('Back to sign in');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    vi.spyOn(api, 'emailLink').mockResolvedValue({ ok: true });
    click('Forgot password?');
    submit();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send it again' })).toBeInTheDocument());
    click('Back to sign in');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue(ANA);
  });
});
