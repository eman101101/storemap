/**
 * The overlay pass, drawn in screen space over the 3D map's raster (Map3D
 * paints it on a transparent canvas above the WebGL one): markers, aisle
 * discs, trip stops, labels and the selection outline.
 */
import { type Camera3D, cameraEye, DEFAULT_FOV, project, type V3 } from './camera3d';
import { elementHeight } from './sceneBuild';
import { ROUTE } from './faces';
import { elementFootprint, footprintSegments, rayPrismT } from './pickFixture';
import { type LabelSpot, drawLabel, drawSign, drawTag, floorLine, labelSpan, labelWidth, spotClears, spotOf, tagWidth } from './labels';
import { type MapTheme, TYPE_COLOR } from './mapColors';
import { type WorldPt, polyMidpoint, polyPoints } from './geometry';
import { placeGlyph, placeMarker } from './placeSymbols';
import { MARKER_ICONS, MARKER_SIZE, strokeIcon } from './markerIcons';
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

/**
 * A24: which of the floating icons a map draws over its floor. 'all': every
 * aisle's disc on its pole and every place's marker — what the editor has,
 * since there they are what is being edited. 'entrances': the ways in alone,
 * as a shopper's map and the homepage's hero have them — a round mark above
 * every aisle, and a head over every till, cash point and way out, were the
 * clutter of a first look, and the way in is the one thing on a floor a
 * shopper starts from. Nothing else changes: an aisle keeps its name or its
 * sign, and a place its label, as before.
 */
export type FloatingIcons = 'all' | 'entrances';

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
  /** A17: false leaves the map's own labels off — aisle names and signs, shelf
   *  titles, areas' and places' names — as the search's switch asks. What the
   *  search itself puts on the map (the item's name, a list's stops) stays. */
  labels?: boolean;
  /** A24: which floating icons are drawn — every one ('all', the default) or the ways in alone ('entrances'). */
  floatingIcons?: FloatingIcons;
  /** Multi-stop trip: numbered markers drawn in the overlay pass. */
  tripStops?: { productId: string; name: string; point: WorldPt }[];
  /** Visual theme — LIGHT (default) or DARK, following the app appearance. */
  theme?: MapTheme;
  /** A13: what each aisle's sign says, by element id — its number and what it
   *  holds (aisleSign). Without one an aisle keeps its name. */
  aisleSigns?: Map<string, AisleSign>;
  /** A17: false leaves the map's own labels off — aisle names and signs, shelf
   *  titles, areas' names, place names — as the search's switch asks. What the
   *  search itself puts on the map (the item's name, a list's stops) stays. */
  /** Stroke a selection outline around this element's cap (3D selection). */
  selectedId?: string | null;
  /** Stroke a subtler preview outline around this element (hover picking). */
  hoverId?: string | null;
}

/** A label is never written smaller than this. A shelf's title shrinks to lie
 *  along its shelf, as the 2D map's does, down to here and no further. */
const TITLE_MIN_PX = 8.5;

/** How large a label is written, once the zoom has let it in (lib/labelZoom):
 *  260 / the eye's distance px, clamped to 8.5–14. The same for every label
 *  on the floor (A17): judged at each label's own depth, the near half of a
 *  store wrote larger than the far half, and turning the camera swapped them. */
function labelPx(cam: Camera3D): number {
  return Math.max(TITLE_MIN_PX, Math.min(14, 260 / cam.dist));
}

/** An aisle's name is written on the floor along it — the way the 2D map has
 *  it — and never smaller than this. */
const AISLE_NAME_MIN_PX = 10;

/** An aisle's disc stands in for its name on the floor only this close:
 *  farther off a floor of aisles would hang a chain of discs across itself. */
const AISLE_LABEL_MIN_PX = 4.5;

/** An aisle's text hung over the middle of its run, where it would not lie
 *  along its strip: this size, and the rows a crowded one steps through. */
const HUNG_LABEL_PX = 11.5;
const HUNG_ROWS_PX = 19;
/** How many rows up a hung text may step over others hung beside it. */
const HUNG_MAX_ROWS = 6;

/** A hair of floor between two names, where they are measured in metres
 *  (spotClears keeps its own hair in pixels). */
const CLAIM_GAP_M = 0.05;

/** How tall a fixture has to be to cover anything: lower it is a marking on
 *  the floor, and hides no name. Walls are left out altogether: they are the
 *  shell the eye looks in over, and a title against the near wall — the
 *  magazine rack by the door — is as much a title seen from outside as from in. */
const STANDER_MIN_M = 0.3;

/** A fixture that can stand between the eye and a name: the prisms picking
 *  reads it by (lib/pickFixture), and one circle about the lot of them. */
interface Stander { id: string; bases: WorldPt[][]; h: number; cx: number; cy: number; r: number }

/** Every fixture of the floor with the height to cover a label (A17). */
export function standersOf(elements: MapElement[]): Stander[] {
  const out: Stander[] = [];
  for (const el of elements) {
    if (el.type === 'wall') continue;
    const h = elementHeight(el);
    if (h < STANDER_MIN_M) continue;
    const bases = footprintSegments(el);
    if (!bases.length) continue;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const base of bases) {
      for (const p of base) {
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
      }
    }
    out.push({ id: el.id, bases, h, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, r: Math.hypot(x1 - x0, y1 - y0) / 2 });
  }
  return out;
}

/**
 * A17: whether a fixture stands between the eye and a point — the line of
 * sight cut by a shelf, a counter, before it reaches the point. For a shelf's
 * title this is the one thing that hides it and changes as the camera turns:
 * the name on the far side of a gondola is covered by the gondola itself. The
 * fixture the point belongs to covers nothing of its own. An aisle's name and
 * an area's are wayfinding, and are not asked of it: written on the floor they
 * may be out of sight behind a freezer wall from one side, and a sign that
 * went with the turn was the very thing this rule ends.
 */
export function sightCovered(eye: V3, at: V3, own: string | null, standers: Stander[]): boolean {
  const dx = at.x - eye.x;
  const dy = at.y - eye.y;
  const len2 = dx * dx + dy * dy;
  for (const o of standers) {
    if (o.id === own) continue;
    // the fixture's circle against the line of sight as the floor sees it: nowhere near it, nothing to ask
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((o.cx - eye.x) * dx + (o.cy - eye.y) * dy) / len2)) : 0;
    const qx = eye.x + dx * t - o.cx;
    const qy = eye.y + dy * t - o.cy;
    if (qx * qx + qy * qy > o.r * o.r) continue;
    for (const base of o.bases) {
      // the sight line as a ray of its own length: it is cut if it enters the
      // prism anywhere short of the point
      const enter = rayPrismT({ ox: eye.x, oy: eye.y, oz: eye.z, dx, dy, dz: at.z - eye.z }, base, o.h);
      if (enter !== null && enter < 1 - 1e-6) return true;
    }
  }
  return false;
}

/** Pixels to a metre of the floor this far from the eye. */
function pxPerMetre(h: number, cam: Camera3D, depth: number): number {
  return h / 2 / Math.tan((cam.fov ?? DEFAULT_FOV) / 2) / depth;
}

/**
 * Everything that sits in screen space over the raster: the route's ends,
 * aisle discs, the element labels (which are on is settled by the floor and
 * the zoom, A17, and only a shelf in the way hides one), place markers,
 * trip stops, the searched item's name and the selection outline.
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
  // A17: the zoom of the VIEW — pixels to a metre of floor where the camera
  // looks. It is the number the labels key marks (onZoom), and it is the same
  // whichever way the camera is turned or where it is panned, so it is what
  // opens the sections for the whole floor at once (A16, lib/labelZoom.ts).
  // Judged at each label's own depth instead, the near half of a store came in
  // before the far half, and a turn of the camera swapped them.
  // It is judged by the canvas's own height, whatever that is (A19): a map
  // drawn small — the homepage's hero — opens its sections at the zoom it
  // really has, as its camera flies in. Judged as a taller map's, it had
  // every label on at once, at every distance.
  const viewPpm = pxPerMetre(h, cam, cam.dist);
  const labelsOn = input.labels !== false;
  // A24: a shopper's map draws the ways in alone among its floating icons
  const entrancesOnly = input.floatingIcons === 'entrances';
  const stops = input.tripStops ?? [];
  const eye = cameraEye(cam);
  const offScreen = (p: { x: number; y: number }) => p.x < -40 || p.x > w + 40 || p.y < -20 || p.y > h + 20;

  // route endpoint markers
  if (input.route && input.route.length > 1) {
    if (input.routeStart) drawFloorDisc(ctx, cam, w, h, input.routeStart, 0.5, '#2f6f3e', pitchSin);
    const goal = input.route[input.route.length - 1];
    drawFloorDisc(ctx, cam, w, h, goal, 0.5, ROUTE.ribbon, pitchSin);
  }

  // aisle symbols: floating disc above the aisle's midpoint; hovering it (see
  // AisleHit) shows what's stocked along the aisle. The aisle's NAME is
  // written on the floor in the label pass below, or hung from its anchor
  // there. Every labelled aisle has an anchor — the top of its pole, disc or
  // no disc (A13).
  const anchors = new Map<string, { x: number; y: number; at: WorldPt; disc: boolean }>();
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
    const named = labelled && viewPpm >= LABEL_ZOOM.aisles;
    // a floor of numbered aisles drew a chain of plain discs across itself at
    // every zoom — an aisle with no icon only shows its disc once its name
    // would too; iconned aisles keep theirs as wayfinding at any distance.
    // Judged by the view, as the names are (A17): near aisles had theirs and
    // far ones not, and a turn of the camera dealt them out again. A24: a
    // shopper's map has none of them, however near it is
    const disc = !entrancesOnly && (!!aisleIcon(el) || 260 / cam.dist >= AISLE_LABEL_MIN_PX * 1.4);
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
      hits.aisles.push({ elementId: el.id, sx: top.x, sy: top.y });
    }
    if (named) anchors.set(el.id, { x: top.x, y: top.y, at: { x: mid.x, y: mid.y }, disc });
  }

  // A20: where each place's marker will stand on screen — its head, what every
  // later name keeps off — and the list of the names written so far, as they
  // lie on screen. Markers and their names come after the labels and move none
  // of them (A17); a marker's NAME is a name like any other, and gives way
  // where it would cross one written before it, another marker's head or
  // another's name. It is written again on zooming in, as the floor spreads
  // out under it: zoomed out far — the homepage's hero on a phone — the places'
  // names were the pile, every one written whatever lay under it.
  type ScreenPt = NonNullable<ReturnType<typeof project>>;
  const heads: LabelSpot[] = [];
  const markers: { el: MapElement; base: ScreenPt; top: ScreenPt }[] = [];
  for (const el of elements) {
    if (el.shape !== 'point' || isTextLabel(el)) continue;
    // A24: only the way in is a marker on a shopper's map — whatever a marker's type, if it is drawn as one
    // (a marker named for its entrance is; the ways out are not)
    if (entrancesOnly) {
      const drawn = placeMarker(el.type, el.label);
      if (drawn.kind !== 'icon' || drawn.icon !== MARKER_ICONS.entrance) continue;
    }
    const g = el.geom;
    const base = project(cam, w, h, { x: g.x, y: g.y, z: 0 });
    const top = project(cam, w, h, { x: g.x, y: g.y, z: el.type === 'entrance' ? 2.7 : 2.0 });
    if (!base || !top) continue;
    const r = (el.type === 'entrance' ? MARKER_SIZE.entrance : MARKER_SIZE.place).r;
    heads.push(spotOf(top.x, top.y, 2 * r, 2 * r));
    markers.push({ el, base, top });
  }
  const inked: LabelSpot[] = [];

  // The map's own labels (A17). Which are on is settled before anything is
  // drawn, and by the floor alone — the view's zoom, and what stands where —
  // so the same labels are on whichever way the camera is turned. Three
  // rounds, each giving way to what the rounds before have claimed: areas
  // (zones and the rest, in the order the elements list them), then the
  // aisles' names, then shelf titles. What a label claims is measured on the
  // floor, in metres: the stretch of its own shelf or strip it is written
  // along, or for an area's name a square about where it stands, as long as
  // the name is — for it is written across the view, and so lies over a
  // different stretch of floor at every turn; the square holds them all.
  // Which KINDS are in at all is the labels-by-zoom rule (A16): areas at any
  // zoom, an aisle from three pixels to a metre, a shelf's title from
  // fourteen. It used to be settled on the screen instead — whether a name
  // fit its shelf as the camera saw it, and cleared the names already drawn —
  // so labels came and went with every turn.
  if (labelsOn) {
    const standers = standersOf(elements);
    const claimed: LabelSpot[] = [];
    /** What each aisle's text says, in the two parts it is written in: the
     *  number, bold, and what follows it. At the zoom that signs an aisle and
     *  with a sign to show, that is the sign; anywhere else, its name. */
    const aisleText = (el: MapElement): [string, string] => {
      const name = el.label.toUpperCase();
      const sign = viewPpm >= LABEL_ZOOM.signs ? input.aisleSigns?.get(el.id) : undefined;
      return sign && sign.categories.length ? [sign.head, ` · ${sign.categories.join(' · ')}`] : [name, ''];
    };
    /** An aisle whose text will not lie on its strip (A13): hung whole over
     *  the middle of the aisle, after everything else. */
    const hanging: { el: MapElement; parts: [string, string]; foot: LabelSpot }[] = [];
    const hang = (el: MapElement, c: WorldPt, parts: [string, string], lengthM: number) => {
      if (anchors.has(el.id)) hanging.push({ el, parts, foot: spotOf(c.x, c.y, lengthM, lengthM) });
    };
    for (let round = 0; round <= 2; round++) {
      for (const el of elements) {
        if (!el.label || labelHidden(el)) continue;
        if (el.shape === 'point') continue; // markers label themselves — a second pass would double them
        if (el.type === 'wall') continue; // walls carry no floating labels in the 3D preview
        const isAisle = el.type === 'aisle';
        const isShelf = el.type === 'shelf';
        if ((isShelf ? 2 : isAisle ? 1 : 0) !== round) continue;
        // where the name stands, and for a name on the floor the run it lies along
        let c: WorldPt | null = null;
        let topZ = 0;
        let along = 0;
        let runM = 0;
        let from: WorldPt | null = null;
        let to: WorldPt | null = null;
        if (el.shape === 'rect') {
          const r = el.geom;
          c = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
          topZ = elementHeight(el);
          const a = (r.rot * Math.PI) / 180;
          along = r.w >= r.h ? a : a + Math.PI / 2;
          runM = Math.max(r.w, r.h);
          const half = runM / 2;
          from = { x: c.x - Math.cos(along) * half, y: c.y - Math.sin(along) * half };
          to = { x: c.x + Math.cos(along) * half, y: c.y + Math.sin(along) * half };
        } else if (el.shape === 'polygon') {
          const pts = polyPoints(el) as WorldPt[];
          c = pts.reduce((a, p) => ({ x: a.x + p.x / pts.length, y: a.y + p.y / pts.length }), { x: 0, y: 0 });
          topZ = elementHeight(el);
        } else if (isAisle) {
          // a strip between shelf runs: its name stands on the stretch of it
          // that holds the line's middle, turned along it
          const pts = polyPoints(el);
          const span = labelSpan(pts);
          if (!span) continue;
          c = span.at;
          from = span.from;
          to = span.to;
          along = Math.atan2(to.y - from.y, to.x - from.x);
          for (let i = 1; i < pts.length; i++) runM += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
        }
        if (!c) continue;
        if (isShelf && viewPpm < LABEL_ZOOM.sections) continue;
        if (isAisle && viewPpm < LABEL_ZOOM.aisles) continue;
        // how large it is written: by the view, the same for the whole floor
        let size = labelPx(cam);
        // an aisle's name is the wayfinding: never the smallest print on the floor
        if (isAisle) size = Math.max(AISLE_NAME_MIN_PX, size);
        size = Math.min(30, size * labelScaleOf(el));
        const parts = isAisle ? aisleText(el) : null;
        const widthAt = (s: number): number =>
          parts ? labelWidth(ctx, parts[0], s, true) + (parts[1] ? labelWidth(ctx, parts[1], s, false) : 0) : labelWidth(ctx, el.label, s, false);
        let textPx = widthAt(size);
        const onFloor = isShelf || isAisle;
        // whether it lies along its run is asked of the floor, not of the
        // screen: the run as it stands at this zoom, seen broadside, has to
        // hold the text. Seen as the camera sees it instead, a shelf turned
        // end-on had no room and lost its title, and found it again on a turn.
        const roomPx = runM * viewPpm * 0.92;
        if (isShelf && textPx > roomPx - 6) {
          // a title shrinks to lie along its shelf, as the 2D map's does — and no smaller than this
          size *= (roomPx - 6) / textPx;
          if (size < TITLE_MIN_PX) continue;
          textPx = widthAt(size);
        }
        const lengthM = textPx / viewPpm;
        // A13: one text at one zoom. An aisle's text is never written shorter:
        // with no room along its strip it hangs whole over the middle of the aisle
        if (isAisle && textPx > roomPx) {
          hang(el, c, parts!, lengthM);
          continue;
        }
        const foot = onFloor ? spotOf(c.x, c.y, lengthM, 0.2, along) : spotOf(c.x, c.y, lengthM, lengthM);
        if (claimed.some((b) => !spotClears(foot, b, CLAIM_GAP_M))) {
          // an aisle whose strip runs under an area's name keeps its name all
          // the same, hung; a title gives way, and comes in on zooming, as the
          // names grow shorter in metres; an area gives way to the area before it
          if (!isAisle) continue;
          hang(el, c, parts!, lengthM);
          continue;
        }
        claimed.push(foot);
        const at = { x: c.x, y: c.y, z: onFloor ? 0.05 : topZ + 0.05 };
        const pr = project(cam, w, h, at);
        // behind the camera, or off the picture: nothing to draw — and no
        // label is dropped for distance (A17): a deep cull took the far
        // side's names, and a turn of the camera moved them
        if (!pr || offScreen(pr)) continue;
        // A17: a fixture between the eye and a shelf's title covers it — the
        // one thing that hides a label, and the only one that turns with the
        // camera. Areas and aisles are written whatever stands before them.
        // Asked of the middle of the shelf's face, where the name reads: a
        // run of tall coolers end to end each keep their own — the unit
        // before does not cover the one behind it — where a sight line to the
        // floor under each had every one but the nearest hidden by the next
        if (isShelf && sightCovered(eye, { x: c.x, y: c.y, z: topZ / 2 }, el.id, standers)) continue;
        let rot = 0;
        if (onFloor && from && to) {
          const line = floorLine(cam, w, h, from, to);
          if (line) rot = line.rot;
        }
        if (parts) drawSign(ctx, pr.x, pr.y, parts[0], parts[1], size, theme.dark, rot);
        else drawLabel(ctx, pr.x, pr.y, el.label, size, false, theme.dark, rot);
        // as it lies on screen, halo and all (A20)
        inked.push(spotOf(pr.x, pr.y, textPx + size / 2, size * 1.5, rot));
      }
    }
    // A13: the aisles whose text would not lie along their strips keep all of
    // it, hung over the middle of their runs — above a disc where one is up
    // (and a hung text with no disc is a hover target, as a disc is). Two that
    // would write over each other stack, in the order the floor lists them,
    // each on the first row no hung text beside it has taken — settled by
    // where the aisles are, not by which is nearer the camera — past a name
    // already written where it would hang and a marker's head (A20), and go
    // without rather than written shorter.
    const tiled: { foot: LabelSpot; row: number }[] = [];
    for (const a of hanging) {
      const anchor = anchors.get(a.el.id)!;
      if (offScreen(anchor)) continue;
      // how wide it is on screen: what a marker's head (A20) is measured against
      const wide =
        labelWidth(ctx, a.parts[0], HUNG_LABEL_PX, true) + (a.parts[1] ? labelWidth(ctx, a.parts[1], HUNG_LABEL_PX, false) : 0);
      const rowY = (row: number) => anchor.y - (anchor.disc ? 17 : 0) - row * HUNG_ROWS_PX;
      const lies = (row: number) => spotOf(anchor.x, rowY(row), wide, HUNG_LABEL_PX);
      // a row is taken where a name already written on the screen lies, or a marker's head (A20)
      const rowTaken = (row: number) => inked.some((b) => !spotClears(lies(row), b)) || heads.some((b) => !spotClears(lies(row), b));
      let row = 0;
      while (tiled.some((t) => t.row === row && !spotClears(a.foot, t.foot, CLAIM_GAP_M)) || rowTaken(row)) row++;
      if (row >= HUNG_MAX_ROWS) continue;
      tiled.push({ foot: a.foot, row });
      const y = rowY(row);
      drawSign(ctx, anchor.x, y, a.parts[0], a.parts[1], HUNG_LABEL_PX, theme.dark);
      inked.push(spotOf(anchor.x, y, wide + 4, HUNG_LABEL_PX * 1.5));
      if (!anchor.disc) hits.aisles.push({ elementId: a.el.id, sx: anchor.x, sy: y });
    }
  }

  // A11: entrance / exit / POI markers: ground disc + tall pole + a head
  // that is the place's icon in a circle — big enough to spot from the
  // default overview angle, and drawn as the 2D map draws it (MapCanvas).
  // Drawn over the floor's labels, never instead of any (A17): the labels
  // were dropped and reshuffled whenever one would have lain under a marker.
  for (const el of elements) {
    if (el.shape !== 'point' || !isTextLabel(el)) continue;
    if (!labelsOn || !el.label || labelHidden(el)) continue;
    const g = el.geom;
    const at = project(cam, w, h, { x: g.x, y: g.y, z: 1.6 });
    if (!at || offScreen(at)) continue;
    drawLabel(ctx, at.x, at.y, el.label, 13, true, theme.dark);
    inked.push(spotOf(at.x, at.y, labelWidth(ctx, el.label, 13, true) + 6, 20));
  }
  /** The places' names written so far, as they lie on screen (A20). */
  const named: LabelSpot[] = [];
  for (const { el, base, top } of markers) {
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
    // a name no symbol stands in for is written beside the head, from its
    // edge — and only where it crosses nothing written before it (A20): a
    // name on the map, another marker's head, another's name. Else it gives
    // way, and comes back on zooming in.
    if (labelsOn && el.label && !placeGlyph(el.type, el.label) && !labelHidden(el)) {
      const width = labelWidth(ctx, el.label, 12, true);
      // to the right of the head where that is clear, else to its left
      const beside = (side: 1 | -1) => spotOf(top.x + side * (headR + 5 + width / 2), top.y, width + 4, 16);
      const clear = (s: LabelSpot) =>
        s.x - s.hw >= 2 && s.x + s.hw <= w - 2 &&
        !inked.concat(named).some((b) => !spotClears(s, b)) && !heads.some((b) => !spotClears(s, b));
      const spot = [beside(1), beside(-1)].find(clear);
      if (!spot) continue;
      named.push(spot);
      drawLabel(ctx, spot.x, top.y, el.label, 12, true, theme.dark);
    }
  }

  // numbered trip stop markers (A1) — drawn above the route discs, each with
  // its item's name so a multi-stop trip reads entirely from the map
  // the names of the list (A17): each on a ground of its own, so it reads over
  // the map's labels, which give up nothing for it. They keep off one another
  // and their own numbers only.
  const taken: LabelSpot[] = [];
  for (const [i, stop] of stops.entries()) {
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
    const width = tagWidth(ctx, name, 11, false);
    const room = [
      spotOf(pr.x + 14 + width / 2, pr.y, width, 17),
      spotOf(pr.x, pr.y - 21, width, 17),
      spotOf(pr.x - 14 - width / 2, pr.y, width, 17),
    ];
    taken.push(spotOf(pr.x, pr.y, 20, 20));
    const place = room.find((r) => r.x - r.hw >= 2 && r.x + r.hw <= w - 2 && taken.every((b) => spotClears(r, b)));
    if (place) {
      drawTag(ctx, place.x - place.hw, place.y, name, 11, false, theme.dark);
      taken.push(place);
    }
  }

  // product pins carry no drawn markers in 3D — the item squares on the shelf
  // faces ARE the pins. This pass only keeps taps working and draws the
  // searched item's floating label, after every other label: on its own
  // ground, over them (A17). It used to take its room first, and a name of
  // the map's that would have lain under it was left out.
  // A15: a stop of a trip already writes its item's name beside its number —
  // the same item, searched for as well, does not write it a second time over it
  const stopIds = new Set(stops.map((stop) => stop.productId));
  for (const pin of input.pins ?? []) {
    const ax = pin.ax ?? pin.x;
    const ay = pin.ay ?? pin.y;
    const at = project(cam, w, h, { x: ax, y: ay, z: pin.az ?? 1.5 });
    if (!at) continue;
    hits.pins.push({ productId: pin.productId, locId: pin.locId, sx: at.x, sy: at.y });
    if (!pin.focused || !pin.label || stopIds.has(pin.productId)) continue;
    // never off the edge of a narrow screen: it slides in from the side
    const width = tagWidth(ctx, pin.label, 13, true);
    drawTag(ctx, Math.max(6, Math.min(w - width - 6, at.x - width / 2)), at.y - 10, pin.label, 13, true, theme.dark);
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
