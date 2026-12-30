import { FEATURES } from '../lib/features';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import HeroShowcase from './HeroShowcase';
import GridHero from './GridHero';
import { PlanogramSvg } from './ShelfDetail';
import { compactFilledLayout, computeShelfLayout, photoTurn, stockedLayout, type ShelfLayout, type ShelfSlot } from '../lib/shelfLayout';
import { EXAMPLES, EXAMPLE_SLUGS, exampleName } from '../lib/examples';
import { useAuth } from '../contexts';
import type { Product, ProductLocation, PublicStorePayload } from '../types';
import { parseElement, groupDisplayName } from '../types';
import PricingModal from './PricingModal';
import { useExamplePayloads } from './useExamplePayloads';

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
          store: exampleName(data.store.name),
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

/** The case for mapping a shop, as the homepage makes it: one paragraph. It
 *  used to be a page of four reasons, each with a picture — a button and a
 *  header link away. The pitch is the product, shown beside it in the hero,
 *  and one paragraph says why. An old link to the page lands here (`/#why`). */
export const WHY_PARAGRAPH =
  '“Where is it?” is the question a shop answers all day. A customer with a phone opens your map — from the code by your door, or a link on your website — types what they want, and sees the shelf it’s on, its planogram and the way there; no app to install, no account to make. It’s the map your own staff keep: move a shelf or bring in a new product list, and every phone shows it the next time it opens. And you draw it yourself in an afternoon: photograph the plan on your wall or a sketch on paper, put its four corners in place, and your shop appears under the grid — shelves are rectangles, products come in from a spreadsheet, and every shelf’s planogram is arranged for you. And the map is yours free for good — every store, every product — whether or not you ever pay.';

function HomeWhy() {
  return (
    <section className="home-why" id="why" aria-labelledby="home-why-title">
      <h2 id="home-why-title">Why map a store?</h2>
      <p>{WHY_PARAGRAPH}</p>
    </section>
  );
}

export default function Landing() {
  const { user } = useAuth();
  const [pricingOpen, setPricingOpen] = useState(false);
  const { loads, retry } = useExamplePayloads(EXAMPLE_SLUGS);
  // an old link to the page the case used to have lands on its paragraph
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === '#why') document.getElementById('why')?.scrollIntoView({ block: 'start' });
  }, [hash]);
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

  // how much of the first screen sits above the hero — the demo is sized to
  // what is left, so the actions beside (or, on a phone, under) it end inside
  // the first screen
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

      {/* the first screen: what the product is for, the live demo, and the
          actions — the pitch and the actions beside the demo on a desk, and
          the demo between them on a phone (the stylesheet places them) */}
      <section className="hero" ref={heroRef}>
        <div className="hero-pitch">
          <p className="hero-tagline">Customer facing maps and planograms.</p>
          <h1>Put your store on a map your customers can search.</h1>
          {/* A24: a paragraph under the title used to say how a map is drawn and what a shopper sees on it. It is
              gone: the demo beside it shows that, and the tagline, the title and the two actions are all the first
              screen says */}
        </div>
        <HeroShowcase loads={loads} onRetry={retry} />
        <div className="hero-side">
          <div className="hero-cta">
            <Link to={user ? '/dashboard' : '/try/blank'} className="btn primary">
              Create a Map
            </Link>
            <button
              className="btn"
              title={`The free plan is yours for good: every store, every product, planograms, ${FEATURES.stock ? 'low-stock alerts and ' : ''}QR printouts · the membership adds 10 GB of photos and store analytics insights for $20 a year after a 30-day free trial`}
              onClick={() => setPricingOpen(true)}
            >
              See plans<span className="cta-aside"> — there’s a free one</span>
            </button>
          </div>
          <p className="hero-note">Free for good: every store, every product. No account needed to try.</p>
        </div>
      </section>

      <HomeWhy />

      {picks.length > 0 && (
        <section className="planogram-band">
          <h2>Every shelf has a planogram</h2>
          <p className="muted">Two from the example stores — rearrange one here, or tap a shelf in a store&rsquo;s map to open its own.</p>
          <div className="planogram-grid">
            {picks.map((p) => (
              <ShelfCard key={p.layout.shelfId} pick={p} />
            ))}
          </div>
        </section>
      )}

      {/* the public directory, for shoppers: every store here has proved it owns its site */}
      <section className="directory-band">
        <div>
          <h2 style={{ margin: '0 0 4px', fontSize: 22 }}>Looking for a store near you?</h2>
          <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
            Verified store maps in your area — open one and find what you need without walking the aisles.
          </p>
        </div>
        <Link to="/stores" className="btn">Find a store near me</Link>
      </section>

      {pricingOpen && <PricingModal onClose={() => setPricingOpen(false)} />}
      <footer className="footer">
        item.place - <a href="https://github.com/eman101101/storemaplocal" target="_blank" rel="noreferrer">Host your own maps</a>
        {' · '}
        Typeface: <a href="https://allo.joshpuckett.me/" target="_blank" rel="noreferrer" title="Allo — a free open-source variable typeface by Josh Puckett (SIL OFL)">Allo by Josh Puckett</a>
      </footer>
    </main>
  );
}
