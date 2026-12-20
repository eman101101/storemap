/**
 * The products panel and the product modal.
 */
import { FEATURES, priceText } from '../../lib/features';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api';
import CropModal from '../CropModal';
import CsvImportModal from '../CsvImportModal';
import type { Category, Product, ProductLocation } from '../../types';
import { locationFlags, metaOf, metaNumber, metaString } from '../../types';
import { CameraCaptureModal, Field, Modal } from '../ui';
import { removeBackground } from '../../lib/imageBg';
import { usePlanModal } from '../../contexts';
import { useEditorApi } from './shared';

export function ProductsPanel({
  storeId, products, categories, locations, onData, placingId, onStartPlacing, flashId, onQueueMany, groupFilter, onClearGroup,
  groupOfProduct, onSelectProduct, newProductName, openEdit,
}: {
  storeId: string;
  /** when set (from the Analytics tab), the add form opens with this name */
  newProductName?: { name: string; n: number } | null;
  /** B18: an item handed over to be edited (from the group panel) — its own form opens; `n` makes a second
   *  handing-over of the same item fire again */
  openEdit?: { product: Product; n: number } | null;
  products: Product[];
  categories: Category[];
  locations: ProductLocation[];
  onData: (d: { products?: Product[]; categories?: Category[]; locations?: ProductLocation[] }) => void;
  placingId: string | null;
  onStartPlacing: (productId: string) => void;
  flashId: string | null;
  onQueueMany: (ids: string[]) => void;
  /** the group (shelf label) an item lives in — items are group members, not map pins */
  groupOfProduct?: (productId: string) => string | null;
  /** selecting an item shows its group (the group pin + panel) */
  onSelectProduct?: (productId: string) => void;
  /** The selected pin's group: label + the member product ids — filters the
   *  list to that group while the specific item stays ring-highlighted. */
  groupFilter?: { shelfLabel: string; memberIds: string[] } | null;
  onClearGroup?: () => void;
}) {
  const api = useEditorApi();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  // a name handed over from "Add as item" opens the form once, pre-filled
  const initialNameRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (newProductName) {
      initialNameRef.current = newProductName.name;
      setEditing('new');
    }
  }, [newProductName]); // the counter re-fires the effect for a repeated name
  useEffect(() => {
    if (openEdit) setEditing(openEdit.product);
  }, [openEdit]);
  const [newCat, setNewCat] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const flashRef = useRef<HTMLDivElement | null>(null);

  // a pin selected on the map scrolls this product into view and flashes it
  useEffect(() => {
    if (!flashId) return;
    setQ('');
    const t = setTimeout(() => flashRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
    return () => clearTimeout(t);
  }, [flashId]);

  const [catFilter, setCatFilter] = useState<'all' | 'none' | string>('all');
  const filtered = products.filter(
    (p) =>
      `${p.name} ${p.brand} ${p.sku} ${p.category_name ?? ''}`.toLowerCase().includes(q.toLowerCase()) &&
      (catFilter === 'all' || (catFilter === 'none' ? !p.category_id : p.category_id === catFilter)) &&
      (!groupFilter || groupFilter.memberIds.includes(p.id))
  );
  const countByCat = new Map<string | null, number>();
  for (const p of products) countByCat.set(p.category_id, (countByCat.get(p.category_id) ?? 0) + 1);

  const addCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCat.trim()) return;
    const palette = ['#3b6fd4', '#c2453a', '#7a4fd4', '#b98a2f', '#2f8a7d', '#c25a8a'];
    const { category } = await api.addCategory(storeId, {
      name: newCat.trim(),
      color: palette[categories.length % palette.length],
    });
    onData({ categories: [...categories, category] });
    setNewCat('');
  };

  const removeCategory = async (id: string) => {
    await api.deleteCategory(id);
    onData({ categories: categories.filter((c) => c.id !== id) });
  };

  /** A group keeps exactly ONE map pin: when a deleted product owned it, the
   *  shelf's first remaining facing (matched via persisted meta.shelfId — this
   *  panel has no live owner map) is promoted in its place. */
  const promoteGroupPinHere = async (pin: ProductLocation) => {
    const m = metaOf(pin);
    const shelfId = metaString(m, 'shelfId', '');
    if (!shelfId) return; // no persisted owner
    const heir = locations.find((l) =>
      l.product_id !== pin.product_id && l.floor_id === pin.floor_id && metaOf(l).shelfId === shelfId);
    if (!heir) return; // the group died with its last item
    await api.setProductLocation(heir.product_id, {
      floor_id: heir.floor_id, locationId: heir.id, x: heir.x, y: heir.y, shelfId,
      groupPin: true, groupOnly: false,
      pinW: metaNumber(m, 'pinW', 3),
      pinH: metaNumber(m, 'pinH', 0.3),
    }).catch(() => { /* the panel refetches on next open */ });
  };

  const removeProduct = async (id: string) => {
    for (const pin of locations.filter((l) => l.product_id === id && locationFlags(l).groupPin)) {
      await promoteGroupPinHere(pin);
    }
    await api.deleteProduct(id);
    onData({
      products: products.filter((p) => p.id !== id),
      locations: locations.filter((l) => l.product_id !== id),
    });
  };

  const unpin = async (productId: string) => {
    const loc = locations.find((l) => l.product_id === productId);
    if (!loc) return;
    if (locationFlags(loc).groupPin) await promoteGroupPinHere(loc);
    await api.deleteLocation(loc.id);
    onData({ locations: locations.filter((l) => l.id !== loc.id) });
  };

  /** An import has written products. Its report does not carry them — hundreds
   *  at a time — so the list is read back as the editor loaded it. */
  const imported = () => {
    api.storeFull(storeId)
      .then((data) => onData({ products: data.products }))
      .catch(() => { /* the list is read again when the store is next opened */ });
  };

  return (
    <div>
      {groupFilter && (
        <div className="panel-section" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="dot" style={{ background: 'var(--green)' }} aria-hidden />
          <span style={{ fontSize: 12.5 }}>
            Showing group <b>{groupFilter.shelfLabel}</b> — {groupFilter.memberIds.length} item
            {groupFilter.memberIds.length === 1 ? '' : 's'} (the selected one is highlighted)
          </span>
          <button className="btn sm ghost" style={{ marginLeft: 'auto' }} onClick={() => onClearGroup?.()}>
            Show all
          </button>
        </div>
      )}
      <div className="panel-section">
        <div className="row-between">
          <h4 style={{ margin: 0 }}>Products</h4>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn sm" onClick={() => setImporting(true)} title="Import products from a CSV file">⇪ Import CSV</button>
            <a className="btn sm" href={`/api/stores/${storeId}/catalog.csv`} download title="Download products as CSV">⬇ CSV</a>
            <button className="btn primary sm" onClick={() => setEditing('new')}>+ Add</button>
          </div>
        </div>
        <input className="input" style={{ marginTop: 8 }} placeholder="Filter products…" value={q} onChange={(e) => setQ(e.target.value)} />
        {categories.length > 0 && (
          <div className="chips" style={{ marginTop: 8 }} role="group" aria-label="Filter by category">
            <button
              className={`cat-chip ${catFilter === 'all' ? 'active' : ''}`}
              onClick={() => setCatFilter('all')}
            >
              All · {products.length}
            </button>
            {categories.map((c) => (
              <button
                key={c.id}
                className={`cat-chip ${catFilter === c.id ? 'active' : ''}`}
                style={catFilter === c.id ? { color: c.color } : undefined}
                onClick={() => setCatFilter((cur) => (cur === c.id ? 'all' : c.id))}
                title={`Show only ${c.name}`}
              >
                <span className="swatch" style={{ background: c.color }} />
                {c.name} · {countByCat.get(c.id) ?? 0}
              </button>
            ))}
            {(countByCat.get(null) ?? 0) > 0 && (
              <button
                className={`cat-chip ${catFilter === 'none' ? 'active' : ''}`}
                onClick={() => setCatFilter((cur) => (cur === 'none' ? 'all' : 'none'))}
              >
                Uncategorized · {countByCat.get(null)}
              </button>
            )}
          </div>
        )}
        {checked.size > 0 && (
          <div className="multi-row" style={{ marginTop: 8 }}>
            <span className="muted" style={{ fontSize: 12.5 }}>{checked.size} selected</span>
            <button className="btn primary sm" onClick={() => { onQueueMany([...checked]); setChecked(new Set()); }}>
              📍 Pin {checked.size} on map
            </button>
            <button className="btn sm ghost" onClick={() => setChecked(new Set())}>Clear</button>
          </div>
        )}
      </div>

      <div className="panel-section">
        {filtered.length === 0 ? (
          <p className="muted" style={{ fontSize: 13 }}>
            {products.length === 0
              ? 'No products yet. Add your top sellers first — shoppers search by these names.'
              : 'No products match this filter.'}
          </p>
        ) : (
          <div className="products-scroll">
          {filtered.map((p) => {
            const loc = locations.find((l) => l.product_id === p.id);
            return (
              <div
                className="product-item"
                key={p.id}
                ref={flashId === p.id ? flashRef : undefined}
                style={flashId === p.id
                  ? { borderColor: 'var(--green)', boxShadow: '0 0 0 3px rgba(47,111,62,0.25)' }
                  : placingId === p.id
                    ? { borderColor: 'var(--green)', boxShadow: '0 0 0 3px rgba(47,111,62,0.15)' }
                    : undefined}
              >
                <input
                  type="checkbox"
                  checked={checked.has(p.id)}
                  title="Select for bulk pinning"
                  onChange={() =>
                    setChecked((prev) => {
                      const next = new Set(prev);
                      if (next.has(p.id)) next.delete(p.id);
                      else next.add(p.id);
                      return next;
                    })
                  }
                />
                <span className="dot" style={{ background: p.category_color || '#2f6f3e' }} />
                <div className="name">
                  <b title={p.name}>{p.name}</b>
                  <span>
                    {[
                      p.brand,
                      priceText(p.price),
                      groupOfProduct?.(p.id) ? `🗂 ${groupOfProduct(p.id)}` : '',
                    ].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <div
                  className="name"
                  style={{ cursor: 'pointer' }}
                  title="Select — shows the group this item is in"
                  onClick={() => onSelectProduct?.(p.id)}
                >
                  <b>{p.name}</b>
                </div>
                <div className="product-actions">
                  {loc ? (
                    <button className="btn sm ghost" title="Remove pin" onClick={() => unpin(p.id)}>📍 ✓</button>
                  ) : (
                    <span className="pin-flag none">unpinned</span>
                  )}
                  <button className="btn sm" title="Place / move pin on map" onClick={() => onStartPlacing(p.id)}>📍</button>
                  <button className="btn sm" title="Edit product" onClick={() => setEditing(p)}>✎</button>
                  <button className="btn sm danger" title="Delete product" onClick={() => removeProduct(p.id)}>✕</button>
                </div>
              </div>
            );
          })}
          </div>
        )}
      </div>

      <div className="panel-section">
        <h4>Categories</h4>
        <div className="chips" style={{ marginBottom: 8 }}>
          {categories.map((c) => (
            <span key={c.id} className="cat-chip">
              <span className="swatch" style={{ background: c.color }} />
              {c.name}
              <button className="btn ghost sm" style={{ padding: '0 2px' }} title="Delete category" onClick={() => removeCategory(c.id)}>✕</button>
            </span>
          ))}
          {categories.length === 0 && <span className="muted" style={{ fontSize: 13 }}>No categories yet.</span>}
        </div>
        <form onSubmit={addCategory} style={{ display: 'flex', gap: 6 }}>
          <input className="input" placeholder="New category…" value={newCat} onChange={(e) => setNewCat(e.target.value)} />
          <button className="btn sm">Add</button>
        </form>
      </div>

      {editing && (
        <ProductModal
          onCategoryAdded={(c) => onData({ categories: categories.some((x) => x.id === c.id) ? categories : [...categories, c] })}
          storeId={storeId}
          categories={categories}
          product={editing === 'new' ? null : editing}
          initialName={editing === 'new' ? initialNameRef.current : undefined}
          onClose={() => { initialNameRef.current = undefined; setEditing(null); }}
          onSaved={(p) => {
            initialNameRef.current = undefined;
            onData({
              products: editing === 'new' ? [...products, p] : products.map((x) => (x.id === p.id ? p : x)),
            });
            setEditing(null);
          }}
        />
      )}

      {importing && (
        <CsvImportModal
          storeId={storeId}
          importer={(csv) => api.importCsv(storeId, csv)}
          onClose={() => setImporting(false)}
          onDone={imported}
        />
      )}
    </div>
  );
}

export function ProductModal({
  storeId, categories, product, onClose, onSaved, autoPlace, onCategoryAdded, initialName,
}: {
  storeId: string;
  categories: Category[];
  product: Product | null;
  /** a name to start the form with — e.g. a search that found nothing */
  initialName?: string;
  onClose: () => void;
  onSaved: (p: Product, placed?: ProductLocation) => void;
  /** Create-from-map flow: pin the new product at this spot in the same save. */
  autoPlace?: { floorId: string; x: number; y: number; shelfId?: string };
  /** a category created inside this modal — the parent adds it to its list */
  onCategoryAdded?: (c: Category) => void;
}) {
  const api = useEditorApi();
  const [name, setName] = useState(product?.name ?? initialName ?? '');
  const [brand, setBrand] = useState(product?.brand ?? '');
  const [sku, setSku] = useState(product?.sku ?? '');
  const [price, setPrice] = useState(product?.price != null ? String(product.price) : '');
  const [categoryId, setCategoryId] = useState(product?.category_id ?? '');
  const [newCatOpen, setNewCatOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [imageUrl, setImageUrl] = useState(product?.image_url ?? '');
  const [imgBusy, setImgBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // the last photo was refused for lack of storage: the error comes with a way to the plans
  const [needPlan, setNeedPlan] = useState(false);
  const { openPlan } = usePlanModal();
  const [cameraOpen, setCameraOpen] = useState(false);
  // the owner-cropped planogram variant — shown where the planogram shows it
  const [cropOpen, setCropOpen] = useState(false);
  const [cropUrl, setCropUrl] = useState(product?.image_crop_url ?? '');

  /** Report a failed photo request. A 402 is the account's photo storage being full. */
  const photoFailed = (err: unknown, fallback: string) => {
    setError(err instanceof Error ? err.message : fallback);
    setNeedPlan(err instanceof ApiError && err.status === 402);
  };

  const pickImage = async (file: File | undefined) => {
    if (!file || !product) return; // images attach to saved products
    setImgBusy(true);
    setError('');
    setNeedPlan(false);
    try {
      const { product: updated } = await api.productImage(product.id, file);
      setImageUrl(updated.image_url);
    } catch (err) {
      photoFailed(err, 'Upload failed');
    } finally {
      setImgBusy(false);
    }
  };

  /** Local background removal: flood out the studio backdrop, keep the product. */
  const removeBg = async () => {
    if (!product || !imageUrl) return;
    setImgBusy(true);
    setError('');
    setNeedPlan(false);
    try {
      const blob = await removeBackground(imageUrl);
      if (!blob) throw new Error('Could not process that image');
      const file = new File([blob], 'product.png', { type: 'image/png' });
      const { product: updated } = await api.productImage(product.id, file);
      setImageUrl(updated.image_url);
    } catch (err) {
      photoFailed(err, 'Background removal failed');
    } finally {
      setImgBusy(false);
    }
  };

  const clearImage = async () => {
    if (!product) return;
    setImgBusy(true);
    setError('');
    try {
      await api.removeProductImage(product.id);
      setImageUrl('');
      setCropUrl('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setImgBusy(false);
    }
  };

  /** Save the dragged crop region as the planogram-facing image (original kept). */
  const applyCrop = async (file: File) => {
    if (!product) return;
    setImgBusy(true);
    setError('');
    try {
      const { product: updated } = await api.productImageCrop(product.id, file);
      setCropUrl(updated.image_crop_url);
      setCropOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Crop failed');
    } finally {
      setImgBusy(false);
    }
  };

  /** Drop the cropped variant — planogram tiles fall back to the full photo. */
  const clearCrop = async () => {
    if (!product) return;
    setImgBusy(true);
    setError('');
    try {
      await api.removeProductImageCrop(product.id);
      setCropUrl('');
      setCropOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setImgBusy(false);
    }
  };

  /** Create a category right from the selector — no trip to the Store tab. */
  const addCategoryInline = async () => {
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    setError('');
    try {
      const { category } = await api.addCategory(storeId, { name: trimmed });
      onCategoryAdded?.(category);
      setCategoryId(category.id);
      setNewCatOpen(false);
      setNewCatName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the category');
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = {
      name,
      brand,
      sku,
      price: price === '' ? null : Number(price),
      category_id: categoryId === '__new' ? null : categoryId || null,
      image_url: imageUrl || '',
    };
    try {
      const { product: saved } = product
        ? await api.updateProduct(product.id, body)
        : await api.addProduct(storeId, body);
      let placed: ProductLocation | undefined;
      if (autoPlace) {
        placed = (await api.setProductLocation(saved.id, {
          floor_id: autoPlace.floorId, x: autoPlace.x, y: autoPlace.y, shelfId: autoPlace.shelfId,
        })).location;
      }
      const cat = categories.find((c) => c.id === (categoryId || null));
      onSaved({ ...saved, category_name: cat?.name, category_color: cat?.color }, placed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={product ? 'Edit product' : 'Add product'} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Name">
          <input className="input" autoFocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="Organic Whole Milk 1L" />
        </Field>
        <div className="field-row">
          <Field label="Brand">
            <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} />
          </Field>
          <Field label="SKU / barcode">
            <input className="input" value={sku} onChange={(e) => setSku(e.target.value)} />
          </Field>
        </div>
        <div className="field-row">
          {/* A14: no price to set while prices are off for now — one an item already has is kept, not cleared */}
          {FEATURES.price && (
            <Field label="Price">
              <input className="input" type="number" step="0.01" min="0" value={price} onChange={(e) => setPrice(e.target.value)} />
            </Field>
          )}
          <Field label="Category">
            <select
              className="select"
              value={categoryId}
              onChange={(e) => {
                if (e.target.value === '__new') {
                  setNewCatOpen(true);
                  return;
                }
                setNewCatOpen(false);
                setCategoryId(e.target.value);
              }}
            >
              <option value="">— none —</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
              <option value="__new">＋ New category…</option>
            </select>
          </Field>
        </div>
        {newCatOpen && (
          <div className="panel-section" style={{ padding: '10px 12px', border: '1px dashed var(--line)', borderRadius: 10 }}>
            <Field label="New category name">
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  value={newCatName}
                  autoFocus
                  placeholder="e.g. Frozen foods"
                  onChange={(e) => setNewCatName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCategoryInline(); } }}
                />
                <button type="button" className="btn primary sm" disabled={!newCatName.trim()} onClick={addCategoryInline}>
                  Add
                </button>
                <button type="button" className="btn sm" onClick={() => setNewCatOpen(false)}>Cancel</button>
              </div>
            </Field>
          </div>
        )}
        <Field label="Photo">
          {product ? (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {imageUrl ? (
                <img src={cropUrl || imageUrl} alt="" width={54} height={54} style={{ borderRadius: 8, objectFit: 'cover', border: '1px solid var(--line)', background: 'var(--chip)' }} />
              ) : (
                <div style={{ width: 54, height: 54, borderRadius: 8, border: '1px dashed var(--line)', display: 'grid', placeItems: 'center', color: 'var(--ink-soft)', fontSize: 18 }}>?</div>
              )}
              <button type="button" className="btn sm" disabled={imgBusy} title="Open the device camera" onClick={() => setCameraOpen(true)}>
                📷 Take photo
              </button>
              <label className="btn sm" title="Choose an image file">
                🖼 Upload
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  hidden
                  onChange={(e) => { pickImage(e.target.files?.[0]); e.target.value = ''; }}
                />
              </label>
              {imageUrl && (
                <button type="button" className="btn sm" disabled={imgBusy} onClick={() => setCropOpen(true)} title="Drag a box around the product — planogram tiles show the cropped photo">
                  ⛶ Crop
                </button>
              )}
              {imageUrl && (
                <button type="button" className="btn sm" disabled={imgBusy} onClick={removeBg} title="Cut the studio background out right in this browser">
                  ✂ Remove background
                </button>
              )}
              {cropUrl && (
                <button type="button" className="btn sm" disabled={imgBusy} onClick={clearCrop} title="Delete the cropped variant — planogram tiles fall back to the full photo">
                  Remove crop
                </button>
              )}
              {imageUrl && <button type="button" className="btn sm danger" disabled={imgBusy} onClick={clearImage}>Remove</button>}
              {imgBusy && <span className="muted" style={{ fontSize: 12 }}>Working…</span>}
            </div>
          ) : (
            <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>Save the product first to take or upload a photo — or paste an image URL below.</p>
          )}
          {/* paste an image URL: new products save it in one step, edited
              products persist it on Save (the PATCH carries image_url) */}
          <input
            className="input"
            style={{ marginTop: 6 }}
            type="url"
            placeholder="Paste an image URL…"
            aria-label="Image URL"
            value={imageUrl}
            onChange={(e) => setImageUrl(e.target.value)}
          />
        </Field>
        {error && (
          <div className="error-note" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ flex: 1, minWidth: 200 }}>{error}</span>
            {needPlan && (
              <button type="button" className="btn sm" onClick={() => { onClose(); openPlan(error); }}>
                See plans
              </button>
            )}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save product'}</button>
        </div>
        {cameraOpen && (
          <CameraCaptureModal
            onCapture={(file) => pickImage(file)}
            onClose={() => setCameraOpen(false)}
          />
        )}
        {cropOpen && product && imageUrl && (
          <CropModal
            src={imageUrl}
            busy={imgBusy}
            onApply={applyCrop}
            onError={(msg) => setError(msg)}
            onClose={() => setCropOpen(false)}
          />
        )}
      </form>
    </Modal>
  );
}
