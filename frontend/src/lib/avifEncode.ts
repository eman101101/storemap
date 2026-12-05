/**
 * AVIF encoding through @jsquash/avif, a wasm build of libavif (Apache-2.0).
 * No browser encodes AVIF from a canvas (Chrome's toBlob('image/avif') hands
 * back a PNG), so the encoder is wasm: its module and a 3.5 MB .wasm are
 * fetched the first time an image is encoded, never with the bundle — hence
 * the dynamic import. (Serving it that way in a dev server takes
 * `optimizeDeps.exclude` in vite.config.ts; the library finds its wasm itself.)
 * null = the encoder could not be loaded, or refused the image; the caller
 * still has its other formats.
 */
import { AVIF_QUALITY, AVIF_SPEED } from './imageFormats';

type EncoderModule = typeof import('@jsquash/avif/encode.js');

let encoder: Promise<EncoderModule['default']> | null = null;

/** The encode function, its wasm module initialised once. A failed load is forgotten, so that the next image tries again. */
function load(): Promise<EncoderModule['default']> {
  if (!encoder) {
    encoder = import('@jsquash/avif/encode.js')
      .then(async (module) => {
        // initialise here rather than leave it to encode(): encode() keeps a
        // failed initialisation for good, this way the next image retries it
        await module.init();
        return module.default;
      })
      .catch((err: unknown) => {
        encoder = null;
        throw err;
      });
  }
  return encoder;
}

/** Encode an image at the pipeline's quality (imageFormats.ts). `qualityAlpha` is passed for a transparent image. */
export async function encodeAvif(imageData: ImageData, opts: { qualityAlpha?: number } = {}): Promise<Uint8Array | null> {
  try {
    const encode = await load();
    return new Uint8Array(await encode(imageData, { quality: AVIF_QUALITY, speed: AVIF_SPEED, ...opts }));
  } catch {
    return null;
  }
}
