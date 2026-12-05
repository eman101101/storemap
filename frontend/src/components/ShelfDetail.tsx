/**
 * ShelfDetail — what the shopper/owner sees when they tap a shelf on the map:
 * a front elevation of the real shelf (bays + levels) with each product's
 * facing placed where its map pin puts it. Planograms are ONE shelf face —
 * no side splitting. Three view modes via the toggle: the schematic diagram,
 * photos (image + name strip), and image tiles — the photo IS the facing,
 * edge to edge, with details shown in the bottom panel on selection. The
 * owner's choice is persisted per shelf (meta.planogramView) and shoppers
 * can still override it for their session.
 *
 * Selecting a facing (either mode) shows its details in the bottom panel —
 * product name/price/brand/category/description plus its bay + row, and in
 * the editor the facing controls (width, row, add copy, remove). A searched
 * product's facing gets a pulsing orange border (highlightLocationId) so the
 * shopper can spot it on the shelf.
 *
 * Editor mode (editing prop): facings are also draggable — drag to another
 * spot on the planogram. Row count and the shelf's length / depth are
 * editable too, so the drawing always matches the map.
 *
 * PlanogramSvg is the drawing itself, exported so other surfaces (the
 * homepage planogram example) can render a planogram inline.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Modal } from './ui';
import { appPoint, localRect } from '../lib/screenRotation';
import type { MapElement, Product, ProductLocation, ShelfWindow } from '../types';
import {
  compactFilledLayout, computeShelfLayout, fitFacingImage, photoTurn, shelfPlanogramView, worldToShelfLocal,
  type PlanogramView, type ShelfLayout, type ShelfPin, type ShelfSlot,
} from '../lib/shelfLayout';
import { facingPlace, shelfFacings, whereOnShelf, windowLayout } from '../lib/shelfWindow';
import { productPhoto } from '../lib/productPhoto';

/** Base drawing scale: pixels per metre of shelf length. A row is always
 *  `meta.rowH` px tall, so on a long shelf this alone would squeeze each
 *  facing into a sliver — the drawing widens past it instead (see below). */
const M = 46;
const FRAME = 10; // frame thickness in px
/** The narrowest a facing is drawn. A row stocked finer than this makes the
 *  whole planogram longer (it scrolls sideways) rather than squashed. */
const MIN_TILE_W = 56;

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
 *  stocked shelf is drawn longer, never squashed. */
function planogramSize(layout: ShelfLayout): { svgW: number; svgH: number; widthPx: number; pxPerM: number } {
  const fullest = Math.max(1, ...facingsPerRow(layout).values());
  const pxPerM = Math.max(M, (fullest * MIN_TILE_W) / layout.width);
  const widthPx = Math.round(pxPerM * layout.width);
  return { widthPx, pxPerM, svgW: widthPx + FRAME * 2, svgH: layout.levels * layout.meta.rowH + FRAME * 2 };
}

/** The planogram drawing for one shelf face (bays + levels from the layout). */
export function PlanogramSvg({
  layout, mode, editing, selectedId, onSelectFacing, onMoveFacing, highlightLocationId, priceTags,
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
  // clip-path ids are document-global — namespace per shelf so multiple
  // rendered planograms (the Landing demo pair) can't cross-clip each other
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

  const flatSlots: { slot: ShelfSlot; box: ReturnType<typeof slotBox>; lines: string[] }[] = useMemo(
    () =>
      layout.bays.flatMap((bay) =>
        bay.slots.map((slot) => {
          const box = slotBox(drag && drag.locationId === slot.locationId ? { ...slot, u: drag.u, level: drag.level } : slot);
          return { slot, box, lines: tileLabel(slot.product.name, box.w) };
        })
      ),
    [layout, drag, slotBox]
  );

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
    const pt = appPoint(e);
    dragBase.current = {
      u: s.u, level: s.level, px: pt.x, py: pt.y,
      k: svgRef.current ? localRect(svgRef.current).width / svgW : 1,
    };
    setDrag({ locationId: s.locationId, u: s.u, level: s.level, moved: false });
    onSelectFacing?.(s.locationId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const base = dragBase.current;
    if (!base || !drag) return;
    const pt = appPoint(e);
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
  const facingProps = (s: ShelfSlot) => ({
    style: {
      cursor: editing ? (drag?.locationId === s.locationId ? 'grabbing' : 'grab') : onSelectFacing ? 'pointer' : 'default',
    },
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
      // (.planogram-svg), tall ones are capped by height.
      className="planogram-svg"
      viewBox={`0 0 ${svgW} ${heightPx}`}
      style={
        {
          '--planogram-w': `${svgW}px`,
          background: '#f4f1e8',
          borderRadius: 10,
          border: '1px solid var(--line)',
          touchAction: editing ? 'none' : undefined,
        } as CSSProperties
      }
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
      {/* shelf boards + bay dividers */}
      {Array.from({ length: layout.levels + 1 }, (_, i) => (
        <rect
          key={`board-${i}`}
          x={FRAME}
          y={FRAME + i * levelH - 4}
          width={widthPx}
          height={5}
          fill="#8a7448"
          rx={2}
        />
      ))}
      {bayEdges.slice(1).map((from, i) => (
        <line
          key={`bay-${i}`}
          x1={FRAME + from * pxPerM}
          y1={FRAME}
          x2={FRAME + from * pxPerM}
          y2={heightPx - FRAME}
          stroke="#bfa068"
          strokeWidth={3}
        />
      ))}
      <rect x={0} y={0} width={widthPx + FRAME * 2} height={heightPx} fill="none" stroke="#8a7448" strokeWidth={FRAME} rx={6} />

      {/* facings */}
      {flatSlots.map(({ slot: s, box, lines: tileLines }, i) => {
        const color = s.product.category_color || '#4f7d3f';
        const selected = selectedId === s.locationId;
        const highlighted = highlightLocationId === s.locationId;
        const g = facingProps(s);
        const key = s.locationId; // stable across re-sorts — a swap must not
        // unmount the dragged facing (its pointer capture dies with it)
        const photo = productPhoto(s.product);
        if (mode === 'images' && photo && !noPhoto.has(s.locationId)) {
          // the photo IS the facing. Once its size is read, the frame is made
          // to its measure — its own proportions, standing on the board,
          // centred in the slot, turned a quarter if the owner set one — so
          // the border runs round the photo, not round a letterboxed tile.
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
            <g key={key} {...g}>
              <title>{s.product.name}</title>
              {selected && <rect x={fx - 3} y={fy - 3} width={fw + 6} height={fh + 6} rx={6} fill="none" stroke="#2f9e44" strokeWidth={2.5} />}
              <clipPath id={`${clipBase}-${i}`}><rect x={fx} y={fy} width={fw} height={fh} rx={4} /></clipPath>
              <rect x={fx} y={fy} width={fw} height={fh} rx={4} fill={color} fillOpacity={0.16} />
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
              <rect x={fx} y={fy} width={fw} height={fh} rx={4} fill="none" stroke={color} strokeWidth={1.6} />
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
          <g key={key} {...g}>
            <title>{s.product.name}</title>
            {selected && <rect x={box.x + FRAME - 3} y={box.y - 3} width={box.w + 6} height={box.h + 6} rx={6} fill="none" stroke="#2f9e44" strokeWidth={2.5} />}
            <rect x={box.x + FRAME} y={box.y} width={box.w} height={box.h} rx={4} fill={color} fillOpacity={0.16} stroke={color} strokeWidth={1.6} />
            <text
              x={box.x + FRAME + box.w / 2}
              y={box.y + box.h / 2 + (tileLines.length === 2 ? -2 : 4)}
              textAnchor="middle"
              fontSize={10}
              fill="#33402e"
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
            {s.product.price != null && (
              <text x={box.x + FRAME + box.w / 2} y={box.y + box.h - 4} textAnchor="middle" fontSize={9} fill="#5a6b53" pointerEvents="none">
                ${s.product.price.toFixed(2)}
              </text>
            )}
            {halo}
          </g>
        );
      })}
      {/* shelf-edge price labels, one per run of a product, on the board it
          stands on (the strip in front of the shelf edge) */}
      {priceTags && runs.map((r) => {
        if (r.product.price == null || r.to - r.from < 22) return null;
        const cx = (r.from + r.to) / 2;
        const w = Math.min(54, r.to - r.from - 6);
        const board = FRAME + (layout.levels - r.level + 1) * levelH;
        return (
          <g key={`tag-${r.key}`} pointerEvents="none">
            <rect x={cx - w / 2} y={board - 5} width={w} height={11} rx={1.5} fill="#fffdf6" stroke="#c9c2b2" strokeWidth={0.6} />
            <text x={cx} y={board + 3.6} textAnchor="middle" fontSize={8} fontWeight={600} fill="#33402e">
              ${r.product.price.toFixed(2)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export default function ShelfDetail({
  shelf, pins, onClose, onPickProduct, editing, onEditFacing, onMoveFacing, onAddCopy, onRemoveFacing, onShelfResize, onRowHeightChange, onRowsChange, onAddItem, onEditItem, highlightLocationId, onViewModeChange, onAddToList,
  shelfWindow, windowLoading, elsewhere, onShiftWindow,
}: {
  shelf: MapElement;
  pins: ShelfPin[];
  onClose: () => void;
  /**
   * A stretch of a long shelf (a store with a loaded catalogue): drawn as the
   * whole board in place of the store's own facings. Null while it loads.
   */
  shelfWindow?: ShelfWindow | null;
  windowLoading?: boolean;
  /** for an item that faces elsewhere too: a sentence saying so ("Also on 2 other shelves — this is the closest") */
  elsewhere?: string | null;
  /** look one stretch further left (−1) or right (+1) along the shelf */
  onShiftWindow?: (dir: -1 | 1) => void;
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
   *  touching the shelf's footprint on the map */
  onShelfResize?: (w: number) => void;
  /** drawn height of each planogram row band (px) — same in every view mode */
  onRowHeightChange?: (rowH: number) => void;
  onRowsChange?: (levels: number) => void;
  /** open a picker of store products to place onto this shelf */
  onAddItem?: () => void;
  /** open the product edit menu for a facing's item */
  onEditItem?: (productId: string) => void;
}) {
  const layout = useMemo(() => computeShelfLayout(shelf, pins), [shelf, pins]);
  const [viewOverride, setViewOverride] = useState<ViewMode | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // a shelfWindow with no facings is a shelf the catalogue does not stock: the
  // store's own facings are all it has
  const showingWindow = !!shelfWindow && shelfWindow.levels.length > 0;

  // switching shelves resets manual view + selection
  useEffect(() => {
    setViewOverride(null);
    setSelectedId(null);
  }, [shelf.id]);

  // editor sees the REAL placement (drags write true positions); the viewer
  // gets the compact re-grid that always fits the items
  const displayLayout = useMemo(() => {
    if (!layout) return null;
    if (showingWindow && shelfWindow) return windowLayout(shelf, shelfWindow, layout.bays.flatMap((b) => b.slots));
    if (editing) return layout;
    const slots = layout.bays.flatMap((b) => b.slots);
    return slots.length ? compactFilledLayout(layout, slots) : layout;
  }, [layout, editing, showingWindow, shelfWindow, shelf]);
  // where the highlighted item sits, in the words a shopper would look for it
  const highlighted = useMemo(() => {
    if (!shelfWindow || !highlightLocationId) return null;
    const slot = shelfWindow.slots.find((s) => s.location.id === highlightLocationId);
    if (!slot) return null;
    const place = facingPlace(slot.location);
    return { name: slot.product.name, where: whereOnShelf(place.u ?? shelfWindow.u, place.level ?? 1, displayLayout?.levels ?? 1) };
  }, [shelfWindow, highlightLocationId, displayLayout?.levels]);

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
  const size = planogramSize(displayLayout);
  const dialogWidth = Math.min(1240, Math.ceil(size.svgW * 1.9) + 68);
  // selected facing as DISPLAYED — the viewer's compact re-grid may place it
  // in a different bay/row than the raw layout — powers the bottom panel
  const selectedSlot = selectedId
    ? displayLayout.bays
        .flatMap((b) => b.slots.map((s) => ({ s, bay: b.index })))
        .find((x) => x.s.locationId === selectedId) ?? null
    : null;
  // a window's facing, as the server placed it: its real shelf, level and
  // place along the shelf (the map pin and the trip stop at it)
  const selectedFacing = showingWindow && shelfWindow
    ? shelfWindow.slots.find((s) => s.location.id === selectedId)?.location ?? null
    : null;
  const selectedPlace = selectedFacing ? facingPlace(selectedFacing) : null;
  // in a window the drawing's bays are not the shelf's: say where the item
  // really sits, in the words of the direction line
  const selectedWhere = showingWindow && selectedPlace
    ? whereOnShelf(selectedPlace.u ?? shelfWindow?.u ?? 0.5, selectedPlace.level ?? 1, displayLayout.levels)
    : null;

  return (
    <Modal title={showingWindow ? layout.label : `${layout.label} — planogram`} onClose={onClose} xwide style={{ maxWidth: dialogWidth }}>
      <p className="muted" style={{ marginTop: -8, marginBottom: 10 }}>
        {showingWindow && shelfWindow ? (
          <>
            {shelfFacings(shelfWindow).toLocaleString('en-US')} products on this shelf · a stretch of it{' '}
            {Math.round(shelfWindow.from * 100)}
            {Math.round(shelfWindow.to * 100) !== Math.round(shelfWindow.from * 100) ? `–${Math.round(shelfWindow.to * 100)}` : ''}%
            of the way along
            {windowLoading ? ' · loading…' : ''}
          </>
        ) : (
          <>
            {layout.bays.length} bays × {layout.levels} rows · {totalSlots} product{totalSlots === 1 ? '' : 's'} on this
            shelf · {layout.width.toFixed(1)} m wide
            {shelfWindow === null
              ? ' · this store keeps the rest of the shelf on its server, which could not be reached — its own items are shown'
              : windowLoading
                ? ' · loading the rest…'
                : ''}
          </>
        )}
      </p>

      {showingWindow && shelfWindow && onShiftWindow && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <button type="button" className="btn sm" disabled={shelfWindow.from <= 0 || windowLoading} onClick={() => onShiftWindow(-1)}>
              ◀ Further left
            </button>
            <span className="muted planogram-window-note" style={{ fontSize: 12.5 }}>a stretch of a long shelf — look along it for more</span>
            <button type="button" className="btn sm" disabled={shelfWindow.to >= 1 || windowLoading} onClick={() => onShiftWindow(1)}>
              Further right ▶
            </button>
          </div>
          {highlighted && (
            <p className="planogram-direction" role="status">
              <span aria-hidden>🔍</span> <b>{highlighted.name}</b> is {highlighted.where}.
              {elsewhere && <span className="muted"> {elsewhere}</span>}
            </p>
          )}
        </>
      )}

      {editing && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 10 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12.5 }}>
            <b>Rows</b>
            <button type="button" className="btn sm" aria-label="Remove a row" disabled={layout.levels <= 1}
              onClick={() => onRowsChange?.(layout.levels - 1)}>−</button>
            <span style={{ minWidth: 16, textAlign: 'center' }}>{layout.levels}</span>
            <button type="button" className="btn sm" aria-label="Add a row" disabled={layout.levels >= 8}
              onClick={() => onRowsChange?.(layout.levels + 1)}>＋</button>
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12, fontSize: 12.5 }}>
            <b>Planogram</b>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Length
              <input type="range" min={0.5} max={40} step={0.1} value={layout.meta.planWidth} style={{ width: 130 }}
                onChange={(e) => onShelfResize?.(Number(e.target.value))} />
              <b style={{ minWidth: 44 }}>{layout.meta.planWidth.toFixed(1)} m</b>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Row height
              <input type="range" min={64} max={200} step={2} value={layout.meta.rowH} style={{ width: 90 }}
                onChange={(e) => onRowHeightChange?.(Number(e.target.value))} />
              <b style={{ minWidth: 44 }}>{layout.meta.rowH} px</b>
            </label>
          </span>
          <span className="muted" style={{ fontSize: 12, marginLeft: 'auto' }}>
            Click an item to edit · drag to move
          </span>
          {onAddItem && (
            <button type="button" className="btn primary sm" onClick={onAddItem}>
              ＋ Add item
            </button>
          )}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: -6, marginBottom: 8 }} role="group" aria-label="Planogram view">
        {(['diagram', 'images'] as const).map((v) => (
          <button
            key={v}
            type="button"
            className="btn sm"
            aria-pressed={mode === v}
            style={mode === v ? { background: 'var(--green-soft)', borderColor: 'var(--green)' } : undefined}
            onClick={() => { setViewOverride(v); onViewModeChange?.(v); }}
          >
            {v === 'diagram' ? 'Diagram' : 'Image'}
          </button>
        ))}
      </div>

      <div className="planogram-scroll">
        <PlanogramSvg
          layout={displayLayout}
          mode={mode}
          editing={editing}
          selectedId={selectedId}
          onSelectFacing={setSelectedId}
          onMoveFacing={onMoveFacing}
          highlightLocationId={highlightLocationId}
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
                  selectedSlot.s.product.price != null ? `$${selectedSlot.s.product.price.toFixed(2)}` : '',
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
      ) : showingWindow ? null : (
        // (a window's bays are only the drawing's: its tiles carry the names)
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
          {displayLayout.bays.map((bay) => (
            <div key={bay.index} className="badge" style={{ fontSize: 12 }}>
              Bay {bay.index + 1}:{' '}
              {bay.slots.length ? `${bay.slots.slice(0, 8).map((s) => s.product.name).join(', ')}${bay.slots.length > 8 ? ` … and ${bay.slots.length - 8} more` : ''}` : 'empty'}
            </div>
          ))}
        </div>
      )}

      {nearby.length > 0 && (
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
