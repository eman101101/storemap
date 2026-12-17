/** Tests for the shared place-glyph lookup (2D canvas + 3D renderer), and
 *  for what a place's marker shows in its circle. */
import { describe, expect, it } from 'vitest';
import { placeGlyph, placeMarker } from './placeSymbols';
import { MARKER_ICONS } from './markerIcons';

describe('placeGlyph — symbols for common places', () => {
  it('maps the everyday fixtures, whatever the label capitalisation', () => {
    expect(placeGlyph('checkout', 'Checkouts')).toBe('🛒');
    expect(placeGlyph('poi', 'WASHROOMS')).toBe('🚻');
    expect(placeGlyph('poi', 'Customer Service')).toBe('🛎');
    expect(placeGlyph('poi', 'Pharmacy')).toBe('💊');
    expect(placeGlyph('poi', 'Elevator')).toBe('🛗');
    expect(placeGlyph('entrance', 'Main Entrance')).toBe('⬆');
    expect(placeGlyph('exit', 'East Exit')).toBe('⬇');
  });
  it('matches on type alone when the label is empty', () => {
    expect(placeGlyph('entrance', '')).toBe('⬆');
    expect(placeGlyph('exit', null)).toBe('⬇');
  });
  it('names the grocery departments an aisle label may say', () => {
    expect(placeGlyph('aisle', 'Dairy')).toBe('🥛');
    expect(placeGlyph('aisle', 'Fountain Drinks')).toBe('🥤');
    expect(placeGlyph('aisle', 'Candy & Chocolate')).toBe('🍬');
    expect(placeGlyph('aisle', 'Beer & Cider')).toBe('🍺');
    expect(placeGlyph('aisle', 'Magazines')).toBe('📰');
  });
  it('leaves unknown places unnamed-symbol-free', () => {
    expect(placeGlyph('poi', 'Garden Centre')).toBeNull();
    expect(placeGlyph('poi', '')).toBeNull();
  });
  it('entrance beats exit-ish words in the same label', () => {
    expect(placeGlyph('poi', 'Entrance to exit route')).toBe('⬆');
  });
});

describe('placeMarker — what a marker shows in its circle', () => {
  it('a fixture of the store gets a drawn icon, a department its emoji, and anything else the star', () => {
    expect(placeMarker('entrance', 'Main Entrance')).toEqual({ kind: 'icon', icon: MARKER_ICONS.entrance });
    expect(placeMarker('poi', 'WASHROOMS')).toEqual({ kind: 'icon', icon: MARKER_ICONS.wc });
    expect(placeMarker('poi', 'Checkouts')).toEqual({ kind: 'icon', icon: MARKER_ICONS.cart });
    expect(placeMarker('poi', 'Bakery')).toEqual({ kind: 'emoji', emoji: '🥖' });
    expect(placeMarker('poi', 'Garden Centre')).toEqual({ kind: 'icon', icon: MARKER_ICONS.star });
    expect(placeMarker('poi', '')).toEqual({ kind: 'icon', icon: MARKER_ICONS.star });
  });

  it('a door keeps its own icon whatever its name says: an exit named for the court it opens onto is still a way out', () => {
    expect(placeGlyph('exit', 'Entrance court')).toBe('⬆'); // the name's match, as an aisle would read it
    expect(placeMarker('exit', 'Entrance court')).toEqual({ kind: 'icon', icon: MARKER_ICONS.exit });
    expect(placeMarker('entrance', '')).toEqual({ kind: 'icon', icon: MARKER_ICONS.entrance });
  });
});
