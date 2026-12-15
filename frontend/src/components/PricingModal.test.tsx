/** The plans: the free plan for good, the membership behind a free trial —
 *  and each state an account can be in: offered, trialling, paid, ending, given. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { AuthContext, LoginModalContext } from '../contexts';
import PricingModal, { photoSize, daysUntil, FREE_PHOTO_BYTES } from './PricingModal';
import { api } from '../api';
import type { AuthInfo, Membership, User } from '../types';

const MB = 1048576;
const ON_SALE: AuthInfo['providers'] = {
  hanko: false,
  membership: {
    available: true, trialDays: 30, gb: 10, prices: { year: { priceCents: 2000 }, month: { priceCents: 200 } },
    free: { stores: 1, products: 500, limited: true },
  },
};
const USER: User = {
  id: 'u1', email: 'owner@example.com', name: 'Owner', avatar_url: '', provider: 'dev',
  photo_bytes_used: 2 * MB, photo_bytes_quota: FREE_PHOTO_BYTES,
};
const FREE: Membership = {
  state: 'free', active: false, trial_ends_at: '', renews_at: '', cancel_at: '', interval: '', price_cents: 2000, gb: 10,
  trial_used: false, gifted_until: '', status: '', limited: true, stores: { used: 1, max: 1 }, products: { used: 412, max: 500 },
};
const TRIAL: Membership = { ...FREE, state: 'trial', active: true, interval: 'year', trial_ends_at: '2027-01-13T00:00:00.000Z', renews_at: '2027-01-13T00:00:00.000Z', trial_used: true, status: 'trialing' };
const MEMBER: Membership = { ...FREE, state: 'member', active: true, interval: 'year', renews_at: '2027-12-14T00:00:00.000Z', trial_used: true, status: 'active', stores: { used: 3, max: null } };
const ENDING: Membership = { ...MEMBER, cancel_at: '2027-12-14T00:00:00.000Z' };
const GIVEN: Membership = { ...MEMBER, renews_at: '', gifted_until: '2027-06-30' };

const originalLocation = window.location;

/** jsdom cannot navigate: hand the page a location whose `assign` is a spy. */
function stubNavigation(pathname = '/') {
  const assign = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: { pathname, href: `http://localhost${pathname}`, assign },
  });
  return assign;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
});

function renderModal({
  user = USER,
  providers = ON_SALE,
  membership = FREE,
  extra = {},
  openLogin = vi.fn(),
  refresh = vi.fn(async () => {}),
}: {
  user?: User | null;
  providers?: AuthInfo['providers'];
  membership?: Membership;
  extra?: { initialNotice?: string; initialError?: string };
  openLogin?: (next?: string, error?: string) => void;
  refresh?: () => Promise<void>;
} = {}) {
  const signedIn = user ? { ...user, membership } : user;
  const onClose = vi.fn();
  render(
    <AuthContext.Provider value={{ user: signedIn, providers, loading: false, refresh }}>
      <LoginModalContext.Provider value={{ openLogin }}>
        <PricingModal onClose={onClose} {...extra} />
      </LoginModalContext.Provider>
    </AuthContext.Provider>
  );
  return { onClose, refresh, openLogin };
}

const memberCard = () => screen.getByText('Member', { selector: 'h3' }).closest('.plan-card') as HTMLElement;

describe('photoSize', () => {
  it('picks the unit: KB, then MB, then GB', () => {
    expect(photoSize(96 * 1024)).toBe('96 KB');
    expect(photoSize(12.5 * MB)).toBe('12.5 MB');
    expect(photoSize(FREE_PHOTO_BYTES)).toBe('200 MB');
    expect(photoSize(10 * 1024 * MB)).toBe('10 GB');
    expect(photoSize(0)).toBe('1 KB');
  });
});

describe('daysUntil', () => {
  it('counts whole days up to a date: the day itself is 0, and a passed date is negative', () => {
    const day = 86_400_000;
    expect(daysUntil(new Date(Date.now() + 12.1 * day).toISOString())).toBe(13);
    expect(daysUntil(new Date(Date.now() + 0.2 * day).toISOString())).toBe(1);
    expect(daysUntil(new Date(Date.now() - 2 * day).toISOString())).toBeLessThan(0);
  });
});

describe('PricingModal — what is on offer', () => {
  it('says what the free plan holds — for good — and what the membership costs, both ways', () => {
    renderModal({ user: null });
    const free = screen.getByText('Free', { selector: 'h3' }).closest('.plan-card') as HTMLElement;
    expect(within(free).getByText('Yours for good')).toBeInTheDocument();
    expect(within(free).getByText('1 store, up to 500 products')).toBeInTheDocument();
    expect(within(free).getByText(/Automatic planograms, low-stock alerts and QR printouts/)).toBeInTheDocument();
    expect(memberCard().querySelector('.plan-price')!.textContent?.replace(/\s+/g, ' ').trim()).toBe('$20 a year · $2 a month');
    expect(within(memberCard()).getByText('Everything in Free')).toBeInTheDocument();
  });

  it('shows how full the free plan is where its limits are in force', () => {
    renderModal();
    expect(screen.getByText('1 of 1 store · 412 of 500 products')).toBeInTheDocument();
    cleanup();
    renderModal({ membership: { ...FREE, limited: false } });
    expect(screen.queryByText(/of 500 products/)).toBeNull();
  });

  it('shows how much of the photo storage is used', () => {
    renderModal({ user: { ...USER, photo_bytes_used: 20 * MB } });
    expect(screen.getByText('20 MB of 200 MB used (10%).')).toBeInTheDocument();
  });

  it('when the membership is not on sale, says so — everything is free here — and sells nothing', () => {
    renderModal({ providers: { hanko: false } });
    expect(screen.getByText(/aren't on sale on this instance/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start|Join|Sign in/ })).toBeNull();
  });
});

describe('PricingModal — joining', () => {
  it('signed out: offers sign-in, and closes, rather than a checkout', () => {
    const { onClose, openLogin } = renderModal({ user: null });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in — your first 30 days are free' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openLogin).toHaveBeenCalledWith('/');
  });

  it('a first checkout is the trial: 30 days, no card asked for', async () => {
    const assign = stubNavigation('/dashboard');
    const checkout = vi.spyOn(api, 'planCheckout').mockResolvedValue({ id: 'cs_test_12345678', url: 'https://checkout.stripe.com/c/pay/cs_test_12345678' });
    renderModal();
    expect(screen.getByText(/If you do nothing when the trial ends, nothing is charged/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start 30 days free — no card' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_12345678'));
    expect(checkout).toHaveBeenCalledWith({ interval: 'year', skipTrial: false, returnPath: '/dashboard', requestKey: expect.any(String) });
  });

  it('a request that never got its answer is asked again under the same name — the same checkout, never a second one', async () => {
    const assign = stubNavigation('/dashboard');
    const checkout = vi.spyOn(api, 'planCheckout')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ id: 'cs_test_12345678', url: 'https://checkout.stripe.com/c/pay/cs_test_12345678' });
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Start 30 days free — no card' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_12345678'));
    expect(checkout).toHaveBeenCalledTimes(2);
    expect(checkout.mock.calls[1][0]!.requestKey).toBe(checkout.mock.calls[0][0]!.requestKey);
  });

  it('a checkout the server refused is over: the next press is a new attempt, under a new name', async () => {
    const checkout = vi.spyOn(api, 'planCheckout').mockRejectedValue(new Error('Stripe is having a moment'));
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Start 30 days free — no card' }));
    await waitFor(() => expect(screen.getByText('Stripe is having a moment')).toBeInTheDocument());
    const first = checkout.mock.calls[0][0]!.requestKey;
    fireEvent.click(screen.getByRole('button', { name: 'Start 30 days free — no card' }));
    await waitFor(() => expect(checkout).toHaveBeenCalledTimes(2));
    expect(checkout.mock.calls[1][0]!.requestKey).not.toBe(first);
    // and choosing another plan is a new attempt too
    fireEvent.click(screen.getByRole('button', { name: '$2 a month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start 30 days free — no card' }));
    await waitFor(() => expect(checkout).toHaveBeenCalledTimes(3));
    expect(checkout.mock.calls[2][0]).toMatchObject({ interval: 'month' });
    expect(new Set(checkout.mock.calls.map(([call]) => call!.requestKey)).size).toBe(3);
  });

  it('says that tax is worked out at checkout — Stripe is the merchant of record', () => {
    renderModal();
    expect(screen.getByText('Tax, where it applies, is worked out by Stripe at checkout.')).toBeInTheDocument();
  });

  it('can skip the trial and pay at once — by the year, or by the month', async () => {
    stubNavigation('/dashboard');
    const checkout = vi.spyOn(api, 'planCheckout').mockResolvedValue({ id: 'cs_test_12345678', url: 'https://checkout.stripe.com/c/pay/cs_test_12345678' });
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: '$2 a month' }));
    expect(screen.getByRole('button', { name: 'Skip the trial and pay $2 a month now' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip the trial and pay $2 a month now' }));
    await waitFor(() => expect(checkout).toHaveBeenCalledWith({ interval: 'month', skipTrial: true, returnPath: '/dashboard', requestKey: expect.any(String) }));
  });

  it('an account that has had its trial joins on payment at once', () => {
    renderModal({ membership: { ...FREE, trial_used: true } });
    expect(screen.getByRole('button', { name: 'Join · $20 a year' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start 30 days/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Skip the trial/ })).toBeNull();
  });

  it('the month is offered only where its Price is on sale', () => {
    renderModal({ providers: { hanko: false, membership: { ...ON_SALE.membership!, prices: { year: { priceCents: 2000 }, month: { priceCents: null } } } } });
    expect(screen.queryByRole('button', { name: '$2 a month' })).toBeNull();
    expect(memberCard().querySelector('.plan-price')!.textContent?.replace(/\s+/g, ' ').trim()).toBe('$20 a year');
  });

  it('a failed checkout shows why and lets the person try again', async () => {
    vi.spyOn(api, 'planCheckout').mockRejectedValue(new Error('Stripe is having a moment'));
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Start 30 days free — no card' }));
    await waitFor(() => expect(screen.getByText('Stripe is having a moment')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Start 30 days free — no card' })).toBeEnabled();
  });
});

describe('PricingModal — a payment Stripe is still retrying', () => {
  it('says so on the member card, and the way to the card is there', async () => {
    renderModal({ membership: { ...MEMBER, status: 'past_due' } });
    expect(screen.getByText('Payment due')).toBeInTheDocument();
    expect(screen.queryByText('Active')).toBeNull();
    expect(screen.getByText(/A card payment did not go through/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage payment' })).toBeInTheDocument();
    // still a member, with everything that means
    expect(screen.getByText(/Renews on /)).toBeInTheDocument();
  });

  it('a payment that did not complete leaves the account on the free plan, and says why', () => {
    renderModal({ membership: { ...FREE, trial_used: true, status: 'unpaid' } });
    expect(screen.getByText(/The last payment for the membership did not complete/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Join · $20 a year' })).toBeInTheDocument();
  });
});

describe('PricingModal — on the trial', () => {
  it('says when it ends and what happens then, and can be cancelled — nothing is charged', async () => {
    const cancel = vi.spyOn(api, 'planCancel').mockResolvedValue({ ok: true, membership: { ...TRIAL, cancel_at: '2027-01-13T00:00:00.000Z' } });
    const { refresh } = renderModal({ membership: TRIAL });
    expect(screen.getByText('Free trial')).toBeInTheDocument();
    expect(screen.getByText(/Ends on /)).toBeInTheDocument();
    expect(screen.getByText(/Add a card before the trial ends/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start|Join/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the trial' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/^The trial will end on /)).toHaveTextContent('nothing is charged');
  });

  it('"Manage payment" opens Stripe’s portal to add a card, and comes back to this page', async () => {
    const assign = stubNavigation('/dashboard/stores/abc');
    const portal = vi.spyOn(api, 'planPortal').mockResolvedValue({ url: 'https://billing.stripe.com/p/session/ptest_12345678' });
    renderModal({ membership: TRIAL });
    fireEvent.click(screen.getByRole('button', { name: 'Manage payment' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://billing.stripe.com/p/session/ptest_12345678'));
    expect(portal).toHaveBeenCalledWith('/dashboard/stores/abc');
  });
});

describe('PricingModal — a member', () => {
  it('when it renews, and how to cancel', async () => {
    const cancel = vi.spyOn(api, 'planCancel').mockResolvedValue({ ok: true, membership: ENDING });
    const { refresh } = renderModal({ membership: MEMBER });
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText(/Renews on /)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start|Join/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel membership' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/^The membership will end on /)).toBeInTheDocument();
  });

  it('a cancelled membership runs to its end date and can be resumed', async () => {
    const resume = vi.spyOn(api, 'planResume').mockResolvedValue({ ok: true, membership: MEMBER });
    const { refresh } = renderModal({ membership: ENDING });
    expect(screen.getByText(/Ends on /)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel membership' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume the membership' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(resume).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/^The membership will renew on /)).toBeInTheDocument();
  });

  it('a membership given by hand has nothing to manage, renew or cancel', () => {
    renderModal({ membership: GIVEN });
    expect(screen.getByText(/^Given by hand, through /)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage payment' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cancel|Resume/ })).toBeNull();
  });

  it('"Manage payment" is there while a subscription runs — and nowhere else', () => {
    renderModal({ membership: ENDING });
    expect(screen.getByRole('button', { name: 'Manage payment' })).toBeInTheDocument();
    cleanup();
    for (const options of [{ membership: FREE }, { user: null }, { membership: MEMBER, providers: { hanko: false } }]) {
      renderModal(options as Parameters<typeof renderModal>[0]);
      expect(screen.queryByRole('button', { name: 'Manage payment' })).toBeNull();
      cleanup();
    }
  });

  it('a portal that cannot be opened says why in the error line, and can be tried again', async () => {
    vi.spyOn(api, 'planPortal').mockRejectedValue(new Error('Could not open the payment pages just now. Please try again in a moment.'));
    renderModal({ membership: MEMBER });
    fireEvent.click(screen.getByRole('button', { name: 'Manage payment' }));
    await waitFor(() =>
      expect(screen.getByText('Could not open the payment pages just now. Please try again in a moment.')).toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: 'Manage payment' })).toBeEnabled();
  });

  it('shows the notice or error it was opened with (a Checkout return, or a limit met)', () => {
    renderModal({ extra: { initialNotice: 'Your free trial has started.' } });
    expect(screen.getByText('Your free trial has started.')).toBeInTheDocument();
    cleanup();
    renderModal({ extra: { initialError: 'The free plan holds 1 store. Join to add more.' } });
    expect(screen.getByText('The free plan holds 1 store. Join to add more.')).toBeInTheDocument();
  });
});
