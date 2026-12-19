/** How the 2D map writes a name: along a shelf, over a group pin, and the
 *  patch of map it covers. */
import { describe, it, expect } from 'vitest';
import { TITLE_MIN_PX, acrossMiddle, labelOptions, overRect, pinTitleBox, readingAngle, shelfTitle, type TitleBox } from './mapLabels';
import { parseElement } from '../types';
import type { MapElement } from '../types';

/** A vertical run through (cx, cy), `len` long and `depth` deep. */
const run = (cx: number, cy: number, len: number, depth = 0.65) =>
  ({ x: cx - len / 2, y: cy - depth / 2, w: len, h: depth, rot: 90 });

/** A title patch, field by field, to within rounding. */
const expectBox = (box: TitleBox, cx: number, cy: number, x0: number, x1: number, y0: number, y1: number) => {
  expect(box.cx).toBeCloseTo(cx, 9);
  expect(box.cy).toBeCloseTo(cy, 9);
  expect(box.x0).toBeCloseTo(x0, 9);
  expect(box.x1).toBeCloseTo(x1, 9);
  expect(box.y0).toBeCloseTo(y0, 9);
  expect(box.y1).toBeCloseTo(y1, 9);
};

describe('readingAngle — a line of text never reads upside down', () => {
  it('is left as drawn while it slopes at 60° or less', () => {
    expect(readingAngle(0)).toBe(0);
    expect(readingAngle(45)).toBe(45);
    expect(readingAngle(60)).toBe(60);
    expect(readingAngle(-45)).toBe(-45);
    expect(readingAngle(239)).toBe(59);
  });

  it('reads upward once steeper than 60°, from either side of upright', () => {
    expect(readingAngle(90)).toBe(-90);
    expect(readingAngle(75)).toBe(-105); // leaning right of upright
    expect(readingAngle(61)).toBe(-119);
    expect(readingAngle(240)).toBe(-120);
    expect(readingAngle(270)).toBe(-90);
    expect(readingAngle(261)).toBe(-99); // upright but leaning left: still left to right, reading upward
  });

  it('is a turn of at most half a circle, whichever way the line was drawn', () => {
    expect(readingAngle(180)).toBe(0);
    expect(readingAngle(359)).toBe(-1);
    expect(readingAngle(360)).toBe(0);
    expect(readingAngle(400)).toBe(40);
    expect(readingAngle(-90)).toBe(-90);
    expect(readingAngle(-1)).toBe(-1);
  });
});

describe('shelfTitle — how a shelf carries its name', () => {
  it('a long shelf: along it, no larger than the default and never wider than the shelf is deep', () => {
    expect(shelfTitle({ x: 0, y: 0, w: 12, h: 2, rot: 0 }, 'Meat', 12.5 / 20, 20)).toEqual({ size: 12.5 / 20, rotate: 0 });
    // 0.65 m deep at 20 px/m: the depth decides (0.72 of it), not the 12.5 px default
    const near = shelfTitle(run(10, 5, 8.5), 'Chips & Pretzels', 12.5 / 20, 20);
    expect(near).not.toBe('hidden');
    expect((near as { size: number }).size * 20).toBeCloseTo(0.65 * 20 * 0.72, 5);
    // and the run decides when the name only just fits it
    const tight = shelfTitle({ x: 0, y: 0, w: 5.5, h: 3, rot: 0 }, 'Chips & Pretzels', 12.5 / 20, 20);
    expect((tight as { size: number }).size * 20).toBeCloseTo((5.5 * 20 - 6) / (16 * 0.56), 5);
  });

  it('waits for the sections’ zoom (A16): a shelf deep enough to hold its name at a floor’s full view goes without it there', () => {
    const wall = { x: 0, y: 0, w: 12, h: 2, rot: 0 };
    expect(shelfTitle(wall, 'Meat', 12.5 / 13, 13)).toBe('hidden');
    expect(shelfTitle(wall, 'Meat', 12.5 / 14, 14)).toEqual({ size: 12.5 / 14, rotate: 0 });
    // a display table's name is a section's too: "Melons" fits this one's width from 8 px to a metre
    const table = { x: 0, y: 0, w: 3.4, h: 2.8, rot: 0 };
    expect(shelfTitle(table, 'Melons', 12.5 / 13, 13)).toBe('hidden');
    expect(shelfTitle(table, 'Melons', 12.5 / 14, 14)).toEqual({ size: 12.5 / 14, rotate: 0 });
  });

  it('is hidden while the shelf is too thin on screen to hold it', () => {
    expect(TITLE_MIN_PX).toBe(8);
    // 14 px per metre: past the sections' zoom, so the shelf's depth alone decides
    expect(shelfTitle(run(10, 5, 8.5), 'Chips & Pretzels', 12.5 / 14, 14)).toBe('hidden'); // 6.5 px deep
    // the run leaves 7.5 px for a letter height: hidden; 8.07 px: written
    expect(shelfTitle({ x: 0, y: 0, w: 3.43, h: 2, rot: 0 }, 'x'.repeat(10), 12.5 / 14, 14)).toBe('hidden');
    const just = shelfTitle({ x: 0, y: 0, w: 3.657, h: 2, rot: 0 }, 'x'.repeat(10), 12.5 / 14, 14);
    expect(just).not.toBe('hidden');
    expect((just as { size: number }).size * 14).toBeCloseTo((3.657 * 14 - 6) / (10 * 0.56), 5);
  });

  it('is hidden when the name cannot fit the run even at the smallest size', () => {
    expect(shelfTitle(run(10, 5, 2), 'x'.repeat(40), 12.5 / 20, 20)).toBe('hidden');
    expect(shelfTitle({ x: 0, y: 0, w: 40, h: 1.3, rot: 0 }, 'x'.repeat(40), 12.5 / 20, 20)).toEqual({ size: 12.5 / 20, rotate: 0 }); // it fits at full size
  });

  it('reads bottom to top on a vertical run and never upside down', () => {
    const turn = (rot: number) => {
      const t = shelfTitle({ x: 0, y: 0, w: 8, h: 1.3, rot }, 'Chips & Pretzels', 12.5 / 30, 30);
      expect(t).not.toBe('hidden');
      return (t as { rotate: number }).rotate; // in the rect's own frame
    };
    expect(turn(90)).toBe(180); // a rot-90 rect's text turned to read upward
    expect(turn(100)).toBe(180); // just past upright: turned back to read upward
    expect(turn(0)).toBe(0);
    expect(turn(45)).toBe(0); // down-right reads fine
    expect(turn(315)).toBe(0); // up-right reads fine
    expect(turn(180)).toBe(180);
    // steep is steep, whichever side of upright: 75° reads upward like 100° does
    expect(turn(75)).toBe(180);
    expect(turn(80)).toBe(180);
    expect(turn(60)).toBe(0); // and 60° is still a shallow enough slope to read down
    // already reading upward, just short of upright: left alone
    expect(turn(260)).toBe(0);
    expect(turn(300)).toBe(0);
    // a tall unrotated rect (a vertical shelf drawn as one) reads upward too
    expect(shelfTitle({ x: 0, y: 0, w: 1.3, h: 8, rot: 0 }, 'Chips & Pretzels', 12.5 / 30, 30)).toEqual({ size: 12.5 / 30, rotate: -90 });
  });

  it('a display table: its name across the middle — only once the name fits its width, on a table a text-height deep', () => {
    // 20 px per metre: 98 px of name, and 62.6 px the most it may take of a 2.9 m table
    expect(shelfTitle({ x: 0, y: 0, w: 2.9, h: 2.6, rot: 0 }, 'Melons & Citrus', 12.5 / 20, 20)).toBe('hidden');
    expect(shelfTitle({ x: 0, y: 0, w: 6, h: 2.6, rot: 0 }, 'Melons & Citrus', 12.5 / 20, 20)).toEqual({ size: 12.5 / 20, rotate: 0 });
    // only a name of a letter or two gets far enough for the table's text height to decide:
    // 6.6 px deep is under the 14.4 px a line of text needs
    expect(shelfTitle({ x: 0, y: 0, w: 0.12, h: 0.11, rot: 0 }, 'a', 12.5 / 60, 60)).toBe('hidden');
    expect(shelfTitle({ x: 0, y: 0, w: 0.3, h: 0.26, rot: 0 }, 'a', 12.5 / 60, 60)).toEqual({ size: 12.5 / 60, rotate: 0 });
    // (a shallow rect that is long is not a table: its name goes along it, as thin as the depth allows)
    const sliver = shelfTitle({ x: 0, y: 0, w: 6, h: 0.6, rot: 0 }, 'Melons & Citrus', 12.5 / 20, 20);
    expect((sliver as { size: number }).size * 20).toBeCloseTo(0.6 * 20 * 0.72, 5);
    // a little deeper than wide: still across
    expect(shelfTitle({ x: 0, y: 0, w: 2.6, h: 2.9, rot: 0 }, 'Melons & Citrus', 12.5 / 60, 60)).toEqual({ size: 12.5 / 60, rotate: 0 });
  });

  it('a display table’s name is turned upright on the map — written the other way round only while it would be upside down', () => {
    const table = (rot: number) => shelfTitle({ x: 0, y: 0, w: 2.6, h: 2.9, rot }, 'Melons & Citrus', 12.5 / 60, 60);
    expect(table(180)).toEqual({ size: 12.5 / 60, rotate: 180 });
    expect(table(91)).toEqual({ size: 12.5 / 60, rotate: 180 });
    expect(table(269)).toEqual({ size: 12.5 / 60, rotate: 180 });
    // exactly on its side it is not upside down: left as it stands
    expect(table(90)).toEqual({ size: 12.5 / 60, rotate: 0 });
    expect(table(270)).toEqual({ size: 12.5 / 60, rotate: 0 });
    expect(table(-90)).toEqual({ size: 12.5 / 60, rotate: 0 });
  });
});

describe('acrossMiddle — does a box-like fixture’s name fit across it?', () => {
  const melons = 'Melons & Citrus'; // 14 characters
  const fs = 12.5 / 20;

  it('needs the rect deep enough for the name to be narrower than it is, and a text-height tall', () => {
    expect(acrossMiddle({ x: 0, y: 0, w: 6, h: 2.6, rot: 0 }, melons, fs)).toBe(true);
    expect(acrossMiddle({ x: 0, y: 0, w: 2, h: 2.6, rot: 0 }, melons, fs)).toBe(true); // the name takes 1.85 m of its 2 m width
    expect(acrossMiddle({ x: 0, y: 0, w: 1.8, h: 2.6, rot: 0 }, melons, fs)).toBe(false);
    // a strip: the name would be wider than the fixture however short
    expect(acrossMiddle({ x: 0, y: 0, w: 6, h: 0.2, rot: 0 }, melons, fs)).toBe(false);
  });

  it('is false under a text height, whatever the name', () => {
    expect(acrossMiddle({ x: 0, y: 0, w: 6, h: 0.7, rot: 0 }, 'Milk', fs)).toBe(false); // a short name would fit the width
    expect(acrossMiddle({ x: 0, y: 0, w: 6, h: 0.8, rot: 0 }, 'Milk', fs)).toBe(true);
  });

  it('an empty name needs only the text height; a rect with no depth is taken as a millimetre', () => {
    expect(acrossMiddle({ x: 0, y: 0, w: 0.01, h: 5, rot: 0 }, '', fs)).toBe(true);
    expect(acrossMiddle({ x: 0, y: 0, w: 0.01, h: 0.5, rot: 0 }, '', fs)).toBe(false);
    expect(acrossMiddle({ x: 0, y: 0, w: 100, h: 0, rot: 0 }, melons, fs)).toBe(false);
  });
});

describe('labelOptions — what a fixture’s name is drawn by', () => {
  const shelf = (meta: string): MapElement =>
    parseElement({ id: 'a', floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: JSON.stringify({ x: 0, y: 0, w: 2, h: 1, rot: 0 }), label: 'Milk', color: '', meta, z_index: 0 });

  it('is 12.5 px and shown unless the owner scaled or hid it', () => {
    expect(labelOptions(shelf('{}'))).toEqual({ px: 12.5, hidden: false });
    expect(labelOptions(shelf(''))).toEqual({ px: 12.5, hidden: false });
    expect(labelOptions(shelf('not json'))).toEqual({ px: 12.5, hidden: false });
    const scaled = labelOptions(shelf(JSON.stringify({ labelScale: 0.8, labelHidden: true })));
    expect(scaled.px).toBeCloseTo(10, 9);
    expect(scaled.hidden).toBe(true);
  });

  it('reads the scale as a number — one kept as text, by an older write, too — and anything else as the default; hidden only when exactly true', () => {
    const odd = labelOptions(shelf(JSON.stringify({ labelScale: 'wide', labelHidden: 1 })));
    expect(odd.px).toBeCloseTo(12.5, 9);
    expect(odd.hidden).toBe(false);
    expect(labelOptions(shelf(JSON.stringify({ labelScale: '1.6' }))).px).toBeCloseTo(20, 9);
    expect(labelOptions(shelf(JSON.stringify({ labelScale: 1.6 }))).px).toBeCloseTo(20, 9);
    expect(labelOptions(shelf(JSON.stringify({ labelScale: null }))).px).toBeCloseTo(12.5, 9);
  });
});

describe('overRect — does a line of text lie over a shelf as it stands?', () => {
  // (It is only ever asked with a padding — 6 px — and must stay so: with
  // none, a line that misses is walked in steps of zero.)

  it('a shelf square with the floor: its box is its footprint, grown by the padding', () => {
    const flat = overRect({ x: 0, y: 0, w: 10, h: 1, rot: 0 }, 0.1);
    expect(flat(2, 3, 0.5)).toBe(true);
    expect(flat(9.9, 12, 0.5)).toBe(true); // any part of the line over it
    expect(flat(2, 3, 2)).toBe(false);
    expect(flat(10.2, 12, 0.5)).toBe(false); // beside it: nothing of the line over it
    const grown = overRect({ x: 0, y: 0, w: 10, h: 1, rot: 0 }, 0.5);
    expect(grown(10.4, 10.6, 0.5)).toBe(true);
    expect(grown(10.6, 10.8, 0.5)).toBe(false);
    expect(grown(2, 3, 1.4)).toBe(true);
    expect(grown(2, 3, 1.6)).toBe(false);
  });

  it('a diagonal shelf: by its real line, not the box around it', () => {
    // from (4.9, 13.1) up to (15.1, 2.9): its box spans about 4.4..15.6 either way
    const diagonal = overRect({ x: 2.8, y: 7.35, w: 14.4, h: 1.3, rot: 315 }, 0.3);
    expect(diagonal(4.8, 5.2, 3.0)).toBe(false); // inside the box, nowhere near the shelf
    expect(diagonal(4.8, 5.2, 13.0)).toBe(true); // on the shelf, at its low corner
    expect(diagonal(15.0, 15.2, 3.0)).toBe(true); // …and at its high one
  });

  it('walks a long line along, so a shelf it crosses far along is still found', () => {
    const diagonal = overRect({ x: 2.8, y: 7.35, w: 14.4, h: 1.3, rot: 315 }, 0.3);
    expect(diagonal(4, 16, 8)).toBe(true); // across the shelf's middle, 6 m along the line
    expect(diagonal(0, 3, 2)).toBe(false); // a short line clear of it
  });
});

describe('pinTitleBox — the patch of map a group pin’s title covers', () => {
  const shelfEl = parseElement({
    id: 's', floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: JSON.stringify(run(10, 5, 8.5)), label: '', color: '', meta: '{}', z_index: 1,
  });

  it('is nothing without an anchor to write it at', () => {
    expect(pinTitleBox('loc1', null, { title: 'Chips', px: 13 }, 10)).toBeNull();
  });

  it('a pin on no shelf edge, or on a level one: a line above the pin, a little narrower than its glyphs', () => {
    // 'Milk' at 13 px is 2.9 m long at 10 px/m; the patch is 0.99 m tall (0.38 of the size, either way)
    const free = pinTitleBox('loc1', { x: 3, y: 4 }, { title: 'Milk', px: 13 }, 10)!;
    expect(free.id).toBe('loc1');
    expectBox(free, 3, 4 - 0.85 - 0.42, 3 - 1.456, 3 + 1.456, 4 - 0.85 - 0.42 - 0.494, 4 - 0.85 - 0.42 + 0.494);
    // on a shelf face that runs across the map: the same line, above the pin
    expectBox(
      pinTitleBox('loc1', { x: 3, y: 4, nx: 0, ny: -1, el: shelfEl }, { title: 'Milk', px: 13 }, 10)!,
      3, 4 - 0.85 - 0.42, 3 - 1.456, 3 + 1.456, 4 - 0.85 - 0.42 - 0.494, 4 - 0.85 - 0.42 + 0.494
    );
  });

  it('a pin on an upright face: the title runs along it, over the shelf’s depth, centred on the pin', () => {
    // 'Chips' at 13 px is 3.64 m along the run; the patch sits half the shelf's depth (0.65 m) in from the face
    expectBox(
      pinTitleBox('loc1', { x: 10, y: 5, nx: 1, ny: 0, el: shelfEl }, { title: 'Chips', px: 13 }, 10)!,
      10 - 0.325, 5, 10 - 0.325 - 0.494, 10 - 0.325 + 0.494, 5 - 1.82, 5 + 1.82
    );
    // with no shelf to take a depth from: on the face itself
    expectBox(pinTitleBox('loc1', { x: 10, y: 5, nx: 1, ny: 0 }, { title: 'Chips', px: 13 }, 10)!, 10, 5, 10 - 0.494, 10 + 0.494, 3.18, 6.82);
  });

  it('a face tilted 20° from upright is still upright; one tilted 60° is not', () => {
    const face = (deg: number) => ({ x: 10, y: 5, nx: Math.cos((deg * Math.PI) / 180), ny: Math.sin((deg * Math.PI) / 180), el: shelfEl });
    const tilted = pinTitleBox('loc1', face(20), { title: 'Chips', px: 13 }, 10)!;
    expect(tilted.y1 - tilted.y0).toBeCloseTo(3.64, 9); // along the run
    expect(tilted.x1 - tilted.x0).toBeCloseTo(0.988, 9);
    expect(tilted.cx).toBeCloseTo(10 - Math.cos((20 * Math.PI) / 180) * 0.325, 9); // in from the face, along its normal
    const oblique = pinTitleBox('loc1', face(60), { title: 'Chips', px: 13 }, 10)!;
    expect(oblique.y1 - oblique.y0).toBeCloseTo(0.988, 9); // across, above the pin
    expect(oblique.x1 - oblique.x0).toBeCloseTo(3.64, 9);
    expect(oblique.cx).toBe(10);
    expect(oblique.cy).toBeCloseTo(5 - 0.85 - 0.42, 9);
  });
});
