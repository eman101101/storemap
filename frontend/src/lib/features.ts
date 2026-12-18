/**
 * What the store shows, for now. Stock and price are both off while they are
 * being refined: nothing of either is drawn, counted or promised anywhere a
 * shopper or an owner looks, until they are back — each from its line here.
 * (The data is untouched: a price on a product, a count in stock, stay where
 * they are, and come back with the switch.)
 */
export const FEATURES: {
  /** A14: stock — levels, counts, low-stock alerts, receiving, orders, the stock page and its links. */
  stock: boolean;
  /** A14: price — on the item's sheet, in the search, on the planogram and its printouts. */
  price: boolean;
} = {
  stock: false,
  price: false,
};

/** An item's price as the shopper reads it, or nothing while prices are off. */
export const priceText = (price: number | null | undefined): string =>
  FEATURES.price && price != null ? `$${price.toFixed(2)}` : '';
