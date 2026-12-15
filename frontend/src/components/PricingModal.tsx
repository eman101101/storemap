/**
 * PricingModal — the plans. Everyone has the free plan for good: one store,
 * up to 500 products, 200 MB of photo storage (about 1,000 photos), the owner
 * alone — and, on it, the tools a one-shop owner needs on a busy day: the
 * automatic planogram, low-stock alerts and QR printouts. The membership is
 * everything else — and starts with a free trial (30 days, no card), then
 * $20 a year or $2 a month, sold through Stripe as a Managed Payments sale:
 * Stripe is the merchant of record, and works out the tax. Opened from the
 * "Free plan" pill on the home
 * page, from "Plan" in the account menu, and wherever the server refused
 * something for lack of a plan (see usePlanModal in App.tsx).
 */
import { useRef, useState } from 'react';
import { Modal } from './ui';
import { api } from '../api';
import { useAuth, useLoginModal } from '../contexts';

const MB = 1048576;
const GB = 1024 * MB;
/** The free allowance, for display before the server has said. */
export const FREE_PHOTO_BYTES = 200 * MB;

/** "96 KB", "12.5 MB", "10 GB" — the unit switches at 1 GB. */
export function photoSize(bytes: number): string {
  if (bytes >= GB) return `${Number((bytes / GB).toFixed(1))} GB`;
  if (bytes >= MB) return `${Number((bytes / MB).toFixed(1))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const day = (iso: string) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '';
/** "$20", "$2" — cents to dollars, without the cents when there are none. */
const usd = (cents: number) => `$${Number((cents / 100).toFixed(2))}`;

/** Days from today to a date, rounded up: 0 on the day itself, negative after it. */
export function daysUntil(iso: string): number {
  const then = new Date(iso).getTime();
  return Math.ceil((then - Date.now()) / 86400_000);
}

export default function PricingModal({
  onClose,
  initialNotice,
  initialError,
}: {
  onClose: () => void;
  initialNotice?: string;
  initialError?: string;
}) {
  const { user, providers, refresh } = useAuth();
  const { openLogin } = useLoginModal();
  const [busy, setBusy] = useState<'' | 'join' | 'cancel' | 'resume' | 'manage'>('');
  const [notice, setNotice] = useState(initialNotice || '');
  const [error, setError] = useState(initialError || '');
  const [interval, setInterval] = useState<'year' | 'month'>('year');
  // E6: each attempt to start a checkout is named, and the name goes with the
  // request: one that never got its answer is asked again under the same name,
  // and is answered with the checkout already made — never a second one
  const attempt = useRef(crypto.randomUUID());
  const pickInterval = (which: 'year' | 'month') => {
    setInterval(which);
    attempt.current = crypto.randomUUID(); // another plan is another attempt
  };

  const offered = providers.membership;
  const plan = user?.membership;
  // what the server says is on sale; an account already a member knows its own terms
  const forSale = Boolean(offered?.available);
  const gb = offered?.gb ?? plan?.gb ?? 10;
  const yearCents = offered?.prices.year.priceCents ?? 2000;
  const monthCents = offered?.prices.month.priceCents ?? 200;
  const monthOnSale = forSale && offered?.prices.month.priceCents != null;
  const trialDays = offered?.trialDays ?? 30;
  const priceLine = interval === 'month' ? `${usd(monthCents)} a month` : `${usd(yearCents)} a year`;

  const member = Boolean(plan?.active);
  const onTrial = plan?.state === 'trial';
  // Stripe is still trying the card: the member has one thing to do
  const paymentDue = member && plan?.status === 'past_due';
  // a payment that did not complete: not a member until the card is put right
  const paymentFailed = !member && ['unpaid', 'incomplete', 'paused'].includes(plan?.status || '');
  // a membership given by hand has no subscription behind it: nothing to manage or cancel
  const gifted = member && !plan?.renews_at && Boolean(plan?.gifted_until);
  // the trial is offered once an account, to an account that can take it here
  const canTrial = forSale && !member && !plan?.trial_used;

  const join = async (skipTrial = false) => {
    setBusy('join');
    setError('');
    setNotice('');
    try {
      // Stripe sends the browser straight back to where it was; App.tsx
      // confirms the Checkout Session from the return URL
      const ask = () => api.planCheckout({ interval, skipTrial, returnPath: window.location.pathname, requestKey: attempt.current });
      // a request that never got its answer may or may not have reached the server (the browser
      // says so with a TypeError): asked again under the same name, it is the same checkout
      const { url } = await ask().catch((e: unknown) => (e instanceof TypeError ? ask() : Promise.reject(e)));
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the checkout');
      setBusy('');
      attempt.current = crypto.randomUUID(); // the next press is a new attempt
    }
  };

  const cancel = async () => {
    setBusy('cancel');
    setError('');
    setNotice('');
    try {
      const { membership } = await api.planCancel();
      await refresh();
      setNotice(
        onTrial
          ? `The trial will end on ${day(membership.cancel_at)} as it would have — nothing is charged. You keep the free plan.`
          : `The membership will end on ${day(membership.cancel_at)}. Your ${gb} GB stay until then.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not cancel the membership');
    } finally {
      setBusy('');
    }
  };

  const resume = async () => {
    setBusy('resume');
    setError('');
    setNotice('');
    try {
      const { membership } = await api.planResume();
      await refresh();
      setNotice(`The membership will renew on ${day(membership.renews_at)}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not resume the membership');
    } finally {
      setBusy('');
    }
  };

  const manage = async () => {
    setBusy('manage');
    setError('');
    setNotice('');
    try {
      // Stripe's own pages take it from here — the card, the invoices — and
      // send the browser straight back to where it was
      const { url } = await api.planPortal(window.location.pathname);
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open the payment pages');
      setBusy('');
    }
  };

  const used = user?.photo_bytes_used ?? 0;
  const quota = user?.photo_bytes_quota ?? (member ? gb * GB : FREE_PHOTO_BYTES);
  const pct = Math.min(100, Math.round((used / quota) * 100));
  const free = offered?.free;

  return (
    <Modal title="Plans" onClose={onClose} wide>
      <div className="plan-cards">
        <div className="card plan-card">
          <div className="row-between">
            <h3 style={{ margin: 0 }}>Free</h3>
            <span className="badge" style={{ borderColor: 'var(--green)', color: 'var(--green)' }}>Yours for good</span>
          </div>
          <div className="plan-price">$0</div>
          <ul className="plan-list">
            <li>{free ? `${free.stores} ${free.stores === 1 ? 'store' : 'stores'}` : 'One store'}, up to {free?.products ?? 500} products</li>
            <li>{photoSize(FREE_PHOTO_BYTES)} of photos — about 1,000</li>
            <li>The map, the planograms, and tracing a floor plan photo</li>
            <li>Automatic planograms, low-stock alerts and QR printouts</li>
            <li>CSV in and out, the history, and the export of it all</li>
          </ul>
          {user && plan?.limited && free && (
            <p className="plan-usage" style={{ marginBottom: 0 }}>
              {plan.stores.max !== null && `${plan.stores.used} of ${plan.stores.max} ${plan.stores.max === 1 ? 'store' : 'stores'} · `}
              {plan.products.max !== null && `${plan.products.used} of ${plan.products.max} products`}
            </p>
          )}
        </div>

        <div className={`card plan-card${member ? ' member' : ''}`}>
          <div className="row-between">
            <h3 style={{ margin: 0 }}>Member</h3>
            {onTrial && <span className="badge" style={{ borderColor: 'var(--green)', color: 'var(--green)' }}>Free trial</span>}
            {member && !onTrial && !paymentDue && <span className="badge" style={{ borderColor: 'var(--green)', color: 'var(--green)' }}>Active</span>}
            {paymentDue && <span className="badge" style={{ borderColor: 'var(--amber)', color: 'var(--amber)' }}>Payment due</span>}
          </div>
          <div className="plan-price">
            {usd(yearCents)} <small>a year</small>
            {monthOnSale && (
              <>
                {' '}· {usd(monthCents)} <small>a month</small>
              </>
            )}
          </div>
          {forSale && (
            <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
              Tax, where it applies, is worked out by Stripe at checkout.
            </p>
          )}
          <ul className="plan-list">
            <li>Everything in Free</li>
            <li>As many stores and products as you like</li>
            <li>{gb} GB of photos</li>
            <li>Your whole team, each with the right permissions</li>
            <li>Keeping in step with Shopify, the stock API, and what shoppers searched for</li>
            <li>Google's product feeds, purchase orders and suppliers</li>
          </ul>

          {user && (
            <>
              <div className="plan-meter" role="img" aria-label={`Photo storage: ${pct}% used`}>
                <span style={{ width: `${pct}%` }} />
              </div>
              <p className="plan-usage" style={{ margin: 0 }}>
                {photoSize(used)} of {photoSize(quota)} used ({pct}%).
              </p>
            </>
          )}

          {!forSale && (
            <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
              Memberships aren't on sale on this instance — everything here is free for now.
            </p>
          )}

          {!user && forSale && (
            <button
              type="button"
              className="btn primary"
              style={{ marginTop: 'auto' }}
              onClick={() => {
                onClose();
                openLogin(window.location.pathname);
              }}
            >
              Sign in{canTrial ? ` — your first ${trialDays} days are free` : ' to join'}
            </button>
          )}
          {user && !member && forSale && (
            <div style={{ display: 'grid', gap: 8 }}>
              {paymentFailed && (
                <p className="error-note" style={{ margin: 0 }}>
                  The last payment for the membership did not complete. Check the card with your bank, then try again.
                </p>
              )}
              {monthOnSale && (
                <div className="seg" role="group" aria-label="How to pay">
                  <button type="button" aria-checked={interval === 'year'} className={interval === 'year' ? 'active' : ''} onClick={() => pickInterval('year')}>
                    {usd(yearCents)} a year
                  </button>
                  <button type="button" aria-checked={interval === 'month'} className={interval === 'month' ? 'active' : ''} onClick={() => pickInterval('month')}>
                    {usd(monthCents)} a month
                  </button>
                </div>
              )}
              {canTrial && (
                <>
                  <button type="button" className="btn primary" disabled={busy !== ''} onClick={() => join()}>
                    {busy === 'join' ? 'Opening Stripe…' : `Start ${trialDays} days free — no card`}
                  </button>
                  <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                    Then {priceLine}. If you do nothing when the trial ends, nothing is charged: you keep the free plan.
                  </p>
                  <button type="button" className="btn ghost sm" disabled={busy !== ''} onClick={() => join(true)}>
                    Skip the trial and pay {priceLine} now
                  </button>
                </>
              )}
              {!canTrial && (
                <button type="button" className="btn primary" disabled={busy !== ''} onClick={() => join()}>
                  {busy === 'join' ? 'Opening Stripe…' : `Join · ${priceLine}`}
                </button>
              )}
            </div>
          )}
          {member && (
            <div style={{ display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>
                  {onTrial
                    ? <>Ends on {day(plan!.trial_ends_at || plan!.renews_at)}</>
                    : gifted
                      ? <>Given by hand, through {day(plan!.gifted_until)}</>
                      : plan!.cancel_at ? <>Ends on {day(plan!.cancel_at)}</> : <>Renews on {day(plan!.renews_at)}</>}
                </span>
                {plan!.cancel_at && !gifted && forSale && (
                  <button type="button" className="btn sm" disabled={busy !== ''} onClick={resume}>
                    {busy === 'resume' ? 'Resuming…' : 'Resume the membership'}
                  </button>
                )}
                {forSale && !gifted && (
                  <button
                    type="button"
                    className="btn sm"
                    style={{ marginLeft: 'auto' }}
                    disabled={busy !== ''}
                    onClick={manage}
                    title={onTrial ? 'Add a card, or see invoices — opens Stripe’s payment pages' : 'Change card or see invoices — opens Stripe’s payment pages'}
                  >
                    {busy === 'manage' ? 'Opening Stripe…' : 'Manage payment'}
                  </button>
                )}
              </div>
              <p className="muted" style={paymentDue ? { fontSize: 12.5, margin: 0, color: 'var(--amber)' } : { fontSize: 12.5, margin: 0 }}>
                {paymentDue
                  ? 'A card payment did not go through. Stripe will try again — update your card to be sure of staying a member.'
                  : onTrial
                  ? 'Add a card before the trial ends to stay a member. With no card, it ends on its own and nothing is charged.'
                  : gifted
                    ? 'Nothing to renew and nothing to cancel while it runs.'
                    : plan!.cancel_at
                      ? `Your ${gb} GB stay until the membership ends, then the account goes back to ${photoSize(FREE_PHOTO_BYTES)}.`
                      : 'Cancelling keeps everything until the time paid for runs out.'}
              </p>
              {!plan!.cancel_at && !gifted && forSale && (
                <div>
                  <button type="button" className="btn ghost" disabled={busy !== ''} onClick={cancel}>
                    {busy === 'cancel' ? 'Cancelling…' : onTrial ? 'Cancel the trial' : 'Cancel membership'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {notice && <div className="ok-note" style={{ marginTop: 10 }}>{notice}</div>}
      {error && <div className="error-note" style={{ marginTop: 10 }}>{error}</div>}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}
