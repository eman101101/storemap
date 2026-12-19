/**
 * A20: which of the 2D map's own names have room where they stand — settled
 * before any is written, as the 3D map settles its labels (A17). A name gives
 * way where it would cross one written before it. The owner's own text labels
 * come first, the topmost of them: each stands where it was put, and gives way
 * to none but another. Before every other name stand the markers: each is
 * drawn over whatever lies under it, so no name is written under one. Then the
 * floor's areas, the larger keeping its name — a department before the room
 * beside it; a box's name is carried along the box to clear what is written.
 * Then the aisles' names and signs: the wayfinding keeps its name
 * by moving along its strip to clear what is written, and gives way where
 * nothing clears — a supermarket's aisles lie closer together than their
 * names are tall, zoomed out on a phone, and written all the same they were
 * a picket fence of numbers over each other; every other one stands, and the
 * rest come in as the floor is zoomed. Then the places' names, beside their
 * markers. The department badges step round whatever is written
 * (lib/deptBadges).
 *
 * Zoomed out far, the map wrote every area's name and every badge at once,
 * each larger than the thing it named and over its neighbours: on a phone a
 * supermarket's full view was a pile of text. Which KINDS of label are in at
 * all is still the labels-by-zoom rule (A16, lib/labelZoom.ts); this settles
 * only whether each has room, as a shelf's title has to fit along its shelf.
 *
 * The browser typesets a name; its width is worked out here letter by letter
 * (`textPx`) from the font's own widths, and lands within a pixel or two of
 * what is drawn. One width for every letter was out by a tenth either way —
 * and that tenth decided whether two names crossed. Each name is kept `GAP`
 * clear of the next: two that but only touch read as badly as two that cross.
 */
import { polyMidpoint, polyPoints } from './geometry';
import { acrossMiddle, readingAngle } from './mapLabels';
import { TEXT_LABEL_PX } from './mapPicking';
import { aisleIcon, aisleSigned, type AisleSign } from './aisleInfo';
import { placeGlyph } from './placeSymbols';
import { MARKER_SIZE } from './markerIcons';
import { LABEL_ZOOM } from './labelZoom';
import { isTextLabel, labelHidden, labelScaleOf } from '../types';
import type { WorldPt } from './geometry';
import type { MapElement } from '../types';

/** A name that is written on the map — or a marker, which no name is written
 *  over — and the floor it lies over. */
export interface NameBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  id: string;
  kind: 'marker' | 'text' | 'area' | 'aisle' | 'place';
  /** how large it is written (px) — an aisle's name, the size a badge's
   *  column beside it is measured against */
  fontPx: number;
  /** an aisle drawn as a line: its text's half-length along its run, in metres — blank for any other's */
  half: number;
  /** whether its run stands upright — read bottom to top */
  vertical: boolean;
}

export interface LabelRoom {
  /** the elements whose own name gives way */
  off: Set<string>;
  /** the aisles drawn as a line whose name is written elsewhere than at the
   *  middle of the strip: at this point of it */
  at: Map<string, WorldPt>;
  /** how far a name is carried along its own length from the middle, in
   *  metres — an aisle drawn as a box, an area drawn as one */
  shift: Map<string, number>;
  /** every name that is written, and every marker: what the badges step round */
  taken: NameBox[];
}

interface Box { x0: number; x1: number; y0: number; y1: number }

/** How wide each letter of the map's font stands, in ems — the font's own
 *  widths (styles.css: `--font`), measured in the browser at the weight the
 *  map writes its names in. */
const EM: Record<string, number> = {
  a: 0.563, b: 0.619, c: 0.571, d: 0.619, e: 0.582, f: 0.361, g: 0.618, h: 0.596, i: 0.246, j: 0.25, k: 0.531,
  l: 0.246, m: 0.872, n: 0.595, o: 0.603, p: 0.619, q: 0.619, r: 0.398, s: 0.53, t: 0.358, u: 0.596, v: 0.549,
  w: 0.804, x: 0.55, y: 0.549, z: 0.55,
  A: 0.697, B: 0.653, C: 0.721, D: 0.72, E: 0.617, F: 0.585, G: 0.752, H: 0.736, I: 0.267, J: 0.572, K: 0.658,
  L: 0.563, M: 0.901, N: 0.748, O: 0.766, P: 0.642, Q: 0.768, R: 0.643, S: 0.636, T: 0.639, U: 0.73, V: 0.695,
  W: 1.006, X: 0.697, Y: 0.642, Z: 0.634,
  '0': 0.636, '1': 0.407, '2': 0.607, '3': 0.618, '4': 0.646, '5': 0.594, '6': 0.609, '7': 0.581, '8': 0.62, '9': 0.609,
  ' ': 0.256, '&': 0.682, '·': 0.297, '-': 0.455, "'": 0.306, '’': 0.271, ',': 0.297, '.': 0.297, '/': 0.39,
  '(': 0.368, ')': 0.368, ':': 0.297, ';': 0.31, '!': 0.299, '?': 0.52, '"': 0.449, '–': 0.502, '—': 1.008,
  '%': 0.943, '$': 0.636,
  'é': 0.582, 'è': 0.582, 'ê': 0.582, 'à': 0.563, 'â': 0.563, 'ç': 0.571, 'î': 0.246, 'ô': 0.602, 'ö': 0.602,
  'ü': 0.596, 'û': 0.596, 'ñ': 0.596, 'ß': 0.621, 'Å': 0.684, 'ø': 0.595, 'Æ': 0.99, 'œ': 0.984, 'É': 0.617,
};
/** An emoji — one walks in front of an aisle's name — and any other letter
 *  the table does not know. */
const EMOJI = 1.28;
const OTHER = 0.6;
/** How much wider the same text stands in the map's bold. */
const BOLD = 1.02;
/** The clear floor a name keeps either side of it (px). */
const GAP = 2;

/** The width of a line of the map's text, in ems: its letters added up. */
export function textEm(text: string): number {
  let em = 0;
  for (const letter of text) {
    // a letter carrying its accent stands as wide as the letter — "é" as "e"
    for (const ch of letter.normalize('NFD')) {
      const code = ch.codePointAt(0)!;
      if (code >= 0x300 && code <= 0x36f) continue;
      em += EM[ch] ?? (code >= 0x1f000 ? EMOJI : OTHER);
    }
  }
  return em;
}

/** How wide a line of the map's text is, in px, written at `fontPx` — in the
 *  map's bold (an aisle's name, the head of its sign) or its regular. */
export function textPx(text: string, fontPx: number, bold = false): number {
  return textEm(text) * fontPx * (bold ? BOLD : 1);
}

/** How many stretches of a line a carried name is tried along, at the most;
 *  it steps by half its own length, so every stretch is tried in turn. */
const SLIDE_TRIES = 24;

/** Do two names cross? (two that but only touch — each keeps `GAP` clear — are apart) */
const crosses = (a: Box, b: Box) => a.x1 > b.x0 + 1e-6 && a.x0 < b.x1 - 1e-6 && a.y1 > b.y0 + 1e-6 && a.y0 < b.y1 - 1e-6;

export function labelRoom({
  elements, scale, showLabels, signOf,
}: {
  /** the floor's fixtures, as the canvas draws them — bottom to top */
  elements: MapElement[];
  /** screen px per metre */
  scale: number;
  showLabels: boolean;
  /** what each aisle's sign says, by element — undefined where it has none */
  signOf: (el: MapElement) => AisleSign | undefined;
}): LabelRoom {
  const room: LabelRoom = { off: new Set(), at: new Map(), shift: new Map(), taken: [] };
  if (!showLabels) return room;
  const named = (el: MapElement) => !!el.label && !labelHidden(el);
  const fontPx = (el: MapElement) => 12.5 * labelScaleOf(el);
  /** The floor a line of text lies over: `width` and `height` in px, centred
   *  on (cx, cy), turned upright or left along, `GAP` clear of the floor it
   *  does not lie over. */
  const textBox = (width: number, height: number, vertical: boolean) => (cx: number, cy: number): Box => {
    const w = ((vertical ? height : width) + 2 * GAP) / scale;
    const h = ((vertical ? width : height) + 2 * GAP) / scale;
    return { x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 };
  };
  const clears = (box: Box) => !room.taken.some((b) => crosses(box, b));
  /** A name written: remembered, for the rest to step round. */
  const keep = (b: Omit<NameBox, 'fontPx' | 'half' | 'vertical'> & { font: number; half?: number; vertical?: boolean }) => {
    const { font, half = 0, vertical = false, ...box } = b;
    room.taken.push({ ...box, fontPx: font, half, vertical });
  };

  // ── the owner's text labels, the topmost first: each stands where it was
  // put, and gives way to none but another (B13) ──
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i]!;
    if (el.shape !== 'point' || !el.label || !isTextLabel(el)) continue;
    const font = TEXT_LABEL_PX * labelScaleOf(el);
    const box = textBox(textPx(el.label, font, true), font, false)(el.geom.x, el.geom.y);
    if (clears(box)) keep({ ...box, id: el.id, kind: 'text', font });
    else room.off.add(el.id);
  }

  // ── the markers: every name keeps off them, a place's own included (its
  // name starts beside it). A marker is drawn over whatever lies under it, and
  // a name half under a marker reads as no name at all ──
  for (const el of elements) {
    if (el.shape !== 'point' || isTextLabel(el)) continue;
    const p = el.geom;
    // its circle, the white ring included
    const r = ((el.type === 'entrance' ? MARKER_SIZE.entrance.r : MARKER_SIZE.place.r) + 1) / scale;
    room.taken.push({ x0: p.x - r, x1: p.x + r, y0: p.y - r, y1: p.y + r, id: el.id, kind: 'marker', fontPx: 0, half: 0, vertical: false });
  }

  /** How far a name has to be carried from where it stands, along the line
   *  (ux, uy), to clear what is written: to the nearest stretch that does,
   *  within `limit` of its place — or null, where none does. */
  const slide = (box: (cx: number, cy: number) => Box, cx: number, cy: number, ux: number, uy: number, half: number, limit: number): number | null => {
    if (limit <= 0) return null;
    const step = Math.max(half, limit / SLIDE_TRIES);
    for (let d = step; d <= limit + 1e-9; d += step) {
      for (const side of [1, -1]) {
        if (clears(box(cx + ux * d * side, cy + uy * d * side))) return d * side;
      }
    }
    return null;
  };

  // ── the floor's areas, the largest first ──
  // (a wall never carries its name; a shelf's title is its own rule, mapLabels;
  // neither is a name the map writes over the floor)
  /** An area's name: the box it lies over wherever it is carried, and how far
   *  it may be carried along the area's own length — a box's may, within the
   *  box; a polygon's stands where it is. */
  interface Area {
    el: MapElement; size: number; font: number; c: WorldPt;
    at: (cx: number, cy: number) => Box;
    ux: number; uy: number; half: number; limit: number;
  }
  const areas: Area[] = [];
  for (const el of elements) {
    if (!named(el) || el.type === 'aisle' || el.type === 'shelf' || el.type === 'wall' || el.shape === 'point') continue;
    const font = fontPx(el);
    if (el.shape === 'rect') {
      const r = el.geom;
      // as the canvas decides it: a name that does not fit its box is not written at all
      if (!acrossMiddle(r, el.label!, font / scale)) continue;
      const a = (r.rot * Math.PI) / 180;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const length = textPx(el.label!, font);
      // the floor it lies over, whatever way the box is turned: it is written across the view
      const w = (Math.abs(length * cos) + Math.abs(font * sin) + 2 * GAP) / scale;
      const h = (Math.abs(length * sin) + Math.abs(font * cos) + 2 * GAP) / scale;
      areas.push({
        el, size: r.w * r.h, font, c: { x: r.x + r.w / 2, y: r.y + r.h / 2 }, ux: cos, uy: sin, half: length / scale / 2,
        limit: r.w / 2 - length / scale / 2,
        at: (cx, cy) => ({ x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 }),
      });
    } else {
      // a polygon, or a line that is not an aisle: written at the middle of its corners, as the canvas writes it
      const pts = polyPoints(el);
      if (pts.length < 2) continue;
      let size = 0;
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        const q = pts[(i + 1) % pts.length]!;
        size += p.x * q.y - q.x * p.y;
        cx += p.x;
        cy += p.y;
      }
      const c = { x: cx / pts.length, y: cy / pts.length };
      areas.push({ el, size: Math.abs(size) / 2, font, c, ux: 1, uy: 0, half: 0, limit: 0, at: textBox(textPx(el.label!, font), font, false) });
    }
  }
  for (const a of areas.sort((p, q) => q.size - p.size)) {
    const shift = clears(a.at(a.c.x, a.c.y)) ? 0 : slide(a.at, a.c.x, a.c.y, a.ux, a.uy, a.half, a.limit);
    // nothing to clear it where it stands, and nowhere to carry it: it gives way
    if (shift === null) {
      room.off.add(a.el.id);
      continue;
    }
    if (shift) room.shift.set(a.el.id, shift);
    keep({ ...a.at(a.c.x + a.ux * shift, a.c.y + a.uy * shift), id: a.el.id, kind: 'area', font: a.font });
  }

  // ── the aisles' names and signs ──
  for (const el of elements) {
    if (!named(el) || el.type !== 'aisle' || scale < LABEL_ZOOM.aisles) continue;
    const glyph = aisleIcon(el);
    if (el.shape === 'rect') {
      // an aisle drawn as a strip: named like any box, along its own length — and carried along it, never past its ends
      const r = el.geom;
      const font = fontPx(el);
      if (!acrossMiddle(r, el.label!, font / scale)) continue;
      const a = (r.rot * Math.PI) / 180;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const c = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
      const width = textPx((glyph ? `${glyph} ` : '') + el.label!, font);
      const box = textBox(width, font, Math.abs(sin) > 0.7);
      const half = width / scale / 2;
      const shift = clears(box(c.x, c.y)) ? 0 : slide(box, c.x, c.y, cos, sin, half, r.w / 2 - half);
      if (shift === null) {
        room.off.add(el.id);
        continue;
      }
      if (shift) room.shift.set(el.id, shift);
      keep({ ...box(c.x + cos * shift, c.y + sin * shift), id: el.id, kind: 'aisle', font, half, vertical: Math.abs(sin) > 0.7 });
    } else if (el.shape === 'polyline') {
      const pts = polyPoints(el);
      const mid = polyMidpoint(pts);
      if (!mid || pts.length < 2) continue;
      const font = Math.max(fontPx(el), 11);
      const sign = scale >= LABEL_ZOOM.signs ? signOf(el) : undefined;
      const signed = aisleSigned(el, sign, scale, font);
      // the sign: its number in bold, then what it holds; anywhere else its name, in bold capitals
      const text = signed && sign
        ? textPx(sign.head, font, true) + textPx(` · ${sign.categories.join(' · ')}`, font)
        : textPx((glyph ? `${glyph} ` : '') + el.label!.toUpperCase(), font, true);
      const deg = (Math.atan2(pts[1]!.y - pts[0]!.y, pts[1]!.x - pts[0]!.x) * 180) / Math.PI;
      const vertical = Math.abs(Math.sin((readingAngle(deg) * Math.PI) / 180)) > 0.87;
      const box = textBox(text, font, vertical);
      const half = text / scale / 2;
      // its strip, where it is a straight line: the name may be carried along it, never past its ends
      const run = pts.length === 2 ? Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y) : 0;
      const ux = run > 0 ? (pts[1]!.x - pts[0]!.x) / run : 1;
      const uy = run > 0 ? (pts[1]!.y - pts[0]!.y) / run : 0;
      const d = clears(box(mid.x, mid.y)) ? 0 : slide(box, mid.x, mid.y, ux, uy, half, run / 2 - half);
      // nowhere along its strip clears: it gives way, like any other name
      if (d === null) {
        room.off.add(el.id);
        continue;
      }
      if (d) room.at.set(el.id, { x: mid.x + ux * d, y: mid.y + uy * d });
      keep({ ...box(mid.x + ux * d, mid.y + uy * d), id: el.id, kind: 'aisle', font, half, vertical });
    }
  }

  // ── the places' names, beside their markers ──
  for (const el of elements) {
    if (el.shape !== 'point' || isTextLabel(el) || !named(el) || placeGlyph(el.type, el.label!)) continue;
    const p = el.geom;
    const font = fontPx(el);
    const r = el.type === 'entrance' ? MARKER_SIZE.entrance.r : MARKER_SIZE.place.r;
    const from = p.x + (r + 5 - GAP) / scale;
    const box: Box = {
      x0: from, x1: from + (textPx(el.label!, font) + 2 * GAP) / scale,
      y0: p.y - (font / 2 + GAP) / scale, y1: p.y + (font / 2 + GAP) / scale,
    };
    if (clears(box)) keep({ ...box, id: el.id, kind: 'place', font });
    else room.off.add(el.id);
  }
  return room;
}
