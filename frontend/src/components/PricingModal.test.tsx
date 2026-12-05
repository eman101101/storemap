/** The Photo plan modal: the free allowance, the one paid plan, and its
 *  states — on offer, active, and cancelled-but-still-running. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { AuthContext, LoginModalContext } from '../contexts';
import PricingModal, { photoSize, FREE_PHOTO_BYTES } from './PricingModal';
import { api } from '../api';
import type { AuthInfo, PhotoPlan, User } from '../types';

const MB = 1048576;
const ON_SALE: AuthInfo['providers'] = { hanko: false, photoPlan: { available: true, priceCents: 200, gb: 10 } };

const USER: User = {
  id: 'u1', email: 'owner@example.com', name: 'Owner', avatar_url: '', provider: 'dev',
  photo_bytes_used: 2 * MB, photo_bytes_quota: FREE_PHOTO_BYTES,
};
const ACTIVE: PhotoPlan = { active: true, renews_at: '2027-01-04T00:00:00.000Z', cancel_at: '', gb: 10, price_cents: 200 };
const ENDING: PhotoPlan = { ...ACTIVE, cancel_at: '2027-01-04T00:00:00.000Z' };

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
  plan,
  extra = {},
  openLogin = vi.fn(),
  refresh = vi.fn(async () => {}),
}: {
  user?: User | null;
  providers?: AuthInfo['providers'];
  plan?: PhotoPlan;
  extra?: { initialNotice?: string; initialError?: string };
  openLogin?: (next?: string, error?: string) => void;
  refresh?: () => Promise<void>;
} = {}) {
  const signedIn = user && plan ? { ...user, photo_plan: plan } : user;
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

describe('photoSize', () => {
  it('picks the unit: KB, then MB, then GB', () => {
    expect(photoSize(96 * 1024)).toBe('96 KB');
    expect(photoSize(12.5 * MB)).toBe('12.5 MB');
    expect(photoSize(FREE_PHOTO_BYTES)).toBe('200 MB');
    expect(photoSize(10 * 1024 * MB)).toBe('10 GB');
    expect(photoSize(0)).toBe('1 KB');
  });
});

describe('PricingModal', () => {
  it('shows the free allowance and the plan on offer', () => {
    renderModal();
    expect(screen.getByText('Free w/ 1000 Photos')).toBeInTheDocument();
    expect(screen.getByText('$2.00 / month')).toBeInTheDocument();
    expect(screen.getByText(/10 GB of photo storage/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing is deleted/)).toBeInTheDocument();
  });

  it('shows how much of the quota is used', () => {
    renderModal({ user: { ...USER, photo_bytes_used: 20 * MB } });
    expect(screen.getByText('20 MB of 200 MB used (10%).')).toBeInTheDocument();
  });

  it('signed out: offers sign-in instead of a checkout', () => {
    const { onClose, openLogin } = renderModal({ user: null });
    expect(screen.queryByRole('button', { name: /Subscribe/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to subscribe' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openLogin).toHaveBeenCalledWith('/');
  });

  it('subscribing hands the browser to Stripe Checkout', async () => {
    const assign = stubNavigation('/dashboard');
    const checkout = vi.spyOn(api, 'planCheckout').mockResolvedValue({ id: 'cs_test_12345678', url: 'https://checkout.stripe.com/c/pay/cs_test_12345678' });
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe · $2.00 / month' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_12345678'));
    expect(checkout).toHaveBeenCalledWith('/dashboard');
  });

  it('a failed checkout shows why and lets the visitor try again', async () => {
    vi.spyOn(api, 'planCheckout').mockRejectedValue(new Error('Stripe is having a moment'));
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe · $2.00 / month' }));
    await waitFor(() => expect(screen.getByText('Stripe is having a moment')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Subscribe · $2.00 / month' })).toBeEnabled();
  });

  it('when the plan is not on sale, says so and sells nothing', () => {
    renderModal({ providers: { hanko: false } });
    expect(screen.getByText(/isn't on sale on this instance/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Subscribe/ })).toBeNull();
  });

  it('on the plan: when it renews, and how to cancel', async () => {
    const cancel = vi.spyOn(api, 'planCancel').mockResolvedValue({ ok: true, photo_plan: ENDING });
    const { refresh } = renderModal({ plan: ACTIVE });
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText(/Renews on /)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Subscribe/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel plan' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/^The Photo plan will end on /)).toBeInTheDocument();
  });

  it('a cancelled plan runs to its end date and can be resumed', async () => {
    const resume = vi.spyOn(api, 'planResume').mockResolvedValue({ ok: true, photo_plan: ACTIVE });
    const { refresh } = renderModal({ plan: ENDING });
    expect(screen.getByText(/Ends on /)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel plan' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume the plan' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(resume).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/^The Photo plan will renew on /)).toBeInTheDocument();
  });

  it('on the plan: "Manage payment" opens Stripe’s portal, and comes back to this page', async () => {
    const assign = stubNavigation('/dashboard/stores/abc');
    const portal = vi.spyOn(api, 'planPortal').mockResolvedValue({ url: 'https://billing.stripe.com/p/session/ptest_12345678' });
    renderModal({ plan: ACTIVE });
    fireEvent.click(screen.getByRole('button', { name: 'Manage payment' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://billing.stripe.com/p/session/ptest_12345678'));
    expect(portal).toHaveBeenCalledWith('/dashboard/stores/abc');
  });

  it('"Manage payment" is there while the plan is active — ending or not — and nowhere else', () => {
    renderModal({ plan: ENDING });
    expect(screen.getByRole('button', { name: 'Manage payment' })).toBeInTheDocument();
    cleanup();
    // no plan, no billing history to manage
    renderModal();
    expect(screen.queryByRole('button', { name: 'Manage payment' })).toBeNull();
    cleanup();
    renderModal({ user: null });
    expect(screen.queryByRole('button', { name: 'Manage payment' })).toBeNull();
    cleanup();
    // billing off on this instance: there is no Stripe behind the portal (as with Cancel and Resume)
    renderModal({ plan: ACTIVE, providers: { hanko: false } });
    expect(screen.queryByRole('button', { name: 'Manage payment' })).toBeNull();
  });

  it('a portal that cannot be opened says why in the error line, and can be tried again', async () => {
    vi.spyOn(api, 'planPortal').mockRejectedValue(new Error('Could not open the payment pages just now. Please try again in a moment.'));
    renderModal({ plan: ACTIVE });
    fireEvent.click(screen.getByRole('button', { name: 'Manage payment' }));
    await waitFor(() =>
      expect(screen.getByText('Could not open the payment pages just now. Please try again in a moment.')).toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: 'Manage payment' })).toBeEnabled();
  });

  it('shows the notice or error it was opened with (a Checkout return)', () => {
    renderModal({ extra: { initialNotice: 'You are on the Photo plan.' } });
    expect(screen.getByText('You are on the Photo plan.')).toBeInTheDocument();
    cleanup();
    renderModal({ extra: { initialError: 'Could not confirm the subscription' } });
    expect(screen.getByText('Could not confirm the subscription')).toBeInTheDocument();
  });
});
