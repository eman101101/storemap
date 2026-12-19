/**
 * The overlay pass, drawn in screen space over the 3D map's raster (Map3D
 * paints it on a transparent canvas above the WebGL one): markers, aisle
 * discs, trip stops, labels and the selection outline.
 */
import { type Camera3D, DEFAULT_FOV, project } from './camera3d';
import { elementHeight } from './sceneBuild';
import { ROUTE } from './faces';
import { elementFootprint } from './pickFixture';
import { type LabelSpot, drawLabel, drawSign, floorLine, labelSpan, labelWidth, spotClears, spotOf } from './labels';
import { type MapTheme, TYPE_COLOR } from './mapColors';
import { type WorldPt, polyMidpoint, polyPoints } from './geometry';
import { placeGlyph, placeMarker } from './placeSymbols';
import { MARKER_SIZE, strokeIcon } from './markerIcons';
import { aisleIcon, type AisleSign } from './aisleInfo';
import { LABEL_ZOOM } from './labelZoom';
import { isTextLabel, type MapElement, labelHidden, labelScaleOf } from '../types';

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

/** What a frame draws besides the floor itself — the screen-space pass reads these. */
export interface SceneInput {
  route?: WorldPt[] | null;
  pins?: Pin3D[];
  routeStart?: WorldPt | null;
  labels?: boolean;
  /** Multi-stop trip: numbered markers drawn in the overlay pass. */
  tripStops?: { productId: string; name: string; point: WorldPt }[];
  /** Visual theme — LIGHT (default) or DARK, following the app appearance. */
  theme?: MapTheme;
  /** A13: what each aisle's sign says, by element id — its number and what it
   *  holds (aisleSign). Without one an aisle keeps its name. */
  aisleSigns?: Map<string, AisleSign>;
  /** A16: the canvas height this map's zoom is judged by, where it is not the
   *  canvas's own. A map drawn small — the homepage's showcase — would open
   *  its sections a step or three later than the map it shows, at its size. */
  zoomHeight?: number;
  /** Stroke a selection outline around this element's cap (3D selection). */
  selectedId?: string | null;
  /** Stroke a subtler preview outline around this element (hover picking). */
  hoverId?: string | null;
}

/** Labels have a nominal size of 260 / depth px (clamped to at least 8.5) —
 *  how large each is written, once the zoom has let it in (lib/labelZoom). */

/** An aisle's name is written on the floor along it — the way the 2D map has
 *  it — and never smaller than this. */
const AISLE_NAME_MIN_PX = 10;

/** How much of its font size a name in capitals inks (no descenders). Its box
 *  is only this high, so names on neighbouring strips clear each other: at a
 *  big store's overview the aisle strips are some 13 px apart. */
const CAP_HEIGHT = 0.78;

/** An aisle's disc and its label stand in for its name on the floor only this
 *  close: farther off a floor of aisles would write them all over one another. */
const AISLE_LABEL_MIN_PX = 4.5;

/** An aisle's text hung over the middle of its run, where it would not lie
 *  along its strip: this size, and the rows a crowded one steps through. */
const HUNG_LABEL_PX = 11.5;
const HUNG_ROWS_PX = 19;

/** Pixels to a metre of the floor this far from the eye. */
function pxPerMetre(h: number, cam: Camera3D, depth: number): number {
  return h / 2 / Math.tan((cam.fov ?? DEFAULT_FOV) / 2) / depth;
}

/**
 * Everything that sits in screen space over the raster: place markers and
 * aisle discs, trip stops, the route's ends, the element labels (laid out to
 * clear one another), the searched item's name and the selection outline.
 * Returns the pin and aisle-symbol positions for hit-testing.
 *
 * It goes on a transparent canvas above the WebGL one (threeScene.ts): the
 * raster may be rebuilt by the frame while this stays as legible as text can
 * be, and taps, hover cards and labels are worked out in the same pass.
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
  // the height the zoom of each label is judged by (A16): the canvas's own, or
  // the one a map drawn small is judged as if it had
  const zoomH = input.zoomHeight ?? h;
  // what the markers take on screen — the names written on the floor below
  // yield to them rather than printing over a marker or its label
  const occupied: LabelSpot[] = [];
  // A11: entrance / exit / POI markers: ground disc + tall pole + a head
  // that is the place's icon in a circle — big enough to spot from the
  // default overview angle, and drawn as the 2D map draws it (MapCanvas)
  for (const el of elements) {
    if (el.shape !== 'point') continue;
    const g = el.geom;
    // B13: a label is its name, floating where it stands at eye height — no pole, no disc
    if (isTextLabel(el)) {
      if (!el.label || labelHidden(el)) continue;
      const at = project(cam, w, h, { x: g.x, y: g.y, z: 1.6 });
      if (!at || at.depth > 200) continue;
      drawLabel(ctx, at.x, at.y, el.label, 13, true, theme.dark);
      occupied.push(spotOf(at.x, at.y, labelWidth(ctx, el.label, 13, true), 13));
      continue;
    }
    const base = project(cam, w, h, { x: g.x, y: g.y, z: 0 });
    const top = project(cam, w, h, { x: g.x, y: g.y, z: el.type === 'entrance' ? 2.7 : 2.0 });
    if (!base || !top) continue;
    const c = el.color || TYPE_COLOR[el.type];
    // the entrance is the "you are here" marker — a taller pole and bigger head
    const big = el.type === 'entrance';
    const size = big ? MARKER_SIZE.entrance : MARKER_SIZE.place;
    const headR = size.r;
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
    // the head: the colour filled under a soft shadow, ringed in white
    ctx.save();
    ctx.shadowColor = 'rgba(17, 24, 19, 0.35)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;
    ctx.beginPath();
    ctx.arc(top.x, top.y, headR, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(top.x, top.y, headR, 0, Math.PI * 2);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();
    occupied.push(spotOf(top.x, top.y, headR * 2, headR * 2));
    // in it, the place: a drawn icon for a fixture of the store, the
    // department's emoji for a place named after one (see lib/placeSymbols)
    const marker = placeMarker(el.type, el.label);
    ctx.fillStyle = '#fff';
    if (marker.kind === 'icon') {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = size.stroke;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      strokeIcon(ctx, marker.icon, top.x - size.box / 2, top.y - size.box / 2, size.box);
    } else {
      ctx.font = `700 ${size.box - 1}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(marker.emoji, top.x, top.y + 0.5);
    }
    // a name no symbol stands in for is written beside the head
    if (el.label && !placeGlyph(el.type, el.label) && !labelHidden(el)) {
      drawLabel(ctx, top.x + headR + 5, top.y, el.label, 12, true, theme.dark);
      occupied.push(spotOf(top.x + headR + 5, top.y, labelWidth(ctx, el.label, 12, true), 12));
    }
  }

  // aisle symbols: floating disc above the aisle's midpoint; hovering it (see
  // AisleHit) shows what's stocked along the aisle. The aisle's NAME is
  // written on the floor in the label pass below (namedAisles)
  const namedAisles = new Set<string>();
  // A13: every labelled aisle has an anchor — the top of its pole, disc or no
  // disc: where its text hangs when it would not lie on the floor
  const aisleAnchors: { el: MapElement; x: number; y: number; depth: number; disc: boolean }[] = [];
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
    const labelled = !!el.label && !labelHidden(el);
    // A16: an aisle's name is the AISLES of a floor, and waits for their zoom
    // — judged where the aisle lies. (On a desktop's canvas a Home Depot's
    // farthest aisle is past three pixels to a metre at its full view; a
    // phone's is not, and there a floor of numbered aisles wrote them all
    // over one another.)
    const named = labelled && pxPerMetre(zoomH, cam, base.depth) >= LABEL_ZOOM.aisles;
    // a floor of numbered aisles drew a chain of plain discs across itself at
    // every zoom — an aisle with no icon only shows its disc once its name
    // would too; iconned aisles keep theirs as wayfinding at any distance
    const disc = !!aisleIcon(el) || 260 / base.depth >= AISLE_LABEL_MIN_PX * 1.4;
    if (!disc && !named) continue;
    if (disc) {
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
    }
    if (named) aisleAnchors.push({ el, x: top.x, y: top.y, depth: base.depth, disc });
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
    // A15: the name goes beside its number where that is clear — to the right,
    // over it, or to the left — and whole on the screen; stops that crowd each
    // other (a phone's map of a big store) keep their numbers, and the list below has the names
    const nameW = labelWidth(ctx, name, 11, false);
    const room = [
      spotOf(pr.x + 17 + nameW / 2, pr.y, nameW, 11),
      spotOf(pr.x, pr.y - 18, nameW, 11),
      spotOf(pr.x - 17 - nameW / 2, pr.y, nameW, 11),
    ];
    occupied.push(spotOf(pr.x, pr.y, 20, 20));
    const place = room.find((r) => r.x - r.hw >= 2 && r.x + r.hw <= w - 2 && occupied.every((b) => spotClears(r, b)));
    if (place) {
      drawLabel(ctx, place.x, place.y, name, 11, false, theme.dark);
      occupied.push(place);
    }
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
  // so the one you searched for sits in front of every other label, and takes
  // its room first: a name that would lie under it is left out by the rounds
  // below, not written only to be covered.
  const focusLabels: { x: number; y: number; text: string }[] = [];
  // A15: a stop of a trip already writes its item's name beside its number —
  // the same item, searched for as well, does not write it a second time over it
  const stopIds = new Set((input.tripStops ?? []).map((stop) => stop.productId));
  for (const pin of input.pins ?? []) {
    const ax = pin.ax ?? pin.x;
    const ay = pin.ay ?? pin.y;
    const at = project(cam, w, h, { x: ax, y: ay, z: pin.az ?? 1.5 });
    if (!at) continue;
    hits.pins.push({ productId: pin.productId, locId: pin.locId, sx: at.x, sy: at.y });
    if (pin.focused && pin.label && !stopIds.has(pin.productId)) {
      focusLabels.push({ x: at.x, y: at.y - 10, text: pin.label });
      // where it will lie (kept whole on a narrow screen, as it is drawn below)
      const half = labelWidth(ctx, pin.label, 13, true) / 2;
      occupied.push(spotOf(Math.max(half + 6, Math.min(w - half - 6, at.x)), at.y - 10, half * 2, 13));
    }
  }

  // element labels (zones / aisles / shelves) — readable wayfinding. Three
  // rounds, each yielding to what is already written: areas (zones and the
  // rest, in the order the elements list them), then the aisles' names on the
  // floor, then shelf titles — a title that would write over an aisle's name
  // comes in on zooming, as it does on the 2D map. Which KINDS are in at all
  // is the labels-by-zoom rule (A16, lib/labelZoom.ts): areas at any zoom, an
  // aisle from three pixels to a metre where it lies, a shelf's title from
  // fourteen.
  /** An aisle's text in the two parts it is written in: the number, bold,
   *  and what follows it. At the zoom that signs an aisle and with a sign to
   *  show, that is the sign; anywhere else, its name. */
  const aisleText = (el: MapElement, ppm: number): [string, string] => {
    const name = el.label.toUpperCase();
    const sign = ppm >= LABEL_ZOOM.signs ? input.aisleSigns?.get(el.id) : undefined;
    return sign && sign.categories.length ? [sign.head, ` · ${sign.categories.join(' · ')}`] : [name, ''];
  };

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
        // behind the camera, or within its near plane: nothing to draw
        if (!pr) continue;
        const isAisle = el.type === 'aisle';
        // deep-cull only past 200 — big floors (72×50 m) lost whole sections of
        // labels whenever the camera rotated to the far side. Not an aisle's
        // name: a store the size of a Home Depot is 180–230 m deep at its
        // default view, and its far aisles are as much the wayfinding as its
        // near ones (only what fits along its strip is written, far or near —
        // and whether it is written at all is its zoom's to say, just below)
        if (!isAisle && pr.depth > 200) continue;
        if (pr.x < -40 || pr.x > w + 40 || pr.y < -20 || pr.y > h + 20) continue;
        // A16: each label is let in by the zoom where IT lies. A shelf's title
        // comes in from fourteen pixels to a metre of floor at the shelf (from
        // far off a floor of a hundred shelves would pile its names up in the
        // middle), an aisle's from three. Department names are not on the
        // floor and show at any distance.
        const ppm = pxPerMetre(zoomH, cam, pr.depth);
        if (el.type === 'shelf' && ppm < LABEL_ZOOM.sections) continue;
        if (isAisle && ppm < LABEL_ZOOM.aisles) continue;
        // same text projected nearby (e.g. "Aisle 1" on adjacent segments) → draw once
        const key = el.label.trim().toLowerCase();
        const prev = drawnAt.get(key);
        if (prev && Math.hypot(prev.x - pr.x, prev.y - pr.y) < 140) continue;
        drawnAt.set(key, { x: pr.x, y: pr.y });
        let size = Math.max(8.5, Math.min(14, 260 / pr.depth));
        // an aisle's name is the wayfinding: never the smallest print on the floor
        if (isAisle) size = Math.max(AISLE_NAME_MIN_PX, size);
        size = Math.min(30, size * labelScaleOf(el));
        // an aisle is named in capitals, as the 2D map writes it. A13: one
        // text at one zoom — its sign where the map is close enough to read
        // what the aisle holds, its name anywhere else — and never a shorter
        // one for a turn of the camera: a strip too short on screen for it is
        // left to hang over the middle of the aisle (after the rounds)
        const parts = isAisle ? aisleText(el, ppm) : null;
        const inkH = isAisle ? size * CAP_HEIGHT : size;
        const textPx = parts
          ? labelWidth(ctx, parts[0], size, true) + (parts[1] ? labelWidth(ctx, parts[1], size, false) : 0)
          : labelWidth(ctx, el.label, size, false);
        // …and only where it fits: a floor name has to lie along its shelf or
        // strip and clear what is already written (areas come first, so a zone
        // keeps its name; one that would write over it comes in on zooming)
        if (onFloor && textPx > runPx) continue;
        const spot = spotOf(pr.x, pr.y, textPx, inkH, rot);
        if (drawn.some((b) => !spotClears(spot, b))) continue;
        drawn.push(spot);
        if (parts) drawSign(ctx, pr.x, pr.y, parts[0], parts[1], size, theme.dark, rot);
        else drawLabel(ctx, pr.x, pr.y, el.label, size, false, theme.dark, rot);
        if (isAisle) namedAisles.add(el.id);
      }
    }
    // A13: an aisle whose text would not lie along its strip keeps all of it,
    // hung over the middle of its run — above its disc where the disc is up
    // (the discs are the hover targets at any zoom; a hung text is one too).
    // The nearest aisles hang first; a crowded one steps a row up, then down,
    // before it goes without — and goes without rather than written shorter.
    const waiting = aisleAnchors.filter((a) => !namedAisles.has(a.el.id)).sort((a, b) => a.depth - b.depth);
    for (const a of waiting) {
      if (a.x < -40 || a.x > w + 40 || a.y < -20 || a.y > h + 20) continue;
      const parts = aisleText(a.el, pxPerMetre(zoomH, cam, a.depth));
      const textPx = labelWidth(ctx, parts[0], HUNG_LABEL_PX, true) + (parts[1] ? labelWidth(ctx, parts[1], HUNG_LABEL_PX, false) : 0);
      for (const row of [0, -1, 1, -2, 2]) {
        const y = a.y - (a.disc ? 17 : 0) + row * HUNG_ROWS_PX;
        const spot = spotOf(a.x, y, textPx, HUNG_LABEL_PX);
        if (drawn.some((b) => !spotClears(spot, b))) continue;
        drawn.push(spot);
        drawSign(ctx, a.x, y, parts[0], parts[1], HUNG_LABEL_PX, theme.dark);
        if (!a.disc) hits.aisles.push({ elementId: a.el.id, sx: a.x, sy: y });
        break;
      }
    }
  }

  // the searched item's name draws after every other label — always on top,
  // and never off the edge of a narrow screen: it slides in from the side
  for (const l of focusLabels) {
    const half = labelWidth(ctx, l.text, 13, true) / 2;
    drawLabel(ctx, Math.max(half + 6, Math.min(w - half - 6, l.x)), l.y, l.text, 13, true, theme.dark);
  }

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
      const pr = project(cam, w, h, { x: g.x, y: g.y, z: isTextLabel(sel) ? 1.6 : 1.0 });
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
