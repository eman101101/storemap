/**
 * PricingModal — the plans & photo-storage explainer. Opened from the
 * "Free w/ 1000 Photos" pill on the home page and from "Plan & storage" in
 * the account menu. Pay-as-you-go storage defaults to 200 MB packs; when
 * Stripe is configured on the server, "Pay with Stripe" opens Stripe Checkout
 * (rate anchored near Cloudflare R2 storage cost, floored at Stripe's $0.50
 * card minimum). Self-hosts without Stripe keys top up directly for free.
 */
import { useState } from 'react';
import { Modal } from './ui';
import { api } from '../api';
import { useAuth } from '../App';

const PACK_MB = 200;
const STRIPE_MIN_CENTS = 50;

const mb = (bytes: number) => `${(bytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function storagePriceCents(amountMb: number, centsPer200Mb = STRIPE_MIN_CENTS): number {
  const rate = Math.max(1, Math.round(centsPer200Mb || STRIPE_MIN_CENTS));
  return Math.max(STRIPE_MIN_CENTS, Math.round((amountMb / PACK_MB) * rate));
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
  const [amount, setAmount] = useState(PACK_MB);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(initialNotice || '');
  const [error, setError] = useState(initialError || '');

  const stripeOn = Boolean(providers.stripe);
  const ratePer200 = providers.stripeCentsPer200Mb ?? STRIPE_MIN_CENTS;
  const priceCents = storagePriceCents(Math.max(10, amount || PACK_MB), ratePer200);

  const fillUp = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api.addStorage(amount, window.location.pathname);
      if (res.checkout && res.url) {
        window.location.assign(res.url);
        return;
      }
      await refresh();
      setNotice(`Added ${amount} MB of photo storage.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add storage');
    } finally {
      setBusy(false);
    }
  };

  const used = user?.photo_bytes_used ?? 0;
  const quota = user?.photo_bytes_quota ?? 209715200;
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
            Create maps with up to 1,000 product photos per account — free.
          </p>
        </div>

        <div className="card" style={{ margin: 0 }}>
          <div className="row-between">
            <h3 style={{ margin: 0 }}>Pay as you go</h3>
            <span className="badge">
              {stripeOn ? `${usd(ratePer200)} / ${PACK_MB} MB` : 'per 200 MB'}
            </span>
          </div>
          <p style={{ fontSize: 13, margin: '6px 0 8px' }}>
            Top up your photo storage in {PACK_MB} MB packs (~1,000 photos per pack).
            {stripeOn
              ? ` Priced near Cloudflare R2 storage cost (${usd(ratePer200)} per ${PACK_MB} MB, Stripe $0.50 minimum checkout).`
              : ' Charged by the megabytes stored.'}
          </p>
          {user && (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <input
                  className="input"
                  type="number"
                  min={10}
                  max={10240}
                  step={PACK_MB}
                  value={amount}
                  onChange={(e) => setAmount(Number(e.target.value))}
                  aria-label="Storage amount in megabytes"
                  style={{ width: 120 }}
                />
                <span className="muted" style={{ fontSize: 13 }}>MB</span>
                <button type="button" className="btn primary" disabled={busy} onClick={fillUp}>
                  {busy
                    ? (stripeOn ? 'Opening Stripe…' : 'Adding…')
                    : (stripeOn ? `Pay ${usd(priceCents)} with Stripe` : 'Fill up')}
                </button>
              </div>
              <div style={{ marginTop: 10, height: 6, background: 'var(--line)', borderRadius: 999, overflow: 'hidden' }}>
                <div style={{ width: `${pct}%`, height: '100%', background: 'var(--green)' }} />
              </div>
              <p className="muted" style={{ fontSize: 12.5, margin: '6px 0 0' }}>
                {mb(used)} of {mb(quota)} used ({pct}%).
              </p>
            </>
          )}
          {!user && (
            <p className="muted" style={{ fontSize: 12.5, margin: '4px 0 0' }}>
              Sign in to top up.
            </p>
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
