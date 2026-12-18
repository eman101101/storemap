/**
 * ShelfDetail — what the shopper or the owner sees when they tap a shelf on
 * the map: a front elevation of the real shelf (bays + levels) with each
 * product's facing placed where its map pin puts it. A planogram is ONE shelf
 * face — no side splitting. Two view modes via the toggle: the schematic
 * diagram, and photos — the photo IS the facing, standing on its board. The
 * owner's choice is kept per shelf (meta.planogramView), and a shopper can
 * still override it for their session.
 *
 * Two parts. PlanogramSvg is the drawing itself, exported so other surfaces
 * (the homepage planogram example) can render a planogram inline. The default
 * export is a shelf's dialog around it. Each says how it works and what it
 * looks like.
 */
import { FEATURES, priceText } from '../lib/features';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Modal } from './ui';
import type { MapElement, Product, ProductLocation } from '../types';
import {
  compactFilledLayout, computeShelfLayout, fitFacingImage, photoTurn, shelfPlanogramView, worldToShelfLocal,
  type PlanogramView, type ShelfLayout, type ShelfPin, type ShelfSlot,
} from '../lib/shelfLayout';
import { facingPlace, shelfFacings, stripLayout, whereOnShelf, type ShelfStrip } from '../lib/shelfWindow';
import { productPhoto } from '../lib/productPhoto';
import { useFieldEdit } from './editor/useFieldEdit';
import type { EditMode } from './editor/shared';

/** Base drawing scale: pixels per metre of shelf length. A row is always
 *  `meta.rowH` px tall, so on a long shelf this alone would squeeze each
 *  facing into a sliver — the drawing widens past it instead (see below). */
const M = 46;
const FRAME = 10; // frame thickness in px
/** The narrowest a facing is drawn. A row stocked finer than this makes the
 *  whole planogram longer (it scrolls sideways) rather than squashed. */
const MIN_TILE_W = 56;
/** Drawn either side of what is on screen, as a multiple of the screen's own
 *  stretch of the drawing: a scroll shows no blank edge, and no photo is
 *  asked for that is not about to be seen. */
const OVERSCAN = 0.5;
/** How long a planogram keeps rising in — the span of its facings' staggered
 *  entrance (see .planogram-svg[data-entering]). After it, a facing drawn
 *  later simply appears. */
const ENTER_MS = 560;

type ViewMode = PlanogramView;

/* ---- photo sizes. The frame round a facing follows the photo's own
 * proportions (see fitFacingImage), so each photo's natural size is read once
 * and remembered for every planogram that draws it; a photo that will not
 * load is remembered too, and its facing keeps a tile-sized frame. ---- */
type Natural = { w: number; h: number } | null;
const naturalSizes = new Map<string, Natural>();
const pendingSizes = new Map<string, Promise<Natural>>();

function loadNaturalSize(url: string): Promise<Natural> {
  const known = naturalSizes.get(url);
  if (known !== undefined) return Promise.resolve(known);
  let pending = pendingSizes.get(url);
  if (!pending) {
    pending = new Promise<Natural>((resolve) => {
      if (typeof Image === 'undefined') {
        resolve(null); // no browser here (a test): never a size
        return;
      }
      const img = new Image();
      img.onload = () => {
        const size = img.naturalWidth > 0 && img.naturalHeight > 0 ? { w: img.naturalWidth, h: img.naturalHeight } : null;
        if (size) naturalSizes.set(url, size);
        resolve(size);
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
    pendingSizes.set(url, pending);
  }
  return pending;
}

/** How many facings sit in each row of a layout. */
function facingsPerRow(layout: ShelfLayout): Map<number, number> {
  const perRow = new Map<number, number>();
  for (const bay of layout.bays) for (const s of bay.slots) perRow.set(s.level, (perRow.get(s.level) ?? 0) + 1);
  return perRow;
}

/** The planogram's own (unscaled) drawing size in px. Facings in the fullest
 *  row set the scale — every one of them must get MIN_TILE_W, so a densely
 *  stocked shelf is drawn longer, never squashed. A shelf fetched a stretch
 *  at a time names its columns (layout.columns): the facings fetched so far
 *  are only some of them, and the scale must not move as more arrive. */
function planogramSize(layout: ShelfLayout): { svgW: number; svgH: number; widthPx: number; pxPerM: number } {
  const fullest = layout.columns ?? Math.max(1, ...facingsPerRow(layout).values());
  const pxPerM = Math.max(M, (fullest * MIN_TILE_W) / layout.width);
  const widthPx = Math.round(pxPerM * layout.width);
  return { widthPx, pxPerM, svgW: widthPx + FRAME * 2, svgH: layout.levels * layout.meta.rowH + FRAME * 2 };
}

/**
 * The planogram drawing for one shelf face (bays + levels from the layout).
 *
 * What it looks like: the shelf as a fixture — a back panel lit from above,
 * tan boards each casting a little shadow on the row under it, the frame a
 * shelf wears on the map (the --pg-* tokens, so it all follows the theme).
 * In the photo view a photo is the facing: it stands on its board in its own
 * proportions, its feet in a soft shadow, with no frame of its own until it
 * is pointed at or chosen. A facing's category is the diagram's to show (a
 * tile in its colour), and the details panel's.
 *
 * A planogram rises in when it is first drawn — the facings come onto their
 * boards left to right, and a photo fades up in its place as it arrives. It
 * happens the once (ENTER_MS): a facing scrolled into view later simply
 * appears. Not at all under reduced motion.
 */
export function PlanogramSvg({
  layout, mode, editing, selectedId, onSelectFacing, onMoveFacing, highlightLocationId, priceTags, visible,
}: {
  layout: ShelfLayout;
  mode: ViewMode;
  /** editor mode: facings are clickable + draggable */
  editing?: boolean;
  selectedId?: string | null;
  onSelectFacing?: (locationId: string | null) => void;
  onMoveFacing?: (locationId: string, u: number, level: number) => void;
  /** the searched/focused facing — drawn with a pulsing orange border */
  highlightLocationId?: string | null;
  /** a price label on the shelf edge under each run of a product — the way a
   *  real shelf is ticketed (the homepage's example planograms) */
  priceTags?: boolean;
  /** the stretch of the drawing to draw, 0..1 of its width: what is on
   *  screen and a margin either side. Undefined: all of it. Null: not known
   *  yet — nothing is drawn, so no photo is asked for on a guess. */
  visible?: { from: number; to: number } | null;
}) {
  // one row height for EVERY view mode, so the drawing never resizes when the
  // owner toggles between diagram / photos / image tiles (meta.rowH, px)
  const levelH = layout.meta.rowH;
  // facings in the fullest row decide the scale (see planogramSize)
  const { widthPx, pxPerM, svgW, svgH: heightPx } = planogramSize(layout);
  const svgRef = useRef<SVGSVGElement>(null);
  // live drag preview: the dragged facing renders at these values until commit
  const [drag, setDrag] = useState<{ locationId: string; u: number; level: number; moved: boolean } | null>(null);
  // `k` = on-screen px per drawing unit: the svg scales to fit its box, so
  // pointer travel must be converted into drawing units
  const dragBase = useRef<{ u: number; level: number; px: number; py: number; k: number } | null>(null);
  // a just-finished drag suppresses the svg's click-deselect, so the moved
  // facing STAYS selected after you let go
  const lastDragAt = useRef(0);
  // facings whose photo did not load: they fall back to the named tile, the
  // way a product without a photo is drawn — never a broken-image glyph
  const [noPhoto, setNoPhoto] = useState<Set<string>>(() => new Set());

  const bayEdges = layout.bays.map((b) => b.from);
  // gradient and clip-path ids are document-global — namespace per shelf so
  // multiple rendered planograms (the Landing demo pair) can't cross-clip each other
  const clipBase = `pf-${(layout.shelfId || 'x').replace(/[^a-zA-Z0-9_-]/g, '')}`;
  // keyed on the layout: everything the box reads (the scale, the row height,
  // the level count) comes from it, so the function keeps its identity between
  // renders and flatSlots below can depend on it without recomputing each render
  const slotBox = useCallback(
    (s: { u: number; facingWidth: number; level: number }) => {
      // a facing is as wide as its real width (metres × scale), but never a
      // sliver — dense shelves get a longer drawing so tiles don't overlap
      const w = Math.max(MIN_TILE_W, s.facingWidth * pxPerM);
      const x = s.u * widthPx - w / 2;
      const y = FRAME + (layout.levels - s.level) * levelH + 8;
      return { x: Math.max(2, Math.min(widthPx - w - 2, x)), y, w, h: levelH - 18 };
    },
    [layout, pxPerM, widthPx, levelH]
  );

  // only the stretch on screen is drawn (a facing being dragged goes wherever
  // the pointer takes it) — so the photos below are only ever those of it
  const nothingYet = visible === null;
  const visibleFrom = visible ? visible.from : 0;
  const visibleTo = visible ? visible.to : 1;
  const flatSlots: { slot: ShelfSlot; box: ReturnType<typeof slotBox>; lines: string[] }[] = useMemo(
    () =>
      layout.bays.flatMap((bay) =>
        bay.slots
          .filter((slot) => drag?.locationId === slot.locationId || (!nothingYet && slot.u >= visibleFrom && slot.u <= visibleTo))
          .map((slot) => {
            const box = slotBox(drag && drag.locationId === slot.locationId ? { ...slot, u: drag.u, level: drag.level } : slot);
            return { slot, box, lines: tileLabel(slot.product.name, box.w) };
          })
      ),
    [layout, drag, slotBox, nothingYet, visibleFrom, visibleTo]
  );

  // The entrance: a planogram's facings rise onto their boards one after
  // another, left to right, the first time it is drawn — and only then. A
  // facing drawn later (scrolled into view on a long shelf, dragged, added)
  // simply appears: a shelf that rippled as you walked along it would be a
  // nuisance. `entered` is what ends it, a moment after the first facings are
  // up; it starts again for another shelf, or when the strip of a long one
  // takes the place of the shelf's own facings.
  const [entered, setEntered] = useState(false);
  const drawing = `${layout.shelfId}|${layout.columns ? 'strip' : 'plain'}`;
  useEffect(() => {
    setEntered(false);
  }, [drawing]);
  const hasFacings = flatSlots.length > 0;
  useEffect(() => {
    if (entered || !hasFacings) return;
    const timer = setTimeout(() => setEntered(true), ENTER_MS);
    return () => clearTimeout(timer);
  }, [entered, hasFacings]);

  // the photos this drawing shows, and each one's natural size once read
  // (null: still loading, or it did not load — that facing then draws the
  // old way, letterboxed inside a tile-sized frame)
  const photoUrls = useMemo(
    () => Array.from(new Set(flatSlots.map(({ slot }) => productPhoto(slot.product)).filter((u): u is string => !!u))),
    [flatSlots]
  );
  // runs of one product side by side on a row (consecutive facings, in
  // drawing order) — each gets one label, centred under the run
  const runs = useMemo(() => {
    const out: { key: string; product: ShelfSlot['product']; level: number; from: number; to: number }[] = [];
    const openOnLevel = new Map<number, number>(); // level → index of its open run
    flatSlots.forEach(({ slot: s, box }) => {
      const right = box.x + FRAME + box.w;
      const open = openOnLevel.get(s.level);
      if (open !== undefined && out[open]!.product.id === s.product.id) {
        out[open]!.to = right;
        return;
      }
      openOnLevel.set(s.level, out.length);
      out.push({ key: s.locationId, product: s.product, level: s.level, from: box.x + FRAME, to: right });
    });
    return out;
  }, [flatSlots]);
  const [natural, setNatural] = useState<Record<string, Natural>>(() =>
    Object.fromEntries(
      photoUrls.flatMap((u) => {
        const n = naturalSizes.get(u);
        return n ? ([[u, n]] as const) : [];
      })
    )
  );
  useEffect(() => {
    let alive = true;
    for (const url of photoUrls) {
      loadNaturalSize(url).then((n) => {
        if (alive) setNatural((prev) => (prev[url] === n ? prev : { ...prev, [url]: n }));
      });
    }
    return () => {
      alive = false;
    };
  }, [photoUrls]);

  /** Drag a facing: horizontal → along-shelf position, vertical → row. */
  const onPointerDown = (e: React.PointerEvent, s: ShelfSlot) => {
    if (!editing) return;
    e.preventDefault();
    // capture on the SVG root: it survives the re-renders a drag triggers
    // (capturing on the facing itself loses the pointer when facings re-sort
    // mid-drag — items stopped moving to the left across a neighbour)
    svgRef.current?.setPointerCapture?.(e.pointerId);
    const pt = { x: e.clientX, y: e.clientY };
    dragBase.current = {
      u: s.u, level: s.level, px: pt.x, py: pt.y,
      k: svgRef.current ? svgRef.current.getBoundingClientRect().width / svgW : 1,
    };
    setDrag({ locationId: s.locationId, u: s.u, level: s.level, moved: false });
    onSelectFacing?.(s.locationId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const base = dragBase.current;
    if (!base || !drag) return;
    const pt = { x: e.clientX, y: e.clientY };
    const du = (pt.x - base.px) / (widthPx * base.k);
    // screen-up = a higher row on the planogram (level 1 is the bottom board)
    const dLevel = Math.round((base.py - pt.y) / (levelH * base.k));
    const u = Math.min(1, Math.max(0, base.u + du));
    const level = Math.min(layout.levels, Math.max(1, base.level + dLevel));
    // moved in EITHER direction — a leftward drag makes du negative
    setDrag({ locationId: drag.locationId, u, level, moved: Math.abs(du) * widthPx * base.k > 4 || dLevel !== 0 });
  };

  const onPointerUp = () => {
    // any gesture that started on a facing (click or drag) suppresses the
    // svg click-deselect — the facing keeps its selection once you let go
    if (drag) {
      if (drag.moved) onMoveFacing?.(drag.locationId, drag.u, drag.level);
      lastDragAt.current = Date.now();
    }
    setDrag(null);
    dragBase.current = null;
  };

  // clicking a facing selects it in BOTH modes — the viewer's details live in
  // the bottom panel now, and the editor's facing controls use the same state
  const facingProps = (s: ShelfSlot, i: number) => ({
    className: [
      'facing',
      (editing || onSelectFacing) && 'is-interactive',
      selectedId === s.locationId && 'is-selected',
    ]
      .filter(Boolean)
      .join(' '),
    // `--i` staggers the entrance (see .planogram-svg.is-entering)
    style: {
      cursor: editing ? (drag?.locationId === s.locationId ? 'grabbing' : 'grab') : onSelectFacing ? 'pointer' : 'default',
      '--i': i,
    } as CSSProperties,
    onClick: onSelectFacing
      ? (e: React.MouseEvent) => { e.stopPropagation(); onSelectFacing(s.locationId); }
      : undefined,
    onPointerDown: editing ? (e: React.PointerEvent) => onPointerDown(e, s) : undefined,
  });

  return (
    <svg
      ref={svgRef}
      // the drawing has its own size and scales as a whole to fit its box:
      // the same factor both ways, so a planogram is never squashed. Long
      // shelves keep a readable minimum and scroll sideways instead
      // (.planogram-svg), tall ones are capped by height. A catalogue shelf
      // (layout.columns) is one drawing however long the shelf is, and takes
      // the size any planogram has rather than shrinking to fit its length
      // (.planogram-strip).
      className={layout.columns ? 'planogram-svg planogram-strip' : 'planogram-svg'}
      data-entering={entered ? undefined : true}
      viewBox={`0 0 ${svgW} ${heightPx}`}
      style={{ '--planogram-w': `${svgW}px`, '--planogram-h': `${heightPx}px` } as CSSProperties}
      role="img"
      aria-label={`Planogram of ${layout.label}`}
      onPointerMove={editing ? onPointerMove : undefined}
      onPointerUp={editing ? onPointerUp : undefined}
      // deselect only for clicks on the empty drawing — not after a drag
      // (the moved facing keeps its selection once you let go), and not on a
      // facing itself (its own handler just selected it)
      onClick={editing || onSelectFacing ? (e) => {
        if (Date.now() - lastDragAt.current < 400) return;
        if ((e.target as Element).closest('g[title]')) return;
        onSelectFacing?.(null);
      } : undefined}
    >
      <defs>
        {/* the fixture's back panel, lit from above */}
        <linearGradient id={`${clipBase}-back`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--pg-back-top)' }} />
          <stop offset="1" style={{ stopColor: 'var(--pg-back)' }} />
        </linearGradient>
        {/* what a board casts on the row under it, and a facing on its own board */}
        <linearGradient id={`${clipBase}-shade`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--pg-shade)', stopOpacity: 0.22 }} />
          <stop offset="1" style={{ stopColor: 'var(--pg-shade)', stopOpacity: 0 }} />
        </linearGradient>
        <linearGradient id={`${clipBase}-foot`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" style={{ stopColor: 'var(--pg-shade)', stopOpacity: 0 }} />
          <stop offset="0.5" style={{ stopColor: 'var(--pg-shade)', stopOpacity: 0.32 }} />
          <stop offset="1" style={{ stopColor: 'var(--pg-shade)', stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      <rect x={0} y={0} width={svgW} height={heightPx} rx={11} fill={`url(#${clipBase}-back)`} />

      {/* shelf boards, each with a lit top edge and a shadow under it, + bay dividers */}
      {Array.from({ length: layout.levels + 1 }, (_, i) => {
        const y = FRAME + i * levelH - 4;
        return (
          <g key={`board-${i}`}>
            <rect x={FRAME} y={y + 4} width={widthPx} height={9} fill={`url(#${clipBase}-shade)`} />
            <rect x={FRAME} y={y} width={widthPx} height={4.5} rx={1.2} fill="var(--pg-board)" />
            <rect x={FRAME} y={y} width={widthPx} height={1.5} rx={0.75} fill="var(--pg-board-top)" />
          </g>
        );
      })}
      {bayEdges.slice(1).map((from, i) => (
        <line
          key={`bay-${i}`}
          x1={FRAME + from * pxPerM}
          y1={FRAME}
          x2={FRAME + from * pxPerM}
          y2={heightPx - FRAME}
          stroke="var(--pg-divider)"
          strokeWidth={1.5}
        />
      ))}
      {/* the fixture round it all: a tan frame with a lit inner edge */}
      <rect x={0} y={0} width={svgW} height={heightPx} fill="none" stroke="var(--pg-frame)" strokeWidth={FRAME} rx={9} />
      <rect x={FRAME - 0.75} y={FRAME - 0.75} width={widthPx + 1.5} height={heightPx - FRAME * 2 + 1.5} rx={2} fill="none" stroke="var(--pg-frame-top)" strokeWidth={1.5} />

      {/* facings */}
      {flatSlots.map(({ slot: s, box, lines: tileLines }, i) => {
        const color = s.product.category_color || '#4f7d3f';
        const selected = selectedId === s.locationId;
        const highlighted = highlightLocationId === s.locationId;
        const g = facingProps(s, i);
        const key = s.locationId; // stable across re-sorts — a swap must not
        // unmount the dragged facing (its pointer capture dies with it)
        const photo = productPhoto(s.product);
        if (mode === 'images' && photo && !noPhoto.has(s.locationId)) {
          // the photo IS the facing — standing on its board, no frame of its
          // own. Once its size is read, it is drawn to its own measure
          // (fitFacingImage): its own proportions, standing on the board,
          // centred in the slot, turned a quarter if the owner set one. Until
          // then it is kept out of sight and fades up in its place, so the
          // letterboxed first guess is never seen to jump.
          const size = natural[photo];
          const fit = size ? fitFacingImage({ w: box.w, h: box.h }, size, s.rot) : null;
          const fx = box.x + FRAME + (fit ? fit.x : 0);
          const fy = box.y + (fit ? fit.y : 0);
          const fw = fit ? fit.w : box.w;
          const fh = fit ? fit.h : box.h;
          // the shopper's search hit: pulsing halo + solid orange border, drawn
          // on top so it reads over a full-bleed image too
          const halo = highlighted && (
            <>
              <rect className="facing-highlight" x={fx - 5} y={fy - 5} width={fw + 10} height={fh + 10} rx={7} fill="none" stroke="#e4572e" strokeWidth={5} />
              <rect x={fx - 2} y={fy - 2} width={fw + 4} height={fh + 4} rx={6} fill="none" stroke="#e4572e" strokeWidth={3} />
            </>
          );
          return (
            <g key={key} {...g} className={`${g.className} facing-photo${natural[photo] === undefined ? '' : ' is-ready'}`}>
              <title>{s.product.name}</title>
              {/* the facing's own outline: nothing until pointed at, a ring
                  when it is the one selected (see .facing-frame, .facing-ring) */}
              <rect className="facing-frame" x={fx} y={fy} width={fw} height={fh} rx={5} fill="none" stroke="transparent" strokeWidth={1.6} />
              {selected && <rect className="facing-ring" x={fx - 3} y={fy - 3} width={fw + 6} height={fh + 6} rx={7} fill="none" stroke="var(--green)" strokeWidth={2.5} />}
              {/* its feet, on the board — held back with the photo */}
              <rect className="facing-foot" x={fx + fw * 0.06} y={fy + fh - 1.5} width={fw * 0.88} height={4.5} rx={2.25} fill={`url(#${clipBase}-foot)`} />
              <clipPath id={`${clipBase}-${i}`}><rect x={fx} y={fy} width={fw} height={fh} rx={4} /></clipPath>
              {/* the rounded clip sits on a wrapper that is never turned: on the
                  image itself it would turn with it, and a photo set upright
                  (its frame tall, the clip now a wide band) lost its top and bottom */}
              <g clipPath={`url(#${clipBase}-${i})`}>
                <image
                  href={photo}
                  x={fit ? fit.image.x + box.x + FRAME : fx}
                  y={fit ? fit.image.y + box.y : fy}
                  width={fit ? fit.image.w : fw}
                  height={fit ? fit.image.h : fh}
                  // before the size is read: the whole product, standing on the
                  // board — its own proportions kept (a "slice" fill cropped
                  // bottles to slivers). After: exact, to the frame's measure
                  preserveAspectRatio={fit ? 'none' : 'xMidYMax meet'}
                  transform={fit && fit.deg ? `rotate(${fit.deg} ${fit.cx + box.x + FRAME} ${fit.cy + box.y})` : undefined}
                  onError={() =>
                    setNoPhoto((seen) => (seen.has(s.locationId) ? seen : new Set(seen).add(s.locationId)))
                  }
                />
              </g>
              {halo}
            </g>
          );
        }
        // no photo, or the diagram: a named tile the size of its slot
        const halo = highlighted && (
          <>
            <rect className="facing-highlight" x={box.x + FRAME - 5} y={box.y - 5} width={box.w + 10} height={box.h + 10} rx={7} fill="none" stroke="#e4572e" strokeWidth={5} />
            <rect x={box.x + FRAME - 2} y={box.y - 2} width={box.w + 4} height={box.h + 4} rx={6} fill="none" stroke="#e4572e" strokeWidth={3} />
          </>
        );
        return (
          <g key={key} {...g} className={`${g.className} facing-tile`}>
            <title>{s.product.name}</title>
            {selected && <rect className="facing-ring" x={box.x + FRAME - 3} y={box.y - 3} width={box.w + 6} height={box.h + 6} rx={8} fill="none" stroke="var(--green)" strokeWidth={2.5} />}
            {/* a box in its category's colour, edged softly: a long catalogue
                shelf is a wall of these where its products have no photos */}
            <rect x={box.x + FRAME} y={box.y} width={box.w} height={box.h} rx={6} fill={color} fillOpacity={0.16} stroke={color} strokeOpacity={0.55} strokeWidth={1.25} />
            <text
              x={box.x + FRAME + box.w / 2}
              y={box.y + box.h / 2 + (tileLines.length === 2 ? -2 : 4)}
              textAnchor="middle"
              fontSize={10}
              fill="var(--pg-ink)"
              // a label runs past a narrow tile; it must not take the click
              // that belongs to the facing beside it
              pointerEvents="none"
            >
              {tileLines.map((line, li) => (
                <tspan key={li} x={box.x + FRAME + box.w / 2} dy={li === 0 ? 0 : 11}>
                  {line}
                </tspan>
              ))}
            </text>
            {/* A14: no price under a facing while prices are off for now */}
            {priceText(s.product.price) && (
              <text x={box.x + FRAME + box.w / 2} y={box.y + box.h - 4} textAnchor="middle" fontSize={9} fill="var(--pg-ink-soft)" pointerEvents="none">
                {priceText(s.product.price)}
              </text>
            )}
            {halo}
          </g>
        );
      })}
      {/* shelf-edge price labels, one per run of a product, on the board it
          stands on (the strip in front of the shelf edge) */}
      {priceTags && FEATURES.price && runs.map((r) => {
        if (r.product.price == null || r.to - r.from < 22) return null;
        const cx = (r.from + r.to) / 2;
        const w = Math.min(54, r.to - r.from - 6);
        const board = FRAME + (layout.levels - r.level + 1) * levelH;
        return (
          <g key={`tag-${r.key}`} pointerEvents="none">
            <rect x={cx - w / 2} y={board - 5.5} width={w} height={12} rx={2} fill="var(--pg-tag)" stroke="var(--pg-tag-line)" strokeWidth={0.6} />
            <text x={cx} y={board + 3.8} textAnchor="middle" fontSize={8} fontWeight={600} fill="var(--pg-ink)">
              {priceText(r.product.price)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/**
 * A shelf's planogram as a dialog: the drawing in a strip that scrolls, and
 * what comes of selecting a facing. The dialog rises in when it opens.
 *
 * Selecting a facing (either view) shows its details in the bottom panel —
 * product name, price, brand, category and description, plus its bay and row;
 * in the editor, the facing's controls too (width, row, add a copy, remove).
 * A searched product's facing gets a pulsing orange border (highlightLocationId)
 * so the shopper can spot it on the shelf.
 *
 * Editor mode (`editing`): facings are also draggable to another spot on the
 * planogram. Row count and the shelf's length and depth are editable too, so
 * the drawing always matches the map.
 *
 * A shelf of a store with a loaded catalogue is one long planogram with a
 * scroll bar, not pages. The drawing is laid out over the whole shelf
 * (lib/shelfWindow.ts), the stretches the server has sent are drawn where they
 * belong, and more are fetched as they scroll into view. Only what is on
 * screen — and OVERSCAN either side — is drawn, so a photo is asked for only
 * once its facing comes into view.
 */
export default function ShelfDetail({
  shelf, pins, onClose, onPickProduct, editing, onEditFacing, onMoveFacing, onAddCopy, onRemoveFacing, onShelfResize, onRowHeightChange, onRowsChange, onAddItem, onEditItem, onAutoArrange, highlightLocationId, onViewModeChange, onAddToList,
  shelfStrip, windowLoading, elsewhere, onVisibleStretch, openAt,
}: {
  shelf: MapElement;
  pins: ShelfPin[];
  onClose: () => void;
  /**
   * A shelf of a store with a loaded catalogue: the whole of its planogram,
   * built from the stretches fetched so far. Null until the first one
   * arrives — and for good if the server cannot be reached, when the store's
   * own facings are all there is to show.
   */
  shelfStrip?: ShelfStrip | null;
  windowLoading?: boolean;
  /** for an item that faces elsewhere too: a sentence saying so ("Also on 2 other shelves — this is the closest") */
  elsewhere?: string | null;
  /** the stretch of the shelf on screen, with a margin either side (0..1 from
   *  the left end), as the planogram scrolls: the viewer fetches whatever of
   *  it is missing */
  onVisibleStretch?: (from: number, to: number) => void;
  /** where the planogram opens along the shelf (0..1 from the left end): the
   *  item the shopper is being sent to. Without one, that item's own place
   *  if it is on this shelf — else the shelf's left end. */
  openAt?: number | null;
  /** viewer: "Show on map" in the details panel — close + focus the product */
  onPickProduct?: (p: Product, facing?: ProductLocation) => void;
  /** viewer: "＋ Add to list" in the details panel */
  onAddToList?: (p: Product, facing?: ProductLocation) => void;
  /** a facing to spotlight (e.g. the shopper's search hit) — orange border */
  highlightLocationId?: string | null;
  /** editor: persist the shelf's default planogram view (meta.planogramView) */
  onViewModeChange?: (mode: PlanogramView) => void;
  /** editor mode: inline facing selection, drag, rows, shelf size */
  editing?: boolean;
  /** resize a facing (metres), move it to another row, or turn its photo a
   *  quarter (0/90/180/270 — a photo saved sideways stands upright) */
  onEditFacing?: (locationId: string, patch: { shelfLevel?: number; w?: number; imgRot?: number }) => void;
  /** drag commit: new along-shelf position (0..1) + 1-based row */
  onMoveFacing?: (locationId: string, u: number, level: number) => void;
  /** duplicate a facing — another copy of the same item on this shelf */
  onAddCopy?: (locationId: string) => void;
  onRemoveFacing?: (locationId: string) => void;
  /** planogram-only length (metres) — stored as a planogram option, never
   *  touching the shelf's footprint on the map. The slider's drag arrives as a
   *  gesture ('begin', 'live'… 'push' at release — one step in the history);
   *  a call with no mode is one change */
  onShelfResize?: (w: number, mode?: EditMode) => void;
  /** drawn height of each planogram row band (px) — same in every view mode; filed as the length slider is */
  onRowHeightChange?: (rowH: number, mode?: EditMode) => void;
  onRowsChange?: (levels: number) => void;
  /** open a picker of store products to place onto this shelf */
  onAddItem?: () => void;
  /** editor: arrange the shelf automatically — each category together, flowed
   *  onto the rows from the bottom left (editor: usePlanogramEditor) */
  onAutoArrange?: () => void;
  /** open the product edit menu for a facing's item */
  onEditItem?: (productId: string) => void;
}) {
  const layout = useMemo(() => computeShelfLayout(shelf, pins), [shelf, pins]);
  // B14: the toolbar's sliders edit the shelf: one drag of either is one change in the editor's history
  const resizeBy = useFieldEdit((w: number, mode: EditMode) => onShelfResize?.(w, mode));
  const setRowHBy = useFieldEdit((rowH: number, mode: EditMode) => onRowHeightChange?.(rowH, mode));
  const [viewOverride, setViewOverride] = useState<ViewMode | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // a strip with no facings is a shelf the catalogue does not stock: the
  // store's own facings are all it has
  const showingStrip = !!shelfStrip && shelfStrip.levels.length > 0;

  // switching shelves resets manual view + selection
  useEffect(() => {
    setViewOverride(null);
    setSelectedId(null);
  }, [shelf.id]);

  // editor sees the REAL placement (drags write true positions); the viewer
  // gets the compact re-grid that always fits the items — and a catalogue
  // shelf the whole of its length, fetched stretches and all
  const displayLayout = useMemo(() => {
    if (!layout) return null;
    if (showingStrip && shelfStrip) return stripLayout(shelf, shelfStrip, layout.bays.flatMap((b) => b.slots));
    if (editing) return layout;
    const slots = layout.bays.flatMap((b) => b.slots);
    return slots.length ? compactFilledLayout(layout, slots) : layout;
  }, [layout, editing, showingStrip, shelfStrip, shelf]);
  const size = useMemo(() => (displayLayout ? planogramSize(displayLayout) : null), [displayLayout]);
  // where the highlighted item sits, in the words a shopper would look for it
  const highlighted = useMemo(() => {
    const slot = highlightLocationId ? shelfStrip?.slots.get(highlightLocationId) : undefined;
    if (!slot) return null;
    const place = facingPlace(slot.location);
    return { name: slot.product.name, u: place.u, where: whereOnShelf(place.u ?? 0.5, place.level ?? 1, displayLayout?.levels ?? 1) };
  }, [shelfStrip, highlightLocationId, displayLayout?.levels]);

  const scrollRef = useRef<HTMLDivElement>(null);
  // a catalogue shelf opens on the item the shopper is being sent to — with
  // none, at its left end. Once per opening: a stretch arriving later must
  // not pull the shelf out from under someone already reading it.
  const openedFor = useRef<string | null>(null);
  const openU = openAt ?? highlighted?.u ?? 0;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const svg = el?.querySelector('svg');
    if (!showingStrip || !el || !svg || openedFor.current === shelf.id) return;
    openedFor.current = shelf.id;
    const full = svg.getBoundingClientRect().width;
    if (full > 0) el.scrollLeft = Math.max(0, openU * full - el.clientWidth / 2);
  }, [shelf.id, showingStrip, size?.svgW, openU]);

  /**
   * The stretch of the drawing on screen, with a margin either side — read
   * before the first paint (after the opening scroll above, so that read is
   * of where the shelf opens) and again whenever the planogram scrolls or
   * resizes. Only it is drawn (PlanogramSvg takes it as `visible`), so only
   * its photos are ever asked for; for a catalogue shelf it is what the
   * viewer fetches around.
   *
   * A reading belongs to the drawing it was taken of (`readingKey`): a
   * shelf's strip replaces a narrower drawing of its own facings, and the
   * reading of that one — most of it on screen — must not be reported for
   * the strip, or a stretch far off screen is fetched for nothing. So `seen`
   * is undefined until the drawing at hand has been read; null when there
   * is no box to measure, when everything is on screen.
   */
  const readingKey = `${shelf.id}|${size?.svgW ?? 0}|${showingStrip}`;
  const [reading, setReading] = useState<{ key: string; stretch: { from: number; to: number } | null } | null>(null);
  const seen = reading?.key === readingKey ? reading.stretch : undefined;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const svg = el?.querySelector('svg');
    if (!el || !svg) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const full = svg.getBoundingClientRect().width;
      const shown = el.clientWidth;
      if (full <= 0 || shown <= 0) {
        setReading({ key: readingKey, stretch: null });
        return;
      }
      const margin = (shown / full) * OVERSCAN;
      const from = Math.max(0, el.scrollLeft / full - margin);
      const to = Math.min(1, (el.scrollLeft + shown) / full + margin);
      setReading((v) => {
        const s = v?.key === readingKey ? v.stretch : null;
        return s && Math.abs(s.from - from) < 1e-4 && Math.abs(s.to - to) < 1e-4 ? v : { key: readingKey, stretch: { from, to } };
      });
    };
    // a scroll fires an event a frame: read once per frame, not per event
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    el.addEventListener('scroll', soon, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon);
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', soon);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [readingKey]);
  useEffect(() => {
    if (showingStrip && seen) onVisibleStretch?.(seen.from, seen.to);
  }, [seen, showingStrip, onVisibleStretch]);

  // `outside` is every other pin on the floor; only the ones within arm's
  // reach of the shelf are worth mentioning (the rest is simply the store).
  // Computed before the layout check below (a hook cannot sit behind an early
  // return); with no layout there is nothing to list
  const nearby = useMemo(
    () =>
      layout && shelf.shape === 'rect'
        ? layout.outside.filter((pin) => {
            const r = shelf.geom;
            const l = worldToShelfLocal(r, pin.location);
            const dx = Math.max(0, -l.x, l.x - r.w);
            const dy = Math.max(0, -l.y, l.y - r.h);
            return Math.hypot(dx, dy) <= 1.5;
          })
        : [],
    [layout, shelf]
  );

  // the persisted per-shelf default (the owner's choice) wins; otherwise the
  // planogram starts on Image — tiles without a photo degrade to diagram
  const storedView = shelfPlanogramView(shelf);
  const mode: ViewMode = viewOverride ?? storedView ?? 'images';

  if (!layout || !displayLayout) {
    return (
      <Modal title={shelf.label || 'Shelf'} onClose={onClose}>
        <p className="muted">This shelf has no rectangular layout to display.</p>
      </Modal>
    );
  }

  const totalSlots = displayLayout.bays.reduce((n, b) => n + b.slots.length, 0);
  // the dialog fits its drawing: a small shelf gets a snug dialog, a long
  // one the full width (the drawing grows up to 1.9× — see .planogram-svg)
  const dialogWidth = Math.min(1240, Math.ceil(size!.svgW * 1.9) + 68);
  // selected facing as DISPLAYED — the viewer's compact re-grid may place it
  // in a different bay/row than the raw layout — powers the bottom panel
  const selectedSlot = selectedId
    ? displayLayout.bays
        .flatMap((b) => b.slots.map((s) => ({ s, bay: b.index })))
        .find((x) => x.s.locationId === selectedId) ?? null
    : null;
  // a strip's facing, as the server placed it: its real shelf, level and
  // place along the shelf (the map pin and the trip stop at it)
  const selectedFacing = showingStrip && shelfStrip && selectedId ? shelfStrip.slots.get(selectedId)?.location ?? null : null;
  const selectedPlace = selectedFacing ? facingPlace(selectedFacing) : null;
  // in a strip the drawing's bays are not the shelf's: say where the item
  // really sits, in the words of the direction line
  const selectedWhere = showingStrip && selectedPlace
    ? whereOnShelf(selectedPlace.u ?? 0.5, selectedPlace.level ?? 1, displayLayout.levels)
    : null;

  return (
    <Modal title={showingStrip ? layout.label : `${layout.label} — planogram`} onClose={onClose} xwide className="planogram-dialog" style={{ maxWidth: dialogWidth }}>
      {/* what the shelf is, and the one choice of how it is drawn — a single
          row, so the drawing starts right under the title */}
      <div className="planogram-head">
        <p className="muted planogram-facts">
          {showingStrip && shelfStrip ? (
            <>
              {shelfFacings(shelfStrip).toLocaleString('en-US')} product{shelfFacings(shelfStrip) === 1 ? '' : 's'} on this shelf ·{' '}
              {displayLayout.levels} row{displayLayout.levels === 1 ? '' : 's'}
              {windowLoading ? ' · loading…' : ''}
            </>
          ) : (
            <>
              {layout.bays.length} bays × {layout.levels} rows · {totalSlots} product{totalSlots === 1 ? '' : 's'} on this
              shelf · {layout.width.toFixed(1)} m wide
              {windowLoading
                ? ' · loading the rest…'
                : shelfStrip === null
                  ? ' · this store keeps the rest of the shelf on its server, which could not be reached — its own items are shown'
                  : ''}
            </>
          )}
        </p>
        <div className="planogram-views" role="group" aria-label="Planogram view">
          {(['diagram', 'images'] as const).map((v) => (
            <button
              key={v}
              type="button"
              className="btn sm"
              aria-pressed={mode === v}
              onClick={() => { setViewOverride(v); onViewModeChange?.(v); }}
            >
              {v === 'diagram' ? 'Diagram' : 'Image'}
            </button>
          ))}
        </div>
      </div>

      {showingStrip && highlighted && (
        <p className="planogram-direction" role="status">
          <span aria-hidden>🔍</span> <b>{highlighted.name}</b> is {highlighted.where}.
          {elsewhere && <span className="muted"> {elsewhere}</span>}
        </p>
      )}

      {editing && (
        <div className="planogram-toolbar">
          <span className="planogram-stepper">
            <b>Rows</b>
            <button type="button" className="btn sm" aria-label="Remove a row" disabled={layout.levels <= 1}
              onClick={() => onRowsChange?.(layout.levels - 1)}>−</button>
            <span className="planogram-stepper-value">{layout.levels}</span>
            <button type="button" className="btn sm" aria-label="Add a row" disabled={layout.levels >= 8}
              onClick={() => onRowsChange?.(layout.levels + 1)}>＋</button>
          </span>
          <label className="planogram-range">
            Length
            <input type="range" min={0.5} max={40} step={0.1} value={layout.meta.planWidth} style={{ width: 130 }}
              onChange={(e) => resizeBy(Number(e.target.value))} />
            <b>{layout.meta.planWidth.toFixed(1)} m</b>
          </label>
          <label className="planogram-range">
            Row height
            <input type="range" min={64} max={200} step={2} value={layout.meta.rowH} style={{ width: 90 }}
              onChange={(e) => setRowHBy(Number(e.target.value))} />
            <b>{layout.meta.rowH} px</b>
          </label>
          <span className="muted planogram-toolbar-hint">Click an item to edit · drag to move</span>
          {onAutoArrange && (
            <button
              type="button"
              className="btn sm"
              disabled={totalSlots < 2}
              onClick={onAutoArrange}
              title="Stand each category together, then fill the rows from the bottom left — every facing where it fits"
            >
              ✨ Auto arrange
            </button>
          )}
          {onAddItem && (
            <button type="button" className="btn primary sm" onClick={onAddItem}>
              ＋ Add item
            </button>
          )}
        </div>
      )}

      <div className="planogram-scroll" ref={scrollRef}>
        <PlanogramSvg
          layout={displayLayout}
          mode={mode}
          editing={editing}
          selectedId={selectedId}
          onSelectFacing={setSelectedId}
          onMoveFacing={onMoveFacing}
          highlightLocationId={highlightLocationId}
          // measured: that stretch; no box to measure (null): everything; not read yet: nothing
          visible={seen === null ? undefined : seen ?? null}
        />
      </div>

      {selectedSlot ? (
        /* bottom details panel — selection in BOTH modes: product details for
           the shopper, the facing controls for the editor */
        <div className="planogram-detail-panel">
          <div className="planogram-detail-head">
            {productPhoto(selectedSlot.s.product) ? (
              <img className="planogram-detail-thumb" src={productPhoto(selectedSlot.s.product)} alt="" />
            ) : (
              <span className="facing-dot" style={{ background: selectedSlot.s.product.category_color || '#4f7d3f' }} />
            )}
            <div className="planogram-detail-info">
              <b>{selectedSlot.s.product.name}</b>
              <span className="muted">
                {[
                  selectedSlot.s.product.brand,
                  priceText(selectedSlot.s.product.price),
                  selectedSlot.s.product.category_name,
                  selectedWhere
                    ? `${selectedWhere.charAt(0).toUpperCase()}${selectedWhere.slice(1)}`
                    : `Bay ${selectedSlot.bay + 1} · Row ${selectedSlot.s.level}`,
                ].filter(Boolean).join(' · ')}
              </span>
            </div>
            {!editing && onPickProduct && (
              <button type="button" className="btn sm" onClick={() => onPickProduct(selectedSlot.s.product, selectedFacing ?? undefined)}>
                🧭 Show on map
              </button>
            )}
            {!editing && onAddToList && (
              <button type="button" className="btn sm" onClick={() => onAddToList(selectedSlot.s.product, selectedFacing ?? undefined)}>
                ＋ Add to list
              </button>
            )}
            <button type="button" className="route-badge-x" aria-label="Close details" onClick={() => setSelectedId(null)}>✕</button>
          </div>
          {selectedSlot.s.product.description && (
            <p className="muted" style={{ fontSize: 12.5, margin: '8px 0 0' }}>
              {selectedSlot.s.product.description}
            </p>
          )}
          {editing && (
            <div className="facing-row" style={{ flexWrap: 'wrap', rowGap: 8, marginTop: 10 }}>
              <label className="facing-width">
                W
                <input
                  type="number" min={0.05} max={3} step={0.05} value={selectedSlot.s.facingWidth}
                  onChange={(e) => {
                    const w = Number(e.target.value);
                    if (!Number.isNaN(w) && w > 0) onEditFacing?.(selectedSlot.s.locationId, { w });
                  }}
                /> m
              </label>
              <label className="facing-width">
                Row
                <input
                  type="number" min={1} max={8} step={1} value={selectedSlot.s.level}
                  onChange={(e) => {
                    const lv = Math.min(layout.levels, Math.max(1, Math.round(Number(e.target.value) || 1)));
                    onEditFacing?.(selectedSlot.s.locationId, { shelfLevel: lv });
                  }}
                />
              </label>
              {selectedSlot.s.product.image_url || selectedSlot.s.product.image_crop_url ? (
                <button
                  type="button"
                  className="btn sm"
                  title="Turn the photo a quarter-turn — a photo saved sideways stands upright"
                  onClick={() => onEditFacing?.(selectedSlot.s.locationId, { imgRot: (photoTurn(selectedSlot.s.rot) + 90) % 360 })}
                >
                  ⟳ Rotate{selectedSlot.s.rot ? ` ${selectedSlot.s.rot}°` : ''}
                </button>
              ) : null}
              <span className="facing-actions">
                <button type="button" className="btn sm" onClick={() => onAddCopy?.(selectedSlot.s.locationId)}>
                  ＋ Add copy
                </button>
                {onEditItem && (
                  <button type="button" className="btn sm" onClick={() => onEditItem(selectedSlot.s.product.id)}>
                    ✎ Edit item
                  </button>
                )}
                <button type="button" className="btn sm" style={{ borderColor: '#b0413e', color: '#b0413e' }} onClick={() => { onRemoveFacing?.(selectedSlot.s.locationId); setSelectedId(null); }}>
                  Remove
                </button>
              </span>
            </div>
          )}
          {editing && (
            <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
              Copies share the product but get their own spot on the shelf. Drag any facing to move it.
            </p>
          )}
        </div>
      ) : editing ? (
        <p className="muted" style={{ fontSize: 12.5, marginTop: 12 }}>
          Select an item on the planogram to edit it, add copies, or drag it to another spot.
        </p>
      ) : showingStrip ? null : (
        // (a window's bays are only the drawing's: its tiles carry the names)
        <div className="planogram-bays">
          {displayLayout.bays.map((bay) => (
            <div key={bay.index} className="badge">
              Bay {bay.index + 1}:{' '}
              {bay.slots.length ? `${bay.slots.slice(0, 8).map((s) => s.product.name).join(', ')}${bay.slots.length > 8 ? ` … and ${bay.slots.length - 8} more` : ''}` : 'empty'}
            </div>
          ))}
        </div>
      )}

      {/* the owner's to do, not the shopper's: pins that lie just off the shelf
          can only be dragged onto it in the editor */}
      {editing && nearby.length > 0 && (
        <p className="muted" style={{ marginTop: 10, fontSize: 12.5 }}>
          {nearby.length} pinned product{nearby.length === 1 ? '' : 's'} just outside this shelf's footprint
          {nearby.length === 1 ? ' is' : ' are'} not shown here — drag {nearby.length === 1 ? 'it' : 'them'} onto the shelf
          to add {nearby.length === 1 ? 'it' : 'them'} to the planogram.
        </p>
      )}
    </Modal>
  );
}

/** A tile label: the name on one line, or wrapped to two when it is longer
 *  than the tile is wide (≈6.2px per character at the tile's font size). */
function tileLabel(name: string, width: number): string[] {
  const max = Math.max(4, Math.floor(width / 6.2));
  const clip = (s: string) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s);
  if (name.length <= max) return [name];
  const words = name.split(/\s+/);
  let first = '';
  let i = 0;
  while (i < words.length && (!first || `${first} ${words[i]}`.length <= max)) first = first ? `${first} ${words[i++]}` : words[i++];
  return [clip(first), clip(words.slice(i).join(' '))];
}
