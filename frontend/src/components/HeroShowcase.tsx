/**
 * The homepage's hero: the example stores one after another, each shown the
 * way a shopper uses it — its map, a search, the walk from the door to the
 * item, and then the shelf the item is on, its planogram with the item lit.
 * Then on to the other, for as long as the page is open. Nothing names the
 * store: what is shown is the product, not the example. (Until 2026-12-29 there
 * were three, the Convenience Store first of them; lib/examples.ts says which
 * are the site's.)
 *
 * The demo is a live map. A drag or a zoom is the visitor's: the demo holds
 * while they have the camera, and goes on from the next example once they have
 * let it be for a moment. It rests, too, while the hero is off the screen.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Map3D from './Map3D';
import { PlanogramSvg } from './ShelfDetail';
import type { ExampleLoad } from './useExamplePayloads';
import { EXAMPLES, type Example } from '../lib/examples';
import { DIST_MIN, aimAbove, fitCamera, type Camera3D } from '../lib/camera3d';
import { DARK_THEME, MODERN_THEME } from '../lib/render3d';
import { buildNavGrid, computeRoute } from '../lib/navgrid';
import { buildGroupPins } from '../lib/itemGroups';
import { compactFilledLayout, computeShelfLayout, shelfPlanogramView, stockedLayout } from '../lib/shelfLayout';
import { whereOnShelf } from '../lib/shelfWindow';
import { groupDisplayName, isShelfRect, locationFlags, parseElement } from '../types';
import type { MapPin, Product, ProductLocation, PublicStorePayload } from '../types';
import { useTheme } from '../theme';

type Phase = 'map' | 'type' | 'pick' | 'route' | 'shelf';

/** The beat after each one; the shelf is the last, and the next example follows it. */
const NEXT: Partial<Record<Phase, Phase>> = { map: 'type', type: 'pick', pick: 'route', route: 'shelf' };

/** How long each beat is held before the next one starts. */
export const BEAT_MS: Record<Phase, number> = { map: 2400, type: 700, pick: 1000, route: 3400, shelf: 5600 };
/** One letter of the search at a time. */
export const TYPE_MS = 75;
/** The fade out between two examples. */
export const FADE_MS = 350;
/** The camera's flight to the item, then to its shelf. */
export const FLY_MS = 1600;
/** The demo goes on again when the visitor has let the camera be this long. */
export const HOLD_MS = 7000;

/** The hero's settle-in motion: a slow, decelerating swing (~29°) that glides
 *  to a stop — a hint of life, not an endless orbit. */
const SWING_RAD = 0.5;
const SWING_MS = 2600;
/** How much closer than the whole floor the camera goes: to the item, and to its
 *  shelf. The flight is also what opens the map's labels (A19: the map is
 *  judged by its own zoom) — an aisle's number as the walk starts, what the
 *  aisle holds as the shelf comes up. */
const ROUTE_ZOOM = 0.62;
const SHELF_ZOOM = 0.4;
/** Where the item stands on screen while its planogram is up: shares of the
 *  half-height above the centre of the frame — about the middle of the strip
 *  of map the sheet leaves, with the item's name still whole above it. */
const SHELF_ABOVE = 0.75;
/** About how wide a facing is drawn in the hero's planogram, on screen: the
 *  board holds as many facings to a row as the frame has room for at that
 *  width (never under four), so each is large enough to be seen by. */
const FACING_PX = 62;
/** What the frame's width loses to the sheet before the board: its insets,
 *  padding and border (styles.css, `.hero-shelf`) — a few pixels less on a
 *  phone, not enough to change a row. */
const SHEET_PAD = 42;

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
/** Whether the visitor prefers things not to move (where there is no matchMedia — a test's — they do not). */
const still = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** How many facings a row of the hero's planogram holds in a frame `width` px
 *  wide: as many as fit across the sheet at about FACING_PX each — never under
 *  four, nor over ten. */
export function facingsPerRow(frameWidth: number): number {
  return Math.max(4, Math.min(10, Math.round((frameWidth - SHEET_PAD) / FACING_PX)));
}

/** What the hero shows in an example: an item, the facing it was found at, and
 *  the pin the map routes to (its shelf's, when the item is planogram-only). */
interface Shown {
  product: Product;
  facing: ProductLocation;
  pin: ProductLocation;
}

/**
 * The example after this one: one of the others that are loaded, at random —
 * never the same one twice while another is there, and the same one again when
 * it is alone. Null when even this one is not loaded.
 */
export function nextExample<T extends { slug: string }>(current: string, ready: readonly T[], random: () => number = Math.random): T | null {
  const others = ready.filter((ex) => ex.slug !== current);
  if (others.length) return others[Math.min(others.length - 1, Math.floor(random() * others.length))];
  return ready.find((ex) => ex.slug === current) ?? null;
}

/**
 * What to look for in an example: the item it is known for — by id, or by its
 * name where the ids are another database's — and, when that one is gone, any
 * other item the map can route to, never the one just shown.
 */
function chooseItem(data: PublicStorePayload, example: Example, notProductId: string | null): Shown | null {
  const products = new Map(data.products.map((p) => [p.id, p]));
  const located = data.locations.filter((l) => products.has(l.product_id));
  if (!located.length) return null; // the map has no pins — nothing to route the demo to
  const pins = buildGroupPins(data.locations, data.elements.map(parseElement).filter(isShelfRect));
  const shown = (productId: string | null): Shown | null => {
    const product = productId ? products.get(productId) : undefined;
    const facing = productId ? located.find((l) => l.product_id === productId) : undefined;
    if (!product || !facing) return null;
    const pin = pins.of(facing);
    return locationFlags(pin).groupOnly ? null : { product, facing, pin };
  };
  const byName = data.products.find((p) => p.name === example.item.name);
  const known = shown(example.item.id) ?? shown(byName?.id ?? null);
  if (known) return known;
  for (let tries = 0; tries < 12; tries++) {
    const facing = located[Math.floor(Math.random() * located.length)];
    const product = products.get(facing.product_id)!;
    if (product.id === notProductId) continue;
    const pin = pins.of(facing);
    if (!locationFlags(pin).groupOnly) return { product, facing, pin };
  }
  return null;
}

interface Flight {
  from: Camera3D;
  to: Camera3D;
  ms: number;
  ease: (t: number) => number;
}
const between = (a: Camera3D, b: Camera3D, e: number): Camera3D => ({
  yaw: a.yaw + (b.yaw - a.yaw) * e,
  pitch: a.pitch + (b.pitch - a.pitch) * e,
  dist: a.dist + (b.dist - a.dist) * e,
  tx: a.tx + (b.tx - a.tx) * e,
  ty: a.ty + (b.ty - a.ty) * e,
  tz: a.tz + (b.tz - a.tz) * e,
});

/** The hero's frame: the 3D map under the search, the walk and the shelf. */
export default function HeroShowcase({ loads, onRetry }: { loads: Record<string, ExampleLoad | undefined>; onRetry: () => void }) {
  const ready = useMemo(() => EXAMPLES.filter((ex) => loads[ex.slug]?.status === 'ready'), [loads]);
  const failed = EXAMPLES.some((ex) => loads[ex.slug]?.status === 'failed');

  const [slug, setSlug] = useState('');
  // a new visit to an example — the same store comes round again with its camera set anew
  const [visit, setVisit] = useState(0);
  const data = slug && loads[slug]?.status === 'ready' ? loads[slug]!.data : null;
  const example = EXAMPLES.find((ex) => ex.slug === slug) ?? null;
  useEffect(() => {
    if (!data && ready.length) setSlug(ready[Math.floor(Math.random() * ready.length)]!.slug);
  }, [data, ready]);

  const [phase, setPhase] = useState<Phase>('map');
  const [typed, setTyped] = useState(0);
  const [item, setItem] = useState<Shown | null>(null);
  const lastShown = useRef<{ slug: string; productId: string } | null>(null);
  useEffect(() => {
    if (!data || !example) return;
    const again = lastShown.current?.slug === example.slug ? lastShown.current.productId : null;
    const shown = chooseItem(data, example, again);
    setItem(shown);
    if (shown) lastShown.current = { slug: example.slug, productId: shown.product.id };
  }, [data, example]);
  const query = item?.product.name ?? '';

  const floor = data?.floors[0] ?? null;
  const { resolved } = useTheme();
  const sceneTheme = resolved === 'dark' ? DARK_THEME : MODERN_THEME;
  const elements = useMemo(() => (data ? data.elements.map(parseElement) : []), [data]);
  const shelves = useMemo(() => elements.filter(isShelfRect), [elements]);
  // every shelf group shows ONE pin; an item is planogram-only, so the demo
  // routes to the pin of the group it sits in
  const groupPins = useMemo(() => (data ? buildGroupPins(data.locations, shelves) : null), [data, shelves]);
  // the walk changes with every item, but the walkable grid changes only with
  // the fixtures — built once per example (the store view does the same)
  const floorEls = useMemo(() => elements.filter((e) => e.floor_id === floor?.id), [elements, floor?.id]);
  const navGrid = useMemo(() => (floor ? buildNavGrid(floor, floorEls) : null), [floor, floorEls]);
  const pins = useMemo<MapPin[]>(() => {
    if (!data || !floor) return [];
    const products = new Map(data.products.map((p) => [p.id, p]));
    return data.locations
      .filter((l) => l.floor_id === floor.id && products.has(l.product_id))
      .map((l) => ({ location: l, product: products.get(l.product_id)! }));
  }, [data, floor]);

  /** The walk from the entrance to the item's pin. */
  const walk = useMemo(() => {
    if (!item || !floor) return null;
    const r = computeRoute(floor, floorEls, { x: item.pin.x, y: item.pin.y }, {}, navGrid ?? undefined);
    return { points: r?.points ?? null, dist: r ? Math.round(r.distanceM) : 0 };
  }, [item, floor, floorEls, navGrid]);

  // the hero's box, as the camera is fitted to it and the planogram is sized by it
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);

  /** The shelf the item is on, as a planogram the frame can hold: the compact
   *  board the homepage's cards draw (the same re-grid as the store view),
   *  stocked the way a real shelf is — the item's own facing first in its run.
   *  The board is sized to the frame: as many facings to a row as fit across
   *  it at about FACING_PX each, so the planogram fills the sheet it rises in
   *  instead of shrinking to a line of slivers (A19). */
  const shelfPlan = useMemo(() => {
    if (!item || !groupPins) return null;
    const shelf = shelves.find((s) => s.id === groupPins.shelfIdOf(item.facing));
    if (!shelf) return null;
    const layout = computeShelfLayout(shelf, pins);
    if (!layout) return null;
    const slots = layout.bays.flatMap((b) => b.slots);
    if (!slots.length) return null;
    const perRow = facingsPerRow(box?.w ?? 560);
    const board = stockedLayout(compactFilledLayout(layout, slots), { perRow });
    const slot = board.bays.flatMap((b) => b.slots).find((s) => s.locationId === item.facing.id) ?? null;
    return {
      board,
      mode: shelfPlanogramView(shelf) ?? 'images',
      group: groupDisplayName(shelf) ?? shelf.label,
      where: slot ? whereOnShelf(slot.u, slot.level, board.levels) : null,
    };
  }, [item, groupPins, shelves, pins, box?.w]);

  // ---- the demo rests when it is not looked at, and while the visitor has the camera ----
  const rootRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const [held, setHeld] = useState(false);
  const [touch, setTouch] = useState(0);
  const touchedAt = useRef(0);

  // ---- from one example to the next ----
  const [leaving, setLeaving] = useState(false);
  const leave = useCallback(() => setLeaving(true), []);
  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(() => {
      const next = nextExample(slug, ready);
      setLeaving(false);
      if (!next) return;
      setSlug(next.slug);
      setVisit((v) => v + 1);
      setPhase('map');
      setTyped(0);
    }, still() ? 0 : FADE_MS);
    return () => window.clearTimeout(t);
  }, [leaving, slug, ready]);
  // an example with nothing to look for is not dwelt on — unless it is the only one
  useEffect(() => {
    if (!data || item || ready.length < 2) return;
    const t = window.setTimeout(leave, 600);
    return () => window.clearTimeout(t);
  }, [data, item, ready.length, leave]);

  // ---- the clock: each beat is held its while, then the next one starts ----
  useEffect(() => {
    if (!visible || held || leaving || !item) return;
    let t: number;
    if (phase === 'type' && typed < query.length) t = window.setTimeout(() => setTyped((n) => n + 1), still() ? 0 : TYPE_MS);
    else if (phase === 'shelf') t = window.setTimeout(leave, BEAT_MS.shelf);
    else t = window.setTimeout(() => setPhase(NEXT[phase] ?? 'map'), BEAT_MS[phase]);
    return () => window.clearTimeout(t);
  }, [phase, typed, query.length, visible, held, leaving, item, leave]);

  // ---- the camera ----
  // the hero's box is wide on a desktop and tall on a phone — the camera is
  // fitted to its shape, or a portrait phone crops the store at both edges
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) setBox((b) => (b && b.w === r.width && b.h === r.height ? b : { w: r.width, h: r.height }));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const [cam, setCam] = useState<Camera3D | null>(null);
  const camRef = useRef<Camera3D | null>(null);
  camRef.current = cam;
  // the view each flight starts from: the whole store, settled after its swing
  const baseRef = useRef<Camera3D | null>(null);
  // WebGL could not be had on this device: the hero keeps its backdrop, drops the
  // map, and shows the search and the shelf alone
  const [glFailed, setGlFailed] = useState(false);
  // the preview is a live map: any visitor gesture takes over the camera
  const userDrove = useRef(false);
  const onCamera = useCallback((c: Camera3D) => {
    userDrove.current = true;
    touchedAt.current = performance.now();
    setHeld(true);
    setTouch((n) => n + 1);
    setCam(c);
  }, []);
  // once the visitor has let the camera be for a moment, the demo goes on — from the next example
  useEffect(() => {
    if (!held) return;
    const left = Math.max(0, HOLD_MS - (performance.now() - touchedAt.current));
    const t = window.setTimeout(() => {
      setHeld(false);
      leave();
    }, left);
    return () => window.clearTimeout(t);
  }, [held, touch, leave]);

  const [flight, setFlight] = useState<Flight | null>(null);
  // start a bit closer than a full-floor fit, then swing slowly to a stop
  useEffect(() => {
    if (!floor || !box) return;
    userDrove.current = false;
    const fit = fitCamera(floor, box.w / box.h, 0.7);
    const start = { ...fit, dist: Math.max(10, fit.dist) };
    baseRef.current = { ...start, yaw: start.yaw + SWING_RAD };
    if (still()) {
      setFlight(null);
      setCam(baseRef.current);
      return;
    }
    setCam(start);
    setFlight({ from: start, to: baseRef.current, ms: SWING_MS, ease: easeOut });
  }, [floor, box, visit]);

  useEffect(() => {
    if (!flight) return;
    if (still() || glFailed) {
      // nothing moves: the view is simply where it was going
      setCam(flight.to);
      setFlight(null);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (userDrove.current) return; // the visitor has the camera now
      const t = Math.min(1, (now - t0) / flight.ms);
      setCam(between(flight.from, flight.to, flight.ease(t)));
      if (t < 1) raf = requestAnimationFrame(tick);
      else setFlight(null);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [flight, glFailed]);

  const flyTo = useCallback((to: Camera3D) => {
    if (camRef.current) setFlight({ from: camRef.current, to, ms: FLY_MS, ease: easeInOut });
  }, []);
  // the walk to the item: the camera goes with it; its shelf: closer, and the item kept
  // in view above the planogram that rises over the lower part of the frame
  useEffect(() => {
    const base = baseRef.current;
    if (glFailed || userDrove.current || !item || !base) return;
    if (phase === 'route') flyTo({ ...base, tx: item.pin.x, ty: item.pin.y, dist: Math.max(DIST_MIN, base.dist * ROUTE_ZOOM) });
    else if (phase === 'shelf') flyTo(aimAbove({ ...base, dist: Math.max(DIST_MIN, base.dist * SHELF_ZOOM) }, item.pin, SHELF_ABOVE));
  }, [phase, item, flyTo, glFailed]);

  const found = phase === 'pick' || phase === 'route' || phase === 'shelf';
  const walking = phase === 'route' || phase === 'shelf';
  const demoPins = item && found ? [{ location: item.pin, product: item.product }] : [];
  const where = item ? groupPins?.nameOf(item.facing) ?? floor?.name ?? '' : '';
  const sheetUp = phase === 'shelf' && !!shelfPlan && !!item;
  // the one way out of the demo: to the examples, and into one of them. While
  // the shelf is up it sits in the sheet's own header, and in the frame's
  // corner the rest of the time
  const examples = (
    <Link className="btn primary sm" to="/examples" title="Pick one of the example stores and open it as its shoppers see it: search, routes, shelf planograms">
      See the examples
    </Link>
  );

  return (
    <div
      ref={rootRef}
      className={`hero-visual${leaving ? ' is-leaving' : ''}`}
      data-example={slug}
      data-phase={phase}
    >
      {/* mounted before the camera exists: its measured shape is what the
          camera is fitted to. Live and interactive: drag orbits, ctrl/⌘+wheel
          zooms, vertical swipes still scroll the page (touch-action: pan-y) */}
      <div className="hero-map" ref={boxRef}>
        {floor && cam && !glFailed && (
          <Map3D
            key={`${slug}:${visit}`}
            floor={floor}
            elements={floorEls}
            pins={demoPins}
            stockPins={demoPins}
            focusPinId={item && found ? item.pin.id : null}
            route={walking && walk ? (walk.points ?? undefined) : undefined}
            camera={cam}
            onCamera={onCamera}
            theme={sceneTheme}
            // A19: the map is judged by its own zoom, small as it is, so its
            // labels open as the camera flies in — judged as a taller map's,
            // every label was on at once, at every distance
            wheelZoom="ctrl"
            touchAction="pan-y"
            // A24: the ways in alone among the floating icons, as a shopper's map has them
            floatingIcons="entrances"
            onUnavailable={() => setGlFailed(true)}
          />
        )}
      </div>
      {/* the demo's own words come and go: they are shown, not read out */}
      {item && (
        <div className="hero-top" aria-hidden="true">
          {(phase === 'type' || phase === 'pick') && (
            <div className="hero-search">
              <div className="hero-search-pill">
                <span>🔎</span>
                <span className="hero-search-text">
                  {query.slice(0, typed)}
                  <span className="hero-caret" />
                </span>
              </div>
              {phase === 'pick' && (
                <div className="hero-result">
                  <span className="dot" />
                  <span className="hero-result-text">
                    <b>{item.product.name}</b>
                    <span className="muted">{item.product.brand ? `${item.product.brand} · ` : ''}in {where}</span>
                  </span>
                </div>
              )}
            </div>
          )}
          {/* the walk's line sits over the map until the shelf is up — then it is the shelf's own first line */}
          {walking && phase !== 'shelf' && walk && (
            <div className="hero-demo-chip" key={item.product.id}>
              <span aria-hidden>🧭</span> <b>{item.product.name}</b>
              <span>
                → {where}
                {walk.dist ? ` · ${walk.dist} m` : ''}
              </span>
            </div>
          )}
        </div>
      )}
      {sheetUp && item && shelfPlan && (
        <div className="hero-shelf">
          <div className="hero-shelf-head">
            <span className="hero-shelf-title">
              <span aria-hidden>🧭</span> <b>{item.product.name}</b>
              <span>
                → {shelfPlan.group}
                {walk?.dist ? ` · ${walk.dist} m` : ''}
              </span>
            </span>
            {shelfPlan.where && <span className="hero-shelf-where muted">{shelfPlan.where}</span>}
            {examples}
          </div>
          <div className="planogram-scroll">
            <PlanogramSvg layout={shelfPlan.board} mode={shelfPlan.mode} highlightLocationId={item.facing.id} />
          </div>
        </div>
      )}
      {!data && (
        // never a silent blank: say so, and offer another go
        <div className="hero-wait" role="status">
          {failed ? (
            <>
              <p>The examples didn&rsquo;t load.</p>
              <button className="btn sm" onClick={onRetry}>Try again</button>
            </>
          ) : (
            <p>Loading an example…</p>
          )}
        </div>
      )}
      {!sheetUp && <div className="hero-view">{examples}</div>}
    </div>
  );
}
