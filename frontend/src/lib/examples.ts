/**
 * The example stores on item.place. The homepage's hero shows them one after
 * another, each the way a shopper uses it (components/HeroShowcase.tsx), and
 * the examples page opens one as its shoppers see it. A database without them
 * (a fresh local one) shows the homepage without its demo.
 *
 * Until 2026-12-29 the Convenience Store was the first of three. It left the
 * list at the site owner's word: nothing on the site offers it now. The store
 * itself is as it was — it opens at its own address — only the site no longer
 * points the way.
 */
export interface Example {
  slug: string;
  /** How the site names it outside its own map: the store's name without "Example". */
  name: string;
  /** What kind of shop it is, in a line — the examples page says it under the name. */
  line: string;
  /** The item the hero looks for: one whose shelf's planogram reads inside a small frame. */
  item: { id: string; name: string };
}

export const EXAMPLES: readonly Example[] = [
  {
    slug: 'walmart-example',
    name: 'Walmart',
    line: 'A supercenter — every department in its own colour, the centre gondolas double-sided.',
    item: { id: '1c245960-dde9-4e18-aeec-da76bb1e61da', name: 'Ground Coffee 500g' },
  },
  {
    slug: 'home-depot-example',
    name: 'Home Depot',
    line: 'A hardware warehouse — its aisles numbered, racks in rows.',
    item: { id: 'e3304c7f-8648-4b63-9262-fde41b2cd3e6', name: 'Cordless Drill Kit 18V' },
  },
];

/** Stable identity for the effect that loads them (EXAMPLES is module-level). */
export const EXAMPLE_SLUGS: readonly string[] = EXAMPLES.map((ex) => ex.slug);

/** A store's name as the site says it outside its own map. */
export const exampleName = (storeName: string): string => storeName.replace(/ Example$/, '');
