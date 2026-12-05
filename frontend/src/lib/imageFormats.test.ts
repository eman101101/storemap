/** The upload pipeline's pure decisions (lib/imageFormats.ts): what counts as
 *  transparent, what counts as flat line art worth tracing, and which
 *  encoding wins. Every image here is synthetic pixels — no canvas, no wasm. */
import { describe, it, expect } from 'vitest';
import {
  AVIF_QUALITY, AVIF_SPEED, FORMAT_TYPE, MAX_EDGE, TRACE_OPTIONS, TRACE_WIDTH, WEBP_QUALITY,
  hasAlpha, imageFileName, looksFlatLineArt, pickSmallest,
} from './imageFormats';

type Rgba = [number, number, number, number?];

/** Deterministic noise: the same "photo" every run. */
function random(seed: number) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

/** w×h pixels, each from `at(x, y, w, h)`; alpha 255 unless given. */
function pixels(w: number, h: number, at: (x: number, y: number, w: number, h: number) => Rgba): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = at(x, y, w, h);
      const i = (y * w + x) * 4;
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = a;
    }
  }
  return out;
}

const WHITE: Rgba = [255, 255, 255];
const GREEN: Rgba = [31, 111, 67];
const YELLOW: Rgba = [244, 196, 48];
const mix = (a: Rgba, b: Rgba, t: number): Rgba => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
  255,
];

/** A logo: a green disc on white with a yellow wedge cut out of it. `feather` px of anti-aliasing on the disc's edge. */
function logo(w: number, h: number, feather = 0): Uint8ClampedArray {
  return pixels(w, h, (x, y) => {
    const dx = (x - w / 2) / (w * 0.4);
    const dy = (y - h / 2) / (h * 0.4);
    const t = Math.max(0, Math.min(1, Math.sqrt(dx * dx + dy * dy) - (1 - feather / (w * 0.4))) * (w * 0.4 / feather || 1));
    if (x > w * 0.3 && x < w * 0.7 && y > h * 0.55 && y < h * 0.7) return YELLOW;
    return t >= 1 ? WHITE : t > 0 ? mix(GREEN, WHITE, t) : GREEN;
  });
}

describe('hasAlpha', () => {
  it('is false for a fully opaque image and for no pixels at all', () => {
    expect(hasAlpha(pixels(8, 8, () => GREEN))).toBe(false);
    expect(hasAlpha(new Uint8ClampedArray(0))).toBe(false);
  });

  it('is true for one transparent pixel — a hard-edged cut-out', () => {
    expect(hasAlpha(pixels(8, 8, (x) => (x === 3 ? [31, 111, 67, 0] : GREEN)))).toBe(true);
  });

  it('is true for one nearly opaque pixel, as for a soft shadow', () => {
    expect(hasAlpha(pixels(8, 8, (x, y) => (x + y === 14 ? [0, 0, 0, 254] : GREEN)))).toBe(true);
    expect(hasAlpha(pixels(8, 8, (x) => [0, 0, 0, x * 36]))).toBe(true);
  });
});

describe('looksFlatLineArt', () => {
  it('says yes to a logo, at upload size and small', () => {
    expect(looksFlatLineArt(logo(2048, 2048), 2048, 2048)).toBe(true);
    expect(looksFlatLineArt(logo(64, 64), 64, 64)).toBe(true);
  });

  it('is not put off by anti-aliased edges', () => {
    expect(looksFlatLineArt(logo(512, 512, 2), 512, 512)).toBe(true);
  });

  it('counts the colours that matter, not every shade along an edge', () => {
    // ten equal stripes: all ten are needed, and ten is still flat
    const palette: Rgba[] = [[255, 0, 0], [0, 160, 0], [0, 0, 255], [250, 220, 0], [0, 200, 200], [200, 0, 200], [255, 128, 0], [128, 0, 255], [0, 255, 128], [128, 128, 128], [255, 255, 255], [0, 0, 0]];
    const stripes = (n: number) => pixels(400, 100, (x, _y, w) => palette[Math.floor((x / w) * n)]);
    expect(looksFlatLineArt(stripes(10), 400, 100)).toBe(true);
    expect(looksFlatLineArt(stripes(11), 400, 100)).toBe(false);
  });

  it('tolerates specks on up to 2% of the image, and no further', () => {
    const specks = (share: number) => {
      const rnd = random(7);
      return pixels(600, 600, (x, _y) => (rnd() < share ? [rnd() * 255, rnd() * 255, rnd() * 255] : x < 300 ? GREEN : WHITE));
    };
    expect(looksFlatLineArt(specks(0.01), 600, 600)).toBe(true);
    expect(looksFlatLineArt(specks(0.04), 600, 600)).toBe(false);
  });

  it('ignores noise that stays inside a colour: a colour is 8 levels wide', () => {
    const rnd = random(3);
    const centred = pixels(400, 400, (x) => {
      const n = rnd() * 2 - 1; // 36 ± 1 never leaves 32–39
      return x < 200 ? [36 + n, 116 + n, 68 + n] : WHITE;
    });
    expect(looksFlatLineArt(centred, 400, 400)).toBe(true);
  });

  it('says no to a gradient, even a two-colour one only a handful of colours wide', () => {
    expect(looksFlatLineArt(pixels(300, 300, (x, y, w, h) => [(x / w) * 255, (y / h) * 255, 128]), 300, 300)).toBe(false);
    expect(looksFlatLineArt(pixels(300, 300, (x, _y, w) => [31 + (x / w) * 80, 111, 67]), 300, 300)).toBe(false);
    expect(looksFlatLineArt(pixels(300, 300, (_x, y, _w, h) => [31, 111 + (y / h) * 80, 67]), 300, 300)).toBe(false);
  });

  it('says no to a logo standing on a sliding background, even one that slides only 42 levels', () => {
    const onSlide = (band: number) => pixels(600, 600, (x, y, w, h) => {
      if (Math.hypot(x - w / 2, y - h * 0.7) < 120) return GREEN;
      const level = 242 - (x / w) * 42;
      return y < h * band || band === 1 ? [level, level, level] : WHITE;
    });
    expect(looksFlatLineArt(onSlide(1), 600, 600)).toBe(false); // the whole background
    expect(looksFlatLineArt(onSlide(0.3), 600, 600)).toBe(false); // a band across the top
  });

  it('does not notice a slide narrower than its drift threshold — two colours are still flat', () => {
    expect(looksFlatLineArt(pixels(300, 300, (x, _y, w) => [240 + (x / w) * 10, 240, 240]), 300, 300)).toBe(true);
  });

  it('says no to photo-like noise', () => {
    const rnd = random(11);
    expect(looksFlatLineArt(pixels(440, 440, () => [rnd() * 256, rnd() * 256, rnd() * 256]), 440, 440)).toBe(false);
  });

  it('says no to a logo once scanned with grain, though its colours are the same few', () => {
    const rnd = random(5);
    const base = logo(1024, 1024);
    const scanned = Uint8ClampedArray.from(base, (v, i) => (i % 4 === 3 ? v : v + (rnd() - 0.5) * 40));
    expect(looksFlatLineArt(scanned, 1024, 1024)).toBe(false);
  });

  it('says no to a page of fine text: two colours, but nearly every pixel on an edge', () => {
    const paper = pixels(800, 600, (x, y) => (x % 8 < 2 || y % 8 < 2 ? [20, 20, 20] : WHITE));
    expect(looksFlatLineArt(paper, 800, 600)).toBe(false);
  });

  it('copes with an image one pixel wide or tall, and refuses an empty one', () => {
    expect(looksFlatLineArt(pixels(1, 64, (_x, y) => (y < 32 ? GREEN : WHITE)), 1, 64)).toBe(true);
    expect(looksFlatLineArt(pixels(64, 1, (x) => (x < 32 ? GREEN : WHITE)), 64, 1)).toBe(true);
    expect(looksFlatLineArt(new Uint8ClampedArray(0), 0, 0)).toBe(false);
  });
});

describe('pickSmallest', () => {
  it('takes the smallest encoding', () => {
    expect(pickSmallest([{ format: 'webp', size: 312_000 }, { format: 'avif', size: 102_000 }, { format: 'svg', size: 1400 }], 358_000)).toBe('svg');
    expect(pickSmallest([{ format: 'webp', size: 312_000 }, { format: 'avif', size: 102_000 }], 358_000)).toBe('avif');
  });

  it('prefers SVG, then AVIF, then WebP at equal size', () => {
    expect(pickSmallest([{ format: 'avif', size: 100 }, { format: 'webp', size: 100 }], 1000)).toBe('avif');
    expect(pickSmallest([{ format: 'webp', size: 100 }, { format: 'svg', size: 100 }], 1000)).toBe('svg');
    expect(pickSmallest([{ format: 'avif', size: 100 }, { format: 'svg', size: 100 }], 1000)).toBe('svg');
  });

  it('keeps the original when nothing is smaller than it — equal is not smaller', () => {
    expect(pickSmallest([{ format: 'avif', size: 100 }, { format: 'webp', size: 150 }], 100)).toBeNull();
    expect(pickSmallest([{ format: 'webp', size: 40 }], 100)).toBe('webp');
    expect(pickSmallest([], 100)).toBeNull();
  });
});

describe('imageFileName', () => {
  it('swaps the extension for the chosen format and keeps the rest of the name', () => {
    expect(imageFileName('photo.jpg', 'avif')).toBe('photo.avif');
    expect(imageFileName('logo.round 2.PNG', 'svg')).toBe('logo.round 2.svg');
    expect(imageFileName('camera', 'webp')).toBe('camera.webp');
    expect(imageFileName('.hidden', 'avif')).toBe('.avif');
  });
});

describe('the numbers the pipeline is calibrated to', () => {
  it('are the ones measured in imageFormats.ts', () => {
    expect([MAX_EDGE, WEBP_QUALITY, AVIF_QUALITY, AVIF_SPEED, TRACE_WIDTH]).toEqual([2048, 0.85, 50, 10, 1024]);
    expect(TRACE_OPTIONS).toEqual({ mode: 'spline', pathPrecision: 1, simplify: 1 });
    expect(FORMAT_TYPE).toEqual({ avif: 'image/avif', svg: 'image/svg+xml', webp: 'image/webp' });
  });
});
