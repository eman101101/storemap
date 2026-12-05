/**
 * Image bytes for a test that uploads one — the two types the browser
 * converts an upload to, built here rather than kept as binary fixtures in
 * the repo — and the reasons the routes give for refusing an image.
 */

/** A text string as the four bytes of a box's type, or of one of its brands. */
const four = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/** The head of an AVIF file, as an encoder writes it: a `ftyp` box (its length, `ftyp`, the `avif` brand, 0, the compatible brands `avif`, `mif1`, `miaf`), then an empty `free` box. */
export const AVIF = Uint8Array.from([
  0, 0, 0, 28, ...four('ftyp'), ...four('avif'), 0, 0, 0, 0, ...four('avif'), ...four('mif1'), ...four('miaf'),
  0, 0, 0, 8, ...four('free'),
]);

/** A JPEG's first bytes (its marker, then a JFIF header): an image, but of another type than it is declared. */
export const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, ...four('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1]);

/**
 * What a tracer (vtracer 1.0.0) writes for a flat drawing: the XML
 * declaration, a comment naming the generator, and one root whose paths each
 * carry an outline and a colour. It ends with a newline, as the tracer's does.
 */
export const LINE_ART = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Generator: visioncortex VTracer 1.0.0 -->
<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="512" height="512">
<path d="M0,0H10V10h-10Z" fill="#FF0000"/>
</svg>
`;
export const LINE_ART_BYTES = new TextEncoder().encode(LINE_ART);

/** An SVG of the same shape that is not line art: it carries a script. */
export const NOT_LINE_ART_BYTES = new TextEncoder().encode(
  '<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="512" height="512"><script>alert(1)</script></svg>'
);

/** What the image routes answer, each refusal with its reason. */
export const REFUSED = {
  types: 'Only PNG, JPEG, WebP, AVIF or SVG line-art images are accepted',
  mismatch: 'File content does not match its image type',
  svg: 'This SVG is not accepted: it may contain only simple paths (no scripts, links, styles or embedded images)',
};
