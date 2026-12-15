/**
 * The stock page's other pages: counting the shelves (by hand and by
 * barcode), orders to suppliers and what came in, and the connections to
 * other stock systems.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import StockPage from '../StockPage';
import { barcodeMatches } from './StockCount';
import { suggested } from './StockOrders';
import { api, ApiError } from '../../api';
import type { PurchaseOrder, StockRow, Supplier } from '../../types';

// the decoder stood in for: the camera refuses in jsdom, and the digits are the way
const zxing = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock('@zxing/browser', () => ({ BrowserMultiFormatReader: class { decodeFromVideoDevice = zxing.start; } }));
vi.mock('@zxing/library', () => ({
  BarcodeFormat: new Proxy({}, { get: (_target, name) => String(name) }),
  DecodeHintType: new Proxy({}, { get: (_target, name) => String(name) }),
}));

const row = (id: string, name: string, quantity: number, reorder_point: number | null = null, extra: Partial<StockRow> = {}): StockRow =>
  ({ product_id: id, name, sku: id.toUpperCase(), barcode: null, category_name: null, quantity, reorder_point, updated_at: null, on_order: 0, ...extra });

const STOCK = [
  row('milk', 'Whole Milk 1L', 2, 6, { barcode: '5012345678900', supplier_id: 'acme', cost_price: 0.9, pack_size: 12 }),
  row('bread', 'Bread', 10, 4, { supplier_id: 'acme', cost_price: 0.6, pack_size: null }),
  row('salt', 'Salt', 9),
];
const SUPPLIERS: Supplier[] = [{ id: 'acme', name: 'Acme Foods', contact: 'rep@acme.example', notes: '', created_at: '', items: 2 }];

const order = (over: Partial<PurchaseOrder>): PurchaseOrder => ({
  id: 'o1', store_id: 's1', supplier_id: 'acme', supplier_name: 'Acme Foods', number: 1, status: 'draft', note: '', created_by: 'u1',
  created_at: '2026-12-14 09:00:00', updated_at: '2026-12-14 09:00:00', ordered_at: null, received_at: null,
  lines: [
    { id: 'l1', order_id: 'o1', product_id: 'milk', name: 'Whole Milk 1L', sku: 'MILK', barcode: '5012345678900', quantity: 24, cost_price: 0.9, received_quantity: 0 },
    { id: 'l2', order_id: 'o1', product_id: 'salt', name: 'Salt', sku: 'SALT', barcode: '', quantity: 6, cost_price: null, received_quantity: 0 },
  ],
  units: 30, received_units: 0, cost_total: null, ...over,
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function renderPage({ stock = STOCK, orders = [] as PurchaseOrder[], suppliers = SUPPLIERS } = {}) {
  const spies = {
    stock: vi.spyOn(api, 'stock').mockResolvedValue({ stock, movements: [] }),
    low: vi.spyOn(api, 'stockLow').mockResolvedValue({ low: [], total: 0 }),
    keys: vi.spyOn(api, 'apiKeys').mockResolvedValue({ keys: [] }),
    orders: vi.spyOn(api, 'orders').mockResolvedValue({ orders }),
    suppliers: vi.spyOn(api, 'suppliers').mockResolvedValue({ suppliers }),
    source: vi.spyOn(api, 'stockSource').mockResolvedValue({ connected: false }),
    webhook: vi.spyOn(api, 'stockWebhook').mockResolvedValue({ connected: false, pending: 0, failed: 0 }),
  };
  render(
    <MemoryRouter initialEntries={['/dashboard/stores/s1/stock']}>
      <Routes><Route path="/dashboard/stores/:storeId/stock" element={<StockPage />} /></Routes>
    </MemoryRouter>,
  );
  return spies;
}

async function openPage(name: string) {
  fireEvent.click(await screen.findByRole('tab', { name }));
}

describe('barcodeMatches', () => {
  it('reads a UPC-A as the EAN-13 it is with a zero in front, either way round', () => {
    expect(barcodeMatches('036000291452', '0036000291452')).toBe(true);
    expect(barcodeMatches('0036000291452', '036000291452')).toBe(true);
    expect(barcodeMatches('5012345678900', '5012345678900')).toBe(true);
    expect(barcodeMatches('5012345678900', '5012345678901')).toBe(false);
    expect(barcodeMatches(null, '5012345678900')).toBe(false);
    expect(barcodeMatches('', '')).toBe(false);
  });
});

describe('suggested', () => {
  it('brings an item up to its line in whole packs — one pack at least, with what is on order taken into account', () => {
    expect(suggested(row('milk', 'Milk', 2, 6, { pack_size: 12 }))).toBe(12);
    expect(suggested(row('milk', 'Milk', 2, 30, { pack_size: 12 }))).toBe(36); // 28 short, to the next pack above
    expect(suggested(row('milk', 'Milk', 2, 30, { pack_size: 12, on_order: 24 }))).toBe(12); // 24 coming: one pack tops it up
    expect(suggested(row('bread', 'Bread', 2, 4))).toBe(2); // loose: to the line
    expect(suggested(row('bread', 'Bread', 4, 4))).toBe(1); // at its line and low: one
  });
});

describe('the Count page', () => {
  it('shows what differs from the book as it is typed, and applies the count: only the typed items are sent', async () => {
    const spies = renderPage();
    await openPage('Count');
    const count = vi.spyOn(api, 'countStock').mockResolvedValue({ counted: 2, changed: 1, lines: [] });
    expect(screen.getByText('0 items typed · 0 differ from the book')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply 0 changes' })).toBeDisabled();

    fireEvent.change(screen.getByRole('spinbutton', { name: 'Counted Whole Milk 1L' }), { target: { value: '5' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Counted Bread' }), { target: { value: '10' } }); // as the book says
    expect(screen.getByText('2 items typed · 1 differs from the book')).toBeInTheDocument();
    expect(screen.getByText('+3')).toBeInTheDocument();
    expect(screen.getByText('—', { selector: 'td' })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Note for the count' }), { target: { value: 'Friday close' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 change' }));
    await waitFor(() => expect(count).toHaveBeenCalledTimes(1));
    expect(count).toHaveBeenCalledWith('s1', { lines: [{ product_id: 'milk', quantity: 5 }, { product_id: 'bread', quantity: 10 }], note: 'Friday close' });
    expect(await screen.findByText('Count applied: 1 item put right, 1 as the book said them.')).toBeInTheDocument();
    // the sheet is blank again, and the levels are read afresh
    expect(screen.getByRole('spinbutton', { name: 'Counted Whole Milk 1L' })).toHaveValue(null);
    expect(spies.stock).toHaveBeenCalledTimes(2);
  });

  it('a count that is no count is left out of what is sent', async () => {
    renderPage({ stock: [row('milk', 'Milk', 2, 6), row('bread', 'Bread', 10)] });
    await openPage('Count');
    const count = vi.spyOn(api, 'countStock').mockResolvedValue({ counted: 1, changed: 1, lines: [] });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Counted Milk' }), { target: { value: '-1' } }); // under nothing
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Counted Bread' }), { target: { value: '8' } });
    expect(screen.getByText('1 item typed · 1 differs from the book')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 change' }));
    await waitFor(() => expect(count).toHaveBeenCalledWith('s1', { lines: [{ product_id: 'bread', quantity: 8 }], note: '' }));
  });

  it('a barcode scanned off the pack brings its row out, with the box waiting', async () => {
    zxing.start.mockRejectedValue(Object.assign(new Error('refused'), { name: 'NotAllowedError' }));
    renderPage();
    await openPage('Count');
    fireEvent.change(screen.getByRole('textbox', { name: 'Find an item to count' }), { target: { value: 'nothing-matches' } });
    expect(screen.getByText('Nothing matches.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Scan a barcode' }));
    const digits = await screen.findByLabelText('Or type the digits under it');
    fireEvent.change(digits, { target: { value: '5 012345 678900' } }); // Milk's barcode, with the spaces the pack prints under it
    fireEvent.click(screen.getByRole('button', { name: 'Find it' }));
    expect(screen.queryByRole('dialog', { name: 'Scan the barcode' })).toBeNull();
    const milk = screen.getByRole('spinbutton', { name: 'Counted Whole Milk 1L' });
    expect(milk).toBeInTheDocument();
    expect(milk).toHaveFocus();
    expect(screen.queryByText('No item here has that barcode.')).toBeNull();
    // what is not stocked
    fireEvent.click(screen.getByRole('button', { name: 'Scan a barcode' }));
    fireEvent.change(await screen.findByLabelText('Or type the digits under it'), { target: { value: '9999999999999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find it' }));
    expect(await screen.findByText('No item here has that barcode.')).toBeInTheDocument();
  });
});

describe('the Orders page', () => {
  it('lists the orders; a draft can be sent, and what is sent can be received as it arrives', async () => {
    const spies = renderPage({ orders: [order({})] });
    await openPage('Orders');
    const list = screen.getByTestId('stock-orders');
    expect(await within(list).findByRole('row', { name: /#1 Acme Foods Draft 0 \/ 30/ })).toBeInTheDocument();
    fireEvent.click(within(list).getByText('#1'));

    // the draft: its lines, its cost, and the two things that can be done
    const detail = screen.getByTestId('order-detail');
    expect(within(detail).getByRole('row', { name: /Whole Milk 1L/ })).toBeInTheDocument();
    expect(within(within(detail).getByRole('row', { name: /Whole Milk 1L/ })).getAllByRole('cell')[2]!.textContent).toBe('0 / 24'); // none in, of 24
    expect(within(detail).queryByRole('button', { name: 'All arrived' })).toBeNull();

    const send = vi.spyOn(api, 'sendOrder').mockResolvedValue({ order: order({ status: 'ordered', ordered_at: '2026-12-14 10:00:00' }) });
    spies.orders.mockResolvedValue({ orders: [order({ status: 'ordered', ordered_at: '2026-12-14 10:00:00' })] });
    fireEvent.click(within(detail).getByRole('button', { name: 'Mark as sent' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith('s1', 'o1'));
    expect(await screen.findByRole('button', { name: 'All arrived' })).toBeInTheDocument();
    // what is left of each line is filled in, ready to be taken as it is
    expect(screen.getByRole('spinbutton', { name: 'Delivered of Whole Milk 1L' })).toHaveValue(24);

    // a part-delivery: so many of one line
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Delivered of Whole Milk 1L' }), { target: { value: '12' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Delivered of Salt' }), { target: { value: '0' } });
    const receive = vi.spyOn(api, 'receiveOrder').mockResolvedValue({ order: order({ status: 'ordered' }), movements: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
    await waitFor(() => expect(receive).toHaveBeenCalledWith('s1', 'o1', [{ line_id: 'l1', received: 12 }]));

    // all the rest, in one go — and the levels are read afresh after it
    fireEvent.click(screen.getByRole('button', { name: 'All arrived' }));
    await waitFor(() => expect(receive).toHaveBeenLastCalledWith('s1', 'o1')); // nothing named: all that is left
    expect(spies.stock).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('order-detail')).toBeNull();
  });

  it('a closed order offers nothing but its paper', async () => {
    renderPage({ orders: [order({ status: 'cancelled' })] });
    await openPage('Orders');
    fireEvent.click(await screen.findByText('#1'));
    const detail = screen.getByTestId('order-detail');
    expect(within(detail).getAllByRole('button').map((b) => b.textContent)).toEqual(['Print', 'Close']);
  });

  it('raises an order from what is low for the supplier, to the pack — and marks the items as the supplier’s', async () => {
    renderPage();
    await openPage('Orders');
    fireEvent.click(screen.getByRole('button', { name: 'New order' }));
    const dialog = await screen.findByRole('dialog', { name: 'New order' });
    // Milk is low and Acme's: ticked, 12 to the pack; Bread is not low; Salt is not low and not Acme's
    expect(within(dialog).getByRole('checkbox', { name: 'Order Whole Milk 1L' })).toBeChecked();
    expect(within(dialog).getByRole('spinbutton', { name: 'How many Whole Milk 1L' })).toHaveValue(12);
    expect(within(dialog).getByRole('checkbox', { name: 'Order Bread' })).not.toBeChecked();
    expect(within(dialog).getByText(/1 line · 12 units/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Order Bread' }));
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: 'How many Bread' }), { target: { value: '20' } });
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: 'Cost of Bread' }), { target: { value: '0.55' } });
    expect(within(dialog).getByText(/2 lines · 32 units · 21\.8/)).toBeInTheDocument(); // 12 × 0.90 + 20 × 0.55

    const create = vi.spyOn(api, 'createOrder').mockResolvedValue({ order: order({ lines: [], units: 32 }) });
    const update = vi.spyOn(api, 'updateProduct').mockResolvedValue({ product: {} as Awaited<ReturnType<typeof api.updateProduct>>['product'] });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Raise order' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith('s1', { supplier_id: 'acme', lines: [{ product_id: 'milk', quantity: 12 }, { product_id: 'bread', quantity: 20 }], note: '' }));
    // the cost typed is kept on the item; nothing else of the two was different
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('bread', { cost_price: 0.55 });
    expect(await screen.findByText('Order #1 raised to Acme Foods: 32 units.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'New order' })).toBeNull();
  });

  it('keeps the suppliers: add one, change it, take it away', async () => {
    const spies = renderPage({ suppliers: [] });
    await openPage('Orders');
    expect(screen.getByText(/Who the shop buys from/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add supplier' }));
    const create = vi.spyOn(api, 'createSupplier').mockResolvedValue({ supplier: { ...SUPPLIERS[0]!, id: 'new', name: 'Beaumont Bakery' } });
    spies.suppliers.mockResolvedValue({ suppliers: [{ ...SUPPLIERS[0]!, id: 'new', name: 'Beaumont Bakery', contact: '0123 456', items: 0 }] });
    fireEvent.change(screen.getByRole('textbox', { name: 'Supplier name' }), { target: { value: 'Beaumont Bakery' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Supplier contact' }), { target: { value: '0123 456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith('s1', { name: 'Beaumont Bakery', contact: '0123 456', notes: '' }));
    expect(await waitFor(() => screen.getByRole('listitem').textContent)).toBe('Beaumont Bakery · 0123 456 · 0 itemsEditRemove');

    const remove = vi.spyOn(api, 'deleteSupplier').mockResolvedValue({ ok: true });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('s1', 'new'));
  });
});

describe('the Connections page', () => {
  it('connects a stock file by its address, reads it now, and says what it said', async () => {
    const spies = renderPage();
    await openPage('Connections');
    const source = screen.getByTestId('stock-source');
    fireEvent.change(await within(source).findByRole('textbox', { name: 'Stock file address' }), { target: { value: 'https://till.example/stock.csv' } });
    fireEvent.change(within(source).getByLabelText('Stock file token'), { target: { value: 'till-secret' } });
    const save = vi.spyOn(api, 'saveStockSource').mockResolvedValue({ connected: true, url: 'https://till.example/stock.csv', has_token: true, last_error: '', last_summary: null });
    spies.source.mockResolvedValue({ connected: true, url: 'https://till.example/stock.csv', has_token: true, last_error: '', last_sync_at: '2026-12-14 10:00:00', last_summary: { rows: 500, matched: 490, changed: 12 } });
    fireEvent.click(within(source).getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('s1', { url: 'https://till.example/stock.csv', token: 'till-secret' }));
    const sync = vi.spyOn(api, 'syncStockSource').mockResolvedValue({ rows: 500, matched: 490, changed: 12 });
    fireEvent.click(await within(source).findByRole('button', { name: 'Read now' }));
    await waitFor(() => expect(sync).toHaveBeenCalledWith('s1'));
    expect(await within(source).findByText(/Read: 500 rows, 490 matched to items, 12 counts moved/)).toBeInTheDocument();
    expect(await within(source).findByText(/Last read .* — 490 of 500 rows matched, 12 counts moved/)).toBeInTheDocument();
  });

  it('a refused connection on the free plan says why, and offers the plans', async () => {
    renderPage();
    await openPage('Connections');
    const source = screen.getByTestId('stock-source');
    const why = 'API keys are the membership’s. Join to make one.';
    vi.spyOn(api, 'saveStockSource').mockRejectedValue(new ApiError(402, why));
    fireEvent.change(await within(source).findByRole('textbox', { name: 'Stock file address' }), { target: { value: 'https://till.example/stock.csv' } });
    fireEvent.click(within(source).getByRole('button', { name: 'Connect' }));
    expect(await within(source).findByText(why)).toBeInTheDocument();
    expect(within(source).getByRole('button', { name: 'See plans' })).toBeInTheDocument();
  });

  it('turns the webhook on, shows its secret once, and sends what waits', async () => {
    const spies = renderPage();
    await openPage('Connections');
    const hook = screen.getByTestId('stock-webhook');
    fireEvent.change(await within(hook).findByRole('textbox', { name: 'Webhook address' }), { target: { value: 'https://erp.example/storemap' } });
    const on = { connected: true, url: 'https://erp.example/storemap', has_secret: true, pending: 3, failed: 0, last_error: '', last_summary: null };
    vi.spyOn(api, 'saveStockWebhook').mockResolvedValue({ ...on, secret: 'c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0LXNlY3JldA==' });
    spies.webhook.mockResolvedValue({ ...on, last_summary: { delivered: 3, at: '2026-12-14T10:00:00.000Z' }, last_sync_at: '2026-12-14 10:00:00' });
    fireEvent.click(within(hook).getByRole('button', { name: 'Turn on' }));
    const secret = await screen.findByRole('dialog', { name: 'Keep this secret' });
    expect(within(secret).getByText('c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0LXNlY3JldA==')).toBeInTheDocument();
    fireEvent.click(within(secret).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog', { name: 'Keep this secret' })).toBeNull();
    expect(await within(hook).findByText(/3 changes waiting to be taken/)).toBeInTheDocument();

    const send = vi.spyOn(api, 'sendStockWebhook').mockResolvedValue({ delivered: 3, waiting: 0, error: null, status: { ...on, pending: 0 } });
    fireEvent.click(within(hook).getByRole('button', { name: 'Send 3 now' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith('s1'));
    expect(await within(hook).findByText('Sent: 3 changes delivered.')).toBeInTheDocument();
  });
});
