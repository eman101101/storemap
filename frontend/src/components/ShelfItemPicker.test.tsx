/** The planogram\'s item picker: one product at a time, or a whole category at once. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ShelfItemPicker from './ShelfItemPicker';
import type { Product } from '../types';

afterEach(() => cleanup());

const product = (id: string, name: string, category?: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: 1, image_url: '', image_crop_url: '',
  category_name: category, category_color: category ? '#3b6fd4' : undefined,
});
const PRODUCTS = [product('m1', 'Milk', 'Dairy'), product('m2', 'Cheese', 'Dairy'), product('b1', 'Bread', 'Bakery'), product('s1', 'Salt')];

describe('ShelfItemPicker', () => {
  it('offers each category with what is left of it — leaving out what is already on the shelf — and puts a whole one on at a click', () => {
    const onPickMany = vi.fn();
    render(<ShelfItemPicker products={PRODUCTS} onShelfProductIds={new Set(['m1'])} onPick={vi.fn()} onPickMany={onPickMany} onCreateNew={vi.fn()} onClose={vi.fn()} />);
    const group = screen.getByRole('group', { name: 'Add a whole category' });
    expect([...group.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Bakery · 1', 'Dairy · 1']);
    fireEvent.click(screen.getByRole('button', { name: /Dairy/ }));
    expect(onPickMany).toHaveBeenCalledWith(['m2']); // Milk is already there
    // an item with no category is not a category: Salt is picked one at a time, from the list below
    expect(screen.getByRole('option', { name: /Salt/ })).toBeInTheDocument();
  });

  it('with nothing left to add by category, there is no row of them', () => {
    render(<ShelfItemPicker products={[product('s1', 'Salt')]} onShelfProductIds={new Set()} onPick={vi.fn()} onPickMany={vi.fn()} onCreateNew={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole('group', { name: 'Add a whole category' })).toBeNull();
  });

  it('waits while a category is on its way: the buttons are disabled until it has landed', () => {
    render(<ShelfItemPicker products={PRODUCTS} onShelfProductIds={new Set()} onPick={vi.fn()} onPickMany={vi.fn()} onCreateNew={vi.fn()} onClose={vi.fn()} busy />);
    expect(screen.getByRole('button', { name: /Dairy/ })).toBeDisabled();
  });
});
