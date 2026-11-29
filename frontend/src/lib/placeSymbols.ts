/**
 * Symbols for common store places: a marker's type + label ("Checkout",
 * "Washrooms", "Customer service"…) maps to a glyph that stands in for the
 * name — on a map, a picture beats a word at every zoom. Shared by the 2D
 * SVG canvas and the 3D renderer so a place reads the same in both. Null =
 * no known symbol; the marker keeps its name label.
 */
const PLACE_GLYPHS: [RegExp, string][] = [
  [/entranc|entry\b/i, '⬆'],
  [/\bexit|leaving/i, '⬇'],
  [/customer\s*service|service\s*desk|information|^info\b/i, '🛎'],
  [/washroom|restroom|toilet|^wc$|bathroom/i, '🚻'],
  [/check\s*-?out|cashier|till\b|register/i, '🛒'],
  [/pharmac/i, '💊'],
  [/first\s*aid/i, '⛑'],
  [/elevator|\blift\b/i, '🛗'],
  [/escalator/i, '⇗'],
  [/parking|car\s*park/i, '🅿'],
  [/\batm\b|cash\s*point/i, '🏧'],
  [/cart|trolley/i, '🛒'],
  [/cafe|coffee|espresso/i, '☕'],
  [/baker|bakehouse/i, '🥖'],
  [/butcher|meat/i, '🥩'],
  [/deli\b/i, '🧀'],
  [/seafood|fish\b/i, '🐟'],
  [/produce|fruit|vegetable|green\s*grocer/i, '🥬'],
  [/floral|flower/i, '💐'],
  // the rest of the grocery — mostly matched by aisles and departments
  [/dairy|milk\b|cheese/i, '🥛'],
  [/frozen|ice\s*cream|slush/i, '🍦'],
  [/candy|chocolate|confection|sweets/i, '🍬'],
  [/chips|snack|crisp|pretzel|popcorn|nuts/i, '🍿'],
  [/soda|soft\s*drink|beverage|juice|drinks?\b|water\b/i, '🥤'],
  [/beer|wine|liquor|\bale\b|brew|cider/i, '🍺'],
  [/bread|bagel|tortilla|bun\b|pastr/i, '🍞'],
  [/cereal|breakfast|oat\b|granola/i, '🥣'],
  [/canned|grocer|pantry|soup\b|beans?\b/i, '🥫'],
  [/household|cleaning|detergent|paper\b|tissue|essentials/i, '🧻'],
  [/\bpet\b|\bdog\b|\bcat\b|kitten|puppy/i, '🐾'],
  [/\bbaby\b|diaper/i, '🍼'],
  [/electronic|\btv\b|audio|phone\b|computer/i, '📺'],
  [/toy|game\b|lego/i, '🧸'],
  [/sport|fitness|gym|outdoors?\b/i, '⚽'],
  [/plant|seed|lawn/i, '🌱'],
  [/hardware|tool|paint|\bdiy\b|build/i, '🔧'],
  [/\bauto\b|\bcar\b|motor\s*oil|automotive/i, '🚗'],
  [/magazine|news\b|newspaper/i, '📰'],
  [/health|beauty|cosmetic|pharmac/i, '💊'],
];

/** The icons the editor offers for an aisle (an "Auto" choice clears the
 *  override and falls back to what the label matches). */
export const AISLE_ICON_CHOICES = [
  '🥤', '☕', '🥛', '🍺', '🍞', '🥖', '🥣', '🥫', '🍎', '🥬', '🥩', '🐟',
  '🍬', '🍿', '💊', '🧻', '🐾', '🍼', '📺', '🧸', '⚽', '🌱', '🔧', '🚗',
  '📰', '🎁', '🧊', '💐',
];

/** The symbol for a place marker, or null when its label has no known glyph. */
export function placeGlyph(type: string, label: string | null | undefined): string | null {
  const hay = `${type} ${label ?? ''}`;
  for (const [re, glyph] of PLACE_GLYPHS) {
    if (re.test(hay)) return glyph;
  }
  return null;
}
