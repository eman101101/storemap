/**
 * PricingModal — the Photo plan. Every account comes with 200 MB of photo
 * storage (about 1,000 product photos); the Photo plan is $2 a month for
 * 10 GB, for as long as the subscription is active. Opened from the
 * "Free w/ 1000 Photos" pill on the home page, from "Photo plan" in the
 * account menu, and wherever the server refused a photo for lack of space
 * (see usePlanModal in App.tsx).
 */
import { useState } from 'react';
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
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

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
  const [busy, setBusy] = useState<'' | 'subscribe' | 'cancel' | 'resume' | 'manage'>('');
  const [notice, setNotice] = useState(initialNotice || '');
  const [error, setError] = useState(initialError || '');

  const plan = user?.photo_plan;
  // what the server says is on sale; an account already on the plan knows its own terms
  const gb = providers.photoPlan?.gb ?? plan?.gb ?? 10;
  const priceCents = providers.photoPlan?.priceCents ?? plan?.price_cents ?? 200;
  const forSale = Boolean(providers.photoPlan?.available);

  const subscribe = async () => {
    setBusy('subscribe');
    setError('');
    setNotice('');
    try {
      // Stripe sends the browser straight back to where it was; App.tsx
      // confirms the Checkout Session from the return URL
      const { url } = await api.planCheckout(window.location.pathname);
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the checkout');
      setBusy('');
    }
  };

  const cancel = async () => {
    setBusy('cancel');
    setError('');
    setNotice('');
    try {
      const { photo_plan } = await api.planCancel();
      await refresh();
      setNotice(`The Photo plan will end on ${day(photo_plan.cancel_at)}. Your ${gb} GB stay until then.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not cancel the plan');
    } finally {
      setBusy('');
    }
  };

  const resume = async () => {
    setBusy('resume');
    setError('');
    setNotice('');
    try {
      const { photo_plan } = await api.planResume();
      await refresh();
      setNotice(`The Photo plan will renew on ${day(photo_plan.renews_at)}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not resume the plan');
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
  const quota = user?.photo_bytes_quota ?? (plan?.active ? gb * GB : FREE_PHOTO_BYTES);
  const pct = Math.min(100, Math.round((used / quota) * 100));

  return (
    <Modal title="Plans & photo storage" onClose={onClose} wide>
      <div style={{ display: 'grid', gap: 12 }}>
        <div className="card" style={{ margin: 0, borderColor: 'var(--green)' }}>
          <div className="row-between">
            <h3 style={{ margin: 0 }}>Free</h3>
            <span className="badge" style={{ borderColor: 'var(--green)', color: 'var(--green)' }}>
              Free w/ 1000 Photos
            </span>
          </div>
          <p style={{ fontSize: 13, margin: '6px 0 0' }}>
            Every account comes with {photoSize(FREE_PHOTO_BYTES)} of photo storage — about 1,000 product photos.
          </p>
        </div>

        <div className="card" style={{ margin: 0 }}>
          <div className="row-between">
            <h3 style={{ margin: 0 }}>Photo plan</h3>
            <span className="badge">{usd(priceCents)} / month</span>
          </div>
          <p style={{ fontSize: 13, margin: '6px 0 8px' }}>
            {gb} GB of photo storage — {Math.round((gb * GB) / FREE_PHOTO_BYTES)}× the free allowance —
            for as long as you're subscribed. Cancel any time: the plan runs to the end of the month you've paid
            for, then the account goes back to {photoSize(FREE_PHOTO_BYTES)}. Nothing is deleted.
          </p>
          {user && (
            <>
              <div style={{ height: 6, background: 'var(--line)', borderRadius: 999, overflow: 'hidden' }}>
                <div style={{ width: `${pct}%`, height: '100%', background: 'var(--green)' }} />
              </div>
              <p className="muted" style={{ fontSize: 12.5, margin: '6px 0 0' }}>
                {photoSize(used)} of {photoSize(quota)} used ({pct}%).
              </p>
            </>
          )}

          {!user && (
            <button
              type="button"
              className="btn primary"
              style={{ marginTop: 10 }}
              onClick={() => {
                onClose();
                openLogin(window.location.pathname);
              }}
            >
              Sign in to subscribe
            </button>
          )}
          {user && !plan?.active && forSale && (
            <button type="button" className="btn primary" style={{ marginTop: 10 }} disabled={busy !== ''} onClick={subscribe}>
              {busy === 'subscribe' ? 'Opening Stripe…' : `Subscribe · ${usd(priceCents)} / month`}
            </button>
          )}
          {user && !plan?.active && !forSale && (
            <p className="muted" style={{ fontSize: 12.5, margin: '10px 0 0' }}>
              The Photo plan isn't on sale on this instance.
            </p>
          )}
          {user && plan?.active && (
            <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <span className="badge" style={{ borderColor: 'var(--green)', color: 'var(--green)' }}>Active</span>
                <span style={{ fontSize: 13 }}>
                  {plan.cancel_at ? <>Ends on {day(plan.cancel_at)}</> : <>Renews on {day(plan.renews_at)}</>}
                </span>
                {plan.cancel_at && forSale && (
                  <button type="button" className="btn sm" disabled={busy !== ''} onClick={resume}>
                    {busy === 'resume' ? 'Resuming…' : 'Resume the plan'}
                  </button>
                )}
                {forSale && (
                  <button
                    type="button"
                    className="btn sm"
                    style={{ marginLeft: 'auto' }}
                    disabled={busy !== ''}
                    onClick={manage}
                    title="Change card or see invoices — opens Stripe's payment pages"
                  >
                    {busy === 'manage' ? 'Opening Stripe…' : 'Manage payment'}
                  </button>
                )}
              </div>
              <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                {plan.cancel_at
                  ? `Your ${gb} GB stay until the plan ends, then the account goes back to ${photoSize(FREE_PHOTO_BYTES)}.`
                  : 'Cancelling keeps the storage until the month paid for runs out.'}
              </p>
              {!plan.cancel_at && forSale && (
                <div>
                  <button type="button" className="btn ghost" disabled={busy !== ''} onClick={cancel}>
                    {busy === 'cancel' ? 'Cancelling…' : 'Cancel plan'}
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
