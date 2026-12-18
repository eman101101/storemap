/**
 * "Why map a Store?" — the short case for mapping a shop, in four paragraphs
 * with a picture each, ending on the free plan. Reached from the site's top
 * bar and from a button on the homepage. Kept to one screen's reading on
 * purpose: the pitch is the product, one tap away.
 *
 * The homepage makes the same case in four tiles — the same pictures, the same
 * titles — so the words live here once (`WHY_STEPS`, and the drawings, exported).
 */
import { FEATURES } from '../lib/features';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import PricingModal from './PricingModal';
import { useAuth } from '../contexts';

/** The case, as the homepage says it in short: each reason's title, as it
 *  stands over its paragraph here, and the one line the homepage keeps. */
export const WHY_STEPS = [
  {
    title: '“Where is it?” is the question a shop answers all day.',
    line: 'They open your map, type what they want, and see the shelf it’s on and the way there.',
  },
  {
    title: 'A printed sheet is wrong the first time you move a shelf.',
    line: 'Your map is the one your staff edit; every phone shows it the next time it opens.',
  },
  {
    title: 'You draw it yourself, in an afternoon — from a photo.',
    // A14: Shopify waits with the stock and price features it keeps in step — off for now
  line: FEATURES.stock && FEATURES.price
    ? 'Shelves are rectangles. Your products come in from a spreadsheet, or from Shopify.'
    : 'Shelves are rectangles. Your products come in from a spreadsheet.',
  },
  {
    title: 'The free plan is a whole map, not a taster.',
    line: 'Every store, every product, free for good. The membership adds 10 GB of photos and the store’s analytics insights.',
  },
] as const;

/** The lines of a small floor plan: its grid, its walls and a gap for the door. */
function Plan({ door = true }: { door?: boolean }) {
  return (
    <>
      <rect x="1" y="1" width="358" height="248" rx="16" fill="var(--map-floor)" stroke="var(--line)" />
      <g stroke="var(--map-grid-min)" strokeWidth="1">
        {Array.from({ length: 11 }, (_, i) => (
          <line key={`v${i}`} x1={30 + i * 30} y1="8" x2={30 + i * 30} y2="242" />
        ))}
        {Array.from({ length: 7 }, (_, i) => (
          <line key={`h${i}`} x1="8" y1={30 + i * 30} x2="352" y2={30 + i * 30} />
        ))}
      </g>
      <rect x="26" y="26" width="308" height="198" fill="none" stroke="var(--el-wall-stroke)" strokeWidth="4" />
      {door && <rect x="152" y="221" width="56" height="8" fill="var(--map-floor)" />}
    </>
  );
}

/** A shelf on a plan: `hot` marks the one the picture is about. */
const Shelf = ({ x, y, hot }: { x: number; y: number; hot?: boolean }) => (
  <rect
    x={x} y={y} width="110" height="22" rx="3"
    fill={hot ? 'var(--green-soft)' : 'var(--pg-frame)'}
    stroke={hot ? 'var(--green)' : 'var(--pg-frame-top)'}
    strokeWidth={hot ? 2 : 1.5}
  />
);

/** 1 — a shopper's phone: the search, the shelf, and the way there from the door. */
export function DiagramRoute() {
  return (
    <svg viewBox="0 0 360 250" aria-hidden>
      <Plan />
      <Shelf x={60} y={62} />
      <Shelf x={60} y={110} />
      <Shelf x={60} y={158} />
      <Shelf x={210} y={62} />
      <Shelf x={210} y={110} />
      <Shelf x={210} y={158} />
      <g fontSize="10" fill="var(--pg-ink-soft)" textAnchor="middle">
        <text x="115" y="77">Aisle 1</text>
        <text x="115" y="173">Aisle 3</text>
        <text x="265" y="77">Aisle 2</text>
        <text x="265" y="173">Aisle 4</text>
      </g>
      {/* the walk: in at the door, up the middle, along the aisle, to the shelf */}
      <path
        d="M180 240 L180 194 L186 194 L186 138 L118 138 L118 133"
        fill="none" stroke="var(--green)" strokeWidth="4" strokeDasharray="1 8" strokeLinecap="round"
      />
      <circle cx="115" cy="121" r="9" fill="var(--green)" stroke="var(--surface-solid)" strokeWidth="2.5" />
      {/* what they typed */}
      <rect x="66" y="32" width="228" height="32" rx="16" fill="var(--surface-solid)" stroke="var(--line)" />
      <circle cx="84" cy="46" r="5" fill="none" stroke="var(--ink-soft)" strokeWidth="1.6" />
      <line x1="88" y1="50" x2="92" y2="54" stroke="var(--ink-soft)" strokeWidth="1.6" strokeLinecap="round" />
      <text x="102" y="53" fontSize="14" fill="var(--ink)">coffee</text>
      {/* what they are told */}
      <rect x="132" y="110" width="112" height="24" rx="12" fill="var(--green)" />
      <text x="188" y="126" fontSize="12.5" fill="var(--surface-solid)" textAnchor="middle" fontWeight="600">Coffee · Aisle 3</text>
      <text x="190" y="243" fontSize="11" fill="var(--ink-soft)">the door</text>
    </svg>
  );
}

/** 2 — the printed sheet goes stale; the map is the one the shop edits. */
export function DiagramFresh() {
  const row = (y: number) => <rect x="46" y={y} width="88" height="14" rx="2" fill="var(--chip)" />;
  return (
    <svg viewBox="0 0 360 250" aria-hidden>
      {/* the sheet, as it was printed */}
      <g transform="rotate(-5 90 115)">
        <rect x="30" y="28" width="120" height="164" rx="6" fill="var(--surface-solid)" stroke="var(--line)" />
        {row(50)}
        {row(80)}
        {row(110)}
        {row(140)}
        <text x="90" y="180" fontSize="11.5" fill="var(--ink-soft)" textAnchor="middle">printed last year</text>
        <line x1="40" y1="40" x2="142" y2="182" stroke="var(--red)" strokeWidth="3.5" strokeLinecap="round" opacity="0.8" />
      </g>
      {/* what happened since */}
      <line x1="162" y1="126" x2="196" y2="126" stroke="var(--green)" strokeWidth="3" strokeLinecap="round" />
      <path d="M189 118 L200 126 L189 134" fill="none" stroke="var(--green)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <text x="180" y="110" fontSize="12" fill="var(--ink)" textAnchor="middle" fontWeight="600">move a shelf</text>
      <text x="180" y="152" fontSize="11" fill="var(--ink-soft)" textAnchor="middle">the map follows</text>
      {/* the map, as the shop is today */}
      <rect x="212" y="28" width="118" height="164" rx="12" fill="var(--map-floor)" stroke="var(--line)" />
      <rect x="226" y="50" width="90" height="14" rx="2" fill="var(--pg-frame)" stroke="var(--pg-frame-top)" />
      <rect x="226" y="80" width="90" height="14" rx="2" fill="var(--pg-frame)" stroke="var(--pg-frame-top)" />
      <rect x="226" y="110" width="52" height="14" rx="2" fill="var(--green-soft)" stroke="var(--green)" strokeWidth="2" />
      <rect x="226" y="140" width="90" height="14" rx="2" fill="var(--pg-frame)" stroke="var(--pg-frame-top)" />
      {/* a hand on it */}
      <path d="M276 118 l0 14 l4 -4 l5 9 l5 -3 l-5 -9 l6 0 z" fill="var(--surface-solid)" stroke="var(--ink)" strokeWidth="1.4" strokeLinejoin="round" />
      <text x="271" y="180" fontSize="11.5" fill="var(--green)" textAnchor="middle" fontWeight="600">the map, today</text>
    </svg>
  );
}

/** 3 — three small pictures: the photo, the plan, the shop standing up. */
export function DiagramSteps() {
  return (
    <div className="why-strip">
      <figure>
        <svg viewBox="0 0 160 130" aria-hidden>
          <rect x="1" y="1" width="158" height="128" rx="12" fill="var(--bg)" />
          {/* the plan as the phone saw it: on a slant, on a desk */}
          <path d="M26 26 L138 16 L148 114 L14 104 Z" fill="var(--map-floor)" stroke="var(--green)" strokeDasharray="4 4" strokeWidth="1.5" />
          <g stroke="var(--map-grid-maj)" strokeWidth="1" transform="rotate(5 80 65)">
            <line x1="36" y1="44" x2="132" y2="44" />
            <line x1="36" y1="66" x2="132" y2="66" />
            <line x1="36" y1="88" x2="132" y2="88" />
            <line x1="62" y1="30" x2="62" y2="100" />
            <line x1="98" y1="30" x2="98" y2="100" />
          </g>
          {[
            [26, 26], [138, 16], [148, 114], [14, 104],
          ].map(([x, y]) => (
            <circle key={`${x},${y}`} cx={x} cy={y} r="5.5" fill="var(--green)" stroke="var(--surface-solid)" strokeWidth="2" />
          ))}
        </svg>
        <figcaption>1 · Photograph the fire-exit plan; put four corners on it</figcaption>
      </figure>
      <figure>
        <svg viewBox="0 0 160 130" aria-hidden>
          <rect x="1" y="1" width="158" height="128" rx="12" fill="var(--map-floor)" stroke="var(--line)" />
          <g stroke="var(--map-grid-min)" strokeWidth="1">
            {Array.from({ length: 6 }, (_, i) => (
              <line key={i} x1={20 + i * 24} y1="8" x2={20 + i * 24} y2="122" />
            ))}
          </g>
          <rect x="14" y="14" width="132" height="102" fill="none" stroke="var(--el-wall-stroke)" strokeWidth="3" />
          <rect x="28" y="30" width="62" height="14" rx="2" fill="var(--pg-frame)" stroke="var(--pg-frame-top)" />
          <rect x="28" y="58" width="62" height="14" rx="2" fill="var(--pg-frame)" stroke="var(--pg-frame-top)" />
          <rect x="28" y="86" width="62" height="14" rx="2" fill="var(--pg-frame)" stroke="var(--pg-frame-top)" />
          <rect x="104" y="30" width="30" height="70" rx="2" fill="var(--green-soft)" stroke="var(--green)" strokeWidth="2" strokeDasharray="4 3" />
          <text x="119" y="112" fontSize="10.5" fill="var(--green)" textAnchor="middle" fontWeight="600">a rectangle</text>
        </svg>
        <figcaption>2 · Draw shelves as rectangles; bring in your products</figcaption>
      </figure>
      <figure>
        <svg viewBox="0 0 160 130" aria-hidden>
          <defs>
            <linearGradient id="why-floor" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--pg-back-top)" />
              <stop offset="1" stopColor="var(--pg-back)" />
            </linearGradient>
          </defs>
          <rect x="1" y="1" width="158" height="128" rx="12" fill="var(--map-bg)" />
          {/* the floor, seen from above and in front */}
          <path d="M80 16 L150 58 L80 100 L10 58 Z" fill="url(#why-floor)" stroke="var(--line)" />
          {/* three gondolas standing on it: a top, a front and a side each */}
          {[
            [34, 50, 46], [58, 36, 46], [84, 50, 40],
          ].map(([x, y, w], i) => (
            <g key={i}>
              <path d={`M${x} ${y} L${x + w} ${y - w / 4} L${x + w + 12} ${y - w / 4 + 7} L${x + 12} ${y + 7} Z`} fill="var(--pg-frame-top)" stroke="var(--pg-frame)" />
              <path d={`M${x} ${y} L${x + 12} ${y + 7} L${x + 12} ${y + 7 + 26} L${x} ${y + 26} Z`} fill="var(--pg-frame)" stroke="var(--pg-edge)" />
              <path d={`M${x + 12} ${y + 7} L${x + w + 12} ${y - w / 4 + 7} L${x + w + 12} ${y - w / 4 + 33} L${x + 12} ${y + 33} Z`} fill="var(--pg-board)" stroke="var(--pg-edge)" />
              <line x1={x + 12} y1={y + 20} x2={x + w + 12} y2={y - w / 4 + 20} stroke="var(--pg-shade)" strokeWidth="1" opacity="0.5" />
            </g>
          ))}
          <circle cx="112" cy="80" r="5" fill="var(--green)" stroke="var(--surface-solid)" strokeWidth="1.5" />
        </svg>
        <figcaption>3 · Press 3D: the shop stands up</figcaption>
      </figure>
    </div>
  );
}

export default function WhyMap() {
  const { user } = useAuth();
  const [plansOpen, setPlansOpen] = useState(false);
  const create = user ? '/dashboard' : '/try/blank';
  return (
    <main className="container why">
      <header className="why-head">
        <h1>Why map a Store?</h1>
        <p>Four short reasons — and a free plan you can run your shop on from the first day.</p>
        <div className="hero-cta">
          <Link to={create} className="btn primary">
            Create a Map
          </Link>
          <button type="button" className="btn" onClick={() => setPlansOpen(true)}>See the plans</button>
        </div>
      </header>

      <section className="why-step">
        <div className="why-copy">
          <h2>{WHY_STEPS[0].title}</h2>
          <p>
            A customer with a phone and a minute doesn&rsquo;t need to find a member of staff. They open your map
            &mdash; from the code by your door, or a link on your website &mdash; type what they want, and see the
            shelf it&rsquo;s on and the way there. No app to install, no account to make.
          </p>
        </div>
        <figure className="why-figure">
          <DiagramRoute />
          <figcaption>A search, the shelf, and the walk from the door.</figcaption>
        </figure>
      </section>

      <section className="why-step">
        <div className="why-copy">
          <h2>{WHY_STEPS[1].title}</h2>
          <p>
            Your map is the one your staff edit. Move a shelf, or bring in a new product list, and every phone shows
            it the next time it opens. The same map shows new staff where things are on their first day, and takes a
            whole shopping list round the shop as one walk.
          </p>
        </div>
        <figure className="why-figure">
          <DiagramFresh />
          <figcaption>The paper stays where it was printed; the map follows the shop.</figcaption>
        </figure>
      </section>

      <section className="why-step">
        <div className="why-copy">
          <h2>{WHY_STEPS[2].title}</h2>
          <p>
            Photograph the fire-exit plan on your wall, or a sketch on paper. Put the four corners on it and your
            shop&rsquo;s shape appears under the grid. Shelves are rectangles. Your products come in from a spreadsheet
            {FEATURES.stock && FEATURES.price && 'or from Shopify, '}and each shelf&rsquo;s planogram is arranged for you from the items on it.
          </p>
        </div>
        <DiagramSteps />
      </section>

      <section className="why-step">
        <div className="why-copy">
          <h2>{WHY_STEPS[3].title}</h2>
          <p>
            Every store, every product, planograms, {FEATURES.stock ? 'low-stock alerts and ' : ''}QR codes to print by the door: free, for
            good, whether or not you ever pay. The membership adds two things &mdash; 10 GB of photos, and the
            store&rsquo;s analytics insights &mdash; for $20 a year, and its first 30 days are free with no card.
            Either way, your customers never lose the map.
          </p>
        </div>
        <figure className="why-figure">
          <div className="why-plans">
            <div className="card why-plan why-plan-free">
              <b>Free</b>
              <ul>
                <li>Every store, every product</li>
                <li>Planograms, arranged for you</li>
                {/* A14: waits with the stock features, off for now */}
                {FEATURES.stock && <li>Low-stock alerts</li>}
                <li>QR codes to print</li>
              </ul>
            </div>
            <div className="card why-plan">
              <b>Member · $20 a year</b>
              <ul>
                <li>10 GB of photos</li>
                <li>Store analytics insights</li>
              </ul>
              <span className="badge" style={{ alignSelf: 'flex-start', marginTop: 8, borderColor: 'var(--green)', color: 'var(--green)' }}>30 days free, no card</span>
            </div>
          </div>
          <figcaption>Start on the left. The right one is there when the shop needs it.</figcaption>
        </figure>
      </section>
      {plansOpen && <PricingModal onClose={() => setPlansOpen(false)} />}
    </main>
  );
}
