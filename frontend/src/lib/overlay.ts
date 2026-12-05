/**
 * The overlay pass both engines share, drawn in screen space over the raster:
 * markers, aisle discs, trip stops, labels and the selection outline.
 */
import { type Camera3D, project } from './camera3d';
import { elementHeight } from './sceneBuild';
import { type Face, ROUTE } from './faces';
import { type LayeredBSP } from './bsp';
import { elementFootprint } from './pickFixture';
import { type LabelSpot, aisleNumber, drawLabel, floorLine, labelSpan, labelWidth, spotClears, spotOf } from './labels';
import { type MapTheme, TYPE_COLOR } from './mapColors';
import { type WorldPt, polyMidpoint, polyPoints } from './geometry';
import { placeGlyph } from './placeSymbols';
import { aisleIcon } from './aisleInfo';
import { type MapElement, labelHidden, metaOf } from '../types';

export interface Pin3D {
  productId: string;
  x: number;
  y: number;
  color: string;
  label?: string;
  focused?: boolean;
  /** When set, the item is stocked on a shelf: the dot sits on that wall face. */
  ax?: number;
  ay?: number;
  /** Anchor height (m) for the floating label/hit position — the shelf's top board. */
  az?: number;
  /** location id — returned in PinHit for precise hover targeting */
  locId?: string;
}

export interface PinHit {
  productId: string;
  /** location id (when the caller supplied one) — precise hover targeting */
  locId?: string;
  sx: number;
  sy: number;
}

/** Hoverable aisle symbol position (screen px). */
export interface AisleHit {
  elementId: string;
  sx: number;
  sy: number;
}

/** Everything the caller needs for hit-testing after a frame. */
export interface SceneHits {
  pins: PinHit[];
  aisles: AisleHit[];
}

/** What a frame draws besides the floor itself — the screen-space pass reads
 *  these, in either engine. */
export interface SceneInput {
  route?: WorldPt[] | null;
  pins?: Pin3D[];
  routeStart?: WorldPt | null;
  labels?: boolean;
  /** Multi-stop trip: numbered markers drawn in the overlay pass. */
  tripStops?: { productId: string; name: string; point: WorldPt }[];
  /** Visual theme — LIGHT (default) or DARK, following the app appearance. */
  theme?: MapTheme;
  /** Stroke a selection outline around this element's cap (3D selection). */
  selectedId?: string | null;
  /** Stroke a subtler preview outline around this element (hover picking). */
  hoverId?: string | null;
}

/** The classic renderer's frame: the shared input, plus its own raster. */
export interface ClassicFrameInput extends SceneInput {
  /** Exact depth ordering: one BSP per draw layer, built by the caller from the
   *  scene + stocking faces. */
  bsp: LayeredBSP[];
  /** The route's faces — never in the BSP: shelves would occlude the very line
   *  the shopper is following. Painted as a translucent overlay pass on top. */
  overlayFaces?: Face[];
  /** Loaded product photos by url — a face whose `photo` is here (and large
   *  enough, and near-parallelogram on screen) paints the image over its fill. */
  images?: Map<string, HTMLImageElement>;
}

/** Labels have a nominal size of 260 / depth px (clamped to at least 8.5).
 *  Under these nominal sizes there is no room for them: a shelf's name
 *  (written on the floor along it) appears closer than ~36 m. */
const SHELF_LABEL_MIN_PX = 7.2;

/** An aisle's name is written on the floor along it at any distance — the way
 *  the 2D map has it — and never smaller than this. */
const AISLE_NAME_MIN_PX = 10;

/** How much of its font size a name in capitals inks (no descenders). Its box
 *  is only this high, so names on neighbouring strips clear each other: at a
 *  big store's overview the aisle strips are some 13 px apart. */
const CAP_HEIGHT = 0.78;

/** Where an aisle's name could not be laid on the floor, the label above its
 *  disc stands in, but only this close: farther off a floor of aisles would
 *  write them all over one another. */
const AISLE_LABEL_MIN_PX = 4.5;

/**
 * Everything that sits in screen space over the raster: place markers and
 * aisle discs, trip stops, the route's ends, the element labels (laid out to
 * clear one another), the searched item's name and the selection outline.
 * Returns the pin and aisle-symbol positions for hit-testing.
 *
 * Both 3D engines end here. The classic one paints it straight over its own
 * Canvas2D raster; the WebGL one (threeScene.ts) over a transparent canvas
 * above the WebGL canvas — so taps, hover cards and labels are the same in
 * either.
 */
export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cam: Camera3D,
  elements: MapElement[],
  input: SceneInput,
  theme: MapTheme
): SceneHits {
  const hits: SceneHits = { pins: [], aisles: [] };
  const pitchSin = Math.sin(cam.pitch);
  // what the markers take on screen — the names written on the floor below
  // yield to them rather than printing over a marker or its label
  const occupied: LabelSpot[] = [];
  // entrance / exit / POI markers: ground disc + tall pole + glyph head —
  // big enough to spot from the default overview angle
  for (const el of elements) {
    if (el.shape !== 'point') continue;
    const g = el.geom;
    const base = project(cam, w, h, { x: g.x, y: g.y, z: 0 });
    const top = project(cam, w, h, { x: g.x, y: g.y, z: el.type === 'entrance' ? 2.7 : 2.0 });
    if (!base || !top) continue;
    const c = el.color || TYPE_COLOR[el.type];
    // common places read as symbols, not words — a matched glyph replaces the
    // name label entirely (see placeSymbols)
    const sym = placeGlyph(el.type, el.label);
    const glyph = sym ?? (el.type === 'entrance' ? '⬆' : el.type === 'exit' ? '⬇' : '★');
    // the entrance is the "you are here" marker — a taller pole and bigger head
    const big = el.type === 'entrance';
    const headR = big ? 14 : 10;
    // ground disc anchors the marker to its spot on the floor
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, big ? 16 : 11, Math.max((big ? 16 : 11) * pitchSin, 2), 0, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.globalAlpha = 0.35;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = c;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(top.x, top.y);
    ctx.stroke();
    // glyph head with a white ring
    ctx.beginPath();
    ctx.arc(top.x, top.y, headR, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    occupied.push(spotOf(top.x, top.y, headR * 2, headR * 2));
    ctx.fillStyle = '#fff';
    // entrance/exit read as crisp drawn arrows; other places keep their glyph
    if (el.type === 'entrance' || el.type === 'exit') {
      const s = headR / 14; // scale the arrow with the head
      ctx.save();
      ctx.translate(top.x, top.y + 0.5);
      if (el.type === 'exit') ctx.rotate(Math.PI);
      ctx.beginPath();
      ctx.moveTo(0, -6 * s);
      ctx.lineTo(5 * s, 1 * s);
      ctx.lineTo(2 * s, 1 * s);
      ctx.lineTo(2 * s, 6 * s);
      ctx.lineTo(-2 * s, 6 * s);
      ctx.lineTo(-2 * s, 1 * s);
      ctx.lineTo(-5 * s, 1 * s);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else {
      ctx.font = `700 ${big ? 15 : 11}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(glyph, top.x, top.y + 0.5);
    }
    if (el.label && !sym && !labelHidden(el)) {
      drawLabel(ctx, top.x + headR + 5, top.y, el.label, 12, true, theme.dark);
      occupied.push(spotOf(top.x + headR + 5, top.y, labelWidth(ctx, el.label, 12, true), 12));
    }
  }

  // aisle symbols: floating disc above the aisle's midpoint; hovering it (see
  // AisleHit) shows what's stocked along the aisle. The aisle's NAME is
  // written on the floor in the label pass below (namedAisles); the label
  // that used to float above the disc is kept in reserve for an aisle whose
  // name did not fit on the floor
  const floatingAisles: { el: MapElement; x: number; y: number; depth: number }[] = [];
  const namedAisles = new Set<string>();
  for (const el of elements) {
    if (el.type !== 'aisle') continue;
    let mid: { x: number; y: number } | null = null;
    if (el.shape === 'polyline') mid = polyMidpoint(polyPoints(el));
    else if (el.shape === 'rect') {
      const r = el.geom;
      mid = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    }
    if (!mid) continue;
    const base = project(cam, w, h, { x: mid.x, y: mid.y, z: 0.1 });
    const top = project(cam, w, h, { x: mid.x, y: mid.y, z: 2.3 });
    if (!base || !top) continue;
    // a floor of numbered aisles drew a chain of plain discs across itself at
    // every zoom — an aisle with no icon only shows its disc once its name
    // would too; iconned aisles keep theirs as wayfinding at any distance
    const aisleHasIcon = !!aisleIcon(el);
    if (!aisleHasIcon && 260 / base.depth < AISLE_LABEL_MIN_PX * 1.4) continue;
    ctx.strokeStyle = 'rgba(93, 110, 100, 0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(top.x, top.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(top.x, top.y, 11, 0, Math.PI * 2);
    ctx.fillStyle = theme.dark ? '#1c1f23' : '#f4f6f1';
    ctx.fill();
    ctx.strokeStyle = theme.dark ? '#9ba3ad' : '#5d6e64';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = theme.dark ? '#e8eaed' : '#33413a';
    ctx.font = '800 12px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(aisleIcon(el) ?? '≡', top.x, top.y + 0.5);
    occupied.push(spotOf(top.x, top.y, 22, 22));
    hits.aisles.push({ elementId: el.id, sx: top.x, sy: top.y });
    if (el.label && !labelHidden(el)) floatingAisles.push({ el, x: top.x, y: top.y, depth: base.depth });
  }

  // numbered trip stop markers (A1) — drawn above the route discs, each with
  // its item's name so a multi-stop trip reads entirely from the map
  for (const [i, stop] of (input.tripStops ?? []).entries()) {
    const pr = project(cam, w, h, { x: stop.point.x, y: stop.point.y, z: 0.1 });
    if (!pr) continue;
    ctx.beginPath();
    ctx.arc(pr.x, pr.y, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#e4572e';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `700 11px 'Inter Variable', 'Inter', ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), pr.x, pr.y + 0.5);
    const name = stop.name.length > 24 ? `${stop.name.slice(0, 23)}…` : stop.name;
    drawLabel(ctx, pr.x + 17, pr.y, `${name}`, 11, false, theme.dark);
    occupied.push(spotOf(pr.x, pr.y, 20, 20), spotOf(pr.x + 17, pr.y, labelWidth(ctx, name, 11, false), 11));
  }

  // route endpoint markers
  if (input.route && input.route.length > 1) {
    if (input.routeStart) drawFloorDisc(ctx, cam, w, h, input.routeStart, 0.5, '#2f6f3e', pitchSin);
    const goal = input.route[input.route.length - 1];
    drawFloorDisc(ctx, cam, w, h, goal, 0.5, ROUTE.ribbon, pitchSin);
  }

  // product pins carry no drawn markers in 3D — the item squares on the shelf
  // faces ARE the pins. This pass only keeps taps working and collects the
  // searched item's floating label — it draws AFTER the element labels below,
  // so the one you searched for sits in front of every other label.
  const focusLabels: { x: number; y: number; text: string }[] = [];
  for (const pin of input.pins ?? []) {
    const ax = pin.ax ?? pin.x;
    const ay = pin.ay ?? pin.y;
    const at = project(cam, w, h, { x: ax, y: ay, z: pin.az ?? 1.5 });
    if (!at) continue;
    hits.pins.push({ productId: pin.productId, locId: pin.locId, sx: at.x, sy: at.y });
    if (pin.focused && pin.label) focusLabels.push({ x: at.x, y: at.y - 10, text: pin.label });
  }

  // element labels (zones / aisles / shelves) — readable wayfinding. Three
  // rounds, each yielding to what is already written: areas (zones and the
  // rest, in the order the elements list them), then the aisles' names on the
  // floor, then shelf titles — a title that would write over an aisle's name
  // comes in on zooming, as it does on the 2D map
  if (input.labels !== false) {
    const drawnAt = new Map<string, { x: number; y: number }>();
    const drawn: LabelSpot[] = occupied; // the markers' ground — every name written adds to it
    const roundOf = (el: MapElement) => (el.type === 'shelf' ? 2 : el.type === 'aisle' ? 1 : 0);
    for (let round = 0; round <= 2; round++) {
      for (const el of elements) {
        if (!el.label || labelHidden(el)) continue;
        if (el.shape === 'point') continue; // markers label themselves next to the pole — a second pass would double them
        if (el.type === 'wall') continue; // walls carry no floating labels in the 3D preview
        if (roundOf(el) !== round) continue;
        let c: WorldPt | null = null;
        let topZ = 0;
        let rot = 0;
        // a shelf's title and an aisle's name lie ON the floor: painted along
        // it as seen from this camera (flipped so they never read upside-down),
        // at ground level — signage on the tile, not pinned to the cap
        const onFloor = el.type === 'shelf' || el.type === 'aisle';
        let runPx = 0; // its length on screen: the room the name has
        if (el.shape === 'rect') {
          const r = el.geom;
          c = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
          topZ = elementHeight(el);
          if (onFloor) {
            const a = (r.rot * Math.PI) / 180;
            const long = r.w >= r.h ? a : a + Math.PI / 2;
            const half = Math.max(r.w, r.h) / 2;
            const line = floorLine(cam, w, h, { x: c.x - Math.cos(long) * half, y: c.y - Math.sin(long) * half }, { x: c.x + Math.cos(long) * half, y: c.y + Math.sin(long) * half });
            if (line) {
              rot = line.rot;
              runPx = line.runPx;
            }
          }
        } else if (el.shape === 'polygon') {
          const pts = polyPoints(el) as WorldPt[];
          c = pts.reduce((a, p) => ({ x: a.x + p.x / pts.length, y: a.y + p.y / pts.length }), { x: 0, y: 0 });
          topZ = elementHeight(el);
        } else if (el.type === 'aisle') {
          // a strip between shelf runs: its name stands on the strip's middle,
          // turned along the stretch of it it stands on
          const span = labelSpan(polyPoints(el));
          if (!span) continue;
          c = span.at;
          const line = floorLine(cam, w, h, span.from, span.to);
          if (line) {
            rot = line.rot;
            runPx = line.runPx;
          }
        }
        if (!c) continue;
        const pr = project(cam, w, h, { x: c.x, y: c.y, z: onFloor ? 0.05 : topZ + 0.05 });
        // deep-cull only past 200 — big floors (72×50 m) lost whole sections of
        // labels whenever the camera rotated to the far side
        if (!pr) continue;
        // deep-cull only past 200 — big floors (72×50 m) lost whole sections of
        // labels whenever the camera rotated to the far side. Not an aisle's
        // name: a store the size of a Home Depot is 180–230 m deep at its
        // default view, and its far aisles are as much the wayfinding as its
        // near ones (only what fits along its strip is written, far or near)
        if (el.type !== 'aisle' && pr.depth > 200) continue;
        if (pr.x < -40 || pr.x > w + 40 || pr.y < -20 || pr.y > h + 20) continue;
        // a shelf's name needs the shelf to be wide enough on screen to hold
        // it: from far off a floor of a hundred shelves would pile its names
        // up in the middle. They come in on zooming; department names (not on
        // the floor) show at any distance, and so do the aisles' — only where
        // they fit.
        if (el.type === 'shelf' && 260 / pr.depth < SHELF_LABEL_MIN_PX) continue;
        // same text projected nearby (e.g. "Aisle 1" on adjacent segments) → draw once
        const key = el.label.trim().toLowerCase();
        const prev = drawnAt.get(key);
        if (prev && Math.hypot(prev.x - pr.x, prev.y - pr.y) < 140) continue;
        drawnAt.set(key, { x: pr.x, y: pr.y });
        let size = Math.max(8.5, Math.min(14, 260 / pr.depth));
        // an aisle's name is the wayfinding: never the smallest print on the floor
        const isAisle = el.type === 'aisle';
        if (isAisle) size = Math.max(AISLE_NAME_MIN_PX, size);
        const scale = metaOf(el).labelScale;
        if (typeof scale === 'number') size = Math.min(30, size * scale);
        // an aisle is named in capitals, as the 2D map writes it — and when its
        // strip is too short on screen for the whole name, its number alone
        // stands in, hung the way the store itself hangs it
        const texts = isAisle ? [el.label.toUpperCase(), aisleNumber(el.label) ?? ''] : [el.label];
        const inkH = isAisle ? size * CAP_HEIGHT : size;
        // …and only where it fits: a floor name has to lie along its shelf or
        // strip and clear what is already written (areas come first, so a zone
        // keeps its name; one that would write over it comes in on zooming)
        for (const text of texts) {
          if (!text) continue;
          const textPx = labelWidth(ctx, text, size, isAisle);
          if (onFloor && textPx > runPx) continue;
          const spot = spotOf(pr.x, pr.y, textPx, inkH, rot);
          if (drawn.some((b) => !spotClears(spot, b))) continue;
          drawn.push(spot);
          drawLabel(ctx, pr.x, pr.y, text, size, isAisle, theme.dark, rot);
          if (isAisle) namedAisles.add(el.id);
          break;
        }
      }
    }
    // an aisle whose name would not lie on the floor keeps the label above its
    // disc, close up (the discs themselves are the hover targets at any zoom)
    for (const f of floatingAisles) {
      if (!namedAisles.has(f.el.id) && 260 / f.depth >= AISLE_LABEL_MIN_PX) {
        drawLabel(ctx, f.x, f.y - 17, f.el.label.toUpperCase(), 11.5, true, theme.dark);
      }
    }
  }

  // the searched item's name draws after every other label — always on top
  for (const l of focusLabels) drawLabel(ctx, l.x, l.y, l.text, 13, true, theme.dark);

  // 3D selection / hover preview: outline the element's cap so what is (or
  // would be) selected is readable from any angle
  if (input.selectedId || input.hoverId) {
    const id = input.selectedId || input.hoverId;
    const sel = elements.find((el) => el.id === id);
    const fp = sel ? elementFootprint(sel) : null;
    const hoveredOnly = !input.selectedId && input.hoverId === id;
    if (sel && fp) {
      const capPoly = fp.base.map((p) => project(cam, w, h, { x: p.x, y: p.y, z: fp.h }));
      if (capPoly.every((p) => p !== null)) {
        const pts = capPoly.map((p) => ({ x: p!.x, y: p!.y }));
        ctx.beginPath();
        ctx.moveTo(pts[0]!.x, pts[0]!.y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
        ctx.closePath();
        if (!hoveredOnly) {
          ctx.fillStyle = 'rgba(228, 87, 46, 0.10)';
          ctx.fill();
        }
        ctx.strokeStyle = hoveredOnly ? 'rgba(228, 87, 46, 0.65)' : '#e4572e';
        ctx.lineWidth = hoveredOnly ? 1.8 : 2.5;
        if (!hoveredOnly) ctx.setLineDash([7, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    } else if (sel?.shape === 'point') {
      const g = sel.geom;
      const pr = project(cam, w, h, { x: g.x, y: g.y, z: 1.0 });
      if (pr) {
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, hoveredOnly ? 12 : 15, 0, Math.PI * 2);
        ctx.strokeStyle = hoveredOnly ? 'rgba(228, 87, 46, 0.65)' : '#e4572e';
        ctx.lineWidth = hoveredOnly ? 1.8 : 2.5;
        if (!hoveredOnly) ctx.setLineDash([7, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  return hits;
}

function drawFloorDisc(
  ctx: CanvasRenderingContext2D,
  cam: Camera3D,
  w: number,
  h: number,
  at: WorldPt,
  rM: number,
  color: string,
  pitchSin: number
) {
  const c = project(cam, w, h, { x: at.x, y: at.y, z: 0 });
  const edge = project(cam, w, h, { x: at.x + rM, y: at.y, z: 0 });
  if (!c || !edge) return;
  const rx = Math.abs(edge.x - c.x);
  ctx.beginPath();
  ctx.ellipse(c.x, c.y, rx, Math.max(rx * pitchSin, 1), 0, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.9;
  ctx.fill();
  ctx.globalAlpha = 1;
}
