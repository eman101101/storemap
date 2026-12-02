import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { copyToClipboard } from './ui';
import { listUrl } from '../lib/shopList';
import type { Product } from '../types';

/**
 * Owner-side shopping-list builder: pick products, get a link (and a QR for
 * it) that opens the shopper view with the whole list routed as one trip.
 * Lists are carried entirely in the link — nothing is stored server-side.
 */
export function ListBuilder({ store, products, tryMode }: { store: { slug: string; shareUrl?: string }; products: Product[]; tryMode?: boolean }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Product[]>([]);
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const needle = q.trim().toLowerCase();
  const matches = useMemo(
    () => (needle ? products.filter((p) => p.name.toLowerCase().includes(needle) || p.sku.toLowerCase().includes(needle)).slice(0, 8) : []),
    [needle, products]
  );

  // QR encodes the server-canonical public url — never window.location, so an
  // embedding host can't hijack the code to its own domain
  const publicUrl = store.shareUrl || `${window.location.origin}/s/${store.slug}`;
  const origin = new URL(publicUrl).origin;
  const url = picked.length ? listUrl(origin, store.slug, picked.map((p) => p.id)) : '';

  useEffect(() => {
    if (!url) {
      setQr('');
      return;
    }
    let alive = true;
    QRCode.toDataURL(url, { width: 220, margin: 1 })
      .then((src) => { if (alive) setQr(src); })
      .catch(() => { if (alive) setQr(''); });
    return () => { alive = false; };
  }, [url]);

  const add = (p: Product) => {
    setPicked((list) => (list.some((x) => x.id === p.id) ? list : [...list, p]));
    setQ('');
  };

  const copy = async () => {
    if (await copyToClipboard(url)) {
      setCopied(true);
      setError('');
      setTimeout(() => setCopied(false), 1500);
    } else {
      setError('Could not copy — select the link and copy it manually.');
    }
  };

  if (tryMode) {
    return (
      <div className="panel-section">
        <h4>Shopping lists</h4>
        <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
          Build a shareable list link (and a QR for it) once this store is saved with an account.
        </p>
      </div>
    );
  }

  return (
    <div className="panel-section">
      <h4>Shopping lists</h4>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: 12.5 }}>
        Pick items to get a link that opens the map with the whole list routed as one trip — for a
        click-and-collect order, a regular's list, or a printed sheet.
      </p>

      <div className="field">
        <input
          className="input"
          placeholder="Search items to add…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search items to add to the list"
        />
      </div>
      {matches.length > 0 && (
        <ul className="list-matches" role="listbox" aria-label="Matching items">
          {matches.map((p) => (
            <li key={p.id}>
              <button type="button" className="btn sm" onClick={() => add(p)} disabled={picked.some((x) => x.id === p.id)}>
                ＋ {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}

      {picked.length > 0 && (
        <ol className="list-picked">
          {picked.map((p, i) => (
            <li key={p.id}>
              <span className="step-n">{i + 1}</span>
              <span className="list-picked-name">{p.name}</span>
              <button type="button" className="route-badge-x" aria-label={`Remove ${p.name}`} onClick={() => setPicked((l) => l.filter((x) => x.id !== p.id))}>✕</button>
            </li>
          ))}
        </ol>
      )}

      {url && (
        <div className="stack" style={{ marginTop: 8 }}>
          <div className="public-link-row">
            <code>{url}</code>
            <button className="btn sm" onClick={copy}>{copied ? 'Copied ✓' : 'Copy'}</button>
          </div>
          {error && <div className="error-note">{error}</div>}
          {qr && <img src={qr} alt="QR code for this list" width={132} height={132} style={{ imageRendering: 'pixelated' }} />}
        </div>
      )}
    </div>
  );
}
