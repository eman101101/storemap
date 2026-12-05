/** The products panel's import button: it opens the one import dialog, and what
 *  an import wrote is read back into the list — the way an added product is. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { ProductsPanel } from './ProductsPanel';
import { api } from '../../api';
import type { Product } from '../../types';

const product = (id: string, name: string): Product => ({
  id, store_id: 's1', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: null, image_url: '', image_crop_url: '',
});

const renderPanel = () => {
  const onData = vi.fn();
  render(
    <ProductsPanel
      storeId="s1" products={[]} categories={[]} locations={[]} onData={onData}
      placingId={null} onStartPlacing={() => {}} flashId={null} onQueueMany={() => {}}
    />,
  );
  return { onData };
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ProductsPanel', () => {
  it('offers the import beside the CSV download, and nothing is open until it is asked for', () => {
    renderPanel();
    expect(screen.getByRole('link', { name: '⬇ CSV' })).toHaveAttribute('href', '/api/stores/s1/catalog.csv');
    expect(screen.getByRole('button', { name: '⇪ Import CSV' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the import dialog, and what the import wrote is read back into the list', async () => {
    const importCsv = vi.spyOn(api, 'importCsv').mockResolvedValue({ imported: 2, total: 2, errors: [], errors_more: 0 });
    const storeFull = vi.spyOn(api, 'storeFull').mockResolvedValue({
      products: [product('p1', 'Apples'), product('p2', 'Beans')],
    } as Awaited<ReturnType<typeof api.storeFull>>);
    const { onData } = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: '⇪ Import CSV' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import products from CSV' });
    fireEvent.change(within(dialog).getByLabelText(/Paste CSV/), { target: { value: 'sku,name\nA-1,Apples\nB-2,Beans' } });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Import' }));

    // the import is this store's…
    await waitFor(() => expect(importCsv).toHaveBeenCalledWith('s1', 'sku,name\r\nA-1,Apples\r\nB-2,Beans'));
    // …and once it has written something, the list is the server's — not a guess patched onto the old one
    await waitFor(() => expect(onData).toHaveBeenCalledTimes(1));
    expect(storeFull).toHaveBeenCalledWith('s1');
    expect(onData).toHaveBeenCalledWith({ products: [expect.objectContaining({ id: 'p1' }), expect.objectContaining({ id: 'p2' })] });
  });
});
