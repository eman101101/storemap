/** Reading a row's meta — an element's or a pin's — and the flags and names
 *  the app keeps there. */
import { describe, expect, it } from 'vitest';
import { groupDisplayName, labelHidden, locationFlags, metaOf, type MapElement, type ProductLocation } from './types';

const el = (meta: string): MapElement => ({
  id: 'e', floor_id: 'f', type: 'shelf', shape: 'rect', geom: { x: 0, y: 0, w: 1, h: 1, rot: 0 }, label: 'A1', color: '', meta, z_index: 0,
});
const loc = (meta: string): ProductLocation => ({ id: 'l', product_id: 'p', floor_id: 'f', x: 0, y: 0, rot: 0, meta });

describe('metaOf', () => {
  it("reads a row's meta as an object — an element's or a pin's", () => {
    expect(metaOf(el('{"labelScale":1.5}')).labelScale).toBe(1.5);
    expect(metaOf(loc('{"shelf_level":2}')).shelf_level).toBe(2);
  });

  it('missing, empty, unparsable or not an object reads as empty', () => {
    for (const raw of ['', '{}', 'nope', 'null', '[1,2]', '"text"', '42']) {
      expect(metaOf(el(raw))).toEqual({});
      expect(metaOf(loc(raw))).toEqual({});
    }
    expect(metaOf({ meta: undefined })).toEqual({});
    expect(metaOf({ meta: null })).toEqual({});
    expect(metaOf({})).toEqual({});
  });

  it('keeps what it does not name — nothing is dropped for being unknown', () => {
    expect(metaOf(loc('{"future":{"a":1},"w":0.3}')).future).toEqual({ a: 1 });
  });
});

describe('the group model, as kept in meta', () => {
  it('locationFlags reads the group role — the server writes 1, the editor writes true', () => {
    expect(locationFlags(loc('{"groupPin":1}'))).toEqual({ groupPin: true, groupOnly: false });
    expect(locationFlags(loc('{"groupPin":true,"groupOnly":false}'))).toEqual({ groupPin: true, groupOnly: false });
    expect(locationFlags(loc('{"groupOnly":1}'))).toEqual({ groupPin: false, groupOnly: true });
    expect(locationFlags(loc('{}'))).toEqual({ groupPin: false, groupOnly: false });
    expect(locationFlags(loc('{oops'))).toEqual({ groupPin: false, groupOnly: false });
  });

  it("groupDisplayName prefers the group's own name; a blank one falls back to the shelf label", () => {
    const shelf = (meta: string) => el(meta);
    expect(groupDisplayName(shelf('{"groupName":"Chips"}'))).toBe('Chips');
    expect(groupDisplayName(shelf('{"groupName":"   "}'))).toBe('A1');
    expect(groupDisplayName(shelf('{"groupName":7}'))).toBe('A1');
    expect(groupDisplayName(shelf('{oops'))).toBe('A1');
    expect(groupDisplayName({ ...shelf('{}'), label: '' })).toBeNull();
    expect(groupDisplayName(null)).toBeNull();
  });

  it("an element's label is hidden only when meta says exactly so", () => {
    expect(labelHidden(el('{"labelHidden":true}'))).toBe(true);
    expect(labelHidden(el('{"labelHidden":"true"}'))).toBe(false);
    expect(labelHidden(el('{oops'))).toBe(false);
    expect(labelHidden(el(''))).toBe(false);
  });
});
