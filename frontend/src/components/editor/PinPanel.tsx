/**
 * Selected product pin (map card).
 */
import { useState } from 'react';
import type { MapElement, Product, ProductLocation } from '../../types';
import { groupDisplayName, groupLabelHidden as groupNameHidden, locationFlags, metaOf, metaNumber } from '../../types';
import { MAX_PIN_LENGTH } from '../../lib/shelfLayout';

function ItemsOnShelf({
  items, onSelect, onEditItem, onRemoveItem,
}: {
  items: { id: string; label: string; hint: string }[];
  onSelect: (id: string) => void;
  /** B18: open the item's own form — the one the Items tab's ✎ opens */
  onEditItem?: (id: string) => void;
  /** B18: take it off this shelf; it stays among the store's items */
  onRemoveItem?: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const filtered = needle
    ? items.filter((it) => `${it.label} ${it.hint}`.toLowerCase().includes(needle))
    : items;
  const acts = !!onEditItem || !!onRemoveItem;
  return (
    <div>
      <input
        className="input"
        placeholder={`Search ${items.length} item${items.length === 1 ? '' : 's'}…`}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Search items on this shelf"
      />
      <div
        role="listbox"
        aria-label="Items on this shelf"
        style={{ maxHeight: 180, overflowY: 'auto', marginTop: 4, border: '1px solid var(--line)', borderRadius: 8 }}
      >
        {filtered.length === 0 ? (
          <p className="muted" style={{ fontSize: 12.5, margin: '6px 8px' }}>
            Nothing matches “{q.trim()}”.
          </p>
        ) : (
          filtered.map((it) => (
            <div key={it.id} className="pin-item-row">
              <button
                type="button"
                role="option"
                aria-selected={false}
                className="shelf-picker-row"
                style={{ fontSize: 12.5, padding: '5px 8px', flex: 1, minWidth: 0 }}
                onClick={() => onSelect(it.id)}
                title={`Select ${it.label} on the map`}
              >
                <span className="shelf-picker-name">{it.label}</span>
                <span className="shelf-picker-go" aria-hidden>◎</span>
              </button>
              {/* B18: each item can be dealt with where it stands — the item itself, or its place on this shelf */}
              {onEditItem && (
                <button type="button" className="pin-item-act" aria-label={`Edit ${it.label}`} title="Edit the item itself — its name, brand, photo" onClick={() => onEditItem(it.id)}>
                  ✎
                </button>
              )}
              {onRemoveItem && (
                <button type="button" className="pin-item-act" aria-label={`Take ${it.label} off this shelf`} title="Take it off this shelf — it stays among the store’s items" onClick={() => onRemoveItem(it.id)}>
                  ✕
                </button>
              )}
            </div>
          ))
        )}
      </div>
      {acts && filtered.length > 0 && <span className="muted" style={{ display: 'block', fontSize: 11, marginTop: 3 }}>✎ edits the item itself · ✕ takes it off this shelf</span>}
    </div>
  );
}

export function PinPanel({
  location, product, ownerShelf, groupChips, groupFacings, onSelectMember, onRenameGroup, onHideLabel, onGroupColor, onSize, onEditPlanogram, onAddAnother, onAddExisting, onEditItem, onRemoveItem, onClose,
}: {
  location: ProductLocation;
  product: Product | null;
  ownerShelf: MapElement | null;
  /** Everything on this shelf, one entry per product, copies counted. */
  groupChips: { product: Product; facings: number }[];
  groupFacings: number;
  onSelectMember: (productId: string) => void;
  onRenameGroup?: (label: string) => void;
  /** hide / show the group's name label on the map (owner-shelf meta) */
  onHideLabel?: () => void;
  /** recolour the shelf — the group pin follows the same colour */
  onGroupColor?: (color: string) => void;
  onSize: (w: number, h: number) => void;
  onEditPlanogram?: () => void;
  /** create the next product straight into this area */
  onAddAnother?: () => void;
  /** B18: put an item the store already has on this shelf — the picker the planogram uses */
  onAddExisting?: () => void;
  /** B18: an item on the shelf — edit the item itself, or take it off this shelf */
  onEditItem?: (productId: string) => void;
  onRemoveItem?: (productId: string) => void;
  onClose: () => void;
}) {
  const m = metaOf(location);
  const w = metaNumber(m, 'pinW', 0.5);
  const h = metaNumber(m, 'pinH', 0.2);
  // a group pin represents its group: the heading is the GROUP (the user-
  // named shelf label) and the items — including the product behind the pin —
  // live in the searchable list below
  const isGroupPin = locationFlags(location).groupPin;
  const nameHidden = !!ownerShelf && groupNameHidden(ownerShelf);
  return (
    <div className="panel-section">
      <div className="row-between">
        <h4>{isGroupPin && ownerShelf ? `🗂 ${groupDisplayName(ownerShelf) || 'Group'}` : `📍 ${product?.name ?? 'Product pin'}`}</h4>
        <button className="route-badge-x" onClick={onClose} aria-label="Close pin panel">✕</button>
      </div>
      {ownerShelf && !isGroupPin && (
        <p className="muted" style={{ fontSize: 12, margin: '2px 0 8px' }}>
          on {ownerShelf.label || 'shelf'}
        </p>
      )}
      {ownerShelf && groupChips.length > 0 && (
        <div style={{ margin: '0 0 8px' }}>
          <p className="muted" style={{ fontSize: 11.5, margin: '0 0 4px' }}>
            Group — {groupFacings} facing{groupFacings === 1 ? '' : 's'} · {groupChips.length} item{groupChips.length === 1 ? '' : 's'} on this shelf
          </p>
          <ItemsOnShelf
            items={groupChips.map(({ product: p, facings }) => ({
              id: p.id,
              label: `${p.name}${facings > 1 ? ` ×${facings}` : ''}`,
              hint: p.category_name ?? '',
            }))}
            onSelect={(id) => onSelectMember(id)}
            onEditItem={onEditItem}
            onRemoveItem={onRemoveItem}
          />
        </div>
      )}
      {(onAddExisting || onAddAnother) && (
        <div className="multi-row" style={{ marginTop: 0, marginBottom: 8 }}>
          {/* B18: one of the store's own items, or a new one */}
          {onAddExisting && <button className="btn sm" onClick={onAddExisting}>＋ Item already in this store</button>}
          {onAddAnother && <button className="btn sm" onClick={onAddAnother}>＋ New item</button>}
        </div>
      )}
      {ownerShelf && onRenameGroup && (
        <label className="field" style={{ margin: '0 0 8px' }}>
          <span>Group name</span>
          <input
            className="input"
            value={groupDisplayName(ownerShelf) ?? ''}
            placeholder="Name this group…"
            maxLength={80}
            onChange={(e) => onRenameGroup(e.target.value)}
          />
        </label>
      )}
      {isGroupPin && ownerShelf && (onGroupColor || onHideLabel) && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '0 0 8px' }}>
          {onGroupColor && (
            <>
              <input
                type="color"
                aria-label="Group colour"
                value={ownerShelf.color || '#e7d5a8'}
                onChange={(e) => onGroupColor(e.target.value)}
                style={{ width: 44, height: 32, border: '1px solid var(--line)', borderRadius: 8, background: '#fff', padding: 0 }}
              />
              {ownerShelf.color && (
                <button className="btn sm" onClick={() => onGroupColor('')} title="Back to the default shelf colour">Reset</button>
              )}
              <span className="muted" style={{ fontSize: 12 }}>shelf &amp; pin colour</span>
            </>
          )}
          {onHideLabel && (
            <button
              type="button"
              className={`btn sm ${nameHidden ? 'active' : ''}`}
              aria-pressed={nameHidden}
              title="Hide or show this group's name label on the map — separate from the shelf's own label toggle"
              onClick={onHideLabel}
            >
              {nameHidden ? '👁 Show label on map' : '🚫 Hide label on map'}
            </button>
          )}
        </div>
      )}
      {onEditPlanogram ? (
        <button className="btn" onClick={onEditPlanogram}>▦ Edit planogram</button>
      ) : (
        <p className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
          Pin the item to a shelf to edit its planogram placement.
        </p>
      )}
      <p className="muted" style={{ fontSize: 11.5, margin: '10px 0 4px' }}>Size on map (2D &amp; 3D)</p>
      <div style={{ display: 'grid', gap: 6 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          Length
          <input type="range" min={0.05} max={MAX_PIN_LENGTH} step={0.05} value={w} style={{ flex: 1 }}
            onChange={(e) => onSize(Number(e.target.value), h)} />
          <b style={{ minWidth: 48, textAlign: 'right' }}>{w.toFixed(2)} m</b>
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          Width
          <input type="range" min={0.05} max={3} step={0.05} value={h} style={{ flex: 1 }}
            onChange={(e) => onSize(w, Number(e.target.value))} />
          <b style={{ minWidth: 48, textAlign: 'right' }}>{h.toFixed(2)} m</b>
        </label>
      </div>
    </div>
  );
}
