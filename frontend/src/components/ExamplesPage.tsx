/**
 * The examples — the three stores the homepage's hero shows, each opened as
 * its shoppers see it: search, routes, shelf planograms. The hero's button
 * ends here. A card is a small plan of the store, drawn from its own map, and
 * goes to the map itself.
 */
import { useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { EXAMPLES, EXAMPLE_SLUGS, exampleName, type Example } from '../lib/examples';
import { elementFootprint } from '../lib/pickFixture';
import { parseElement, type Floor, type MapElement } from '../types';
import { useExamplePayloads, type ExampleLoad } from './useExamplePayloads';

/** A store at a glance: its areas in their colours, its shelves, its walls on top. */
export function MiniPlan({ floor, elements }: { floor: Floor; elements: MapElement[] }) {
  // areas first, so the fixtures stand on them; the walls last, over everything
  const rank: Record<string, number> = { zone: 0, shelf: 1 };
  const mine = elements
    .filter((e) => e.floor_id === floor.id)
    .sort((a, b) => (rank[a.type] ?? 2) - (rank[b.type] ?? 2));
  const edge = 1.5;
  const line = (pts: { x: number; y: number }[]) => pts.map((p) => `${p.x},${p.y}`).join(' ');
  return (
    <svg
      className="mini-plan"
      viewBox={`${-edge} ${-edge} ${floor.width_m + edge * 2} ${floor.height_m + edge * 2}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden
    >
      <rect x={0} y={0} width={floor.width_m} height={floor.height_m} fill="var(--map-floor)" stroke="var(--line)" strokeWidth={0.3} />
      {mine.flatMap((el) => {
        const foot = elementFootprint(el);
        if (!foot) return [];
        const walls = el.type === 'wall';
        if (el.shape === 'polyline') {
          return (
            <polyline
              key={el.id}
              points={line(foot.base)}
              fill="none"
              stroke={walls ? 'var(--el-wall-stroke)' : 'var(--ink-soft)'}
              strokeWidth={walls ? 0.5 : 0.2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        }
        return (
          <polygon
            key={el.id}
            points={line(foot.base)}
            fill={el.color || 'none'}
            fillOpacity={el.type === 'zone' ? 0.6 : 1}
            stroke={walls ? 'var(--el-wall-stroke)' : 'none'}
            strokeWidth={0.3}
          />
        );
      })}
    </svg>
  );
}

function ExampleCard({ example, load }: { example: Example; load: ExampleLoad | undefined }) {
  const data = load?.status === 'ready' ? load.data : null;
  const floor = data?.floors[0] ?? null;
  const elements = useMemo(() => (data && floor ? data.elements.map(parseElement) : []), [data, floor]);
  const products = data?.catalog?.products ?? data?.products.length ?? 0;
  return (
    <Link to={`/s/${example.slug}`} className="card example-card" title="Open this store as its shoppers see it">
      <div className="example-plan">
        {data && floor ? (
          <MiniPlan floor={floor} elements={elements} />
        ) : (
          <span className="muted">{load?.status === 'failed' ? 'Its map didn’t load' : 'Loading…'}</span>
        )}
      </div>
      <h2>{data ? exampleName(data.store.name) : example.name}</h2>
      <p>{example.line}</p>
      <div className="example-foot">
        <span className="muted">{products ? `${products.toLocaleString('en-US')} products` : ''}</span>
        <span className="btn sm primary">Open the map →</span>
      </div>
    </Link>
  );
}

export default function ExamplesPage() {
  const { loads, retry } = useExamplePayloads(EXAMPLE_SLUGS);
  useEffect(() => {
    document.title = 'The examples · item.place';
  }, []);
  const failed = EXAMPLE_SLUGS.some((slug) => loads[slug]?.status === 'failed');
  return (
    <main className="container examples">
      <header className="examples-head">
        <h1>See it on a real map</h1>
        <p>Three example stores, drawn shelf by shelf. Open one and look for something — the map shows the way, and the shelf it is on.</p>
      </header>
      <div className="examples-grid">
        {EXAMPLES.map((example) => (
          <ExampleCard key={example.slug} example={example} load={loads[example.slug]} />
        ))}
      </div>
      {failed && (
        // never a silent blank: say so, and offer another go
        <div className="examples-retry">
          <p className="muted">An example didn&rsquo;t load.</p>
          <button className="btn sm" onClick={retry}>Try again</button>
        </div>
      )}
      <p className="examples-back">
        <Link to="/">← Back to the start</Link>
      </p>
    </main>
  );
}
