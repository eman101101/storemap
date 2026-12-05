import { useState } from 'react';
import { api } from '../api';
import { useAuth, useLoginModal } from '../contexts';
import { Modal } from './ui';
import type { Product } from '../types';

/**
 * "This item is not where the map says." Signed-in shoppers only: when the
 * modal opens without a session it sends the shopper to sign in and comes
 * back to the same item. Reports come from accounts, are capped per shopper
 * and deduplicated per item — all of it on the server.
 */
export function ReportModal({ slug, product, onClose }: { slug: string; product: Product; onClose: () => void }) {
  const { user, refresh } = useAuth();
  const { openLogin } = useLoginModal();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  if (done) {
    return (
      <Modal title="Report sent" onClose={onClose}>
        <p style={{ margin: 0 }}>
          Thank you — the store's team has been told that <b>{product.name}</b> is not where the map says.
        </p>
      </Modal>
    );
  }

  if (!user) {
    return (
      <Modal title="Sign in to report" onClose={onClose}>
        <p className="muted" style={{ marginTop: -4 }}>
          Reports come from accounts so the store can trust them.
        </p>
        <button
          className="btn primary block"
          onClick={async () => {
            // sign in, then come straight back to this item with the report open
            openLogin(`/s/${slug}?p=${encodeURIComponent(product.id)}&report=1`, 'Sign in to tell the store this item is misplaced.');
            onClose();
            await refresh();
          }}
        >
          Sign in and report
        </button>
      </Modal>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.fileReport(slug, { productId: product.id, note });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the report');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Report an item out of place" onClose={onClose}>
      <p className="muted" style={{ marginTop: -4 }}>
        <b>{product.name}</b> is not where the map shows it.
      </p>
      {error && <div className="error-note" role="alert">{error}</div>}
      <form onSubmit={submit} className="stack">
        <label className="field">
          <span>Where did you find it? <span className="muted">(optional)</span></span>
          <textarea
            className="textarea"
            rows={3}
            maxLength={300}
            placeholder="e.g. on the end cap by the registers"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <button className="btn primary" disabled={busy}>
          {busy ? 'Sending…' : 'Send report'}
        </button>
      </form>
    </Modal>
  );
}
