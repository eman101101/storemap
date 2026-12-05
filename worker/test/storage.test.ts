/**
 * The image gate (detectImage in src/storage.ts) for the two types the
 * browser converts an upload to. An AVIF is known by its `ftyp` box; SVG line
 * art can only be known by scanning the whole file — and anything in it that
 * is not a traced path is refused, along with the file.
 */
import { describe, it, expect } from 'vitest';
import { detectImage, isSvgLineArt, MAX_SVG_BYTES } from '../src/storage';
import { LINE_ART } from './helpers/images';

const enc = (s: string) => new TextEncoder().encode(s);
/** A text string as the four bytes of a box's type, or of one of its brands. */
const four = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/* ---- AVIF ---- */

/**
 * The head of an AVIF-shaped file, as an encoder writes it: a `ftyp` box
 * holding `major` and its `compatible` brands, then an empty `free` box.
 * `size` is the length the box claims for itself (its real one unless given),
 * and `length` the file's.
 */
function ftyp(major: string, compatible: string[] = [], { size, length = 36, type = 'ftyp' }: { size?: number; length?: number; type?: string } = {}) {
  const box = size ?? 16 + 4 * compatible.length;
  const b = new Uint8Array(length);
  b.set([box >>> 24, (box >>> 16) & 255, (box >>> 8) & 255, box & 255]);
  b.set(four(type), 4);
  b.set(four(major), 8);
  compatible.forEach((brand, k) => b.set(four(brand), 16 + 4 * k));
  if (length >= 36) b.set([0, 0, 0, 8, ...four('free')], 28);
  return b;
}

const AVIF = { type: 'image/avif', ext: '.avif' };
const SVG = { type: 'image/svg+xml', ext: '.svg' };

describe('an AVIF', () => {
  it('is known by its ftyp box: the avif brand as its major one, or once among its compatible ones', () => {
    expect(detectImage(ftyp('avif', ['avif', 'mif1', 'miaf']))).toEqual(AVIF); // as libavif writes it
    expect(detectImage(ftyp('avif'))).toEqual(AVIF); // the major brand alone is enough
    expect(detectImage(ftyp('mif1', ['mif1', 'avif']))).toEqual(AVIF);
    expect(detectImage(ftyp('avis', ['avis']))).toEqual(AVIF); // an AVIF sequence
    expect(detectImage(ftyp('mif1', ['mif1', 'avis', 'miaf']))).toEqual(AVIF);
  });

  it('is not a HEIC, another ISO-BMFF file, or a file too short for what its box claims', () => {
    const outside = ftyp('mif1', ['mif1']);
    outside.set(four('avif'), 20); // where the box, 20 bytes long, has already ended
    const notAvif: [string, Uint8Array][] = [
      ['a HEIF image: mif1 and miaf, and no avif brand', ftyp('mif1', ['mif1', 'miaf'])],
      ['a HEIC', ftyp('heic', ['mif1', 'heic'])],
      ['another ISO-BMFF file', ftyp('mp42', ['isom', 'mp42'])],
      ['a brand one letter off', ftyp('av1f', ['mif1', 'miaf'])],
      ['avif past the end of its box', outside],
      ['under 32 bytes', ftyp('avif', ['avif', 'mif1', 'miaf'], { length: 28 })],
      ['a box shorter than 16 bytes', ftyp('avif', [], { size: 12 })],
      ['a box longer than the file: cut off inside it', ftyp('avif', ['avif'], { size: 4096 })],
      ['no ftyp box', ftyp('avif', ['avif'], { type: 'moov' })],
    ];
    for (const [what, bytes] of notAvif) expect(detectImage(bytes), what).toBeNull();
  });
});

/* ---- SVG line art ---- */

const ROOT = '<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="512" height="512">';
const PATH = '<path d="M0,0H10V10h-10Z" fill="#FF0000"/>';
/** A root around `body`, closed. */
const doc = (body: string, root = ROOT) => `${root}${body}</svg>`;
/** The gate on a file of text. */
const svg = (s: string) => detectImage(enc(s));
/** The root with one of its attributes replaced. */
const rootWith = (from: string, to: string) => ROOT.replace(from, to);

describe('SVG line art', () => {
  it('is what a tracer emits: a declaration, a comment, and one root of outlined, filled paths', () => {
    expect(svg(LINE_ART)).toEqual(SVG);
    expect(svg(doc(PATH))).toEqual(SVG); // with neither the declaration nor the comment
    expect(svg(`<?xml version="1.0" encoding="UTF-8"?>\n${doc(PATH)}`)).toEqual(SVG); // the declaration alone
    expect(svg(`<?xml version="1.0"?>${doc(PATH)}`)).toEqual(SVG); // it need not name the encoding
    expect(svg(`<!-- Generator: VTracer 1.0.0 -->\n${doc(PATH)}`)).toEqual(SVG); // the comment alone
    expect(svg(doc(`${PATH}\n${PATH}`))).toEqual(SVG);
  });

  it('takes a viewBox, either way of closing a path, and whitespace and comments between elements', () => {
    expect(svg(doc(PATH, `${ROOT.slice(0, -1)} viewBox="0 0 512 512">`))).toEqual(SVG);
    expect(svg(doc(PATH, `${ROOT.slice(0, -1)} viewBox="-10 -10, 520,520">`))).toEqual(SVG);
    expect(svg(doc('\n  <!-- under the logo -->\n' + PATH + '\n\n' + PATH + '\n'))).toEqual(SVG);
    // `<path …></path>` stands where `<path …/>` does; whitespace is free inside a tag
    expect(svg(doc('<path d="M0 0 L10 10" fill="#fff"></path>\n<path\n  d = "M0 0 L10 10"\n  fill = "#fff" />\n'))).toEqual(SVG);
    expect(svg(doc(''))).toEqual(SVG); // nothing traced: a root with no path at all
  });

  it('is still line art with whitespace at its end, and in the short forms the refusals below are built on', () => {
    // every refused file below is one of these with a single thing added or broken
    for (const base of [
      doc('<path d="M0 0" fill="#fff"/>'),
      doc('<path d="M0 0" fill="#fff"></path>'),
      `<?xml version="1.0"?>${doc('')}`,
      `<!-- c -->${doc('')}`,
      `${ROOT.slice(0, -1)} viewBox="0 0 512 512">${PATH}</svg>`,
    ]) {
      expect(svg(base), base).toEqual(SVG);
      expect(svg(`${base}\n`), base).toEqual(SVG); // and with the newline a tracer ends on
    }
  });

  it('lets into a path exactly its commands and its numbers — every other character, refused', () => {
    const lineArt = 'MmLlHhVvCcSsQqTtAaZz0123456789eE+-,. \t\r\n';
    for (let c = 0; c < 128; c++) {
      const ch = String.fromCharCode(c);
      if (ch === '"' || ch === '&') continue; // one ends the value, the other is refused file-wide (below)
      expect(isSvgLineArt(enc(doc(`<path d="M0${ch}1" fill="#fff"/>`))), `d holding ${JSON.stringify(ch)}`).toBe(lineArt.includes(ch));
    }
    for (const ch of ['\u00a0', '\u00e9', '\u2028', '\ufffd']) {
      expect(isSvgLineArt(enc(doc(`<path d="M0${ch}1" fill="#fff"/>`))), `d holding ${JSON.stringify(ch)}`).toBe(false);
    }
  });

  it('takes a leading BOM — one — and the declaration is still the first thing in the file', () => {
    const bom = [0xef, 0xbb, 0xbf];
    expect(detectImage(Uint8Array.from([...bom, ...enc(LINE_ART)]))).toEqual(SVG);
    expect(detectImage(Uint8Array.from([...bom, ...enc(doc(PATH))]))).toEqual(SVG);
    // a second one is a character of its own, and no whitespace
    expect(detectImage(Uint8Array.from([...bom, ...bom, ...enc(doc(PATH))]))).toBeNull();
  });

  /* Each is the shape of one thing line art may not hold. A name is not
   * looked up anywhere: what is not on the root's or a path's own short list
   * ends the scan. */
  const refused: [string, string][] = [
    // another element, in the root or around it
    ['<script>', doc('<script>alert(1)</script>')],
    ['<style>', doc('<style>@import url(https://evil.example)</style>')],
    ['<foreignObject>', doc('<foreignObject><body xmlns="http://www.w3.org/1999/xhtml">hi</body></foreignObject>')],
    ['<animate>', doc(`${PATH}<animate attributeName="href" to="javascript:alert(1)"/>`)],
    ['<use>', doc('<use href="#a"/>')],
    ['<image>', doc('<image href="data:image/png;base64,AAAA"/>')],
    ['<a>', doc(`<a href="javascript:alert(1)">${PATH}</a>`)],
    ['<g>', doc(`<g fill="#fff">${PATH}</g>`)],
    ['<text>', doc('<text>hi</text>')],
    ['<rect>', doc('<rect width="1" height="1"/>')],
    ['a nested <svg>', doc('<svg width="1" height="1"/>')],
    ['a tag named like one of these', doc('<pathy d="M0 0" fill="#fff"/>')],
    // an attribute that no element here takes
    ['onload= on the root', doc('', `${ROOT.slice(0, -1)} onload="alert(1)">`)],
    ['onload= on a path', doc('<path d="M0 0" fill="#fff" onload="alert(1)"/>')],
    ['an attribute glued to the one before', doc('<path d="M0"onload="alert(1)" fill="#fff"/>')],
    ['two attributes with no space between them', doc('<path d="M0 0"fill="#fff"/>')],
    ['two root attributes with no space between them', doc('', rootWith('width="512" height', 'width="512"height'))],
    ['href', doc('<path d="M0 0" fill="#fff" href="https://evil.example"/>')],
    ['xlink:href', doc('<path d="M0 0" fill="#fff" xlink:href="https://evil.example"/>')],
    ['transform', doc('<path d="M0 0" fill="#fff" transform="scale(2)"/>')],
    ['style', doc('<path d="M0 0" fill="#fff" style="fill:url(#g)"/>')],
    ['id', doc('<path d="M0 0" fill="#fff" id="a"/>')],
    ['the same attribute twice', doc('', `${ROOT.slice(0, -1)} width="1">`)],
    // what surrounds the root
    ['a DOCTYPE', `<!DOCTYPE svg SYSTEM "https://evil.example/x.dtd">${doc('')}`],
    ['a DOCTYPE with an entity', `<!DOCTYPE svg [<!ENTITY x "y">]>${doc('')}`],
    ['a processing instruction', `<?xml version="1.0"?><?xml-stylesheet href="x.css"?>${doc('')}`],
    ['a processing instruction where the declaration would be', `<?xml-stylesheet href="x.css"?>${doc('')}`],
    ['a second declaration', `<?xml version="1.0"?><?xml version="1.0"?>${doc('')}`],
    ['content before the declaration', `<!-- c --><?xml version="1.0"?>${doc('')}`],
    ['whitespace before the declaration', ` \n<?xml version="1.0"?>${doc('')}`],
    ['text after </svg>', `${doc('')}<script>alert(1)</script>`],
    ['anything after </svg>', `${doc('')}<!-- c -->`],
    ['a second root', doc('') + doc('')],
    ['text before the root', `x${doc('')}`],
    ['a text node between paths', doc(`${PATH} loose text ${PATH}`)],
    ['a text node of a space that is not one', doc(`${PATH}\u00a0${PATH}`)],
    ['text inside a path', doc('<path d="M0 0" fill="#fff">x</path>')],
    ['a path inside a path', doc(`<path d="M0 0" fill="#fff">${PATH}</path>`)],
    ['a missing </svg>', `${ROOT}${PATH}`],
    ['a missing </path>', doc('<path d="M0 0" fill="#fff">')],
    ['a self-closing root', `${ROOT.slice(0, -1)}/>`],
    ['a quote that never closes', doc('<path d="M0 0 fill="#fff"/>')],
    ['CDATA', doc('<![CDATA[x]]>')],
    ['& — so no entity of any kind', doc('<path d="M0 & 1" fill="#fff"/>')],
    ['&#x3C; — an entity that would write a <', doc('<path d="M0&#x3C;0" fill="#fff"/>')],
    ['& in a comment', `<!-- a & b -->${doc('')}`],
    // a comment: nothing in one may close it early, or open anything inside it
    ['a comment that never closes', `${ROOT}<!-- never`],
    ['a comment holding <script>', `<!-- <script>alert(1)</script> -->${doc('')}`],
    ['a comment holding --', `<!-- -- -->${doc('')}`],
    ['a comment holding >', `<!-- a > b -->${doc('')}`],
    ['a comment holding <', `<!-- a < b -->${doc('')}`],
    // quoting
    ['an unquoted attribute', doc('<path d=M0 fill=#fff/>')],
    ["a single-quoted attribute", doc("<path d='M0 0' fill='#fff'/>")],
    ["a single-quoted root", doc('', `<svg version='1.1' xmlns='http://www.w3.org/2000/svg' width='512' height='512'>`)],
    // the root's attributes
    ['no version', doc('', rootWith('version="1.1" ', ''))],
    ['no xmlns', doc('', rootWith('xmlns="http://www.w3.org/2000/svg" ', ''))],
    ['no width', doc('', rootWith('width="512" ', ''))],
    ['no height', doc('', rootWith(' height="512"', ''))],
    ['another namespace', doc('', rootWith('2000/svg', '2000/svg2'))],
    ['a zero width', doc('', rootWith('width="512"', 'width="0"'))],
    ['a huge width', doc('', rootWith('width="512"', 'width="16385"'))],
    ['a width in units', doc('', rootWith('width="512"', 'width="512px"'))],
    ['a viewBox of three numbers', doc(PATH, `${ROOT.slice(0, -1)} viewBox="0 0 512">`)],
    ['a viewBox with no height', doc(PATH, `${ROOT.slice(0, -1)} viewBox="0 0 512 0">`)],
    // a path's attributes
    ['a d with a character that is neither command nor number', doc('<path d="M0 0 L10 10x" fill="#fff"/>')],
    ['a d starting with a digit', doc('<path d="0 0" fill="#fff"/>')],
    ['a d starting with a sign', doc('<path d="-1 0" fill="#fff"/>')],
    ['an empty d', doc('<path d="" fill="#fff"/>')],
    ['a path with no d', doc('<path fill="#fff"/>')],
    ['url( in a d', doc('<path d="M0 url(#g)" fill="#fff"/>')],
    ['url( as a fill', doc('<path d="M0 0" fill="url(#g)"/>')],
    ['a data: fill', doc('<path d="M0 0" fill="url(data:text/html,x)"/>')],
    ['a named fill', doc('<path d="M0 0" fill="red"/>')],
    ['a fill of no length a colour has', doc('<path d="M0 0" fill="#ffff"/>')],
    ['a path with no fill', doc('<path d="M0 0"/>')],
  ];

  it('is refused, each of these, for the one thing in it that is not line art', () => {
    for (const [what, text] of refused) expect(svg(text), what).toBeNull();
  });

  it('is refused as a file of bytes too: a NUL anywhere, a sequence that is not UTF-8, or a byte past the cap', () => {
    const good = enc(doc(PATH));
    // a comment is the one place a stray character is let by, so that is where a bad sequence is put
    const inComment = (...bad: number[]) => Uint8Array.from([...enc(`${ROOT}${PATH}<!-- `), ...bad, ...enc(' --></svg>')]);
    const notText: [string, Uint8Array][] = [
      ['a NUL byte', Uint8Array.from([...good, 0])],
      ['a NUL inside a comment', enc(`<!-- a\0b -->${doc('')}`)],
      ['a NUL inside a d', enc(doc('<path d="M0\0" fill="#fff"/>'))],
      ['a lone continuation byte, in a comment', inComment(0x80)],
      ['a sequence cut short, in a comment', inComment(0xc3)],
      ['an overlong sequence, in a comment', inComment(0xc0, 0xaf)],
      ['a surrogate, in a comment', inComment(0xed, 0xa0, 0x80)],
      ['a code point past U+10FFFF, in a comment', inComment(0xf4, 0x90, 0x80, 0x80)],
      ['a UTF-16 byte order mark, which is not text', Uint8Array.from([0xfe, 0xff, 0, 0x3c, 0, 0x73])],
    ];
    for (const [what, bytes] of notText) expect(detectImage(bytes), what).toBeNull();
    // the same sequences are harmless where they are text: the file is UTF-8, or it is refused whole
    expect(svg(`${ROOT}${PATH}<!-- é — ok --></svg>`)).toEqual(SVG);

    expect(MAX_SVG_BYTES).toBe(2 * 1024 * 1024);
    const padded = (bytes: number) => enc(doc(PATH) + ' '.repeat(bytes - doc(PATH).length)); // trailing whitespace, to the size
    expect(padded(MAX_SVG_BYTES)).toHaveLength(MAX_SVG_BYTES);
    expect(detectImage(padded(MAX_SVG_BYTES))).toEqual(SVG); // at the cap
    expect(detectImage(padded(MAX_SVG_BYTES + 1))).toBeNull(); // one byte past it
  });

  /* Each is near the cap, and built the way a search that doubled back would
   * be felt: it is taken or refused in one walk over it, in well under a
   * second. A walk that was not linear would take minutes at this size. */
  it('is judged in one walk, whatever it holds', () => {
    const near = MAX_SVG_BYTES - 1024;
    const longD = (last: string) => doc(`<path d="M${'123.5,-67.8 '.repeat(165000)}${last}" fill="#fff"/>`);
    const files: [string, Uint8Array, boolean][] = [
      ['thousands of paths', enc(ROOT + PATH.repeat(Math.floor(near / PATH.length)) + '</svg>'), true],
      ['one long d', enc(longD('')), true],
      ['a long d, then a character that is no part of a path', enc(longD('#')), false],
      ['a d whose closing quote never comes', enc(doc(`<path d="M${'0,'.repeat(990000)}`)), false],
      ['a comment that never closes', enc(`${ROOT}<!--${'x'.repeat(near)}`), false],
      ['a quarter of a million small comments', enc(ROOT + '<!-- -->'.repeat(Math.floor(near / 8)) + '</svg>'), true],
      ['nothing but <', new Uint8Array(near).fill(0x3c), false],
    ];
    for (const [what, bytes, lineArt] of files) {
      expect(bytes.length, what).toBeGreaterThan(1_800_000); // each is really scanned, not refused for its size
      expect(bytes.length, what).toBeLessThan(MAX_SVG_BYTES);
      const started = performance.now();
      expect(isSvgLineArt(bytes), what).toBe(lineArt);
      expect(performance.now() - started, `${what}: time in ms`).toBeLessThan(300);
    }
  });
});

describe('the gate, for the types it already knew', () => {
  const head = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 73 + 200 + n) & 255);
  it('still knows a PNG, a JPEG and a WebP by their first bytes, and nothing else by its text', () => {
    expect(detectImage(Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'))))
      .toEqual({ type: 'image/png', ext: '.png' });
    expect(detectImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...head(20)]))).toEqual({ type: 'image/jpeg', ext: '.jpg' });
    expect(detectImage(Uint8Array.from([...enc('RIFF'), 0, 0, 0, 0, ...enc('WEBP'), ...head(8)]))).toEqual({ type: 'image/webp', ext: '.webp' });
    for (const notAnImage of ['<!doctype html><html><body></body></html>', '<?xml version="1.0"?><html/>', '{}', 'GIF89a' + '\0'.repeat(20)]) {
      expect(detectImage(enc(notAnImage)), notAnImage).toBeNull();
    }
  });
});
