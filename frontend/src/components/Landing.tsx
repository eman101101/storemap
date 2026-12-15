import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Map3D from './Map3D';
import GridHero, { BlockText } from './GridHero';
import { PlanogramSvg } from './ShelfDetail';
import { compactFilledLayout, computeShelfLayout, photoTurn, stockedLayout, type ShelfLayout, type ShelfSlot } from '../lib/shelfLayout';
import { buildGroupPins } from '../lib/itemGroups';
import { useAuth } from '../contexts';
import type { Product, ProductLocation, PublicStorePayload } from '../types';
import { parseElement, groupDisplayName, locationFlags, isShelfRect } from '../types';
import type { WorldPt } from '../lib/geometry';
import type { Camera3D } from '../lib/render3d';
import { fitCamera, MODERN_THEME, DARK_THEME } from '../lib/render3d';
import { buildNavGrid, computeRoute } from '../lib/navgrid';
import PricingModal from './PricingModal';
import { useExamplePayloads, type ExampleLoad } from './useExamplePayloads';
import { useTheme } from '../theme';

/** The homepage examples — the three example stores on item.place, opened as
 *  no-account sandbox copies from the hero. A database without them (a fresh
 *  local one) shows the hero without them. */
const EXAMPLES = [
  { slug: 'walmart-example', name: 'Walmart Example', kind: 'Supercenter' },
  { slug: 'home-depot-example', name: 'Home Depot Example', kind: 'Hardware Store' },
  { slug: 'convenience-store-example', name: 'Convenience Store Example', kind: 'Convenience Store' },
];
/** Stable identity for the effect that loads them (EXAMPLES is module-level). */
const EXAMPLE_SLUGS = EXAMPLES.map((ex) => ex.slug);

/** The hero's settle-in motion: a slow, decelerating swing (~29°) that glides
 *  to a stop — a hint of life, not the endless orbit it replaced. */
const HERO_SPIN_RAD = 0.5;
const HERO_SPIN_MS = 2600;
const DEMO_EVERY_MS = 5000;
/** How long each example holds the hero before the carousel moves on. */
const SLIDE_MS = 8000;

/** What the hero is showing: an item, the group its pin stands for, and the
 *  route from the entrance. */
interface Demo {
  name: string;
  where: string;
  dist: number;
  points: WorldPt[] | null;
  loc: ProductLocation;
  product: Product;
}

/** One example store in 3D with a live "directions to a random item" demo —
 *  the product IS the demo. (Searching belongs to the store view itself, one
 *  tap away on ▶ View live.) The camera eases through one slight swing and
 *  settles into a closer-than-fit framing. */
function HeroMap({ data, kind }: { data: PublicStorePayload; kind: string }) {
  const [cam, setCam] = useState<Camera3D | null>(null);
  // WebGL could not be had on this device: the hero keeps its backdrop and drops the map
  const [glFailed, setGlFailed] = useState(false);
  const userDrove = useRef(false);
  // the hero's box is wide on a desktop and tall on a phone — the camera is
  // fitted to its shape, or a portrait phone crops the store at both edges
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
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
  // the preview is a live map: any visitor gesture takes over the camera and
  // cancels the intro swing
  const onCamera = useCallback((c: Camera3D) => {
    userDrove.current = true;
    setCam(c);
  }, []);
  const [demo, setDemo] = useState<Demo | null>(null);
  const demoRef = useRef<Demo | null>(null);
  demoRef.current = demo;

  const floor = data.floors[0] ?? null;
  const { resolved } = useTheme();
  const sceneTheme = resolved === 'dark' ? DARK_THEME : MODERN_THEME;
  const elements = useMemo(() => data.elements.map(parseElement), [data]);
  const shelves = useMemo(() => elements.filter(isShelfRect), [elements]);
  // every shelf group shows ONE pin; an item is planogram-only, so the demo
  // routes to the pin of the group it sits in
  const groupPins = useMemo(() => buildGroupPins(data.locations, shelves), [data, shelves]);
  // the demo re-routes every few seconds, but the walkable grid changes only
  // with the fixtures — built once (the store view does the same)
  const floorEls = useMemo(() => elements.filter((e) => e.floor_id === floor?.id), [elements, floor?.id]);
  const navGrid = useMemo(() => (floor ? buildNavGrid(floor, floorEls) : null), [floor, floorEls]);

  /** Route from the entrance to an item's GROUP pin and show it. Returns the
   *  pin, or null when the item has no pin to show. */
  const routeTo = useCallback(
    (facing: ProductLocation, product: Product): ProductLocation | null => {
      const pin = groupPins.of(facing);
      if (!floor || locationFlags(pin).groupOnly) return null;
      const r = computeRoute(floor, floorEls, { x: pin.x, y: pin.y }, {}, navGrid ?? undefined);
      setDemo({
        name: product.name,
        where: groupPins.nameOf(facing) ?? floor.name,
        dist: r ? Math.round(r.distanceM) : 0,
        points: r?.points ?? null,
        loc: pin,
        product,
      });
      return pin;
    },
    [floorEls, floor, groupPins, navGrid]
  );

  // every few seconds: route a shopper from the entrance to a random item
  useEffect(() => {
    if (!floor) return;
    const locs = data.locations.filter((l) => l.floor_id === floor.id);
    if (!locs.length) return; // map has no pins yet — nothing to route the demo to
    const pick = () => {
      // a different group each time — the same pin twice reads as a stall
      for (let tries = 0; tries < 8; tries++) {
        const facing = locs[Math.floor(Math.random() * locs.length)];
        const product = data.products.find((p) => p.id === facing.product_id);
        if (!product) continue;
        if (tries < 7 && groupPins.of(facing).id === demoRef.current?.loc.id) continue;
        if (routeTo(facing, product)) return;
      }
    };
    pick();
    const t = window.setInterval(pick, DEMO_EVERY_MS);
    return () => window.clearInterval(t);
  }, [data, floor, groupPins, routeTo]);

  // start a bit closer than a full-floor fit, then swing slowly to a stop —
  // still for visitors who prefer reduced motion; a user gesture ends it early.
  // Keyed on whether there is a camera yet, not on the camera: the swing
  // itself changes the camera every frame.
  const camIsUnset = cam === null;
  useEffect(() => {
    if (!floor || !box) return;
    // closer than a full fit — the bolder view the hero wants — yet never so
    // close that the store's sides leave a tall, narrow box
    const fit = fitCamera(floor, box.w / box.h, 0.7);
    const start = { ...fit, dist: Math.max(10, fit.dist) };
    if (camIsUnset) setCam(start);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (userDrove.current) return; // the visitor has the camera now
      const t = Math.min(1, (now - t0) / HERO_SPIN_MS);
      const e = 1 - Math.pow(1 - t, 3); // ease-out cubic — glides to a halt
      setCam((c) => (c ? { ...c, yaw: start.yaw + HERO_SPIN_RAD * e } : c));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [camIsUnset, floor, box]);

  if (!floor) return null;
  const demoPins = demo ? [{ location: demo.loc, product: demo.product }] : [];
  return (
    <>
      {/* mounted before the camera exists: its measured shape is what the
          camera is fitted to */}
      <div className="hero-map" ref={boxRef}>
        {/* live and interactive: drag orbits, ctrl/⌘+wheel zooms, vertical
            swipes still scroll the page (touch-action: pan-y) */}
        {cam && !glFailed && (
          <Map3D
            floor={floor}
            elements={floorEls}
            pins={demoPins}
            stockPins={demoPins}
            focusPinId={demo?.loc.id ?? null}
            route={demo?.points ?? undefined}
            camera={cam}
            onCamera={onCamera}
            theme={sceneTheme}
            wheelZoom="ctrl"
            touchAction="pan-y"
            onUnavailable={() => setGlFailed(true)}
          />
        )}
      </div>
      <div className="hero-top">
        <div className="hero-store-pill">
          <b>{data.store.name}</b>
          <span className="badge">{kind}</span>
          <span className="muted">{(data.catalog?.products ?? data.products.length).toLocaleString('en-US')} products</span>
        </div>
        {demo && (
          <div className="hero-demo-chip">
            <span aria-hidden>🧭</span> <b>{demo.name}</b>
            <span>
              → {demo.where}
              {demo.dist ? ` · ${demo.dist} m` : ''}
            </span>
          </div>
        )}
      </div>
    </>
  );
}

/** One shelf the homepage could show as a planogram. */
export interface PlanogramPick {
  layout: ShelfLayout;
  /** the compact board the card draws (same re-grid as the store view) */
  board: ShelfLayout;
  label: string;
  store: string;
  slug: string;
  total: number;
  /** share of facings that carry a real product photo */
  coverage: number;
  cols: number;
  score: number;
}

const photoOf = (s: ShelfSlot) => s.product.image_crop_url || s.product.image_url || '';
/** A real product photo — not the generated packshot an item falls back to. */
const hasPhoto = (s: ShelfSlot) => !!photoOf(s) && !photoOf(s).includes('/gen/');

/** The homepage Planograms band: the best demo shelves, filled with photos.
 *  Every eligible shelf of every example store is scored — photo coverage
 *  first, then how well its size shows on a card (a dozen or so items in up
 *  to six columns reads biggest; a densely stocked shelf shrinks to slivers). */
function usePlanogramPicks(payloads: Record<string, PublicStorePayload | null>): PlanogramPick[] {
  return useMemo(() => {
    const all: PlanogramPick[] = [];
    for (const { slug } of EXAMPLES) {
      const data = payloads[slug];
      const floor = data?.floors[0];
      if (!data || !floor) continue;
      const elements = data.elements.map(parseElement);
      const pins = data.locations
        .filter((l) => l.floor_id === floor.id)
        .map((l) => ({ location: l, product: data.products.find((p) => p.id === l.product_id) }))
        .filter((x): x is { location: ProductLocation; product: Product } => !!x.product);
      for (const el of elements) {
        if (el.floor_id !== floor.id || el.type !== 'shelf' || el.shape !== 'rect') continue;
        const g = el.geom;
        if (g.w < g.h) continue; // landscape shelves planogram sensibly
        const layout = computeShelfLayout(el, pins);
        if (!layout) continue;
        const slots = layout.bays.flatMap((b) => b.slots);
        if (slots.length < 4) continue; // a couple of lost items is not a shelf
        const board = compactFilledLayout(layout, slots);
        const cols = board.bays.length;
        const coverage = slots.filter(hasPhoto).length / slots.length;
        // photo coverage first, then how well the shelf's size shows on a card
        const score = coverage * 100 - Math.abs(slots.length - 12) * 1.5 - Math.max(0, cols - 6) * 6;
        all.push({
          layout, board, cols, coverage, score, slug,
          label: groupDisplayName(el) ?? el.label,
          store: data.store.name.replace(/ Example$/, ''),
          total: slots.length,
        });
      }
    }
    all.sort((a, b) => b.score - a.score);
    const picks: PlanogramPick[] = [];
    const best = all[0];
    if (best) picks.push(best);
    // the second card comes from another example store when that store has a
    // shelf that is at least half real photos — otherwise the next best shelf
    const other = all.find((c) => c.slug !== best?.slug && c.coverage >= 0.5);
    const next = other ?? all.find((c) => c !== best && c.layout.shelfId !== best?.layout.shelfId);
    if (next) picks.push(next);
    return picks;
  }, [payloads]);
}

/** The homepage's planogram card — the stocked example with its local edit
 *  mode. Exported for its test. */
export function ShelfCard({ pick }: { pick: PlanogramPick }) {
  const { label, store, board, coverage, total } = pick;
  // the homepage planogram is a live sandbox: Edit-planogram keeps the layout
  // exactly as shown and unlocks free dragging, row add/remove, length,
  // per-item resize and a quarter-turn for a photo — purely local, nothing is
  // saved. It opens stocked the way a real shelf is: every product in a run
  // of facings, rows filled edge to edge, priced on the shelf edge.
  const [layout, setLayout] = useState<ShelfLayout>(() => stockedLayout(board));
  const [editing, setEditing] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const shownCount = layout.bays.reduce((n, b) => n + b.slots.length, 0);
  const withPhotos = layout.bays.reduce((n, b) => n + b.slots.filter(hasPhoto).length, 0);

  const patchSlots = (fn: (s: ShelfSlot) => ShelfSlot) =>
    setLayout((prev) => {
      const bays = prev.bays.map((b) => ({ ...b, slots: b.slots.map(fn) }));
      for (const b of bays) b.slots.sort((x, y) => x.u - y.u);
      return { ...prev, bays };
    });
  const moveFacing = (locationId: string, u: number, level: number) =>
    patchSlots((s) =>
      s.locationId === locationId
        ? { ...s, u: Math.min(1, Math.max(0, u)), level: Math.min(layout.levels, Math.max(1, level)) }
        : s
    );
  const resizeFacing = (locationId: string, w: number) =>
    patchSlots((s) =>
      s.locationId === locationId ? { ...s, facingWidth: Math.min(3, Math.max(0.05, w)) } : s
    );
  // a photo is turned for its item's whole run: one facing standing sideways
  // between upright neighbours reads as a glitch, not as a choice
  const turnPhoto = (productId: string) =>
    patchSlots((s) => (s.product.id === productId ? { ...s, rot: (photoTurn(s.rot) + 90) % 360 } : s));
  const setRows = (levels: number) => {
    const next = Math.min(8, Math.max(1, levels));
    setLayout((prev) => ({
      ...prev,
      levels: next,
      bays: prev.bays.map((b) => ({
        ...b,
        slots: b.slots.map((s) => ({ ...s, level: Math.min(s.level, next) })),
      })),
    }));
  };
  const setLength = (w: number) =>
    setLayout((prev) => ({ ...prev, width: w, meta: { ...prev.meta, planWidth: w } }));

  const allSlots = layout.bays.flatMap((b) => b.slots);
  const selected = selectedId ? allSlots.find((s) => s.locationId === selectedId) ?? null : null;

  return (
    <div className="planogram-card">
      <div className="planogram-card-head">
        <b>
          {label} <span className="muted">· {store}</span> — shelf planogram
        </b>
        <button
          type="button"
          className={`btn sm ${editing ? 'primary' : ''}`}
          onClick={() => { setEditing((v) => !v); setSelectedId(null); }}
          title="Rearrange, resize, add/remove rows, change length and turn a photo — a local test, nothing is saved"
        >
          {editing ? '✓ Done' : '✎ Edit planogram'}
        </button>
      </div>
      <div className="planogram-scroll">
        <PlanogramSvg
          layout={layout}
          mode={withPhotos ? 'images' : 'diagram'}
          editing={editing}
          selectedId={selectedId}
          onSelectFacing={editing ? setSelectedId : undefined}
          onMoveFacing={editing ? moveFacing : undefined}
          priceTags
        />
      </div>
      {editing && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', fontSize: 12.5, margin: '8px 4px 0' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <b>Rows</b>
            <button type="button" className="btn sm" aria-label="Remove a row" disabled={layout.levels <= 1} onClick={() => setRows(layout.levels - 1)}>−</button>
            <span style={{ minWidth: 16, textAlign: 'center' }}>{layout.levels}</span>
            <button type="button" className="btn sm" aria-label="Add a row" disabled={layout.levels >= 8} onClick={() => setRows(layout.levels + 1)}>＋</button>
          </span>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            Length
            <input type="range" min={0.5} max={12} step={0.1} value={layout.width} style={{ width: 110 }}
              onChange={(e) => setLength(Number(e.target.value))} />
            <b style={{ minWidth: 44 }}>{layout.width.toFixed(1)} m</b>
          </label>
          {selected && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Photo W
              <input type="range" min={0.05} max={3} step={0.05} value={selected.facingWidth} style={{ width: 90 }}
                onChange={(e) => resizeFacing(selected.locationId, Number(e.target.value))} />
              <b style={{ minWidth: 44 }}>{selected.facingWidth.toFixed(2)} m</b>
            </label>
          )}
          {selected && (selected.product.image_url || selected.product.image_crop_url) && (
            <button
              type="button"
              className="btn sm"
              title="Turn the photo a quarter-turn — a photo saved sideways stands upright"
              onClick={() => turnPhoto(selected.product.id)}
            >
              ⟳ Rotate{selected.rot ? ` ${selected.rot}°` : ''}
            </button>
          )}
          <span className="muted">drag items · tap an item to resize it or turn its photo — nothing is saved</span>
        </div>
      )}
      {!editing && (
        <p className="muted" style={{ fontSize: 12.5, margin: '8px 4px 0' }}>
          {total} products in {shownCount} facings · {layout.levels} rows · {layout.width.toFixed(1)} m
          {coverage < 1 ? ` · ${Math.round(coverage * 100)}% with photos` : ''}
        </p>
      )}
    </div>
  );
}

/** The hero visual cycles the live examples; each carries edit + view actions. */
function HeroCarousel({ loads, onRetry }: { loads: Record<string, ExampleLoad>; onRetry: () => void }) {
  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);

  // rotate through the examples until the visitor takes over
  const reduced =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // one countdown per example, restarted by every slide change: a manual ‹ ›
  // or tab click always gets its full turn, where a free-running interval
  // could move on again a moment later
  useEffect(() => {
    if (paused || reduced) return;
    const t = window.setTimeout(() => setIdx((i) => (i + 1) % EXAMPLES.length), SLIDE_MS);
    return () => window.clearTimeout(t);
  }, [idx, paused, reduced]);

  const current = EXAMPLES[idx];
  const load = loads[current.slug];
  const data = load?.status === 'ready' ? load.data : null;
  const go = (dir: number) => setIdx((i) => (i + dir + EXAMPLES.length) % EXAMPLES.length);

  return (
    <div
      className="hero-visual"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
    >
      {data ? (
        <HeroMap key={current.slug} data={data} kind={current.kind} />
      ) : (
        // never a silent blank slide: say so, and offer another go
        <div className="hero-wait" role="status">
          {load?.status === 'failed' ? (
            <>
              <p>This example didn't load.</p>
              <button className="btn sm" onClick={onRetry}>Try again</button>
            </>
          ) : (
            <p>Loading {current.name}…</p>
          )}
        </div>
      )}
      <div className="hero-carousel">
        <div className="hero-carousel-nav">
          <button aria-label="Previous example" onClick={() => go(-1)}>‹</button>
          <div className="hero-dots" role="tablist" aria-label="Example stores">
            {EXAMPLES.map((ex, i) => (
              <button
                key={ex.slug}
                role="tab"
                aria-selected={i === idx}
                className={i === idx ? 'active' : ''}
                title={ex.name}
                onClick={() => setIdx(i)}
              >
                {ex.name}
              </button>
            ))}
          </div>
          <button aria-label="Next example" onClick={() => go(1)}>›</button>
        </div>
        {data && (
          <div className="hero-carousel-actions">
            <Link className="btn primary sm" to={`/try/${current.slug}`} title="Opens this store as a sandbox copy in the editor">
              ⧉ Edit a copy
            </Link>
            <Link className="btn sm" to={`/s/${current.slug}`}>▶ View live</Link>
          </div>
        )}
      </div>
    </div>
  );
}

export default function Landing() {
  const { user } = useAuth();
  const [pricingOpen, setPricingOpen] = useState(false);
  const { loads, retry } = useExamplePayloads(EXAMPLE_SLUGS);
  // what the planogram band scores: an example's map, or nothing (yet)
  const payloads = useMemo<Record<string, PublicStorePayload | null>>(
    () =>
      Object.fromEntries(
        EXAMPLE_SLUGS.map((slug) => {
          const load = loads[slug];
          return [slug, load?.status === 'ready' ? load.data : null];
        })
      ),
    [loads]
  );
  const picks = usePlanogramPicks(payloads);

  // how much of the first screen sits above the hero — the hero is sized to
  // what is left, so its carousel bar ends inside the first screen
  const heroRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const hero = heroRef.current;
    if (!hero) return;
    const publish = () =>
      hero.style.setProperty('--hero-above', `${Math.round(hero.getBoundingClientRect().top + window.scrollY)}px`);
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(document.body);
    window.addEventListener('resize', publish);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', publish);
    };
  }, []);

  return (
    <main className="container">
      <GridHero />
      <p className="hero-tagline">Customer facing maps and planograms.</p>

      <section className="hero" ref={heroRef}>
        <HeroCarousel loads={loads} onRetry={retry} />
        <div className="hero-cta">
          <Link to={user ? '/dashboard' : '/try/blank'} className="btn primary" aria-label="Create a Map">
            <BlockText text="Create a Map" cell={4} />
          </Link>
          <Link className="btn" to="/why" title="Four short reasons — with pictures">
            Why map a Store?
          </Link>
          <button
            className="btn"
            title="The free plan is yours for good: one store, 500 products, planograms, low-stock alerts and QR printouts · the membership is $20 a year after a 30-day free trial"
            onClick={() => setPricingOpen(true)}
          >
            See plans — there’s a free one
          </button>
        </div>
      </section>

      {/* the public directory: every store here has proved it owns its site */}
      <section className="directory-band">
        <div>
          <h2 style={{ margin: '0 0 4px', fontSize: 22 }}>Looking for a store near you?</h2>
          <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
            Verified store maps in your area — open one and find what you need without walking the aisles.
          </p>
        </div>
        <Link to="/stores" className="btn primary">Find a store near me</Link>
      </section>

      {picks.length > 0 && (
        <section className="planogram-band">
          <h2>Planograms</h2>
          <p className="muted">Every shelf of every example map has a planogram — tap a shelf in the store view to open its own.</p>
          <div className="planogram-grid">
            {picks.map((p) => (
              <ShelfCard key={p.layout.shelfId} pick={p} />
            ))}
          </div>
        </section>
      )}

      {pricingOpen && <PricingModal onClose={() => setPricingOpen(false)} />}
      <footer className="footer">
        item.place - <a href="https://github.com/eman101101/storemaplocal" target="_blank" rel="noreferrer">Host your own maps</a>
        {' · '}
        Typeface: <a href="https://allo.joshpuckett.me/" target="_blank" rel="noreferrer" title="Allo — a free open-source variable typeface by Josh Puckett (SIL OFL)">Allo by Josh Puckett</a>
      </footer>
    </main>
  );
}
