/**
 * PrintPage — the signs and labels a shop prints, laid out on A4 and sent to
 * the printer from the browser: a sign for the door (the map itself), a label
 * for each category (its name already searched), and a shelf-edge label for
 * each item (the item found, the way drawn). Free, on every plan: a code by
 * the door is how a shopper finds the map at all.
 *
 * The preview is the sheet. On screen each sheet is drawn small; printing
 * draws it at its own size, one sheet to a page. (D7)
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { api } from '../api';
import { chunk, categoryLink, itemLink, labelName, labelPrice, LABELS, MAX_ITEM_LABELS, perSheet, type PrintKind } from '../lib/prints';
import { t } from '../lib/vocab';
import type { Product, StoreFull } from '../types';

const KINDS: { id: PrintKind; name: string; blurb: string }[] = [
  { id: 'sign', name: 'Door sign', blurb: 'Two to a sheet — cut along the line. By the door, or in the window.' },
  { id: 'categories', name: 'Category labels', blurb: 'Ten to a sheet. Each one opens the map with its category already searched.' },
  { id: 'items', name: 'Item labels', blurb: 'Twenty-one to a sheet, shelf-edge size. Each one opens the map at that item, with the way drawn.' },
];

/** QR codes as images, made together — one per distinct address, kept by address. */
function useQrCodes(urls: string[]): Record<string, string> {
  const [srcs, setSrcs] = useState<Record<string, string>>({});
  const key = urls.join('\n');
  useEffect(() => {
    // the list is read back from `key`, so the effect runs for a change of
    // addresses — not for a new array of the same ones
    const want = key ? [...new Set(key.split('\n'))] : [];
    let live = true;
    Promise.all(
      want.map(async (url) => {
        // 600 px across: sharp at 30 mm on paper (500 dpi), and small enough for a sheet of them
        const src = await QRCode.toDataURL(url, { width: 600, margin: 0, errorCorrectionLevel: 'M' });
        return [url, src] as const;
      })
    ).then((made) => {
      if (live) setSrcs(Object.fromEntries(made));
    });
    return () => {
      live = false;
    };
  }, [key]);
  return srcs;
}

/** One sheet of A4, as it prints; on screen it is drawn small inside a box of that smaller size. */
function Sheet({ children, last }: { children: React.ReactNode; last?: boolean }) {
  return (
    <div className="print-sheet-box" aria-hidden="false">
      <div className="print-sheet" style={{ breakAfter: last ? 'auto' : 'page' }}>{children}</div>
    </div>
  );
}

/** A code, with its address under it for the shopper who would rather type —
 *  unless `bare`: a shelf-edge label has room for the code alone. */
function Code({ src, url, size, bare }: { src: string | undefined; url: string; size: number; bare?: boolean }) {
  return (
    <span className={`print-code${bare ? ' bare' : ''}`} style={{ width: `${size}mm` }}>
      {src ? (
        <img src={src} alt="" style={{ width: `${size}mm`, height: `${size}mm` }} />
      ) : (
        <span className="print-code-wait" style={{ width: `${size}mm`, height: `${size}mm` }} />
      )}
      {bare || <span className="print-url">{url.replace(/^https?:\/\//, '').replace(/^www\./, '')}</span>}
    </span>
  );
}

export default function PrintPage() {
  const { storeId } = useParams<{ storeId: string }>();
  const [data, setData] = useState<StoreFull | null>(null);
  const [error, setError] = useState('');
  const [kind, setKind] = useState<PrintKind>('sign');
  // which categories get a label (null: all of them), and which one the item labels are cut for
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [itemsFor, setItemsFor] = useState<string>('');

  useEffect(() => {
    if (!storeId) return;
    api.storeFull(storeId).then(setData).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the store'));
  }, [storeId]);

  const store = data?.store ?? null;
  const categories = useMemo(() => (data?.categories ?? []).slice().sort((a, b) => a.name.localeCompare(b.name)), [data]);
  const shareUrl = store?.shareUrl || (store ? `${window.location.origin}/s/${store.slug}` : '');

  const chosen = useMemo(() => {
    if (picked) return categories.filter((c) => picked.has(c.id));
    return categories;
  }, [picked, categories]);

  const itemLabels = useMemo(() => {
    if (kind !== 'items' || !data) return [];
    // a category's items by name; with none chosen, everything the store has — the first sheets' worth.
    // ("__none" is the select's own value for the items with no category at all.)
    const list = itemsFor === '__none' ? data.products.filter((p) => !p.category_id) : itemsFor ? data.products.filter((p) => p.category_id === itemsFor) : data.products;

    return list.slice().sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_ITEM_LABELS);
  }, [kind, data, itemsFor]);

  const urls = useMemo(() => {
    if (kind === 'sign') return [shareUrl];
    if (kind === 'categories') return chosen.map((c) => categoryLink(shareUrl, c.name));
    return itemLabels.map((p) => itemLink(shareUrl, p.id));
  }, [kind, shareUrl, chosen, itemLabels]);
  const codes = useQrCodes(store ? urls : []);

  if (error) {
    return (
      <main className="container">
        <div className="empty-state card"><h3>Couldn't load the store</h3><p>{error}</p>
          <Link className="btn" to="/dashboard">Back to stores</Link></div>
      </main>
    );
  }
  if (!data || !store) return <main className="container"><p className="muted">Loading…</p></main>;

  const counts = new Map<string, number>();
  // how many items each category has, for the label counts
  for (const p of data.products) counts.set(p.category_id ?? '', (counts.get(p.category_id ?? '') ?? 0) + 1);
  const uncategorised = counts.get('') ?? 0;
  const place = t(store, 'place');
  const total = kind === 'sign' ? 1 : kind === 'categories' ? Math.ceil(chosen.length / perSheet('categories')) : Math.ceil(itemLabels.length / perSheet('items'));
  const theLot = kind === 'categories' ? chosen.length === categories.length : true;

  return (
    <main className="container prints">
      <div className="page-head">
        <div>
          <h1>Print QR codes</h1>
          <p className="muted" style={{ margin: 0 }}>
            Signs and labels for the floor, on A4. Every code opens your map — the door at the map, a label where the shopper is looking.
          </p>
        </div>
        <div className="page-head-actions">
          <Link className="btn ghost sm" to="/dashboard">← Stores</Link>
          <button type="button" className="btn primary" onClick={() => window.print()}>
            Print {total} sheet{total === 1 ? '' : 's'}
          </button>
        </div>
      </div>

      <div className="prints-controls">
        <div className="seg" role="group" aria-label="What to print">
          {KINDS.map((k) => (
            <button key={k.id} type="button" aria-pressed={kind === k.id} className={kind === k.id ? 'active' : ''} onClick={() => setKind(k.id)}>
              {k.name}
            </button>
          ))}
        </div>
        <p className="muted prints-blurb">{KINDS.find((k) => k.id === kind)!.blurb}</p>

        {kind === 'categories' && categories.length > 0 && (
          <fieldset className="prints-picks">
            <legend>Which categories</legend>
            <button type="button" className="btn sm" onClick={() => setPicked(theLot ? new Set() : null)}>
              {theLot ? 'Clear' : 'All'}
            </button>
            {categories.map((c) => (
              <label key={c.id} className="prints-pick">
                <input
                  type="checkbox"
                  checked={chosen.some((x) => x.id === c.id)}
                  onChange={(e) => {
                    const now = new Set(chosen.map((x) => x.id));
                    if (e.target.checked) now.add(c.id);
                    else now.delete(c.id);
                    setPicked(now);
                  }}
                />
                <span className="dot" style={{ background: c.color || '#2f6f3e' }} aria-hidden />
                {c.name}
                <span className="muted">{counts.get(c.id) ?? 0}</span>
              </label>
            ))}
          </fieldset>
        )}
        {kind === 'items' && (
          <label className="prints-field">
            Item labels for
            <select className="select" value={itemsFor} onChange={(e) => setItemsFor(e.target.value)}>
              <option value="">Everything, by name — the first {Math.min(MAX_ITEM_LABELS, data.products.length)}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name} ({counts.get(c.id) ?? 0})</option>
              ))}
              {uncategorised > 0 && <option value="__none">No category ({uncategorised})</option>}
            </select>
          </label>
        )}
      </div>

      <div className="prints-preview" aria-label="Preview">
        {kind === 'sign' && (
          <Sheet last>
            {[0, 1].map((half) => (
              <div className="print-sign" key={half}>
                <div className="print-sign-word">Scan to find anything in the {place}</div>
                <Code src={codes[shareUrl]} url={shareUrl} size={62} />
                <div className="print-sign-name">{store.name}</div>
                <div className="print-sign-sub">
                  Type what you’re after — it shows you the {t(store, 'shelf').toLowerCase()} and the way there.
                </div>
              </div>
            ))}
          </Sheet>
        )}
        {kind === 'categories' && (chosen.length === 0 ? (
          <p className="muted">{data.categories.length === 0 ? 'No categories yet. Add some in the editor’s Items tab, or print the door sign for now.' : 'No categories to print. Pick some above.'}</p>
        ) : (
          chunk(chosen, perSheet('categories')).map((page, i, all) => (
            <Sheet key={i} last={i === all.length - 1}>
              <div className="print-grid" style={{ gridTemplateColumns: `repeat(${LABELS.categories.columns}, ${LABELS.categories.w}mm)` }}>
                {page.map((c) => {
                  const url = categoryLink(shareUrl, c.name);
                  return (
                    <div className="print-label print-category" key={c.id}>
                      <Code src={codes[url]} url={url} size={34} />
                      <span className="print-label-text">
                        <b>{labelName(c.name, 24)}</b>
                        <span>Scan to see where these are</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </Sheet>
          ))
        ))}
        {kind === 'items' && (itemLabels.length === 0 ? (
          <p className="muted">Nothing to label here yet.</p>
        ) : (
          chunk(itemLabels, perSheet('items')).map((page, i, all) => (
            <Sheet key={i} last={i === all.length - 1}>
              <div className="print-grid" style={{ gridTemplateColumns: `repeat(${LABELS.items.columns}, ${LABELS.items.w}mm)` }}>
                {page.map((p: Product) => {
                  const url = itemLink(shareUrl, p.id);
                  return (
                    <div className="print-label print-item" key={p.id}>
                      <span className="print-label-text">
                        <b>{labelName(p.name)}</b>
                        {labelPrice(p.price) && <span className="print-price">{labelPrice(p.price)}</span>}
                        {p.barcode && <span className="print-barcode">{p.barcode}</span>}
                      </span>
                      <Code src={codes[url]} url={url} size={24} bare />
                    </div>
                  );
                })}
              </div>
            </Sheet>
          ))
        ))}
      </div>
      <p className="muted prints-note" style={{ fontSize: 12.5 }}>
        Printing is A4, one sheet to a page, with no margins set by the browser (the sheet has its own).
        {kind === 'items' && data.products.length > MAX_ITEM_LABELS && ` More than ${MAX_ITEM_LABELS} items: choose a category to print the rest.`}
      </p>
    </main>
  );
}
