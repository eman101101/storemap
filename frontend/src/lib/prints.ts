/**
 * What there is to print for a shop, and how it lies on A4 (PrintPage.tsx):
 * a sign for the door, a label for each category, and a label for each item.
 * Every code opens the shop's map where the shopper needs it — the door sign
 * at the map, a category's label with its name already searched, an item's
 * with the item found and the way drawn. (E5)
 */
import { FEATURES, priceText } from './features';

/** The three things a shop prints. */
export type PrintKind = 'sign' | 'categories' | 'items';

/** An A4 sheet, in millimetres, and the margin nothing is printed in. */
export const SHEET = { width: 210, height: 297, margin: 10 } as const;

/** How many of a thing fit on one sheet, and how much room each has (mm). */
export const LABELS: Record<PrintKind, { columns: number; rows: number; w: number; h: number; gap: number }> = {
  // two to a sheet, with a line to cut along
  sign: { columns: 1, rows: 2, w: 190, h: 136, gap: 5 },
  categories: { columns: 2, rows: 5, w: 92, h: 52, gap: 4 },
  // shelf-edge size, 63.5 × 38.1 mm labels with room between
  items: { columns: 3, rows: 7, w: 60, h: 34, gap: 4 },
};

export const perSheet = (kind: PrintKind): number => LABELS[kind].columns * LABELS[kind].rows;

/** The most item labels one print run lays out: ten sheets' worth. */
export const MAX_ITEM_LABELS = perSheet('items') * 10;

/** `items` as the sheets that hold them: `size` to a sheet, the last one short. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Where each code opens: the map, the map with a search made, the map at an item. */
export const shareLink = (shareUrl: string) => shareUrl;
export const categoryLink = (shareUrl: string, name: string) => `${shareUrl}?q=${encodeURIComponent(name)}`;
export const itemLink = (shareUrl: string, productId: string) => `${shareUrl}?p=${encodeURIComponent(productId)}`;

/** A name as a label has room for it: to `max` characters, on an ellipsis, with the rest of the word. */
export function labelName(name: string, max = 44): string {
  const s = name.replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : `${s.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

/** A price as a shelf edge shows it: "$3.50", or nothing — and nothing at all
 *  while prices are off for now (A14, features.ts). */
export const labelPrice = (price: number | null | undefined): string =>
  FEATURES.price && price != null && Number.isFinite(price) ? priceText(price) : '';
