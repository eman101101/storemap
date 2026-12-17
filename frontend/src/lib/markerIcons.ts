/**
 * A11: Line icons for the map's place markers — the way in, the way out, the
 * service desk, the tills… — each drawn inside its marker's circle (see
 * lib/placeSymbols for which place gets which). An icon is a few SVG path
 * strings in a 24 × 24 box, stroked and never filled, in the manner of the
 * editor's own icons (components/editor/icons.tsx); the 2D map draws the
 * strings as they are. The 3D overlay has no SVG, so the strings are read
 * once into lines and arcs (readIcon) and stroked onto its canvas at any
 * size (strokeIcon). The shapes follow Lucide where there is a standard one.
 */

/** One thing a pen does after it starts: a straight line, or a circular arc about `at`, from `from` to `to` (radians), sweeping the positive way when `sweep`. */
type Step = { to: [number, number] } | { arc: { at: [number, number]; r: number; from: number; to: number; sweep: boolean } };
/** A sub-path: where the pen goes down, what it draws, and whether it returns to its start. */
interface SubPath { start: [number, number]; steps: Step[]; closed: boolean }

/** Where a circular SVG arc is centred, and how far it sweeps: what a canvas needs (ctx.arc). */
function arcCentre(x1: number, y1: number, x2: number, y2: number, r: number, large: boolean, sweep: boolean): { at: [number, number]; r: number; from: number; to: number } | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const chord = Math.hypot(dx, dy);
  // a round step would make the centre undefined: it is the pen's own place, and nothing turns on it
  if (chord < 1e-9) return null;
  const radius = Math.max(r, chord / 2);
  // the two places the centre could be: either side of the chord's middle —
  // one place only for a half turn, where the chord is the circle's width
  // (its working-out leaves a sliver of rounding there, and none is meant)
  const under = radius * radius - (chord / 2) ** 2;
  const half = under < radius * radius * 1e-12 ? 0 : Math.sqrt(under);
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const nx = -dy / chord;
  const ny = dx / chord;
  for (const side of [1, -1]) {
    const at: [number, number] = [mx + side * half * nx, my + side * half * ny];
    const from = Math.atan2(y1 - at[1], x1 - at[0]);
    const to = Math.atan2(y2 - at[1], x2 - at[0]);
    // the positive way round (angles rising) is the SVG sweep; how much of the circle that takes says whether it is the large arc
    const swept = sweep ? ((to - from) + Math.PI * 4) % (Math.PI * 2) : ((from - to) + Math.PI * 4) % (Math.PI * 2);
    if ((swept > Math.PI) === large) return { at, r: radius, from, to };
  }
  // a half turn: either centre draws it
  const at: [number, number] = [mx + half * nx, my + half * ny];
  return { at, r: radius, from: Math.atan2(y1 - at[1], x1 - at[0]), to: Math.atan2(y2 - at[1], x2 - at[0]) };
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;

/** SVG path data, read into sub-paths — moves, lines (any case, with or
 *  without their letter) and circular arcs (flags, as SVG writes them, with
 *  or without a space) — in the 24 × 24 box as written. */
export function readIcon(d: string): SubPath[] {
  const subPaths: SubPath[] = [];
  let at = 0;
  let x = 0;
  let y = 0;
  let command = '';
  let current: SubPath | null = null;
  const blank = () => { while (at < d.length && /[\s,]/.test(d[at]!)) at++; };
  const number = () => {
    blank();
    const m = NUMBER.exec(d.slice(at));
    if (!m) throw new Error(`not a number in an icon's path: ${d.slice(at, at + 12)}`);
    at += m[0].length;
    return parseFloat(m[0]);
  };
  const flag = () => {
    blank();
    return d[at++] === '1';
  };
  const done = () => {
    if (current && current.steps.length) subPaths.push(current);
    current = null;
  };
  while (true) {
    blank();
    if (at >= d.length) break;
    const ch = d[at]!;
    if (/[a-zA-Z]/.test(ch)) {
      at++;
      command = ch;
    }
    const relative = command === command.toLowerCase() && command !== 'z';
    const kind = command.toLowerCase();
    const place = (px: number, py: number): [number, number] => [relative ? x + px : px, relative ? y + py : py];
    if (kind === 'm') {
      [x, y] = place(number(), number());
      done();
      current = { start: [x, y], steps: [], closed: false };
      // pairs after the first are lines, as in SVG
      command = relative ? 'l' : 'L';
    } else if (kind === 'l') {
      [x, y] = place(number(), number());
      if (current) current.steps.push({ to: [x, y] });
    } else if (kind === 'h') {
      // across: the pen's height is kept, whichever way it is written
      x = relative ? x + number() : number();
      if (current) current.steps.push({ to: [x, y] });
    } else if (kind === 'v') {
      y = relative ? y + number() : number();
      if (current) current.steps.push({ to: [x, y] });
    } else if (kind === 'a') {
      const rx = number();
      number(); // ry: the icons' arcs are round
      number(); // the arc's turn: none
      const large = flag();
      const sweep = flag();
      const [ex, ey] = place(number(), number());
      const arc = arcCentre(x, y, ex, ey, Math.abs(rx), large, sweep);
      if (arc && current) current.steps.push({ arc: { ...arc, sweep } });
      [x, y] = [ex, ey];
    } else if (kind === 'z') {
      if (current) {
        current.closed = true;
        done();
      }
      // the pen is back where the sub-path began; a following pair would be a line from there
      [x, y] = subPaths.length ? subPaths[subPaths.length - 1]!.start : [x, y];
    } else {
      // a command this does not read (a curve, say), or a stray character:
      // stepped over one at a time until the next letter brings a command
      at++;
    }
  }
  done();
  return subPaths;
}

/** An icon as both maps draw it: its path strings, and the same read for a canvas. */
export interface MarkerIcon {
  /** SVG path data, one per stroke, in a 24 × 24 box */
  d: readonly string[];
  /** the same, read once (readIcon) */
  paths: SubPath[];
}

const icon = (...d: string[]): MarkerIcon => ({ d, paths: d.flatMap(readIcon) });

export const MARKER_ICONS = {
  /** the way in: an arrow into a doorway */
  entrance: icon('M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4', 'M10 17l5-5-5-5', 'M15 12H3'),
  /** the way out: an arrow out of one */
  exit: icon('M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'),
  /** the service desk, information */
  info: icon('M12 16v-4', 'M12 8h.01'),
  /** washrooms: two figures */
  wc: icon(
    'M7.4 7.6a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z', 'M7.4 9.4v5', 'M4.6 11.2h5.6', 'M7.4 14.4 5.8 20', 'M7.4 14.4 9 20',
    'M16.6 7.6a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z', 'M16.6 9.4l-2.1 5.4h4.2L16.6 9.4Z', 'M16.6 14.8 15.2 20', 'M16.6 14.8 18 20'
  ),
  /** the tills, a trolley park */
  cart: icon(
    'M3 4h2l2.3 10.7a1.6 1.6 0 0 0 1.6 1.3h8a1.6 1.6 0 0 0 1.6-1.2L20 8H5.6',
    'M9.5 20.4a1.1 1.1 0 1 0 0-2.2 1.1 1.1 0 0 0 0 2.2Z', 'M16.6 20.4a1.1 1.1 0 1 0 0-2.2 1.1 1.1 0 0 0 0 2.2Z'
  ),
  /** a pharmacy: a pill */
  pharmacy: icon('M10.5 20.5 3.5 13.5a4.95 4.95 0 1 1 7-7l7 7a4.95 4.95 0 1 1-7 7Z', 'M8.5 8.5l7 7'),
  /** first aid: a cross */
  'first-aid': icon('M12 5v14', 'M5 12h14'),
  /** a lift: up and down */
  lift: icon('M8.5 17V7', 'M5 10.5 8.5 7 12 10.5', 'M15.5 7v10', 'M12 13.5 15.5 17 19 13.5'),
  /** an escalator: steps, and the way up them */
  escalator: icon('M3.5 20h5.5v-5.5h5.5V9h5.5', 'M7 9.5 13 3.5', 'M9 3.5h4v4'),
  /** parking */
  parking: icon('M9.5 18.5v-13h3.8a3.9 3.9 0 0 1 0 7.8H9.5'),
  /** a cash point: a card */
  atm: icon('M2.5 7a1.5 1.5 0 0 1 1.5-1.5h16A1.5 1.5 0 0 1 21.5 7v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17Z', 'M2.5 10.5h19', 'M6 15h4'),
  /** a café: a cup */
  cafe: icon('M10 2.5v2', 'M14 2.5v2', 'M6 2.5v2', 'M17 9.5h.5a2.5 2.5 0 0 1 0 5H17', 'M6.5 7.5H17a1 1 0 0 1 1 1V16a4.5 4.5 0 0 1-4.5 4.5h-3A4.5 4.5 0 0 1 6 16V8.5a1 1 0 0 1 .5-1Z'),
  /** anything else worth a pin */
  star: icon('M12 3.5 14.23 9.43 20.56 9.71 15.61 13.67 17.29 19.78 12 16.3 6.71 19.78 8.39 13.67 3.44 9.71 9.77 9.43Z'),
} satisfies Record<string, MarkerIcon>;

export type MarkerIconName = keyof typeof MARKER_ICONS;

/** A marker's size on screen, in px: its circle's radius, the box its icon is
 *  drawn in, and the icon's line. The entrance — the "you are here" marker —
 *  is a step larger than the rest. Both maps draw by it. */
export const MARKER_SIZE = {
  entrance: { r: 13.5, box: 17, stroke: 2.1 },
  place: { r: 11.5, box: 14, stroke: 2 },
} as const;

/**
 * Stroke an icon onto a canvas with its box's top-left at (x, y), `size` px
 * square. The scale is the pen's own — every point is placed — so the line
 * width is set once, in px, by the caller.
 */
export function strokeIcon(ctx: CanvasRenderingContext2D, icon: MarkerIcon, x: number, y: number, size: number) {
  const s = size / 24;
  ctx.beginPath();
  for (const sub of icon.paths) {
    ctx.moveTo(x + sub.start[0] * s, y + sub.start[1] * s);
    for (const step of sub.steps) {
      if ('to' in step) {
        ctx.lineTo(x + step.to[0] * s, y + step.to[1] * s);
      } else {
        const { at, r, from, to, sweep } = step.arc;
        ctx.arc(x + at[0] * s, y + at[1] * s, r * s, from, to, !sweep);
      }
    }
    if (sub.closed) ctx.closePath();
  }
  ctx.stroke();
}
