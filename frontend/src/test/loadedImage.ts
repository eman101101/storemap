/**
 * jsdom never loads an image. This one has "read" its size the moment its url
 * is set (400×200), so a planogram can fit each photo's frame exactly as a
 * browser does — and turn it. Stub it in for one test:
 *
 *     vi.stubGlobal('Image', LoadedImage)
 *
 * A photo's size is read once per url for the whole page (a module-level
 * cache), so each test that needs sizes asks about urls of its own.
 */
export class LoadedImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 400;
  naturalHeight = 200;
  set src(_url: string) {
    setTimeout(() => this.onload?.(), 0);
  }
}
