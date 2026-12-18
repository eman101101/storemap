/** What a shop prints, and how it lies on a sheet (PrintPage.tsx). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { categoryLink, chunk, itemLink, labelName, labelPrice, LABELS, MAX_ITEM_LABELS, perSheet } from './prints';

// A14: prices and stock are off for now (lib/features.ts). This file is a test of
// them, so they are turned on for this file by name — the off state has its own tests.
import { FEATURES } from './features';

beforeAll(() => {
  FEATURES.price = true;
  FEATURES.stock = true;
});
afterAll(() => {
  FEATURES.price = false;
  FEATURES.stock = false;
});

describe('the sheets', () => {
  it('say how many of each thing fit on one, with the room each has', () => {
    expect(perSheet('sign')).toBe(2);
    expect(perSheet('categories')).toBe(10);
    expect(perSheet('items')).toBe(21);
    // everything on a sheet fits inside A4 less its margins, across and down
    for (const kind of ['sign', 'categories', 'items'] as const) {
      const { columns, rows, w, h, gap } = LABELS[kind];
      expect(columns * w + (columns - 1) * gap).toBeLessThanOrEqual(210 - 20);
      expect(rows * h + (rows - 1) * gap).toBeLessThanOrEqual(297 - 20);
    }
    expect(MAX_ITEM_LABELS).toBe(210);
  });

  it('are filled a sheet at a time, the last one short — and there is always one', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });
});

describe('where a code opens', () => {
  const share = 'https://item.place/s/corner-shop';
  it('the door at the map, a category with its name already searched, an item at itself', () => {
    expect(categoryLink(share, 'Fresh produce')).toBe('https://item.place/s/corner-shop?q=Fresh%20produce');
    expect(itemLink(share, 'p/1')).toBe('https://item.place/s/corner-shop?p=p%2F1');
  });
});

describe('the words on a label', () => {
  it('a name is kept whole if it fits, and ends on an ellipsis at a word if it does not', () => {
    expect(labelName('Milk')).toBe('Milk');
    expect(labelName('  Oat   milk, barista blend ')).toBe('Oat milk, barista blend');
    expect(labelName('Yoghurt, low fat, vanilla, 500 g tub, organic', 20)).toBe('Yoghurt, low fat,…');
    expect(labelName('Supercalifragilisticexpialidocious', 10)).toBe('Supercali…');
  });
  it('a price is shown to the cent, and nothing at all for none', () => {
    expect(labelPrice(3.5)).toBe('$3.50');
    expect(labelPrice(0)).toBe('$0.00');
    expect(labelPrice(null)).toBe('');
    expect(labelPrice(Number.NaN)).toBe('');
  });
});
