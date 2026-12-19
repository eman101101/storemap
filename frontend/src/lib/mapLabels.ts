/**
 * How the 2D map writes a name: a shelf's own title along it, a group pin's
 * title over it, and the patch of map a line of text covers — so two never
 * lie over each other, and none over a name that says more.
 */
import type { MapElement, RectGeom } from '../types';
import { labelHidden, labelScaleOf } from '../types';
import type { WorldPt } from './geometry';
import { LABEL_ZOOM } from './labelZoom';

/** Does a rect's name fit across its middle? — a box-like fixture's rule (a
 *  zone, a display table): the name has to be narrower than the rect is deep
 *  relative to its width, and the rect at least a text-height tall. */
export function acrossMiddle(r: RectGeom, label: string, fs: number): boolean {
  return !(r.w < (label.length * fs * 0.55) / Math.max(r.h, 0.001) || r.h < fs * 1.2);
}

/** Smallest on-screen size (px) a shelf's title is still written at. */
export const TITLE_MIN_PX = 8;

/**
 * How a shelf's title is written. A long shelf's runs along it, inside it — so
 * a vertical gondola carries its name the way a floor plan does, instead of a
 * line of horizontal text across its neighbours. It shrinks with the shelf's
 * on-screen depth and is not written ('hidden') once it would be too small to
 * read: zoomed out a floor shows departments, zoomed in, groups. A shelf about
 * as deep as it is long (a display table) has its name across its middle, when
 * the name fits the shelf's width on screen. `rotate` is in the rect's own frame.
 *
 * A16: a title is the SECTIONS of a floor, and waits for their zoom — a shelf
 * deep enough to hold its name at a floor's full view goes without it there,
 * and its department stands in (deptBadges).
 */
export function shelfTitle(
  r: RectGeom, label: string, fs: number, scale: number
): { size: number; rotate: number } | 'hidden' | null {
  if (scale < LABEL_ZOOM.sections) return 'hidden';
  const across = Math.min(r.w, r.h);
  const run = Math.max(r.w, r.h);
  if (run < across * 1.3) {
    const fits = label.length * fs * scale * 0.56 <= run * scale * 1.08 && across * scale >= fs * scale * 1.15;
    const reading = ((r.rot % 360) + 360) % 360;
    return fits ? { size: fs, rotate: reading > 90 && reading < 270 ? 180 : 0 } : 'hidden';
  }
  const px = Math.min(fs * scale, across * scale * 0.72, (run * scale - 6) / (label.length * 0.56));
  if (px < TITLE_MIN_PX) return 'hidden';
  // turned, on the map, the way every line of text here reads (see readingAngle);
  // `rotate` is in the rect's own frame, so take the rect's own turn back off
  const base = r.h > r.w ? 90 : 0; // a tall rect runs upward from its width
  let rotate = readingAngle(r.rot + base) - r.rot;
  if (rotate > 180) rotate -= 360;
  if (rotate <= -180) rotate += 360;
  return { size: px / scale, rotate };
}

/** The angle a line of text is turned to when it runs along a line drawn at
 *  `deg` (clockwise on screen). It reads left to right or bottom to top —
 *  never upside down, and never top to bottom once it is steeper than 60°:
 *  a near-vertical line always reads upward, so an aisle's name, a shelf's
 *  title and its department's badge beside it all turn the same way. */
export function readingAngle(deg: number): number {
  const a = ((deg % 360) + 360) % 360;
  const turned = a > 60 && a < 240 ? a - 180 : a;
  return turned > 180 ? turned - 360 : turned; // written as a turn of at most half a circle
}

/** Does a line of text — `x0` to `x1`, centred on `y`, `pad` half its height —
 *  lie over a rect's actual footprint? The box around a diagonal shelf is far
 *  larger than the shelf, so the line is walked along and each step tested in
 *  the rect's own frame. */
export function overRect(r: RectGeom, pad: number): (x0: number, x1: number, y: number) => boolean {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const a = (-r.rot * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return (x0, x1, y) => {
    const steps = Math.max(1, Math.ceil((x1 - x0) / Math.min(0.4, 2 * pad)));
    for (let i = 0; i <= steps; i++) {
      const px = x0 + ((x1 - x0) * i) / steps;
      const lx = cx + (px - cx) * cos - (y - cy) * sin;
      const ly = cy + (px - cx) * sin + (y - cy) * cos;
      if (lx >= r.x - pad && lx <= r.x + r.w + pad && ly >= r.y - pad && ly <= r.y + r.h + pad) return true;
    }
    return false;
  };
}

export interface TitleBox { id: string; cx: number; cy: number; x0: number; x1: number; y0: number; y1: number }

/** The patch of map a group pin's title covers, in metres — where ProductPin
 *  writes it: along an upright run, otherwise set above the pin. Type set
 *  tight against its neighbour still reads, so the patch is a little smaller
 *  than the glyphs. */
export function pinTitleBox(
  id: string, anchor: (WorldPt & { nx?: number; ny?: number; el?: MapElement }) | null, spec: { title: string; px: number }, scale: number
): TitleBox | null {
  if (!anchor) return null;
  const title = spec.title;
  const len = (title.length * spec.px * 0.56) / scale;
  const half = spec.px * 0.38 / scale;
  const anchored = typeof anchor.nx === 'number' && typeof anchor.ny === 'number';
  const along = Math.atan2(anchor.ny ?? 0, anchor.nx ?? 0) * (180 / Math.PI) + 90;
  if (anchored && Math.abs(Math.sin((along * Math.PI) / 180)) > 0.85) {
    const rg = anchor.el?.shape === 'rect' ? (anchor.el.geom) : null;
    const depth = rg ? Math.min(rg.w, rg.h) : 0;
    const cx = anchor.x - anchor.nx! * depth / 2;
    const cy = anchor.y - anchor.ny! * depth / 2;
    return { id, cx, cy, x0: cx - half, x1: cx + half, y0: cy - len / 2, y1: cy + len / 2 };
  }
  const cy = anchor.y - 0.85 - 4.2 * spec.px / 13 / scale; // on a baseline 0.85 m above the pin
  return { id, cx: anchor.x, cy, x0: anchor.x - len / 2, x1: anchor.x + len / 2, y0: cy - half, y1: cy + half };
}

/** An element's label options from its meta: its size in px (12.5 unless
 *  scaled) and whether the owner hid it — what ElementNode draws by. */
export function labelOptions(el: MapElement): { px: number; hidden: boolean } {
  return { px: 12.5 * labelScaleOf(el), hidden: labelHidden(el) };
}
