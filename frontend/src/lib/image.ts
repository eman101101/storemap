/**
 * Client-side image conversion shared by every upload path: an image is
 * shrunk to at most MAX_EDGE px and uploaded in whichever of three formats
 * encodes it smallest (imageFormats.ts) — AVIF, an SVG traced from flat line
 * art, or WebP.
 */
import { encodeAvif } from './avifEncode';
import {
  AVIF_ALPHA_LOSSLESS, FORMAT_TYPE, MAX_EDGE, TRACE_OPTIONS, TRACE_WIDTH, WEBP_QUALITY,
  hasAlpha, imageFileName, looksFlatLineArt, pickSmallest,
} from './imageFormats';
import type { Candidate, ImageFormat } from './imageFormats';

/**
 * Shrink an image to ≤2048 px and keep it in the smallest format it encodes
 * to; null = keep original.
 */
export async function compressImage(file: File): Promise<File | null> {
  if (!file.type.startsWith('image/')) return null;
  if (file.type === 'image/gif') return null;
  try {
    const raster = await rasterise(file);
    if (!raster) return null;
    const { canvas, image } = raster;
    const transparent = hasAlpha(image.data);
    // each starts as soon as it can, and is awaited below in turn: the wasm
    // files download while the canvas is still encoding WebP
    const encodings: [ImageFormat, Promise<Blob | null>][] = [
      ['avif', encodeAvif(image, transparent ? { qualityAlpha: AVIF_ALPHA_LOSSLESS } : {})
        .then((bytes) => (bytes ? new Blob([bytes], { type: FORMAT_TYPE.avif }) : null))],
      // only opaque images are traced: vtracer mis-colours some shapes in a transparent one
      ['svg', !transparent && looksFlatLineArt(image.data, image.width, image.height) ? tracedSvg(canvas, image) : Promise.resolve(null)],
      ['webp', canvasBlob(canvas, 'image/webp', WEBP_QUALITY)],
    ];
    const candidates: (Candidate & { blob: Blob })[] = [];
    for (const [format, encoded] of encodings) {
      const blob = await encoded;
      if (blob) candidates.push({ format, size: blob.size, blob });
    }
    // the bar to beat is the original file — unless it is an SVG: the server
    // stores only a tracer's SVG, so one is always converted
    const format = pickSmallest(candidates, file.type === 'image/svg+xml' ? Infinity : file.size);
    const chosen = candidates.find((candidate) => candidate.format === format);
    return chosen ? new File([chosen.blob], imageFileName(file.name, chosen.format), { type: FORMAT_TYPE[chosen.format] }) : null;
  } catch {
    return null;
  }
}

/**
 * The image drawn on a canvas at most MAX_EDGE px on its longest side, and
 * its pixels. null = no canvas, or the image could not be decoded or drawn.
 */
async function rasterise(file: File): Promise<{ canvas: HTMLCanvasElement; image: ImageData } | null> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  let width: number;
  let height: number;
  let draw: () => void;
  if (file.type === 'image/svg+xml') {
    // not a bitmap: through an <img>, which gives the SVG its intrinsic size
    const img = await loadSvg(file);
    width = img.naturalWidth;
    height = img.naturalHeight;
    draw = () => ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  } else {
    const bitmap = await createImageBitmap(file);
    width = bitmap.width;
    height = bitmap.height;
    draw = () => {
      try {
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      } finally {
        bitmap.close();
      }
    };
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  draw();
  return { canvas, image: ctx.getImageData(0, 0, canvas.width, canvas.height) };
}

function loadSvg(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode the SVG'));
    };
    img.src = url;
  });
}

/**
 * Flat line art as vtracer's SVG, traced from a copy at most TRACE_WIDTH px
 * wide. null = tracing is unavailable or failed.
 */
async function tracedSvg(canvas: HTMLCanvasElement, image: ImageData): Promise<Blob | null> {
  try {
    let width = image.width;
    let height = image.height;
    let data = image.data;
    const scale = Math.min(1, TRACE_WIDTH / width);
    if (scale < 1) {
      const copy = document.createElement('canvas');
      copy.width = width = Math.round(width * scale);
      copy.height = height = Math.round(height * scale);
      const ctx = copy.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(canvas, 0, 0, copy.width, copy.height);
      data = ctx.getImageData(0, 0, copy.width, copy.height).data;
    }
    const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    // the tracer's glue comes with its wasm, on the first trace there is
    const { traceToSvg } = await import('./vtracer');
    const svg = await traceToSvg(rgba, width, height, TRACE_OPTIONS);
    return new Blob([svg], { type: FORMAT_TYPE.svg });
  } catch {
    return null;
  }
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}
