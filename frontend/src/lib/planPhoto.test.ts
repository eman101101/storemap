/** A floor plan as a photo: the floor it makes, and straightening it to its
 *  four corners — worked out on pixels made here, with no canvas. */
import { describe, expect, it } from 'vitest';
import { insetQuad, planFloorSize, planToPhoto, quadProblem, scaleQuad, straighten, straightenedSize, type Pixels, type Quad } from './planPhoto';

/** A photo `w` × `h`, each pixel painted by `at`. */
function photo(w: number, h: number, at: (x: number, y: number) => [number, number, number]): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = at(x, y);
      data.set([r, g, b, 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}
const RED: [number, number, number] = [255, 0, 0];
const BLUE: [number, number, number] = [0, 0, 255];
const pixel = (img: Pixels, x: number, y: number) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));
/** The plan's corners as a rectangle of the photo. */
const rect = (x0: number, y0: number, x1: number, y1: number): Quad => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];
/** What the matrix makes of a point of the plan: its third term divided out. */
const at = (m: number[], x: number, y: number) => {
  const w = m[6] * x + m[7] * y + 1;
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
};
const close = (got: number[], want: number[]) => got.forEach((n, i) => expect(n).toBeCloseTo(want[i], 6));

describe('the floor a photo makes', () => {
  it('is as wide as the floor it goes under, and as deep as the photo is', () => {
    expect(planFloorSize(24, 1600, 1200)).toEqual({ width_m: 24, height_m: 18 });
  });

  it('a photo deeper than it is wide makes a floor that is too', () => {
    expect(planFloorSize(24, 1200, 1600)).toEqual({ width_m: 24, height_m: 32 });
  });

  it('is measured to the ten centimetres — the grid the editor snaps to', () => {
    expect(planFloorSize(24, 1600, 1000)).toEqual({ width_m: 24, height_m: 15 });
    expect(planFloorSize(10, 1600, 905)).toEqual({ width_m: 10, height_m: 5.7 });
  });

  it('where a limit is reached, both sides give and the shape survives', () => {
    // 500 m wide and three times as deep is past the 500 m a floor may be: the width comes down with it
    expect(planFloorSize(500, 1000, 3000)).toEqual({ width_m: 166.7, height_m: 500 });
    // no width worth the name: the floor is the smallest there is, still in the photo's shape
    expect(planFloorSize(0, 1600, 1200)).toEqual({ width_m: 1.3, height_m: 1 });
  });
});

describe('where the corners start, and what is wrong with them', () => {
  it('the whole photo, a little in from its edges', () => {
    expect(insetQuad(1000, 500)).toEqual(rect(40, 20, 960, 480));
  });

  it('nothing is wrong with four corners that bound a plan', () => {
    expect(quadProblem(rect(10, 10, 90, 90))).toBeNull();
    // taken on the slant: the far side shorter, still the plan
    expect(quadProblem([{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 80, y: 90 }, { x: 20, y: 90 }])).toBeNull();
  });

  it('two corners together are a slip of the finger', () => {
    expect(quadProblem(rect(10, 10, 90, 25))).toMatch(/too close/);
  });

  it('corners that cross would turn the plan inside out', () => {
    const [tl, tr, br, bl] = rect(10, 10, 90, 90);
    expect(quadProblem([tl, bl, br, tr])).toMatch(/cross/);
    // one corner pushed in past the line of its neighbours
    expect(quadProblem([{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 30, y: 30 }, { x: 20, y: 90 }])).toMatch(/cross/);
  });
});

describe('the plan looked at straight on', () => {
  it('is as large as its two widths and its two heights say, averaged', () => {
    expect(straightenedSize(rect(0, 0, 40, 20))).toEqual({ w: 40, h: 20 });
    // 80 wide along the top, 60 along the bottom
    expect(straightenedSize([{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 80, y: 90 }, { x: 20, y: 90 }]).w).toBeCloseTo(70);
  });

  it('a plan that is the whole photo is where it was: every point maps to itself', () => {
    const m = planToPhoto(rect(0, 0, 1600, 1200), { w: 1600, h: 1200 });
    close(at(m, 0, 0), [0, 0]);
    close(at(m, 1600, 1200), [1600, 1200]);
    close(at(m, 400.5, 711.25), [400.5, 711.25]);
  });

  it("the plan's corners go to the photo's", () => {
    const quad: Quad = [{ x: 10, y: 12 }, { x: 130, y: 8 }, { x: 125, y: 98 }, { x: 6, y: 104 }];
    const m = planToPhoto(quad, { w: 120, h: 90 });
    close(at(m, 0, 0), [10, 12]);
    close(at(m, 120, 0), [130, 8]);
    close(at(m, 120, 90), [125, 98]);
    close(at(m, 0, 90), [6, 104]);
  });

  it('a rectangle put elsewhere is a shift and a stretch: its middle is the middle', () => {
    const m = planToPhoto(rect(20, 10, 220, 110), { w: 100, h: 50 });
    close(at(m, 50, 25), [120, 60]);
    close(at(m, 25, 0), [70, 10]);
  });
});

describe('straightening a photo to its plan', () => {
  it('a plan that is the whole photo comes out as it went in', () => {
    const src = photo(8, 6, (x, y) => [x * 30, y * 40, 255 - x * 20]);
    const out = straighten(src, insetQuad(8, 6, 0));
    expect([out.width, out.height]).toEqual([8, 6]);
    expect(Array.from(out.data)).toEqual(Array.from(src.data));
  });

  it('only what lies between the corners is kept', () => {
    const src = photo(20, 10, (x) => (x < 10 ? RED : BLUE));
    const out = straighten(src, rect(0, 0, 10, 10));
    expect([out.width, out.height]).toEqual([10, 10]);
    expect(pixel(out, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(out, 9, 9)).toEqual([255, 0, 0, 255]);
  });

  it('is no larger than it will be kept', () => {
    const src = photo(3000, 1000, () => RED);
    const out = straighten(src, insetQuad(3000, 1000, 0), 2048);
    expect([out.width, out.height]).toEqual([2048, 683]);
  });

  it("a photo taken on the slant is drawn as it is: what was the plan's left half is the plan's left half", () => {
    // narrower along the bottom, the way a page looks from above its top edge
    const slant: Quad = [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 80, y: 90 }, { x: 20, y: 90 }];
    const out = straighten(photo(100, 100, (x) => (x < 50 ? RED : BLUE)), slant);
    expect([out.width, out.height]).toEqual([70, 81]);
    expect(pixel(out, 5, 40)).toEqual([255, 0, 0, 255]);
    expect(pixel(out, 64, 40)).toEqual([0, 0, 255, 255]);
    expect(pixel(out, 5, 5)).toEqual([255, 0, 0, 255]);
    // the plan's middle, at x = 35: the pixel before it is red and the one after blue —
    // a hair of each other's colour at the edge, as a boundary drawn between pixels has
    const [r1, , b1] = pixel(out, 34, 40);
    const [r2, , b2] = pixel(out, 35, 40);
    expect(r1).toBeGreaterThan(240);
    expect(b1).toBeLessThan(20);
    expect(b2).toBeGreaterThan(240);
    expect(r2).toBeLessThan(20);
  });

  it('reads the corners at the size the pixels are: a photo shown small is straightened the same', () => {
    const src = photo(200, 100, (x) => (x < 100 ? RED : BLUE));
    // the photo's right half, as drawn at half its size
    const out = straighten(src, scaleQuad(rect(50, 0, 100, 50), 2));
    expect([out.width, out.height]).toEqual([100, 100]);
    expect(pixel(out, 50, 50)).toEqual([0, 0, 255, 255]);
  });

  it('what lies outside the photo is left see-through', () => {
    const out = straighten(photo(10, 10, () => RED), rect(-5, 0, 5, 10));
    expect(pixel(out, 0, 0)[3]).toBe(0);
    expect(pixel(out, 9, 9)).toEqual([255, 0, 0, 255]);
  });
});
