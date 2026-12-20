/** The group's panel on the map (B18): what it lists of the shelf, and what can be done to an item where it
 *  stands — edited as the item it is, taken off this shelf, added to it from the store's own items. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { PinPanel } from './PinPanel';
import { parseElement, type MapElement, type Product, type ProductLocation } from '../../types';

const shelf = parseElement({
  id: 'dairy', floor_id: 'f1', type: 'shelf', shape: 'rect',
  geometry: JSON.stringify({ x: 0, y: 2, w: 4, h: 1, rot: 0 }), label: 'Dairy', color: '', meta: '{}', z_index: 0,
}) as MapElement;
const product = (id: string, name: string): Product => ({
  id, store_id: 's1', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: null, image_url: '', image_crop_url: '',
});
/** The group's one map pin on the shelf — the one Milk's facing carries. */
const pin: ProductLocation = { id: 'milk-pin', product_id: 'milk', floor_id: 'f1', x: 2, y: 2, rot: 0, meta: JSON.stringify({ groupPin: true, pinW: 3, pinH: 0.3 }) };
/** Milk twice on the shelf, Cheddar once. */
const chips = [{ product: product('milk', 'Milk'), facings: 2 }, { product: product('cheese', 'Cheddar'), facings: 1 }];

/** The panel with a spy on everything it reports to; `over` leaves a callback out. */
function panel(over: Record<string, unknown> = {}) {
  const calls = { onSelectMember: vi.fn(), onSize: vi.fn(), onClose: vi.fn(), onEditItem: vi.fn(), onRemoveItem: vi.fn(), onAddAnother: vi.fn(), onAddExisting: vi.fn() };
  const view = render(
    <PinPanel
      location={pin} product={product('milk', 'Milk')} ownerShelf={shelf} groupChips={chips} groupFacings={3} {...calls} {...over}
    />
  );
  return { ...calls, ...view };
}
const list = () => within(screen.getByRole('listbox', { name: 'Items on this shelf' }));

afterEach(cleanup);

describe('the group panel', () => {
  it('lists each item on the shelf once, its copies counted, and its name selects it on the map', () => {
    const { onSelectMember } = panel();
    expect(list().getAllByRole('option').map((o) => o.textContent)).toEqual(['Milk ×2◎', 'Cheddar◎']);
    fireEvent.click(list().getByRole('option', { name: 'Cheddar' })); // the arrow beside it is not said
    expect(onSelectMember).toHaveBeenCalledWith('cheese');
    expect(screen.getByText('Group — 3 facings · 2 items on this shelf')).toBeInTheDocument();
  });

  it('B18: an item is dealt with where it stands — ✎ opens the item itself, ✕ takes it off this shelf', () => {
    const { onEditItem, onRemoveItem, onSelectMember } = panel();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Milk ×2' }));
    expect(onEditItem).toHaveBeenCalledWith('milk');
    fireEvent.click(screen.getByRole('button', { name: 'Take Cheddar off this shelf' }));
    expect(onRemoveItem).toHaveBeenCalledWith('cheese');
    expect(onSelectMember).not.toHaveBeenCalled(); // neither is a selection
  });

  it('B18: an item is added two ways — one the store already has, or a new one', () => {
    const { onAddExisting, onAddAnother } = panel();
    fireEvent.click(screen.getByRole('button', { name: '＋ Item already in this store' }));
    expect(onAddExisting).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '＋ New item' }));
    expect(onAddAnother).toHaveBeenCalledTimes(1);
  });

  it('a search narrows the list, and what matches can still be dealt with', () => {
    const { onRemoveItem } = panel();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search items on this shelf' }), { target: { value: 'ched' } });
    expect(list().getAllByRole('option').map((o) => o.textContent)).toEqual(['Cheddar◎']);
    expect(screen.queryByRole('button', { name: 'Edit Milk ×2' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Take Cheddar off this shelf' }));
    expect(onRemoveItem).toHaveBeenCalledWith('cheese');
  });

  it('where nothing may be changed — a role that only looks — the rows only select, and no way to add is offered', () => {
    panel({ onEditItem: undefined, onRemoveItem: undefined, onAddAnother: undefined, onAddExisting: undefined });
    expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Take / })).toBeNull();
    expect(screen.queryByRole('button', { name: /New item|already in this store/ })).toBeNull();
    expect(list().getAllByRole('option')).toHaveLength(2);
  });
});
