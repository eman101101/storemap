/**
 * A store with more items than its map payload carries: the payload holds its
 * first 2,000 by name, and `products_page` says where the rest is asked for.
 * What the viewer does with the items it has — merge a page in, list them —
 * is pure, so it lives here, shared by the viewer and the tests.
 */
import type { ProductLocation, ProductsPage, ProductsPageInfo, PublicStorePayload } from '../types';
import type { GroupPins } from './itemGroups';
import type { SearchHit } from '../components/SearchBox';

/** The payload of a store that pages: one that says where its next items are. */
export type PagedPayload = PublicStorePayload & { products_page: ProductsPageInfo };

/**
 * The payload does not hold every item — a loaded catalogue is behind the
 * store, or there are more items than the map carries — so the rest is asked
 * of the server: the search, and where an item faces. It stays so once the
 * last page is merged in: a store that pages is searched the way it loaded.
 */
export function searchesOnServer(data: Pick<PublicStorePayload, 'catalog' | 'products_page'> | null | undefined): boolean {
  return !!data?.catalog || !!data?.products_page;
}

/**
 * A page merged into a payload. Its new items and their pins follow the ones
 * already there, in the order they came; an item or a pin the payload already
 * holds is not added again, and a pin of an item neither knows is dropped —
 * the store may have changed under a page on its way. Neither input is
 * touched. `next` becomes the page's.
 */
export function mergePage(data: PagedPayload, page: ProductsPage): PagedPayload {
  const products = [...data.products];
  const known = new Set(products.map((p) => p.id));
  for (const p of page.products) {
    if (known.has(p.id)) continue;
    known.add(p.id);
    products.push(p);
  }
  const pins = [...data.locations];
  const seen = new Set(pins.map((l) => l.id));
  for (const l of page.locations) {
    if (seen.has(l.id) || !known.has(l.product_id)) continue;
    seen.add(l.id);
    pins.push(l);
  }
  return { ...data, products, locations: pins, products_page: { ...data.products_page, next: page.next } };
}

/** Pages merged in the order they came: the payload itself when there are none. */
export function mergePages(data: PagedPayload, pages: ProductsPage[]): PagedPayload {
  return pages.reduce(mergePage, data);
}

/** How many of the loaded items the results list shows at a time when nothing is searched. */
export const BROWSE_ROWS = 40;

/**
 * The loaded items as the results list shows them while nothing is being
 * searched: the first `count` in the payload's order (by name), each with
 * where it sits — the row a search hit gets (searchHits, components/SearchBox).
 * An item with no pin is listed as out of stock, as a search lists it.
 */
export function browseHits(data: PublicStorePayload, groupPins: GroupPins, count: number): SearchHit[] {
  const facingsOf = new Map<string, ProductLocation[]>();
  for (const l of data.locations) {
    const list = facingsOf.get(l.product_id);
    if (list) list.push(l);
    else facingsOf.set(l.product_id, [l]);
  }
  const floorName = (id: string) => data.floors.find((f) => f.id === id)?.name ?? '';
  return data.products.slice(0, Math.max(0, count)).map((product) => {
    const first = facingsOf.get(product.id)?.[0];
    const group = first ? groupPins.nameOf(first) : null;
    return {
      product,
      located: !!first,
      focusId: first ? groupPins.of(first).id : null,
      sub: [
        product.brand,
        product.price != null ? `$${product.price.toFixed(2)}` : '',
        group ? `in ${group}` : first ? floorName(first.floor_id) : '',
      ].filter(Boolean),
    };
  });
}

/**
 * What "Show more" does next for a payload with `shown` of its items on show:
 * more of what is loaded is still to come ('reveal'), or everything loaded is
 * on show and the server has a page to ask for ('fetch'), or nothing (the
 * store is on show whole, or never paged). A page is asked for only ever by this.
 */
export function moreToSee(data: PublicStorePayload, shown: number): 'reveal' | 'fetch' | null {
  if (shown < data.products.length) return 'reveal';
  return data.products_page?.next ? 'fetch' : null;
}
