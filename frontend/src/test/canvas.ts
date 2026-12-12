/**
 * What a page needs to work on a picture, where there is none: jsdom has no
 * canvas, no address for a file, and never loads an image. These stand in for
 * the three — for code that reads a photo and writes one back (the upload
 * pipeline in lib/image.ts, the straightening in components/editor/PlanPhotoModal.tsx).
 *
 *     const canvas = fakeCanvas();      // in beforeEach
 *     canvas.picture((x, y) => [255, 0, 0, 255]);
 *     … canvas.painted                 // each picture written back, in order
 *     canvas.restore();                // in afterEach
 *
 * An image "drawn" is one picture for the whole of wherever it is drawn, a
 * pixel for a place in the canvas. What is put back is kept as it was put.
 */
import { vi } from 'vitest';
import { fireEvent } from '@testing-library/react';

/** RGBA, four to a pixel, rows from the top. */
type Rgba = [number, number, number, number];

export interface Painted {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export function fakeCanvas() {
  const pixels = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  const painted: Painted[] = [];
  let picture: (x: number, y: number) => Rgba = () => [0, 0, 0, 255];

  /** The canvas's pixels, as many as its size says (a new size starts blank). */
  const buffer = (canvas: HTMLCanvasElement) => {
    let data = pixels.get(canvas);
    if (!data || data.length !== canvas.width * canvas.height * 4) {
      data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
      pixels.set(canvas, data);
    }
    return data;
  };
  const context = (canvas: HTMLCanvasElement): CanvasRenderingContext2D =>
    ({
      drawImage: (_image: unknown, x: number, y: number, w = canvas.width, h = canvas.height) => {
        const data = buffer(canvas);
        for (let row = 0; row < h; row++) {
          for (let col = 0; col < w; col++) {
            const px = x + col;
            const py = y + row;
            if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) continue;
            data.set(picture(px, py), (py * canvas.width + px) * 4);
          }
        }
      },
      getImageData: (x: number, y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4);
        const from = buffer(canvas);
        for (let row = 0; row < h; row++) {
          const start = ((y + row) * canvas.width + x) * 4;
          data.set(from.subarray(start, start + w * 4), row * w * 4);
        }
        return { data, width: w, height: h };
      },
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData: (image: ImageData, x: number, y: number) => {
        const onto = buffer(canvas);
        for (let row = 0; row < image.height; row++) {
          const start = ((y + row) * canvas.width + x) * 4;
          onto.set(image.data.subarray(row * image.width * 4, (row + 1) * image.width * 4), start);
        }
        painted.push({ width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) });
      },
    }) as unknown as CanvasRenderingContext2D;

  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string
  ) {
    return kind === '2d' ? context(this) : null;
  } as HTMLCanvasElement['getContext']);
  // the canvas's pixels, as a file of the type asked for
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type?: string
  ) {
    callback(new Blob([new Uint8Array(buffer(this))], { type: type ?? 'image/png' }));
  });

  return {
    painted,
    /** What any image drawn onto a canvas is, a pixel for a place in the canvas. */
    picture: (at: (x: number, y: number) => Rgba) => { picture = at; },
    restore: () => { getContext.mockRestore(); toBlob.mockRestore(); },
  };
}

/**
 * An address for every file the page asks one for: `made` holds each, in
 * order, and `gone` each one let go.
 */
export function fileAddresses() {
  const made: string[] = [];
  const gone: string[] = [];
  const address = (file: Blob) => {
    const url = `blob:${file.type.split('/')[1]}-${made.length}`;
    made.push(url);
    return url;
  };
  Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(address), configurable: true, writable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn((url: string) => gone.push(url)), configurable: true, writable: true });
  return { made, gone };
}

/**
 * The photo an `<img>` shows as the browser would have it: `width` × `height`
 * pixels, and loaded. Returns the element, for what reads it back.
 */
export function loadPhoto(img: HTMLImageElement, width: number, height: number) {
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
  fireEvent.load(img);
  return img;
}

/** A picture file, as a file input hands one over. */
export function photoFile(name = 'plan.jpg', type = 'image/jpeg') {
  return new File([new Uint8Array([137, 80, 78, 71])], name, { type });
}
