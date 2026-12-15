/** The plan banner: the trial's countdown, the free plan's limits, a card
 *  payment Stripe is still retrying — and silence for a member in good standing. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { AuthContext, PlanModalContext } from '../contexts';
import PlanBanner from './PlanBanner';
import type { AuthInfo, Membership, User } from '../types';

const USER: User = { id: 'u1', email: 'owner@example.com', name: 'Owner', avatar_url: '', provider: 'dev', photo_bytes_used: 0, photo_bytes_quota: 10 * 1024 * 1024 * 1024 };
const FREE: Membership = {
  state: 'free', active: false, trial_ends_at: '', renews_at: '', cancel_at: '', interval: '', price_cents: 2000, gb: 10,
  trial_used: false, gifted_until: '', status: '', limited: true, stores: { used: 1, max: 1 }, products: { used: 412, max: 500 },
};
const MEMBER: Membership = { ...FREE, state: 'member', active: true, interval: 'year', renews_at: '2027-12-14T00:00:00.000Z', trial_used: true, status: 'active', stores: { used: 3, max: null } };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderBanner(membership: Membership) {
  const openPlan = vi.fn();
  render(
    <AuthContext.Provider value={{ user: { ...USER, membership }, providers: { hanko: false } as AuthInfo['providers'], loading: false, refresh: async () => {} }}>
      <PlanModalContext.Provider value={{ openPlan }}>
        <PlanBanner />
      </PlanModalContext.Provider>
    </AuthContext.Provider>,
  );
  return { openPlan };
}

describe('PlanBanner', () => {
  it('a member in good standing sees nothing: there is nothing to decide', () => {
    renderBanner(MEMBER);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a card payment Stripe is still retrying is one thing to do: said, with the way to the card', () => {
    const { openPlan } = renderBanner({ ...MEMBER, status: 'past_due' });
    expect(screen.getByText('Payment due')).toBeInTheDocument();
    expect(screen.getByText(/A card payment did not go through/)).toBeInTheDocument();
    const manage = screen.getByRole('button', { name: 'Manage' });
    manage.click();
    expect(openPlan).toHaveBeenCalledTimes(1);
  });

  it('the free plan says how full it is, and is the way to the plans', () => {
    const { openPlan } = renderBanner(FREE);
    expect(screen.getByText('Free plan')).toBeInTheDocument();
    screen.getByRole('button', { name: /Join/ }).click();
    expect(openPlan).toHaveBeenCalledTimes(1);
  });
});
