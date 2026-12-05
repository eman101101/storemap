/** compressImage with the two wasm encoders and the canvas stubbed (jsdom has
 *  no canvas and decodes no image): which format wins when, what gets
 *  uploaded, and what is never attempted. */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { compressImage } from './image';
import { encodeAvif } from './avifEncode';
import { traceToSvg } from './vtracer';
import { TRACE_OPTIONS } from './imageFormats';

vi.mock('./avifEncode', () => ({ encodeAvif: vi.fn() }));
vi.mock('./vtracer', () => ({ traceToSvg: vi.fn() }));

type Rgba = [number, number, number, number?];

/** What the stubbed canvas finds at each of its pixels. */
type Picture = (x: number, y: number, w: number, h: number) => Rgba;

const OPAQUE_RED: Rgba = [200, 30, 60];
const WHITE: Rgba = [255, 255, 255];
const CLEAR: Rgba = [0, 0, 0, 0];

/** Two flat colours: line art. */
const flat: Picture = (x, _y, w) => (x < w / 2 ? OPAQUE_RED : WHITE);
/** Thousands of colours: a photo. */
const photo: Picture = (x, y) => [(x * 7 + y * 3) % 256, (x * y) % 256, (x ^ y) % 256];
/** Line art with a transparent corner. */
const cutOut: Picture = (x, y, w, h) => (x > w / 2 && y > h / 2 ? CLEAR : x < w / 4 ? OPAQUE_RED : WHITE);
/** A photo with a transparent corner. */
const cutOutPhoto: Picture = (x, y, w, h) => (x > w / 2 && y > h / 2 ? CLEAR : photo(x, y, w, h));

let picture: Picture;
let source: { width: number; height: number };
let webpBytes: number | null;
let drawn: { w: number; h: number }[];
const closeBitmap = vi.fn();

const bytes = (n: number) => new Uint8Array(n);
/** A pixel for the canvas: alpha 255 unless the picture gives one. */
const pixel = (c: Rgba): [number, number, number, number] => [c[0], c[1], c[2], c[3] ?? 255];

function file(name: string, type: string, size = 1000) {
  return new File([bytes(size)], name, { type });
}

beforeEach(() => {
  picture = photo;
  source = { width: 300, height: 200 };
  webpBytes = 500;
  drawn = [];
  closeBitmap.mockReset();
  vi.mocked(encodeAvif).mockReset().mockResolvedValue(bytes(300));
  vi.mocked(traceToSvg).mockReset().mockResolvedValue('<svg/>');
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ ...source, close: closeBitmap })));
  // a canvas that "draws" by remembering the size, and whose pixels are the test's picture
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return {
      drawImage: (_source: unknown, _x: number, _y: number, w: number, h: number) => { drawn.push({ w, h }); },
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) data.set(pixel(picture(x, y, w, h)), (y * w + x) * 4);
        }
        return { data, width: w, height: h };
      },
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback, type?: string) {
    callback(type === 'image/webp' && webpBytes != null ? new Blob([bytes(webpBytes)], { type: 'image/webp' }) : null);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const upload = (f = file('photo.jpg', 'image/jpeg')) => compressImage(f);

describe('compressImage — which format wins', () => {
  it('keeps a photo as AVIF, the smallest, however small the file already was', async () => {
    const out = await upload(file('photo.jpg', 'image/jpeg', 400)); // under the old 600 KB "small enough" line
    expect(out).not.toBeNull();
    expect(out!.name).toBe('photo.avif');
    expect(out!.type).toBe('image/avif');
    expect(out!.size).toBe(300);
  });

  it('keeps flat line art as the traced SVG, and traces with the calibrated options', async () => {
    picture = flat;
    const out = await upload(file('logo.png', 'image/png'));
    expect(out!.name).toBe('logo.svg');
    expect(out!.type).toBe('image/svg+xml');
    expect(out!.size).toBe('<svg/>'.length);
    expect(traceToSvg).toHaveBeenCalledTimes(1);
    expect(traceToSvg).toHaveBeenCalledWith(expect.any(Uint8Array), 300, 200, TRACE_OPTIONS);
    expect(vi.mocked(traceToSvg).mock.calls[0][0]).toHaveLength(300 * 200 * 4);
  });

  it('traces a copy at most 1024 px wide, never the whole upload', async () => {
    picture = flat;
    source = { width: 4096, height: 2048 };
    await upload();
    expect(drawn).toEqual([{ w: 2048, h: 1024 }, { w: 1024, h: 512 }]);
    expect(traceToSvg).toHaveBeenCalledWith(expect.any(Uint8Array), 1024, 512, TRACE_OPTIONS);
    expect(vi.mocked(traceToSvg).mock.calls[0][0]).toHaveLength(1024 * 512 * 4);
  });

  it('falls back to WebP when the AVIF encoder is unavailable', async () => {
    vi.mocked(encodeAvif).mockResolvedValue(null);
    const out = await upload();
    expect(out!.name).toBe('photo.webp');
    expect(out!.type).toBe('image/webp');
    expect(out!.size).toBe(500);
  });

  it('keeps the original when nothing is smaller than it', async () => {
    expect(await upload(file('tiny.jpg', 'image/jpeg', 300))).toBeNull(); // AVIF 300, WebP 500
    picture = flat;
    expect(await upload(file('tiny.png', 'image/png', 6))).toBeNull(); // SVG 6, AVIF 300, WebP 500
  });

  it('keeps the original when every encoder fails', async () => {
    vi.mocked(encodeAvif).mockResolvedValue(null);
    webpBytes = null;
    expect(await upload()).toBeNull();
  });

  it('is not thrown off by a failed trace: the other formats still compete', async () => {
    picture = flat;
    vi.mocked(traceToSvg).mockRejectedValue(new Error('wasm could not be fetched'));
    const out = await upload();
    expect(out!.name).toBe('photo.avif');
  });

  it('names the upload after the original, extension swapped', async () => {
    vi.mocked(encodeAvif).mockResolvedValue(null);
    const out = await upload(file('shelf photo.v2.JPG', 'image/jpeg'));
    expect(out!.name).toBe('shelf photo.v2.webp');
  });
});

describe('compressImage — what it leaves alone', () => {
  it('returns null for a GIF and for a non-image, without decoding', async () => {
    expect(await upload(file('anim.gif', 'image/gif'))).toBeNull();
    expect(await upload(file('notes.pdf', 'application/pdf'))).toBeNull();
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it('returns null when the image cannot be decoded, or there is no canvas', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('The source image could not be decoded.'); }));
    expect(await upload()).toBeNull();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ ...source, close: closeBitmap })));
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    expect(await upload()).toBeNull();
  });
});

describe('compressImage — transparency', () => {
  it('encodes a transparent photo as AVIF with a lossless alpha channel', async () => {
    picture = cutOutPhoto;
    const out = await upload();
    expect(encodeAvif).toHaveBeenCalledWith(expect.objectContaining({ width: 300, height: 200 }), { qualityAlpha: 100 });
    expect(out!.name).toBe('photo.avif');
    expect(traceToSvg).not.toHaveBeenCalled();
  });

  it('never traces flat art with a transparent pixel in it', async () => {
    picture = cutOut;
    const out = await upload();
    expect(traceToSvg).not.toHaveBeenCalled();
    expect(encodeAvif).toHaveBeenCalledWith(expect.anything(), { qualityAlpha: 100 });
    expect(out!.name).toBe('photo.avif');
  });

  it('asks for no special alpha channel when the image is opaque', async () => {
    picture = flat;
    await upload();
    expect(encodeAvif).toHaveBeenCalledWith(expect.anything(), {});
  });
});

describe('compressImage — sizing', () => {
  it('shrinks to 2048 px on the longest side and releases the decoded bitmap', async () => {
    source = { width: 4000, height: 3000 };
    await upload();
    expect(drawn).toEqual([{ w: 2048, h: 1536 }]);
    expect(closeBitmap).toHaveBeenCalledTimes(1);
  });

  it('leaves a small image its size', async () => {
    await upload();
    expect(drawn).toEqual([{ w: 300, h: 200 }]);
  });
});

describe('compressImage — an SVG upload', () => {
  /** An <img> that has "loaded" its size the moment its url is set. */
  class LoadedImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 1000;
    naturalHeight = 500;
    set src(_url: string) {
      setTimeout(() => this.onload?.(), 0);
    }
  }
  const urls = { createObjectURL: vi.fn(() => 'blob:logo'), revokeObjectURL: vi.fn() };

  beforeEach(() => {
    vi.stubGlobal('Image', LoadedImage);
    Object.defineProperty(URL, 'createObjectURL', { value: urls.createObjectURL, configurable: true, writable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: urls.revokeObjectURL, configurable: true, writable: true });
    picture = flat;
  });

  it('is drawn through an <img>, not createImageBitmap', async () => {
    const out = await upload(file('logo.svg', 'image/svg+xml'));
    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(drawn).toEqual([{ w: 1000, h: 500 }]); // 1000 px wide: no tracing copy needed
    expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:logo');
    expect(out!.name).toBe('logo.svg');
    expect(out!.type).toBe('image/svg+xml');
  });

  it('is always converted: the server stores no other SVG than a tracer’s', async () => {
    // every encoding is bigger than the 8-byte original, and it is converted all the same
    expect(await upload(file('logo.svg', 'image/svg+xml', 8))).not.toBeNull();
  });

  it('is kept as it is when it cannot be drawn', async () => {
    vi.stubGlobal('Image', class extends LoadedImage {
      set src(_url: string) {
        setTimeout(() => this.onerror?.(), 0);
      }
    });
    expect(await upload(file('broken.svg', 'image/svg+xml'))).toBeNull();
  });
});
