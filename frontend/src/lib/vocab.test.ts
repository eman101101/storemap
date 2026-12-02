import { describe, it, expect } from 'vitest';
import { VOCAB, STORE_KINDS, vocabFor, t, tLower, isStoreKind, withArticle } from './vocab';

describe('vocab', () => {
  it('every kind has a full vocabulary with no empty words', () => {
    for (const [kind, v] of Object.entries(VOCAB)) {
      for (const [key, word] of Object.entries(v)) {
        expect(word, `${kind}.${key}`).toBeTruthy();
        expect(typeof word).toBe('string');
      }
    }
  });

  it('the kinds listed for the picker all have a vocabulary', () => {
    for (const k of STORE_KINDS) expect(isStoreKind(k.id)).toBe(true);
    expect(STORE_KINDS.map((k) => k.id)).toEqual(Object.keys(VOCAB));
  });

  it('an unknown or missing kind falls back to the store words', () => {
    expect(vocabFor('spaceship').shelf).toBe('Shelf');
    expect(vocabFor(undefined).shelf).toBe('Shelf');
    expect(vocabFor(null).shelf).toBe('Shelf');
    expect(t({}, 'aisle')).toBe('Aisle');
    expect(t(null, 'item')).toBe('product');
  });

  it('each kind reads differently where it matters', () => {
    expect(t({ kind: 'warehouse' }, 'shelves')).toBe('racks');
    expect(t({ kind: 'warehouse' }, 'aisle')).toBe('Row');
    expect(t({ kind: 'library' }, 'shelf')).toBe('Stack');
    expect(t({ kind: 'library' }, 'items')).toBe('books');
    expect(t({ kind: 'pharmacy' }, 'visitors')).toBe('patients');
    expect(t({ kind: 'facility' }, 'place')).toBe('building');
    expect(t({ kind: 'office' }, 'example')).toBe('printer');
  });

  it('tLower lower-cases for mid-sentence use', () => {
    expect(tLower({ kind: 'library' }, 'shelves')).toBe('stacks');
    expect(tLower({ kind: 'warehouse' }, 'shelf')).toBe('rack');
    expect(tLower({ kind: 'store' }, 'visitors')).toBe('shoppers');
  });
});

describe('withArticle', () => {
  it('picks a / an from the first sound and lower-cases', () => {
    expect(withArticle('Shelf')).toBe('a shelf');
    expect(withArticle('Aisle')).toBe('an aisle');
    expect(withArticle('Rack')).toBe('a rack');
    expect(withArticle('Entrance')).toBe('an entrance');
    expect(withArticle('Stack')).toBe('a stack');
  });
});
