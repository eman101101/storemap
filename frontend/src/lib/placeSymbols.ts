import { MARKER_ICONS, type MarkerIcon, type MarkerIconName } from './markerIcons';

/**
 * Symbols for common store places: a marker's type + label ("Checkout",
 * "Washrooms", "Customer service"…) maps to a glyph that stands in for the
 * name — on a map, a picture beats a word at every zoom. Shared by the 2D
 * SVG canvas and the 3D renderer so a place reads the same in both. Null =
 * no known symbol; the marker keeps its name label.
 *
 * A place that is a fixture of the store — a door, the service desk, the
 * tills — also names the drawn icon its marker shows in its circle
 * (lib/markerIcons); the rest, named after a department, keep their emoji,
 * as an aisle of that name does.
 */
const PLACE_SYMBOLS: { match: RegExp; glyph: string; icon?: MarkerIconName }[] = [
  { match: /entranc|entry\b/i, glyph: '⬆', icon: 'entrance' },
  { match: /\bexit|leaving/i, glyph: '⬇', icon: 'exit' },
  { match: /customer\s*service|service\s*desk|information|^info\b/i, glyph: '🛎', icon: 'info' },
  { match: /washroom|restroom|toilet|^wc$|bathroom/i, glyph: '🚻', icon: 'wc' },
  { match: /check\s*-?out|cashier|till\b|register/i, glyph: '🛒', icon: 'cart' },
  { match: /pharmac/i, glyph: '💊', icon: 'pharmacy' },
  { match: /first\s*aid/i, glyph: '⛑', icon: 'first-aid' },
  { match: /elevator|\blift\b/i, glyph: '🛗', icon: 'lift' },
  { match: /escalator/i, glyph: '⇗', icon: 'escalator' },
  { match: /parking|car\s*park/i, glyph: '🅿', icon: 'parking' },
  { match: /\batm\b|cash\s*point/i, glyph: '🏧', icon: 'atm' },
  { match: /cart|trolley/i, glyph: '🛒', icon: 'cart' },
  { match: /cafe|coffee|espresso/i, glyph: '☕', icon: 'cafe' },  { match: /baker|bakehouse/i, glyph: '🥖' },
  { match: /butcher|meat/i, glyph: '🥩' },
  { match: /deli\b/i, glyph: '🧀' },
  { match: /seafood|fish\b/i, glyph: '🐟' },
  { match: /produce|fruit|vegetable|green\s*grocer/i, glyph: '🥬' },
  { match: /floral|flower/i, glyph: '💐' },
  // the rest of the grocery — mostly matched by aisles and departments
  { match: /dairy|milk\b|cheese/i, glyph: '🥛' },
  { match: /frozen|ice\s*cream|slush/i, glyph: '🍦' },
  { match: /candy|chocolate|confection|sweets/i, glyph: '🍬' },
  { match: /chips|snack|crisp|pretzel|popcorn|nuts/i, glyph: '🍿' },
  { match: /soda|soft\s*drink|beverage|juice|drinks?\b|water\b/i, glyph: '🥤' },
  { match: /beer|wine|liquor|\bale\b|brew|cider/i, glyph: '🍺' },
  { match: /bread|bagel|tortilla|bun\b|pastr/i, glyph: '🍞' },
  { match: /cereal|breakfast|oat\b|granola/i, glyph: '🥣' },
  { match: /canned|grocer|pantry|soup\b|beans?\b/i, glyph: '🥫' },
  { match: /household|cleaning|detergent|paper\b|tissue|essentials/i, glyph: '🧻' },
  { match: /\bpet\b|\bdog\b|\bcat\b|kitten|puppy/i, glyph: '🐾' },
  { match: /\bbaby\b|diaper/i, glyph: '🍼' },
  { match: /electronic|\btv\b|audio|phone\b|computer/i, glyph: '📺' },
  { match: /toy|game\b|lego/i, glyph: '🧸' },
  { match: /sport|fitness|gym|outdoors?\b/i, glyph: '⚽' },
  { match: /plant|seed|lawn/i, glyph: '🌱' },
  { match: /hardware|tool|paint|\bdiy\b|build/i, glyph: '🔧' },
  { match: /\bauto\b|\bcar\b|motor\s*oil|automotive/i, glyph: '🚗' },
  { match: /magazine|news\b|newspaper/i, glyph: '📰' },
  { match: /health|beauty|cosmetic|pharmac/i, glyph: '💊' },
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
  for (const { match, glyph } of PLACE_SYMBOLS) {
    if (match.test(hay)) return glyph;
  }
  return null;
}

/** What a place's marker shows in its circle: a drawn icon, or an emoji. */
export type PlaceMarker = { kind: 'icon'; icon: MarkerIcon } | { kind: 'emoji'; emoji: string };

/** A11: what a place's marker shows in its circle: a drawn icon for a fixture
 *  of the store (its own kind first — an exit named for the court it opens onto
 *  is still a way out), the department's emoji for a place named after one,
 *  and the star for anything else worth a pin. */
export function placeMarker(type: string, label: string | null | undefined): PlaceMarker {
  const hay = `${type} ${label ?? ''}`;
  const own: MarkerIconName | null = type === 'entrance' ? 'entrance' : type === 'exit' ? 'exit' : null;
  for (const { match, glyph, icon } of PLACE_SYMBOLS) {
    if (!match.test(hay)) continue;
    const drawn = own ?? icon;
    return drawn ? { kind: 'icon', icon: MARKER_ICONS[drawn] } : { kind: 'emoji', emoji: glyph };
  }
  return { kind: 'icon', icon: MARKER_ICONS[own ?? 'star'] };
}
