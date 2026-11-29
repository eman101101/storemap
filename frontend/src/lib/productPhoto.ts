/** The photo a facing shows: the owner's cropped variant by default, falling
 *  back to the full product photo. One rule for every surface that draws a
 *  product image — planogram tiles, map pins, 3D facings, search rows. Takes
 *  any product-shaped object: callers that carry only a product's name and
 *  colour simply carry no photo. */
export const productPhoto = (p: { image_crop_url?: string | null; image_url?: string | null }): string =>
  p.image_crop_url || p.image_url || '';
