/** A14: stock and price are off for now (lib/features.ts) — what that means
 *  where a shopper or an owner would see either. The features themselves are
 *  tested with the switches turned on, each in its own file. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SearchBox from './SearchBox';
import Dashboard from './Dashboard';
import { AuthContext } from '../contexts';
import { api } from '../api';
import { FEATURES, priceText } from '../lib/features';
import { labelPrice } from '../lib/prints';
import type { Product, SearchHit, StoreSummary, User } from '../types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const product = (id: string, over: Partial<Product> = {}): Product => ({
  id, store_id: 's1', category_id: null, name: id, brand: 'Fresh', sku: '', barcode: '', description: '',
  price: 2.5, image_url: '', image_crop_url: '', ...over,
});

describe('stock and price, off for now (A14)', () => {
  it('both are off — one line each brings them back', () => {
    expect(FEATURES).toMatchObject({ stock: false, price: false });
    expect(priceText(3.5)).toBe('');
    expect(priceText(null)).toBe('');
    expect(labelPrice(3.5)).toBe('');
  });

  it('a search row carries no price, and an item that is not on the map is not called out of stock', () => {
    const hits: SearchHit[] = [
      { product: product('Milk'), located: true, focusId: null, sub: ['Fresh', priceText(2.5), 'in Dairy'] },
      { product: product('Jam', { brand: '' }), located: false, focusId: null, sub: [] },
    ];
    const { container } = render(
      <MemoryRouter>
        <SearchBox value="m" onChange={() => {}} hits={hits} onPick={() => {}} open setOpen={() => {}} placeholder="Search" />
      </MemoryRouter>
    );
    const rows = [...container.querySelectorAll('.result-item')];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Fresh');
    expect(rows[0]).toHaveTextContent('in Dairy');
    expect(rows[0]).not.toHaveTextContent('$');
    expect(rows[1]).toHaveTextContent('not on the map');
    expect(rows[1]).not.toHaveTextContent('out of stock');
  });

  it('the dashboard offers no way to the stock page — the rest of a store card is as it was', async () => {
    const store = {
      id: 's1', owner_id: 'u', name: 'Shop', slug: 'shop', address: '', description: '', phone: '', website: '', hours: '',
      logo_url: '', is_public: true, plan: 'free', low_stock: 3,
    } as StoreSummary;
    vi.spyOn(api, 'myStores').mockResolvedValue({ stores: [store] });
    vi.spyOn(api, 'storeFull').mockResolvedValue({ store, floors: [], elements: [], products: [], locations: [], categories: [] } as never);
    const user = { id: 'u', email: 'u@shop.test', name: 'U' } as unknown as User;
    render(
      <AuthContext.Provider value={{ user, providers: { hanko: false }, loading: false, refresh: async () => {} }}>
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      </AuthContext.Provider>
    );
    expect(await screen.findByText('Shop')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Stock/ })).toBeNull();
    expect(screen.queryByText('📦')).toBeNull();
    expect(screen.getByRole('link', { name: '✎ Edit map' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '🖨' })).toHaveAttribute('href', '/dashboard/stores/s1/prints');
    expect(screen.queryByRole('link', { name: /stock/ })).toBeNull(); // by its address, too
  });
});
