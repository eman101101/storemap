/**
 * Shopping-list links: /s/:slug?list=<entry>,<entry>,… where an entry is a
 * product id or an exact product name. Pure functions — the viewer resolves
 * the entries and the owner side builds the link.
 *
 * The list is the thing a shopper brings (typed, pasted from a receipt, or
 * from an order confirmation) — the map routes them through every item.
 */

export interface ListEntry {
  /** the raw text between the commas, trimmed */
  raw: string;
  /** the product it resolved to in the payload, when it did */
  product?: import('../types').Product;
  found: boolean;
}

/** Cap on entries so a pasted receipt can't ask for ten thousand stops. */
export const MAX_LIST = 60;

/**
 * Parse the `list` query parameter. Ids win over names, and names must match
 * exactly (case-insensitively) — "milk" does not match "Oat Milk 1L", the
 * shopper meant a specific item. Entries not in the payload come back
 * `found: false` for the caller to resolve against the server.
 */
export function parseListParam(
  list: string | null | undefined,
  products: { id: string; name: string }[]
): ListEntry[] {
  if (!list) return [];
  return list
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, MAX_LIST)
    .map((raw) => {
      const byId = products.find((p) => p.id === raw);
      if (byId) return { raw, product: byId as ListEntry['product'], found: true };
      const needle = raw.toLowerCase();
      const byName = products.find((p) => p.name.toLowerCase() === needle);
      if (byName) return { raw, product: byName as ListEntry['product'], found: true };
      return { raw, found: false };
    });
}

/** Split free text (a pasted list or receipt lines) into entries. */
export function linesToList(text: string): string[] {
  return text
    .split(/\r?\n|,|;|•|\t/)
    .map((s) => s.replace(/^[\s\d).(*\-]+/, '').trim())
    .filter(Boolean)
    .slice(0, MAX_LIST);
}

/** The query string for a list of product ids (the shareable form). */
export function listParam(ids: string[]): string {
  return ids.filter(Boolean).slice(0, MAX_LIST).join(',');
}

/** A full share link for a list on a store. */
export function listUrl(origin: string, slug: string, ids: string[]): string {
  return `${origin}/s/${slug}?list=${encodeURIComponent(listParam(ids))}`;
}

/** Try to match free text against the payload by a loose name contains-match
 *  (used for pasted lists: "2% milk" finds "Milk 2%"). Ids only, never fuzzy
 *  enough to invent a stop the shopper didn't ask for — ties are skipped. */
export function fuzzyMatch(text: string, products: { id: string; name: string }[]): string | null {
  const needle = text.toLowerCase();
  if (needle.length < 3) return null;
  const hits = products.filter((p) => p.name.toLowerCase().includes(needle) || needle.includes(p.name.toLowerCase()));
  return hits.length === 1 ? hits[0].id : null;
}
