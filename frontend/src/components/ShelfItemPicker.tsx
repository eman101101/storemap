/**
 * ShelfItemPicker — pick an existing store product to place onto a shelf,
 * opened from the planogram editor's "＋ Add item" toolbar button. Products
 * that already have a facing on this shelf are NOT listed — each item appears
 * once per group; more facings of an item are stocked one by one with its
 * facing's ＋ Add copy. Rendered as a Modal AFTER the ShelfDetail modal so it
 * stacks in front of the planogram popup (equal z-index, later DOM wins).
 * "＋ New item" hands off to the create-product flow, also in front of the
 * planogram.
 *
 * Above the list, the shelf can be stocked from its items in one go: "Add a
 * whole category" puts every product of a category that is not on the shelf
 * yet, and the planogram is then arranged for them (EditorPage).
 */
import { priceText } from '../lib/features';
import { useMemo, useState } from 'react';
import { Modal } from './ui';
import type { Product } from '../types';

export default function ShelfItemPicker({
  products, onShelfProductIds, onPick, onPickMany, onCreateNew, onClose, busy = false,
}: {
  products: Product[];
  /** product ids that already have a facing on this shelf — excluded */
  onShelfProductIds: Set<string>;
  onPick: (productId: string) => void;
  /** put all of these on the shelf, and arrange the planogram from what is on it */
  onPickMany?: (productIds: string[]) => void;
  /** the products are on their way: nothing more is picked until they land */
  busy?: boolean;
  onCreateNew: () => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = needle
      ? products.filter((p) => `${p.name} ${p.brand} ${p.sku} ${p.category_name ?? ''}`.toLowerCase().includes(needle))
      : products;
    // items already on this shelf are in the group — never list repeats
    return list
      .filter((p) => !onShelfProductIds.has(p.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [products, q, onShelfProductIds]);

  /** The categories with something left to add: each with the products of its not on this shelf yet. */
  const categories = useMemo(() => {
    const byCategory = new Map<string, Product[]>();
    for (const p of products) {
      const name = p.category_name?.trim();
      if (!name || onShelfProductIds.has(p.id)) continue;
      byCategory.set(name, [...(byCategory.get(name) ?? []), p]);
    }
    return [...byCategory.entries()]
      .filter(([, list]) => list.length)
      .sort(([a], [b]) => a.localeCompare(b));
  }, [products, onShelfProductIds]);

  return (
    <Modal title="Add item to this shelf" onClose={onClose} wide>
      {onPickMany && categories.length > 0 && (
        <div className="shelf-picker-categories" role="group" aria-label="Add a whole category">
          <span className="muted">Add a whole category — the planogram arranges itself:</span>
          {categories.map(([name, list]) => (
            <button
              key={name}
              type="button"
              className="badge shelf-picker-category"
              disabled={busy}
              style={{ borderColor: list[0]!.category_color || 'var(--line)' }}
              title={`Put all ${list.length} ${list.length === 1 ? 'item' : 'items'} of ${name} on this shelf, in one block, and arrange the shelf`}
              onClick={() => onPickMany(list.map((p) => p.id))}
            >
              <span className="dot" style={{ background: list[0]!.category_color || '#2f6f3e' }} aria-hidden />
              {name} · {list.length}
            </button>
          ))}
        </div>
      )}
      <input
        className="input"
        placeholder="Find a product… name, brand, SKU"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Find a product"
        autoFocus
      />
      <div className="shelf-picker-list" role="listbox" aria-label="Store products">
        {filtered.length === 0 ? (
          <p className="muted" style={{ fontSize: 13, margin: '8px 0' }}>
            {q.trim()
              ? `Nothing matches “${q.trim()}”. Use ＋ New item to create it.`
              : 'Everything in the store is already on this shelf. Select a facing and use ＋ Add copy to stock a repeat.'}
          </p>
        ) : (
          filtered.slice(0, 400).map((p) => {
            return (
              <button key={p.id} type="button" role="option" aria-selected={false} className="shelf-picker-row" onClick={() => onPick(p.id)}>
                {p.image_crop_url || p.image_url ? (
                  <img className="shelf-picker-thumb" src={p.image_crop_url || p.image_url} alt="" loading="lazy" />
                ) : (
                  <span className="dot" style={{ background: p.category_color || '#2f6f3e' }} />
                )}
                <span className="shelf-picker-name">
                  <b>{p.name}</b>
                  <span className="muted">
                    {[p.brand, priceText(p.price), p.category_name].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span className="shelf-picker-go" aria-hidden>＋</span>
              </button>
            );
          })
        )}
      </div>
      <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
        Items already on this shelf are hidden — select one of their facings and use ＋ Add copy to stock a repeat.
      </p>
      <div className="modal-actions" style={{ justifyContent: 'space-between' }}>
        <button type="button" className="btn" onClick={onCreateNew}>＋ New item</button>
        <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}
