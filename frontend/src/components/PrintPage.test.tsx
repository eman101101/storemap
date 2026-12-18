/** The print page: the door sign, the category labels and the item labels — what each says, and where each code opens. */
import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import PrintPage from './PrintPage';
import { api } from '../api';
import { MAX_ITEM_LABELS, perSheet } from '../lib/prints';
import type { Category, Product, StoreFull } from '../types';

// A14: prices and stock are off for now (lib/features.ts). This file is a test of
// them, so they are turned on for this file by name — the off state has its own tests.
import { FEATURES } from '../lib/features';

beforeAll(() => {
  FEATURES.price = true;
  FEATURES.stock = true;
});
afterAll(() => {
  FEATURES.price = false;
  FEATURES.stock = false;
});

// jsdom has no canvas for the QR encoder to draw on: each code becomes an image that says its own address
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(async (url: string) => `data:image/png;base64,${btoa(url)}`) },
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const category = (id: string, name: string): Category => ({ id, store_id: 's1', name, color: '#2f6f3e', icon: '' });
const product = (id: string, name: string, categoryId: string | null = null, price: number | null = 1.5, barcode = ''): Product => ({
  id, store_id: 's1', category_id: categoryId, name, brand: '', sku: id, barcode, description: '', price, image_url: '', image_crop_url: '',
});
const full = (over: Partial<StoreFull['store']> = {}, categories: Category[] = [], products: Product[] = []): StoreFull => ({
  store: {
    id: 's1', owner_id: 'u1', name: 'Corner Shop', slug: 'corner-shop', address: '12 High St', description: '', phone: '', website: '', hours: '',
    logo_url: '', is_public: true, plan: 'free', created_at: '', updated_at: '', shareUrl: 'https://item.place/s/corner-shop', ...over,
  },
  role: 'owner', floors: [], elements: [], categories, products, locations: [],
});
const srcOf = (img: HTMLImageElement) => decodeURIComponent(escape(atob(img.src.split(',')[1])));

async function renderPage(data: StoreFull) {
  vi.spyOn(api, 'storeFull').mockResolvedValue(data);
  render(
    <MemoryRouter initialEntries={['/dashboard/stores/s1/prints']}>
      <Routes>
        <Route path="/dashboard/stores/:storeId/prints" element={<PrintPage />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByRole('heading', { level: 1, name: 'Print QR codes' });
}
const sheets = () => document.querySelectorAll('.print-sheet');
const codes = (root: ParentNode = document) => [...root.querySelectorAll('.print-code img')] as HTMLImageElement[];

describe('PrintPage — the door sign', () => {
  it('is two to a sheet, each with the shop’s name and one code that opens the map', async () => {
    await renderPage(full());
    const print = screen.getByRole('button', { name: 'Print 1 sheet' });
    expect(print).toBeInTheDocument();
    expect(sheets()).toHaveLength(1);
    const signs = document.querySelectorAll('.print-sign');
    expect(signs).toHaveLength(2);
    expect(within(signs[0] as HTMLElement).getByText('Corner Shop')).toBeInTheDocument();
    expect(signs[0]).toHaveTextContent('Scan to find anything in the store');
    await waitFor(() => expect(codes().length).toBeGreaterThan(0));
    // one code, used twice — and it opens at the map itself
    expect([...new Set(codes().map(srcOf))]).toEqual(['https://item.place/s/corner-shop']);
    expect(signs[0]).toHaveTextContent('item.place/s/corner-shop');
  });

  it('speaks of the place as its kind names it', async () => {
    await renderPage(full({ kind: 'warehouse' }));
    expect(document.querySelector('.print-sign')).toHaveTextContent('Scan to find anything in the warehouse');
  });
});

describe('PrintPage — category labels', () => {
  const CATEGORIES = Array.from({ length: 12 }, (_, i) => category(`c${i}`, `Category ${String(i + 1).padStart(2, '0')}`));
  const PRODUCTS = [product('p1', 'Milk', 'c0'), product('p2', 'Bread', 'c1'), product('p3', 'Salt')];

  it('ten to a sheet: one label for each category, its code opening the map with the category already searched', async () => {
    await renderPage(full({}, CATEGORIES, PRODUCTS));
    fireEvent.click(screen.getByRole('button', { name: 'Category labels' }));
    expect(screen.getByRole('button', { name: 'Print 2 sheets' })).toBeInTheDocument();
    expect(sheets()).toHaveLength(2);
    const labels = [...document.querySelectorAll('.print-category')];
    expect(labels).toHaveLength(12);
    expect(labels[0]).toHaveTextContent('Category 01');
    expect(labels[0]).toHaveTextContent('Scan to see where these are');
    expect(labels[1]).toHaveTextContent('2'); // how many items it has
    await waitFor(() => expect(codes().length).toBe(12));
    expect(srcOf(codes()[0])).toBe('https://item.place/s/corner-shop?q=Category%2001');
  });

  it('only the categories picked, with a way to take them all or none', async () => {
    await renderPage(full({}, CATEGORIES.slice(0, 3), []));
    fireEvent.click(screen.getByRole('button', { name: 'Category labels' }));
    expect(document.querySelectorAll('.print-category')).toHaveLength(3);
    fireEvent.click(screen.getByRole('checkbox', { name: /Category 02/ }));
    expect(document.querySelectorAll('.print-category')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(document.querySelectorAll('.print-category')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(document.querySelectorAll('.print-category')).toHaveLength(0);
    expect(screen.getByText(/No categories to print/)).toBeInTheDocument();
  });

  it('a shop with no categories yet is told so, and pointed at the door sign', async () => {
    await renderPage(full());
    fireEvent.click(screen.getByRole('button', { name: 'Category labels' }));
    expect(screen.getByText(/No categories yet/)).toBeInTheDocument();
  });
});

describe('PrintPage — item labels', () => {
  const CATEGORIES = [category('c0', 'Dairy'), category('c1', 'Bakery')];
  const PRODUCTS = [
    product('p1', 'Milk, oat, barista blend, 1 L', 'c0', 3.5, '0123456789012'),
    product('p2', 'Bread', 'c1', null),
    product('p3', 'Salt'),
  ];

  it('are shelf-edge size, twenty-one to a sheet, in a category or across the shop — each opening the map at its item', async () => {
    await renderPage(full({}, CATEGORIES, PRODUCTS));
    fireEvent.click(screen.getByRole('button', { name: 'Item labels' }));
    expect(screen.getByRole('button', { name: 'Print 1 sheet' })).toBeInTheDocument();
    const labels = [...document.querySelectorAll('.print-item')];
    expect(labels.map((l) => l.querySelector('b')!.textContent)).toEqual(['Bread', 'Milk, oat, barista blend, 1 L', 'Salt']); // by name
    expect(labels[1]).toHaveTextContent('$3.50');
    expect(labels[1]).toHaveTextContent('0123456789012');
    expect(labels[0]).not.toHaveTextContent('$'); // no price: none shown
    await waitFor(() => expect(codes().length).toBe(3));
    expect(srcOf(codes()[0])).toBe('https://item.place/s/corner-shop?p=p2');
    // one category only
    fireEvent.change(screen.getByRole('combobox', { name: 'Item labels for' }), { target: { value: 'c0' } });
    expect([...document.querySelectorAll('.print-item b')].map((b) => b.textContent)).toEqual(['Milk, oat, barista blend, 1 L']);
    // …and the items with no category at all
    fireEvent.change(screen.getByRole('combobox', { name: 'Item labels for' }), { target: { value: '__none' } });
    expect([...document.querySelectorAll('.print-item b')].map((b) => b.textContent)).toEqual(['Salt']);
  });

  it('a shop with more items than ten sheets hold prints the first sheets, and says to pick a category for the rest', async () => {
    const many = Array.from({ length: MAX_ITEM_LABELS + 40 }, (_, i) => product(`p${i}`, `Item ${String(i).padStart(4, '0')}`));
    await renderPage(full({}, [], many));
    fireEvent.click(screen.getByRole('button', { name: 'Item labels' }));
    expect(document.querySelectorAll('.print-item')).toHaveLength(MAX_ITEM_LABELS);
    expect(sheets()).toHaveLength(10);
    expect(screen.getByRole('button', { name: 'Print 10 sheets' })).toBeInTheDocument();
    expect(screen.getByText(/choose a category to print the rest/)).toBeInTheDocument();
    expect(perSheet('items') * 10).toBe(MAX_ITEM_LABELS);
  });

  it('a name too long for its label ends on an ellipsis, at a word', async () => {
    await renderPage(full({}, [], [product('p1', 'Yoghurt, low fat, vanilla, 500 g tub, organic, from the valley farm')]));
    fireEvent.click(screen.getByRole('button', { name: 'Item labels' }));
    expect(document.querySelector('.print-item b')).toHaveTextContent(/^Yoghurt, low fat, vanilla, 500 g tub,…$/);
  });
});

describe('PrintPage — the store itself', () => {
  it('says when the store could not be loaded, and the way back', async () => {
    vi.spyOn(api, 'storeFull').mockRejectedValue(new Error('Store not found'));
    render(
      <MemoryRouter initialEntries={['/dashboard/stores/s1/prints']}>
        <Routes>
          <Route path="/dashboard/stores/:storeId/prints" element={<PrintPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText('Store not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to stores' })).toHaveAttribute('href', '/dashboard');
  });
});
