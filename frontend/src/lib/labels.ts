/**
 * Labels on the 3D overlay: how a name is laid along the floor, and how two
 * names are kept off each other as they lie.
 */
import { type Camera3D, project } from './camera3d';
import { type WorldPt, polyMidpoint } from './geometry';

/** A label as it lies on screen: its centre, its half sizes and its turn. */

export interface LabelSpot { x: number; y: number; hw: number; hh: number; rot: number }

export function spotOf(x: number, y: number, w: number, h: number, rot = 0): LabelSpot {
  return { x, y, hw: w / 2, hh: h / 2, rot };
}

/**
 * Whether two labels as they lie clear each other (a hair apart is enough):
 * the separating-axis test on their four edges. A name written along a
 * diagonal shelf has an axis-aligned box far larger than itself — tested that
 * way it crowded out the names on the strips either side of it, which had
 * the room all along.
 */
export function spotClears(a: LabelSpot, b: LabelSpot, pad = 2): boolean {
  const ca = Math.cos(a.rot);
  const sa = Math.sin(a.rot);
  const cb = Math.cos(b.rot);
  const sb = Math.sin(b.rot);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const axes: [number, number][] = [
    [ca, sa],
    [-sa, ca],
    [cb, sb],
    [-sb, cb],
  ];
  for (const [ux, uy] of axes) {
    // how far apart they are along the axis, and how far each reaches on it
    const gap = Math.abs(dx * ux + dy * uy);
    const reachA = a.hw * Math.abs(ca * ux + sa * uy) + a.hh * Math.abs(-sa * ux + ca * uy);
    const reachB = b.hw * Math.abs(cb * ux + sb * uy) + b.hh * Math.abs(-sb * ux + cb * uy);
    if (gap >= reachA + reachB + pad) return true;
  }
  return false;
}

/**
 * Two points of the floor as a line on screen: the angle a name written along
 * it is turned to, and its length in px. The name always reads left to right
 * (never upside-down), whichever way the line runs from the camera.
 */
export function floorLine(
  cam: Camera3D,
  w: number,
  h: number,
  from: WorldPt,
  to: WorldPt
): { rot: number; runPx: number } | null {
  const p1 = project(cam, w, h, { x: from.x, y: from.y, z: 0.05 });
  const p2 = project(cam, w, h, { x: to.x, y: to.y, z: 0.05 });
  if (!p1 || !p2) return null;
  let rot = Math.atan2(p2.y - p1.y, p2.x - p1.x);
  rot = rot > Math.PI / 2 ? rot - Math.PI : rot < -Math.PI / 2 ? rot + Math.PI : rot;
  return { rot, runPx: Math.hypot(p2.x - p1.x, p2.y - p1.y) };
}

/**
 * The stretch of a polyline its name is written along: the segment that holds
 * the line's arc-length midpoint, and that midpoint. Null for no line.
 */
export function labelSpan(pts: WorldPt[]): { from: WorldPt; to: WorldPt; at: WorldPt } | null {
  const at = polyMidpoint(pts);
  if (!at) return null;
  for (let i = 1; i < pts.length; i++) {
    const from = pts[i - 1]!;
    const to = pts[i]!;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const t = ((at.x - from.x) * dx + (at.y - from.y) * dy) / len2;
    if (t < -1e-9 || t > 1 + 1e-9) continue;
    const off = Math.abs((at.x - from.x) * dy - (at.y - from.y) * dx) / Math.sqrt(len2);
    if (off < 1e-6) return { from, to, at };
  }
  // a line with no length to speak of: the name stands on the point
  return { from: at, to: at, at };
}

/** A label's canvas font. */

function labelFont(size: number, bold: boolean): string {
  return `${bold ? '700 ' : ''}${size}px 'Allo', 'Inter Variable', 'Inter', ui-sans-serif, system-ui, -apple-system, sans-serif`;
}

/**
 * A label's width in px, measured in the font it is drawn in. (Measuring with
 * whatever font the canvas was left in made every box as wide as the label
 * before it — a name after a 12 px bold marker label came out half again too
 * wide, and did not fit where it should have.)
 */
export function labelWidth(ctx: CanvasRenderingContext2D, text: string, size: number, bold: boolean): number {
  if (typeof ctx.measureText !== 'function') return text.length * size * 0.56;
  ctx.font = labelFont(size, bold);
  const measured = ctx.measureText(text)?.width;
  return typeof measured === 'number' && measured > 0 ? measured : text.length * size * 0.56;
}

export function drawLabel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  size: number,
  bold = false,
  dark = false,
  /** Screen-space rotation (rad) — floor-plane labels turn with their shelf. */
  rot = 0
) {
  ctx.save();
  if (rot) {
    ctx.translate(x, y);
    ctx.rotate(rot);
    x = 0;
    y = 0;
  }
  ctx.font = labelFont(size, bold);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // a round join: the halo on bold capitals would otherwise spike at every corner
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2.5, size / 4);
  ctx.strokeStyle = dark ? 'rgba(19, 21, 24, 0.8)' : 'rgba(255,255,255,0.85)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = dark ? '#e8eaed' : '#333a33';
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** The pill's padding: a breath either side of the text, less above and below. */
const TAG_PAD_X = 7;
const TAG_PAD_Y = 3.5;

/**
 * A name with a background of its own: a pill of the surface colour, so it
 * reads whole over any label it lands on. For the names that are the point of
 * the map — the item searched for, a stop of a list (A17): nothing on the map
 * gives up its place for them, so they carry their own ground. `left` is the
 * pill's left edge (see tagWidth); returns how wide it is.
 */
export function drawTag(
  ctx: CanvasRenderingContext2D,
  left: number,
  y: number,
  text: string,
  size: number,
  bold: boolean,
  dark = false
): number {
  const width = tagWidth(ctx, text, size, bold);
  const h = size + TAG_PAD_Y * 2;
  ctx.save();
  ctx.shadowColor = dark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(17, 24, 19, 0.22)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 1;
  ctx.beginPath();
  // a pill: a straight run with a half-circle at each end
  ctx.moveTo(left + h / 2, y - h / 2);
  ctx.lineTo(left + width - h / 2, y - h / 2);
  ctx.arc(left + width - h / 2, y, h / 2, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(left + h / 2, y + h / 2);
  ctx.arc(left + h / 2, y, h / 2, Math.PI / 2, (3 * Math.PI) / 2);
  ctx.closePath();
  ctx.fillStyle = dark ? '#1f2328' : '#ffffff';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = dark ? '#3a4048' : 'rgba(29, 42, 32, 0.22)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.font = labelFont(size, bold);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = dark ? '#e8eaed' : '#1d2a20';
  ctx.fillText(text, left + width / 2, y);
  ctx.restore();
  return width;
}

/** How wide a name's pill is, measured in its own font. */
export function tagWidth(ctx: CanvasRenderingContext2D, text: string, size: number, bold: boolean): number {
  return labelWidth(ctx, text, size, bold) + TAG_PAD_X * 2;
}

/**
 * A sign in two parts on one baseline — its number in bold, what follows it
 * in ordinary weight — centred on (x, y) and turned like a name on the floor.
 * Returns how wide the whole sign is.
 */
export function drawSign(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  head: string,
  tail: string,
  size: number,
  dark = false,
  rot = 0
): number {
  const headW = labelWidth(ctx, head, size, true);
  const tailW = tail ? labelWidth(ctx, tail, size, false) : 0;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  // each part's centre: half the other part's width away from the sign's own
  drawLabel(ctx, x - (cos * tailW) / 2, y - (sin * tailW) / 2, head, size, true, dark, rot);
  if (tail) drawLabel(ctx, x + (cos * headW) / 2, y + (sin * headW) / 2, tail, size, false, dark, rot);
  return headW + tailW;
}
