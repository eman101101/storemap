/**
 * A floor plan as a photo (B11). Someone who has only a photo of their plan —
 * on paper, on a screen — starts the map from it: the photo goes under the
 * grid and the shelves are drawn over it. Two things have to hold for that to
 * be worth doing.
 *
 * The photo is flat. A phone camera sees a sheet of paper as a trapezium, with
 * the desk round it, so the plan's four corners are put where they belong and
 * only what lies between them is kept, drawn as if looked at straight on.
 *
 * And the floor is the photo's shape. A plan stretched over a floor of another
 * shape puts every shelf drawn over it in the wrong place.
 *
 * Plain functions over points and pixels, so they are worked out without a
 * canvas; the drawing is the dialog's (components/editor/PlanPhotoModal.tsx).
 */

/** A point of the photo, in pixels from its top-left corner. */
export interface Point {
  x: number;
  y: number;
}

/** The plan's four corners in the photo: top-left, top-right, bottom-right, bottom-left — round it, the way it is read. */
export type Quad = [Point, Point, Point, Point];

/** The pixels of an image: RGBA, four to a pixel, rows from the top — what a canvas gives and takes. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** The widest and deepest a floor may be — the Worker keeps floors between 1 and 500 m a side. */
const MIN_METRES = 1;
const MAX_METRES = 500;

/**
 * The floor a photo makes: as wide as the one it goes under, and as deep as
 * the photo's shape says. To the ten centimetres, the grid the editor snaps
 * to; and where a limit is reached, both sides give so the shape survives.
 */
export function planFloorSize(widthM: number, pxW: number, pxH: number): { width_m: number; height_m: number } {
  let width = Math.min(MAX_METRES, Math.max(MIN_METRES, widthM || MIN_METRES));
  let height = (width * pxH) / pxW;
  if (height > MAX_METRES) { width *= MAX_METRES / height; height = MAX_METRES; }
  if (height < MIN_METRES) { width *= MIN_METRES / height; height = MIN_METRES; }
  return { width_m: round10(width), height_m: round10(height) };
}
const round10 = (m: number) => Math.round(m * 10) / 10;

/**
 * The corners to start from: the whole photo, a little in from its edges. A
 * sheet of paper photographed on a desk has desk at its edges, and a line
 * drawn on the paper has its width: `inset` is the share of each side.
 */
export function insetQuad(width: number, height: number, inset = 0.04): Quad {
  const dx = width * inset;
  const dy = height * inset;
  return [
    { x: dx, y: dy },
    { x: width - dx, y: dy },
    { x: width - dx, y: height - dy },
    { x: dx, y: height - dy },
  ];
}

/** The plan as its corners bound it, scaled by `k` — the photo's pixels are read at another size than it is shown. */
export function scaleQuad(quad: Quad, k: number): Quad {
  return quad.map((p) => ({ x: p.x * k, y: p.y * k })) as Quad;
}

const length = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

/**
 * What is wrong with four corners, if anything — said for the owner to read.
 * They have to bound a plan: a side too short to see is a slip of the finger,
 * and corners that cross would turn the plan inside out.
 */
export function quadProblem(quad: Quad, minSide = 24): string | null {
  const sides = [0, 1, 2, 3].map((i) => length(quad[i], quad[(i + 1) % 4]));
  if (Math.min(...sides) < minSide) return 'Bring the corners out to the edges of the plan — two of them are too close together.';
  // read round the plan, each turn is the same way (to the left on a screen, whose y runs down): a corner past its neighbour turns the other
  for (let i = 0; i < 4; i++) {
    const a = quad[i], b = quad[(i + 1) % 4], c = quad[(i + 2) % 4];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0) return 'The corners cross each other — put each one on the corner of the plan nearest to it.';
  }
  return null;
}

/**
 * How large the plan is in the photo's pixels, looked at straight on: its two
 * widths and its two heights averaged — a photo taken on the slant makes the
 * far side of the paper the shorter.
 */
export function straightenedSize(quad: Quad): { w: number; h: number } {
  return {
    w: (length(quad[0], quad[1]) + length(quad[3], quad[2])) / 2,
    h: (length(quad[0], quad[3]) + length(quad[1], quad[2])) / 2,
  };
}

/**
 * Where each point of the straightened plan is in the photo: a 3 × 3 matrix,
 * row by row, taking a point of the plan (x across `size`.w, y down `size`.h)
 * to the photo's pixels — divide the first two of the three it gives by the
 * third. The plan's corners go to the photo's, and the lines between them
 * stay lines: that is what straightens a photo taken on the slant.
 */
export function planToPhoto(quad: Quad, size: { w: number; h: number }): number[] {
  const at = [
    [[0, 0], quad[0]],
    [[size.w, 0], quad[1]],
    [[size.w, size.h], quad[2]],
    [[0, size.h], quad[3]],
  ] as const;
  // eight equations for the matrix's eight unknown terms (the ninth is 1): two for each corner
  const rows: number[][] = [];
  const rhs: number[] = [];
  for (const [[u, v], p] of at) {
    rows.push([u, v, 1, 0, 0, 0, -u * p.x, -v * p.x]);
    rhs.push(p.x);
    rows.push([0, 0, 0, u, v, 1, -u * p.y, -v * p.y]);
    rhs.push(p.y);
  }
  return solve(rows, rhs);
}

/** `n` equations in `n` unknowns, each gone to 1 on its own term: the unknowns, in order. */
function solve(rows: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const a = rows.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const by = a[col][col];
    if (!by) throw new Error('The corners of the plan do not bound anything');
    for (let c = col; c <= n; c++) a[col][c] /= by;
    for (let r = 0; r < n; r++) {
      const f = a[r][col];
      if (r === col || !f) continue;
      for (let c = col; c <= n; c++) a[r][c] -= f * a[col][c];
    }
  }
  return a.map((row) => row[n]);
}

/**
 * The plan alone, as it would look face-on: `src` is the photo's pixels and
 * `quad` the plan's corners in them. The answer is a new image, no more than
 * `maxEdge` pixels on its long side — what the upload keeps, so nothing is
 * worked out only to be thrown away. What lies outside the photo is left
 * see-through.
 */
export function straighten(src: Pixels, quad: Quad, maxEdge = 2048): Pixels {
  const plan = straightenedSize(quad);
  const by = Math.min(1, maxEdge / Math.max(plan.w, plan.h));
  const width = Math.max(1, Math.round(plan.w * by));
  const height = Math.max(1, Math.round(plan.h * by));
  const m = planToPhoto(quad, { w: width, h: height });
  const out = new Uint8ClampedArray(width * height * 4);
  const { data, width: sw, height: sh } = src;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // the middle of this pixel of the plan, in the photo
      const u = x + 0.5;
      const v = y + 0.5;
      const w = m[6] * u + m[7] * v + 1;
      const px = (m[0] * u + m[1] * v + m[2]) / w;
      const py = (m[3] * u + m[4] * v + m[5]) / w;
      const x0 = Math.floor(px - 0.5);
      const y0 = Math.floor(py - 0.5);
      const fx = px - 0.5 - x0;
      const fy = py - 0.5 - y0;
      // the four pixels round that point, each by how near it is: a pixel counts for its own see-through-ness too
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy <= 1; dy++) {
        const sy = y0 + dy;
        if (sy < 0 || sy >= sh) continue;
        for (let dx = 0; dx <= 1; dx++) {
          const sx = x0 + dx;
          if (sx < 0 || sx >= sw) continue;
          const share = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
          const at = (sy * sw + sx) * 4;
          const seen = share * (data[at + 3] / 255);
          r += data[at] * seen;
          g += data[at + 1] * seen;
          b += data[at + 2] * seen;
          a += seen;
        }
      }
      const to = (y * width + x) * 4;
      out[to] = a ? r / a : 0;
      out[to + 1] = a ? g / a : 0;
      out[to + 2] = a ? b / a : 0;
      out[to + 3] = Math.round(a * 255);
    }
  }
  return { width, height, data: out };
}
