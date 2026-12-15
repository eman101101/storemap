/** The stock page: the low-stock list, each product's minimum, and the list cut down to what is low. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import StockPage from './StockPage';
import { api } from '../api';
import type { StockLowItem, StockRow } from '../types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const row = (id: string, name: string, quantity: number, reorder_point: number | null = null, category: string | null = 'Dairy'): StockRow =>
  ({ product_id: id, name, sku: id.toUpperCase(), barcode: null, category_name: category, quantity, reorder_point, updated_at: null });
const lowItem = (id: string, name: string, quantity: number, minimum: number): StockLowItem =>
  ({ product_id: id, name, sku: id.toUpperCase(), barcode: null, category_name: 'Dairy', quantity, minimum, shortfall: Math.max(0, minimum - quantity) });

const STOCK = [row('milk', 'Milk', 2, 6), row('salt', 'Salt', 0, 0), row('bread', 'Bread', 10), row('cheese', 'Cheese', 9, 4)];
const LOW = [lowItem('salt', 'Salt', 0, 0), lowItem('milk', 'Milk', 2, 6)];

function renderPage({ stock = STOCK, low = LOW, total = LOW.length } = {}) {
  vi.spyOn(api, 'stock').mockResolvedValue({ stock, movements: [] });
  vi.spyOn(api, 'stockLow').mockResolvedValue({ low, total });
  vi.spyOn(api, 'apiKeys').mockResolvedValue({ keys: [] });
  render(
    <MemoryRouter initialEntries={['/dashboard/stores/s1/stock']}>
      <Routes>
        <Route path="/dashboard/stores/:storeId/stock" element={<StockPage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('StockPage — low stock', () => {
  it('lists what has run under its minimum, with how many more to get — and counts it in the title', async () => {
    renderPage();
    const card = await screen.findByRole('region', { name: 'Low stock' });
    const items = within(card).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      'Salt · Dairy0 of 0 minimum', // at its line of nothing allowed: there is nothing to order
      'Milk · Dairy2 of 6 minimumorder 4 more',
    ]);
    expect(card).toHaveClass('has-low');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('2 low');
  });

  it('says what is already on order before what is left to order', async () => {
    renderPage({
      low: [
        { ...lowItem('milk', 'Milk', 2, 6), on_order: 4 }, // covered by what is coming
        { ...lowItem('bread', 'Bread', 1, 5), on_order: 1 }, // partly covered
        lowItem('salt', 'Salt', 0, 3),
      ],
    });
    const card = await screen.findByRole('region', { name: 'Low stock' });
    expect(within(card).getAllByRole('listitem').map((li) => li.textContent)).toEqual([ // in the order the server lists them
      'Milk · Dairy2 of 6 minimum4 on order',
      'Bread · Dairy1 of 5 minimum1 on orderorder 3 more',
      'Salt · Dairy0 of 3 minimumorder 3 more',
    ]);
    expect(within(card).getByText('4 on order')).toHaveClass('gray');
    expect(within(card).getByText('order 3 more', { selector: 'li:nth-child(2) .badge:not(.gray)' })).toBeInTheDocument();
  });

  it('with more low than it lists, says how many more there are', async () => {
    renderPage({ total: 9 });
    expect(await screen.findByText('…and 7 more')).toBeInTheDocument();
  });

  it('with nothing low, says how to make something low — and offers no filter', async () => {
    renderPage({ low: [], total: 0 });
    expect(await screen.findByText(/Nothing is running low/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show only these/ })).toBeNull();
  });

  it('"Show only these in the list" cuts the stock list down to what is low, and back again', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'Low stock' });
    const names = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((tr) => within(tr).getAllByRole('cell')[0].textContent);
    expect(names()).toHaveLength(4);
    expect(screen.getByRole('row', { name: /Milk/ })).toHaveClass('is-low');
    expect(screen.getByRole('row', { name: /Bread/ })).not.toHaveClass('is-low');
    fireEvent.click(screen.getByRole('button', { name: 'Show only these in the list' }));
    expect(names()).toEqual(['Milk · Dairy', 'Salt · Dairy']);
    fireEvent.click(screen.getByRole('button', { name: 'Show everything' }));
    expect(names()).toHaveLength(4);
  });

  it('a minimum is set on its product — and an empty box takes it away', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'Low stock' });
    const setMinimum = vi.spyOn(api, 'setStockMinimum').mockResolvedValue({ level: { product_id: 'bread', reorder_point: 5 } });
    const bread = () => within(screen.getByRole('row', { name: /Bread/ }));
    const box = () => bread().getByRole('spinbutton', { name: 'Minimum for Bread' }) as HTMLInputElement;
    // a row with no line, and nothing typed: there is nothing to set
    expect(bread().getByRole('button', { name: 'Set' })).toBeDisabled();
    fireEvent.change(box(), { target: { value: '5' } });
    fireEvent.click(bread().getByRole('button', { name: 'Set the minimum for Bread' }));
    await waitFor(() => expect(setMinimum).toHaveBeenCalledWith('s1', { product_id: 'bread', minimum: 5 }));
    await waitFor(() => expect(box().value).toBe(''));
    // taking a line away: on a row that has one, the empty box's button clears it
    const milk = within(screen.getByRole('row', { name: /Milk/ }));
    fireEvent.click(milk.getByRole('button', { name: 'Clear the minimum for Milk' }));
    await waitFor(() => expect(setMinimum).toHaveBeenLastCalledWith('s1', { product_id: 'milk', minimum: null }));
  });

  it('a minimum the server refuses is said', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'Low stock' });
    vi.spyOn(api, 'setStockMinimum').mockRejectedValue(new Error('minimum must be a non-negative number, or null for no low-stock line'));
    const cheese = within(screen.getByRole('row', { name: /Cheese/ }));
    fireEvent.change(cheese.getByRole('spinbutton', { name: 'Minimum for Cheese' }), { target: { value: '-1' } });
    fireEvent.click(cheese.getByRole('button', { name: 'Set the minimum for Cheese' }));
    expect(await screen.findByText('minimum must be a non-negative number, or null for no low-stock line')).toBeInTheDocument();
  });
});
