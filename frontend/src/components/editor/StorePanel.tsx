/**
 * The store panel.
 */
import { FEATURES } from '../../lib/features';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import QRCode from 'qrcode';
import { ListBuilder } from '../ListBuilder';
import { STORE_KINDS, type StoreKind } from '../../lib/vocab';
import { AnalyticsPanel } from '../AnalyticsPanel';
import { ReportsPanel } from '../ReportsPanel';
import { DirectorySection } from '../DirectorySection';
import { ShopifyPanel } from '../ShopifyPanel';
import { GooglePanel } from '../GooglePanel';
import type { Product, Store } from '../../types';
import { Field } from '../ui';
import { defaultWeek, parseStoreHours, serializeWeek } from '../../lib/storeHours';
import { useEditorApi } from './shared';
import { DayHoursEditor } from './FloorPanel';

export function StorePanel({
  store, productCount, products, onUpdated, onDeleted, onAddProduct, onShowProduct, tryMode = false,
}: {
  store: Store;
  productCount: number;
  products: Product[];
  onUpdated: (s: Store) => void;
  onDeleted: () => void;
  /** "Add as item" from the analytics section hands a name to the product form */
  onAddProduct?: (name: string) => void;
  /** "Show on map" from a handled item report selects the product on the map */
  onShowProduct?: (productId: string) => void;
  tryMode?: boolean;
}) {
  const api = useEditorApi();
  const [form, setForm] = useState({
    name: store.name, address: store.address, description: store.description,
    phone: store.phone, website: store.website, hours: store.hours,
    kind: (store.kind || 'store') as StoreKind,
  });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [qrSrc, setQrSrc] = useState('');
  // QR encodes the server-canonical public url — never window.location,
  // so an embedding host can't hijack the code to its own domain.
  const publicUrl = store.shareUrl || `${window.location.origin}/s/${store.slug}`;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: e.target.value });

  useEffect(() => {
    QRCode.toDataURL(publicUrl, { width: 300, margin: 1 }).then(setQrSrc);
  }, [publicUrl]);

  const save = async () => {
    setBusy(true);
    try {
      const { store: s } = await api.updateStore(store.id, form);
      onUpdated(s);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } finally {
      setBusy(false);
    }
  };

  const uploadLogo = async (file: File) => {
    const { url } = await api.uploadImage(file, store.id);
    const { store: s } = await api.updateStore(store.id, { logo_url: url });
    onUpdated(s);
  };

  return (
    <div>
      <div className="panel-section">
        <h4>Store details</h4>
        <Field label="Name"><input className="input" value={form.name} onChange={set('name')} /></Field>
        <Field label="Address"><input className="input" value={form.address} onChange={set('address')} /></Field>
        <Field label="Opening hours">
          <DayHoursEditor
            value={parseStoreHours(form.hours) ?? defaultWeek()}
            onChange={(w) => setForm((f) => ({ ...f, hours: serializeWeek(w) }))}
          />
        </Field>
        <Field label="Phone"><input className="input" value={form.phone} onChange={set('phone')} /></Field>
        <Field label="Website"><input className="input" value={form.website} onChange={set('website')} /></Field>
        <Field label="Description">
          <textarea className="textarea" rows={3} value={form.description} onChange={set('description')} />
        </Field>
        <Field label="What kind of place?">
          <select className="select" value={form.kind} onChange={set('kind')} aria-label="Kind of place">
            {STORE_KINDS.map((k) => (
              <option key={k.id} value={k.id}>{k.label} — {k.blurb}</option>
            ))}
          </select>
        </Field>
        <div className="stack">
          <label className="btn">
            Upload logo
            <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])} />
          </label>
          <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : saved ? 'Saved ✓' : 'Save store details'}</button>
        </div>
      </div>

      {tryMode ? (
        <div className="panel-section">
          <h4>Publish</h4>
          <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
            Publishing, the shopper link and the printable QR become available once you save this store
            with an account. Your map is still fully editable — export it and import it after signing up.
          </p>
        </div>
      ) : (
        <div className="panel-section">
          <h4>Publish</h4>
          <div className="row-between" style={{ marginBottom: 8 }}>
            <span>Visible to shoppers</span>
            <label className="toggle">
              <input type="checkbox" checked={store.is_public} onChange={async (e) => onUpdated((await api.updateStore(store.id, { is_public: e.target.checked })).store)} />
              <span className="track" />
            </label>
          </div>
          <div className="public-link-row" style={{ marginBottom: 8 }}>
            <code>{publicUrl}</code>
            <button className="btn sm" onClick={() => navigator.clipboard.writeText(publicUrl)}>Copy</button>
          </div>
          {qrSrc && <img src={qrSrc} alt="QR code" width={130} height={130} style={{ imageRendering: 'pixelated' }} />}
          <p className="muted" style={{ fontSize: 12.5 }}>
            {productCount} products mapped. Print the QR code for the entrance once your map is public.
          </p>
          {/* D7: the way to the QR printouts — the door sign, category labels, item labels */}
          <Link className="btn sm" to={`/dashboard/stores/${store.id}/prints`} title="Door sign, category labels and shelf-edge item labels — on A4">
            🖨 Print QR codes
          </Link>
        </div>
      )}

      {!tryMode && (
        <div className="panel-section">
          <h4>Danger zone</h4>
          <button
            className="btn danger"
            onClick={async () => {
              if (confirm(`Delete “${store.name}” and all of its maps?`)) {
                await api.deleteStore(store.id);
                onDeleted();
              }
            }}
          >
            Delete store
          </button>
        </div>
      )}

      {!tryMode && <DirectorySection store={store} onUpdated={onUpdated} />}

      {/* A14: Shopify keeps stock and price in step, and Google's feeds carry
          both — with those off for now, so are their panels */}
      {!tryMode && FEATURES.stock && FEATURES.price && <ShopifyPanel storeId={store.id} />}

      {!tryMode && FEATURES.stock && FEATURES.price && <GooglePanel storeId={store.id} />}

      {/* what shoppers searched for and what they flagged — sections of this
          tab rather than tabs of their own */}
      {!tryMode && <AnalyticsPanel storeId={store.id} onAddProduct={onAddProduct} />}
      {!tryMode && <ReportsPanel storeId={store.id} onShowProduct={onShowProduct} />}

      <ListBuilder store={store} products={products} tryMode={tryMode} />
    </div>
  );
}
