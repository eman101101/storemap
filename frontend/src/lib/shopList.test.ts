import { describe, it, expect } from 'vitest';
import { parseListParam, linesToList, listParam, listUrl, fuzzyMatch, MAX_LIST } from './shopList';
import type { Product } from '../types';

const p = (id: string, name: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '', description: '',
  price: null, image_url: '', image_crop_url: '',
});
const products = [p('a1', 'Milk 2%'), p('b2', 'Oat Milk 1L'), p('c3', 'Bread')];

describe('parseListParam', () => {
  it('is empty without a list', () => {
    expect(parseListParam(null, products)).toEqual([]);
    expect(parseListParam('', products)).toEqual([]);
  });

  it('resolves ids exactly, then names case-insensitively', () => {
    const r = parseListParam('a1,bread,b2', products);
    expect(r.map((e) => e.found)).toEqual([true, true, true]);
    expect(r[0].product?.id).toBe('a1');
    expect(r[1].product?.id).toBe('c3');
    // an id is case-sensitive — "B2" is not the id "b2", and no name is "B2"
    expect(parseListParam('B2', products)[0].found).toBe(false);
  });

  it('marks an unknown entry not found and keeps its raw text', () => {
    const r = parseListParam('a1,dragonfruit', products);
    expect(r[1]).toEqual({ raw: 'dragonfruit', found: false });
  });

  it('does not fuzzy-match: "milk" alone is not "Milk 2%"', () => {
    const r = parseListParam('milk', products);
    expect(r[0].found).toBe(false);
  });

  it('caps the list length', () => {
    const many = Array.from({ length: 200 }, (_, i) => `x${i}`).join(',');
    expect(parseListParam(many, products)).toHaveLength(MAX_LIST);
  });

  it('drops empty entries', () => {
    expect(parseListParam('a1,,b2,', products)).toHaveLength(2);
  });
});

describe('linesToList', () => {
  it('splits on newlines, commas and bullets, stripping list numbering', () => {
    expect(linesToList('1. Milk\n2) Bread • Butter, Eggs')).toEqual(['Milk', 'Bread', 'Butter', 'Eggs']);
  });

  it('caps the result', () => {
    expect(linesToList(Array.from({ length: 100 }, (_, i) => `item ${i}`).join('\n'))).toHaveLength(MAX_LIST);
  });
});

describe('listParam / listUrl', () => {
  it('joins ids and drops empties', () => {
    expect(listParam(['a', '', 'b'])).toBe('a,b');
  });

  it('builds a share link on the store', () => {
    expect(listUrl('https://item.place', 'acme', ['a', 'b'])).toBe('https://item.place/s/acme?list=a%2Cb');
  });
});

describe('fuzzyMatch', () => {
  it('finds a unique contains-match both ways', () => {
    expect(fuzzyMatch('oat milk', products)).toBe('b2');
    expect(fuzzyMatch('Whole Grain Oat Milk 1L', products)).toBe('b2');
  });

  it('returns null for short text or ambiguous matches', () => {
    expect(fuzzyMatch('mi', products)).toBeNull();
    // "milk" is in two product names — not unique, so not a stop
    expect(fuzzyMatch('milk', products)).toBeNull();
  });

  it('returns null when nothing matches', () => {
    expect(fuzzyMatch('dragonfruit', products)).toBeNull();
  });
});
