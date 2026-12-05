/**
 * The decisions of the upload pipeline (lib/image.ts) that need neither a
 * canvas nor a wasm module: which format to keep an image in, and whether an
 * image is flat enough to be worth tracing.
 */

/** The three formats an uploaded image can end up as. */
export type ImageFormat = 'avif' | 'svg' | 'webp';

const EXTENSION: Record<ImageFormat, string> = { avif: 'avif', svg: 'svg', webp: 'webp' };

export const FORMAT_TYPE: Record<ImageFormat, string> = {
  avif: 'image/avif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
};

// the numbers the pipeline is calibrated to

/** Longest side of an upload, in px — the limit uploads have always had. */
export const MAX_EDGE = 2048;

/** WebP quality: the setting every upload was encoded with before AVIF. */
export const WEBP_QUALITY = 0.85;

/**
 * AVIF quality 50 at encoder speed 10. Measured on four real 2048 px photos:
 * 161 KB against 417 KB for WebP q85 (−61%). Side by side with its source a
 * photo looks the same at display size and loses only a little fine texture
 * at 1:1; the same goes for 440 px product photos at 2x. Speed 10 is the
 * encoder's fastest and keeps an encode near the WebP one's time (~0.4 s for
 * a 2048 px photo).
 */
export const AVIF_QUALITY = 50;
export const AVIF_SPEED = 10;

/** 100 = a lossless alpha channel. The default (lossy) one softened the edges of cut-outs. */
export const AVIF_ALPHA_LOSSLESS = 100;

/**
 * Flat line art is traced from a copy this wide (px): a three-shape logo
 * traces to 1.8 KB from 2048 px and 1.4 KB from 1024 px, and looks the same.
 */
export const TRACE_WIDTH = 1024;

/**
 * vtracer's tracing options (the rest are its defaults): spline mode with
 * one-decimal coordinates and curves simplified by 1 px. The same four paths
 * as the source logo at a fraction of the path data.
 */
export const TRACE_OPTIONS = { mode: 'spline', pathPrecision: 1, simplify: 1 } as const;

/** The sample grid looks at at most this many px per side of an image. */
const FLAT_SAMPLE = 128;

/**
 * How few colours flat line art has: this many, after quantising every
 * channel to 5 bits, cover 98% of the sampled pixels. Measured on generated
 * logos and on real files: clean logos, icons and diagrams need 2–7, the
 * JPEG-compressed logos that are traced up to 10; the flattest of 452
 * product photos (a scanned engraving) needs 16, the real photos 300 or
 * more. A gentle gradient gets by with three — the slide test below is for
 * those.
 */
const FLAT_MAX_COLOURS = 10;

/**
 * How much grain flat line art tolerates: the share of sampled pixels whose
 * colour differs from the pixel next to them. A logo or a diagram sits below
 * 0.08 — only its edges count — and a page with light scan grain starts at
 * 0.32. Grain is what makes a trace slow and huge: the same logo with light
 * grain traces to 8 KB, with more of it to 155 KB in five times the time.
 */
const FLAT_MAX_GRAIN = 0.2;

/**
 * How far a line of the sample has to slide to be a gradient. Counting
 * colours alone lets a gentle one through — a logo on a background that
 * slides 42 levels has eight — but a gradient never steps: each sample is a
 * little off the last. A line that creeps that way, with no step as big as an
 * edge, until it is this many levels from where it started, is a gradient.
 */
const FLAT_MIN_DRIFT = 12;

/** A step between neighbouring samples bigger than this many levels is an edge; a slide is measured from the last one. */
const FLAT_EDGE_STEP = 8;

/**
 * How much of the sample may slide: at least this share of the rows, or of
 * the columns, and the image has a gradient. A logo on a background that
 * slides 42 levels has a third of them sliding; a JPEG-compressed logo that
 * gets this far a twelfth at most. (A logo with a soft drop shadow lands
 * just under, and is traced — without the shadow.)
 */
const FLAT_SLIDING_SHARE = 0.25;

// pixels

/** True when any pixel is not fully opaque. */
export function hasAlpha(rgba: ArrayLike<number>): boolean {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 255) return true;
  }
  return false;
}

const quantised = (rgba: ArrayLike<number>, p: number) => (rgba[p] >> 3) << 10 | (rgba[p + 1] >> 3) << 5 | (rgba[p + 2] >> 3);

/**
 * Is this opaque image flat line art — a logo, an icon, a simple diagram —
 * worth tracing to SVG? It looks at a grid of at most 128 px per side and
 * asks three things of it: that a handful of colours cover it (anti-aliased
 * edges and JPEG artefacts do not count against a logo), that it has no
 * grain, and that no sizeable part of it is a gradient. Photos, gradients,
 * scans with grain and most screenshots say no: a photo traced by mistake
 * costs seconds on a phone, so when in doubt this says no.
 */
export function looksFlatLineArt(rgba: ArrayLike<number>, width: number, height: number): boolean {
  if (width < 1 || height < 1) return false;
  const stride = Math.max(1, Math.ceil(Math.max(width, height) / FLAT_SAMPLE));
  const cols = Math.ceil(width / stride);
  const rows = Math.ceil(height / stride);
  const samples = cols * rows;
  // the mean colour of each sample's 2×2 block of pixels: a mean, so that
  // JPEG noise does not pass for a slide below
  const mean = new Uint8Array(samples * 3);
  // one counter per 5-bit colour
  const counts = new Uint32Array(32768);
  const used: number[] = [];
  let grain = 0;
  let k = 0;
  for (let y = 0; y < height; y += stride) {
    const below = Math.min(y + 1, height - 1) * width * 4;
    for (let x = 0; x < width; x += stride, k++) {
      const p = (y * width + x) * 4;
      // the block's other pixels: right, below, diagonally below — the edge
      // pixel again where the image ends
      const right = x + 1 < width ? 4 : 0;
      const p1 = p + right;
      const p2 = below + x * 4;
      const p3 = p2 + right;
      const colour = quantised(rgba, p);
      if (counts[colour]++ === 0) used.push(colour);
      // grain: the pixel is not the colour of the next one along, across or down
      if (colour !== quantised(rgba, p1) || colour !== quantised(rgba, p2)) grain++;
      for (let c = 0; c < 3; c++) mean[k * 3 + c] = (rgba[p + c] + rgba[p1 + c] + rgba[p2 + c] + rgba[p3 + c]) >> 2;
    }
  }
  // the leading colours, most frequent first: how many to cover 98% of the sample?
  used.sort((a, b) => counts[b] - counts[a]);
  let covered = 0;
  let colours = 0;
  for (const colour of used) {
    if (covered >= samples * 0.98) break;
    covered += counts[colour];
    colours++;
  }
  // gradients: how many rows, and how many columns, slide
  let slidingRows = 0;
  let slidingColumns = 0;
  for (let row = 0; row < rows; row++) if (slides((col) => row * cols + col, cols, mean)) slidingRows++;
  for (let col = 0; col < cols; col++) if (slides((row) => row * cols + col, rows, mean)) slidingColumns++;
  return colours <= FLAT_MAX_COLOURS
    && grain <= samples * FLAT_MAX_GRAIN
    && slidingRows < rows * FLAT_SLIDING_SHARE
    && slidingColumns < cols * FLAT_SLIDING_SHARE;
}

/**
 * Does this line of the sample slide — no step between neighbouring samples
 * as big as an edge, and yet at some point FLAT_MIN_DRIFT levels from the
 * last edge? `at(step)` is the sample `step` places along the line.
 */
function slides(at: (step: number) => number, steps: number, mean: Uint8Array): boolean {
  const drift = [0, 0, 0];
  let furthest = 0;
  for (let step = 1; step < steps; step++) {
    let edge = false;
    for (let c = 0; c < 3; c++) {
      const delta = mean[at(step) * 3 + c] - mean[at(step - 1) * 3 + c];
      if (Math.abs(delta) > FLAT_EDGE_STEP) edge = true;
      else drift[c] += delta;
    }
    if (edge) drift[0] = drift[1] = drift[2] = 0;
    else furthest = Math.max(furthest, Math.abs(drift[0]), Math.abs(drift[1]), Math.abs(drift[2]));
  }
  return furthest >= FLAT_MIN_DRIFT;
}

// the choice

/** One encoded version of an image, and what uploading it costs. */
export interface Candidate {
  format: ImageFormat;
  /** bytes */
  size: number;
}

/** Formats from best to worst at equal size: SVG keeps vectors, AVIF is the better codec. */
const PREFERENCE: Record<ImageFormat, number> = { svg: 0, avif: 1, webp: 2 };

/**
 * The candidate to upload: the smallest that beats the original file, a tie
 * going to the better format. null = keep the original.
 */
export function pickSmallest(candidates: Candidate[], originalSize: number): ImageFormat | null {
  let best: Candidate | null = null;
  for (const candidate of candidates) {
    if (candidate.size >= originalSize) continue;
    if (!best || candidate.size < best.size || (candidate.size === best.size && PREFERENCE[candidate.format] < PREFERENCE[best.format])) {
      best = candidate;
    }
  }
  return best ? best.format : null;
}

/** The upload's file name: the original's without its extension, plus the chosen format's. */
export function imageFileName(name: string, format: ImageFormat): string {
  return name.replace(/\.[^.]+$/, '') + '.' + EXTENSION[format];
}
