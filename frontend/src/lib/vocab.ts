/**
 * Vocabulary per kind of place. The map engine is the same for a grocery
 * store, a warehouse and a library — walls, fixtures, zones, entrances and
 * routes are generic. What changes is the WORDS: a library has stacks, not
 * shelves; a warehouse has racks in rows, not aisles. Identifiers in the
 * data never change (the element type is always `shelf`); only what people
 * read does.
 */

export type StoreKind = 'store' | 'warehouse' | 'library' | 'office' | 'pharmacy' | 'facility';

export interface Vocab {
  /** singular and plural for the fixture that holds things */
  shelf: string;
  shelves: string;
  /** the walkway or area between fixtures */
  aisle: string;
  /** a labelled sub-area */
  zone: string;
  /** what the place holds */
  item: string;
  items: string;
  /** who walks it */
  visitor: string;
  visitors: string;
  /** what the map is called — "the store", "the building" */
  place: string;
  /** the planogram's name here */
  layout: string;
  /** an example search query for placeholders */
  example: string;
}

export const VOCAB: Record<StoreKind, Vocab> = {
  store: {
    shelf: 'Shelf', shelves: 'shelves', aisle: 'Aisle', zone: 'Department', item: 'product', items: 'products',
    visitor: 'shopper', visitors: 'shoppers', place: 'store', layout: 'Shelf layout', example: 'milk',
  },
  warehouse: {
    shelf: 'Rack', shelves: 'racks', aisle: 'Row', zone: 'Zone', item: 'part', items: 'parts',
    visitor: 'picker', visitors: 'pickers', place: 'warehouse', layout: 'Rack layout', example: 'M8 bolt',
  },
  library: {
    shelf: 'Stack', shelves: 'stacks', aisle: 'Aisle', zone: 'Section', item: 'book', items: 'books',
    visitor: 'reader', visitors: 'readers', place: 'library', layout: 'Stack layout', example: 'novel',
  },
  office: {
    shelf: 'Station', shelves: 'stations', aisle: 'Corridor', zone: 'Department', item: 'supply', items: 'supplies',
    visitor: 'visitor', visitors: 'visitors', place: 'office', layout: 'Desk layout', example: 'printer',
  },
  pharmacy: {
    shelf: 'Shelf', shelves: 'shelves', aisle: 'Aisle', zone: 'Category', item: 'medication', items: 'medications',
    visitor: 'patient', visitors: 'patients', place: 'pharmacy', layout: 'Shelf layout', example: 'ibuprofen',
  },
  facility: {
    shelf: 'Fixture', shelves: 'fixtures', aisle: 'Corridor', zone: 'Area', item: 'asset', items: 'assets',
    visitor: 'visitor', visitors: 'visitors', place: 'building', layout: 'Layout', example: 'defibrillator',
  },
};

export const STORE_KINDS: { id: StoreKind; label: string; blurb: string }[] = [
  { id: 'store', label: 'Store', blurb: 'Grocery, convenience, hardware, pharmacy retail' },
  { id: 'warehouse', label: 'Warehouse', blurb: 'Racks, rows and pick zones' },
  { id: 'library', label: 'Library', blurb: 'Stacks and reading areas' },
  { id: 'office', label: 'Office', blurb: 'Desks, rooms and supplies' },
  { id: 'pharmacy', label: 'Pharmacy', blurb: 'Counters and medication shelves' },
  { id: 'facility', label: 'Building / facility', blurb: 'Rooms, equipment and points of interest' },
];

const DEFAULTS = VOCAB.store;

/** Is this a kind the vocabulary knows? */
export function isStoreKind(kind: unknown): kind is StoreKind {
  return typeof kind === 'string' && kind in VOCAB;
}

/** The vocabulary for a store's kind; the store words for anything unknown. */
export function vocabFor(kind: unknown): Vocab {
  return isStoreKind(kind) ? VOCAB[kind] : DEFAULTS;
}

/** One word for a store: `t(store, 'shelves')`. */
export function t(store: { kind?: string } | null | undefined, key: keyof Vocab): string {
  return (store && vocabFor(store.kind)[key]) || DEFAULTS[key];
}

/** A word, lower-cased for use mid-sentence: "3 racks". */
export function tLower(store: { kind?: string } | null | undefined, key: keyof Vocab): string {
  return t(store, key).toLowerCase();
}

/** The word with its indefinite article, lower-cased for mid-sentence use:
 *  "a shelf", "an aisle", "a rack". */
export function withArticle(word: string): string {
  const w = word.toLowerCase();
  return `${/^[aeiou]/.test(w) ? 'an' : 'a'} ${w}`;
}
