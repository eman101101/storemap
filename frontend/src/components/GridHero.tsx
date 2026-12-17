/**
 * GridHero — the homepage wordmark played as the product itself.
 * "item.place" is spelled out in a 5×7 grid font on a board of faint cells,
 * then a wayfinding route (same white casing + orange line as the store
 * maps) walks the grid from an entrance flag; where it lands, the block
 * lights up red — one of five spots on the name, chosen at random each
 * pass. The board can tilt into a 3D extruded view via the corner toggle.
 *
 * Static SVG + one rAF loop; renders the finished route (no animation)
 * under prefers-reduced-motion or where rAF is missing. Click replays.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

export const WORD = 'item.place';

/* 5×7 grid font ('#' = cell on). Lowercase sits on rows 2–6 like a real
   bitmap font; the p keeps that baseline but its stem descends to the last
   row (a proper descender). The l is a plain straight stem and the c is a
   clean open curve. Covers the wordmark — and the block-text labels, which
   spell the same: the brand in the header and in the store view. */
export const GRID_GLYPHS: Record<string, string[]> = {
  i: ['..#..', '.....', '..#..', '..#..', '..#..', '..#..', '..#..'],
  t: ['.#...', '.#...', '###..', '.#...', '.#...', '.#...', '..#..'],
  e: ['.....', '.....', '.###.', '#...#', '#####', '#....', '.###.'],
  m: ['.....', '.....', '##.#.', '#.#.#', '#.#.#', '#.#.#', '#.#.#'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.....', '..#..'],
  p: ['.....', '.....', '.###.', '#...#', '####.', '#....', '#....'],
  l: ['..#..', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  a: ['.....', '.....', '.###.', '....#', '.####', '#...#', '.####'],
  c: ['.....', '.....', '.###.', '#....', '#....', '#....', '.###.'],
  r: ['.....', '.....', '#.##.', '##...', '#....', '#....', '#....'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#', '#...#', '#...#'],
};

/** Extra tracking after a letter — negative values tighten the pair: i→t,
 *  t→e, m/period→dot so "item" and "place" hug the dot, c→e, and "pla". */
const KERN_AFTER: Record<string, number> = { i: -1, t: -1, m: -1, '.': -1, p: -2, l: -2, c: -1 };

const GLYPH_W = 5;
const GLYPH_H = 7;
const LETTER_GAP = 1;
const MARGIN = 4; // lanes of floor dots around the word — the grid fills the board

interface Pt {
  c: number;
  r: number;
}

export interface Board {
  cols: number;
  rows: number;
  /** letter cells in draw order */
  cells: Pt[];
  /** 1 = letter cell (not walkable, except the target itself) */
  blocked: Uint8Array;
  entrance: Pt;
  /** the five spots ON the name the route can arrive at */
  targets: Pt[];
  /** the default arrival spot (targets[0]) — static/reduced-motion rendering */
  target: Pt;
}

export function buildBoard(text: string): Board {
  const letters = [...text];
  // per-letter x origins so kerning can tighten specific pairs (i→t)
  const ox: number[] = [];
  let cursor = MARGIN;
  letters.forEach((ch, i) => {
    ox[i] = cursor;
    cursor += GLYPH_W + LETTER_GAP + (KERN_AFTER[ch] ?? 0);
  });
  const cols = cursor - LETTER_GAP + MARGIN;
  const rows = GLYPH_H + MARGIN * 2;
  const cells: Pt[] = [];
  const blocked = new Uint8Array(cols * rows);
  letters.forEach((ch, i) => {
    const glyph = GRID_GLYPHS[ch];
    if (!glyph) throw new Error(`no grid glyph for "${ch}"`);
    glyph.forEach((row, gr) =>
      [...row].forEach((px, gc) => {
        if (px !== '#') return;
        const p = { c: ox[i] + gc, r: MARGIN + gr };
        cells.push(p);
        blocked[p.r * cols + p.c] = 1;
      })
    );
  });
  // five pin-drop spots on the name, as [letter index, glyph col, glyph row];
  // candidates that aren't letter cells in the current word are dropped
  const spots: [number, number, number][] = [
    [0, 2, 0], // the dot of the "i"
    [3, 2, 3], // the middle stem of the "m"
    [4, 2, 6], // the dot of ".place"
    [6, 2, 0], // the top of the "l"
    [9, 2, 4], // the middle bar of the last "e"
  ];
  const targets = spots
    .filter(([li]) => li < letters.length)
    .map(([li, c, r]) => ({ c: ox[li] + c, r: MARGIN + r }))
    .filter((p) => blocked[p.r * cols + p.c] === 1);
  return {
    cols,
    rows,
    cells,
    blocked,
    entrance: { c: MARGIN - 1, r: rows - 2 },
    targets,
    target: targets[0] ?? cells[0],
  };
}

const DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const TURN_PENALTY = 0.6;

class MinHeap {
  private a: { k: number; f: number }[] = [];
  get size() {
    return this.a.length;
  }
  push(v: { k: number; f: number }) {
    const a = this.a;
    a.push(v);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * A* over (cell, incoming-direction) states with a turn penalty, so the
 * hero route prefers long straight runs — like the real in-store nav.
 * Letter cells are walls; the goal (a spot on the name) is the one allowed
 * exception, so the path ends standing on the word.
 */
export function findGridPath(board: Board, start: Pt, goal: Pt): Pt[] | null {
  const { cols, rows, blocked } = board;
  const goalCell = goal.r * cols + goal.c;
  const startCell = start.r * cols + start.c;
  const h = (c: number, r: number) => Math.abs(c - goal.c) + Math.abs(r - goal.r);
  const dist = new Float64Array(cols * rows * 4).fill(Infinity);
  const prev = new Int32Array(cols * rows * 4).fill(-1);
  const open = new MinHeap();
  for (let d = 0; d < 4; d++) {
    const k = startCell * 4 + d;
    dist[k] = 0;
    open.push({ k, f: h(start.c, start.r) });
  }
  let endKey = -1;
  while (open.size) {
    const cur = open.pop();
    const cell = cur.k >> 2;
    const dir = cur.k & 3;
    const c = cell % cols;
    const r = (cell / cols) | 0;
    if (cur.f - h(c, r) > dist[cur.k] + 1e-9) continue; // stale heap entry
    if (cell === goalCell) {
      endKey = cur.k;
      break;
    }
    for (let nd = 0; nd < 4; nd++) {
      const nc = c + DIRS[nd][0];
      const nr = r + DIRS[nd][1];
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const nextCell = nr * cols + nc;
      if (blocked[nextCell] && nextCell !== goalCell) continue;
      const g = dist[cur.k] + 1 + (nd === dir ? 0 : TURN_PENALTY);
      const nk = nextCell * 4 + nd;
      if (g < dist[nk] - 1e-9) {
        dist[nk] = g;
        prev[nk] = cur.k;
        open.push({ k: nk, f: g + h(nc, nr) });
      }
    }
  }
  if (endKey < 0) return null;
  const path: Pt[] = [];
  for (let k = endKey; k >= 0; k = prev[k]) {
    const cell = k >> 2;
    path.push({ c: cell % cols, r: (cell / cols) | 0 });
  }
  return path.reverse();
}

const CS = 10; // svg units per grid cell
const WAVE_MS = 950; // letters + dots materialize (CSS stagger) before the walk
const WALK_MS = 2600;
const HOLD_MS = 2300;
const FADE_MS = 750;
const GAP_MS = 600;
const LOOP = WALK_MS + HOLD_MS + FADE_MS + GAP_MS;

const easeInOut = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
const easeOut = (u: number) => 1 - Math.pow(1 - u, 3);

const waveDelay = (c: number, r: number) => ({ '--d': `${(c + r) * 14}ms` }) as CSSProperties;

export default function GridHero({ text = WORD }: { text?: string }) {
  const board = useMemo(() => buildBoard(text), [text]);
  const targets = board.targets;
  // the current pass's destination — one of the five spots, at random
  const [ti, setTi] = useState(() => Math.floor(Math.random() * targets.length));
  const path = useMemo(
    () => findGridPath(board, board.entrance, targets[ti] ?? board.target),
    [board, ti, targets]
  );
  const pts = useMemo(() => (path ?? []).map((p) => ({ x: (p.c + 0.5) * CS, y: (p.r + 0.5) * CS })), [path]);
  const routeD = useMemo(
    () => pts.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join(' '),
    [pts]
  );
  const routeLen = useMemo(
    () => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0),
    [pts]
  );

  const [waveKey, setWaveKey] = useState(0);
  // a replay picks a fresh destination
  useEffect(() => {
    setTi(Math.floor(Math.random() * targets.length));
  }, [waveKey, targets]);
  const fadeRef = useRef<SVGGElement>(null);
  const casingRef = useRef<SVGPathElement>(null);
  const lineRef = useRef<SVGPathElement>(null);
  const walkerRef = useRef<SVGGElement>(null);
  const targetRef = useRef<SVGRectElement>(null);
  // the live route of the current pass — swapped imperatively at each loop
  // wrap so the destination moves without breaking the loop clock
  const routeRef = useRef({ pts, len: routeLen });
  const lastSpot = useRef(ti);
  // 3D board: the wordmark starts flat and settles into a slight X tilt so
  // the extruded blocks read as 3D — always on, no toggle
  const [iso] = useState(true);

  const reduced =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canAnimate = !reduced && typeof requestAnimationFrame === 'function' && (path?.length ?? 0) > 1;

  useEffect(() => {
    routeRef.current = { pts, len: routeLen };
    lastSpot.current = ti;
    /** the destination square lights up red instead of a pin dropping */
    const setTargetAt = (opacity: number) => {
      const end = routeRef.current.pts[routeRef.current.pts.length - 1];
      targetRef.current?.setAttribute('x', String(end.x - CS / 2 + 1.1));
      targetRef.current?.setAttribute('y', String(end.y - CS / 2 + 1.1));
      targetRef.current?.style.setProperty('opacity', String(opacity));
    };

    const showStatic = () => {
      for (const el of [casingRef.current, lineRef.current]) if (el) el.style.strokeDashoffset = '0';
      if (fadeRef.current) fadeRef.current.style.opacity = '1';
      if (walkerRef.current) walkerRef.current.style.opacity = '0';
      setTargetAt(1);
    };
    if (!canAnimate) {
      showStatic();
      return;
    }

    const pointAt = (d: number) => {
      const { pts: rpts, len: rlen } = routeRef.current;
      let rem = Math.max(0, Math.min(rlen, d));
      for (let i = 1; i < rpts.length; i++) {
        const a = rpts[i - 1];
        const b = rpts[i];
        const seg = Math.hypot(b.x - a.x, b.y - a.y);
        if (rem <= seg || i === rpts.length - 1) {
          const u = seg ? rem / seg : 0;
          return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
        }
        rem -= seg;
      }
      return rpts[rpts.length - 1];
    };

    /** Next pass lands on a different random spot: re-path imperatively
     *  while the route is hidden so the loop clock runs unbroken. */
    const swapRoute = () => {
      if (targets.length < 2) return;
      let i = lastSpot.current;
      while (i === lastSpot.current) i = Math.floor(Math.random() * targets.length);
      lastSpot.current = i;
      const p = findGridPath(board, board.entrance, targets[i]);
      if (!p || p.length < 2) return;
      const npts = p.map((q) => ({ x: (q.c + 0.5) * CS, y: (q.r + 0.5) * CS }));
      const nlen = npts
        .slice(1)
        .reduce((s, q, k) => s + Math.hypot(q.x - npts[k].x, q.y - npts[k].y), 0);
      const d = npts.map((q, k) => `${k ? 'L' : 'M'}${q.x} ${q.y}`).join(' ');
      casingRef.current?.setAttribute('d', d);
      lineRef.current?.setAttribute('d', d);
      routeRef.current = { pts: npts, len: nlen };
    };

    let raf = 0;
    let clock = -WAVE_MS;
    let last: number | null = null;
    let prevT = 0;
    const tick = (now: number) => {
      if (last !== null) clock += Math.min(now - last, 120); // hidden tabs don't fast-forward
      last = now;
      const fade = fadeRef.current;
      const walker = walkerRef.current;
      const square = targetRef.current;
      if (fade && walker && square && casingRef.current && lineRef.current) {
        if (clock < 0) {
          casingRef.current.style.strokeDashoffset = '1';
          lineRef.current.style.strokeDashoffset = '1';
          fade.style.opacity = '0';
        } else {
          const t = clock % LOOP;
          if (t < prevT) swapRoute(); // wrapped into a new pass
          prevT = t;
          if (t < WALK_MS) {
            const p = easeInOut(t / WALK_MS);
            casingRef.current.style.strokeDashoffset = String(1 - p);
            lineRef.current.style.strokeDashoffset = String(1 - p);
            fade.style.opacity = '1';
            walker.style.opacity = '1';
            const w = pointAt(p * routeRef.current.len);
            walker.setAttribute('transform', `translate(${w.x} ${w.y})`);
            setTargetAt(0);
          } else if (t < WALK_MS + HOLD_MS) {
            const t2 = t - WALK_MS;
            casingRef.current.style.strokeDashoffset = '0';
            lineRef.current.style.strokeDashoffset = '0';
            fade.style.opacity = '1';
            walker.style.opacity = String(1 - Math.min(1, t2 / 350));
            // the walker lands → the destination square lights up red
            const e = easeOut(Math.min(1, t2 / 300));
            setTargetAt(e);
          } else if (t < WALK_MS + HOLD_MS + FADE_MS) {
            walker.style.opacity = '0';
            setTargetAt(1);
            fade.style.opacity = String(1 - (t - WALK_MS - HOLD_MS) / FADE_MS);
          } else {
            casingRef.current.style.strokeDashoffset = '1';
            lineRef.current.style.strokeDashoffset = '1';
            fade.style.opacity = '0';
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [canAnimate, waveKey, pts, routeLen, ti, board, targets]);

  const dots: { c: number; r: number }[] = [];
  // quiet zone: no floor dot within two cells of a letter (incl. diagonals) —
  // stray dots hugging a glyph read as stray glyph marks (e.g. above the p)
  const quiet = new Uint8Array(board.cols * board.rows);
  for (let r = 0; r < board.rows; r++)
    for (let c = 0; c < board.cols; c++)
      if (board.blocked[r * board.cols + c])
        for (let dr = -2; dr <= 2; dr++)
          for (let dc = -2; dc <= 2; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if (rr >= 0 && rr < board.rows && cc >= 0 && cc < board.cols) quiet[rr * board.cols + cc] = 1;
          }
  for (let r = 0; r < board.rows; r++)
    for (let c = 0; c < board.cols; c++)
      if (!board.blocked[r * board.cols + c] && !quiet[r * board.cols + c]) dots.push({ c, r });

  const cell = (p: Pt) => ({ x: (p.c + 0.5) * CS, y: (p.r + 0.5) * CS });
  const entrance = cell(board.entrance);
  const target = cell(board.target);

  return (
    <section
      className="grid-hero"
      role="img"
      aria-label={`item.place wordmark: an animated route walks a grid and the destination block lights up on the name "${text}"`}
    >
      <div className="grid-hero-board" title="Replay" onClick={() => setWaveKey((k) => k + 1)}>
        <svg
          key={waveKey}
          className={`grid-hero-svg ${iso ? 'gh-iso' : ''}`}
          viewBox={`0 0 ${board.cols * CS} ${board.rows * CS}`}
          aria-hidden
        >
          {dots.map((p) => (
            <circle
              key={`d${p.c}-${p.r}`}
              className="gh-dot"
              cx={(p.c + 0.5) * CS}
              cy={(p.r + 0.5) * CS}
              r={1.4}
              style={waveDelay(p.c, p.r)}
            />
          ))}
          {board.cells.map((p) => (
            <g key={`c${p.c}-${p.r}`}>
              {iso && (
                <>
                  {/* store-map-style box: darker front + side faces under the top */}
                  <rect
                    className="gh-cell-front"
                    x={p.c * CS + 1.1}
                    y={p.r * CS + 1.1 + (CS - 2.2)}
                    width={CS - 2.2}
                    height={8.2}
                    rx={1}
                    style={waveDelay(p.c, p.r)}
                  />
                  <rect
                    className="gh-cell-side"
                    x={p.c * CS + 1.1 + (CS - 2.2)}
                    y={p.r * CS + 1.1 + 1.4}
                    width={6.6}
                    height={CS - 2.2}
                    rx={1}
                    style={waveDelay(p.c, p.r)}
                  />
                </>
              )}
              <rect
                className="gh-cell"
                x={p.c * CS + 1.1}
                y={p.r * CS + 1.1}
                width={CS - 2.2}
                height={CS - 2.2}
                rx={1.9}
                style={waveDelay(p.c, p.r)}
              />
            </g>
          ))}
          {/* entrance flag where the route starts */}
          <g transform={`translate(${entrance.x} ${entrance.y})`}>
            <rect className="gh-entrance-pad" x={-4.4} y={-4.4} width={8.8} height={8.8} rx={2.4} />
            <path className="gh-entrance-flag" d="M -1.3 3 V -3.1 L 3.1 -1.5 L -1.3 0.2 Z" />
          </g>
          <g ref={fadeRef} className="gh-live" style={{ opacity: canAnimate ? 0 : 1 }}>
            <path ref={casingRef} className="route-casing gh-route" d={routeD} pathLength={1} />
            <path ref={lineRef} className="route-line gh-route" d={routeD} pathLength={1} />
            <g ref={walkerRef} className="gh-walker">
              <circle r={4.4} />
            </g>
            {/* the destination block lights up red where the walker lands */}
            <rect
              ref={targetRef}
              className="gh-target"
              x={target.x - CS / 2 + 1.1}
              y={target.y - CS / 2 + 1.1}
              width={CS - 2.2}
              height={CS - 2.2}
              rx={1.9}
              style={{ opacity: 0 }}
            />
          </g>
        </svg>
      </div>
    </section>
  );
}

/** Static block-letter wordmark (the hero's grid font) for labels — the
 *  header's brand and the viewer's. Colored via currentColor; spaces
 *  advance a half letter, unknown characters are skipped so callers control
 *  their own text. Decorative: give the wrapping link its own aria-label. */
export function BlockText({ text, cell = 3 }: { text: string; cell?: number }) {
  const rects: { x: number; y: number }[] = [];
  let cursor = 0;
  let lastOx = 0; // origin of the last rendered letter — kerning after it
  let any = false; // whether anything rendered (all-unknown text stays 1 unit wide)
  for (const ch of [...text]) {
    if (ch === ' ') {
      cursor += 3;
      continue;
    }
    const glyph = GRID_GLYPHS[ch];
    if (!glyph) continue;
    any = true;
    lastOx = cursor;
    glyph.forEach((row, gr) =>
      [...row].forEach((px, gc) => {
        if (px === '#') rects.push({ x: cursor + gc, y: gr });
      })
    );
    cursor += GLYPH_W + LETTER_GAP + (KERN_AFTER[ch] ?? 0);
  }
  // size by the last glyph's real extent — kerning after it must not clip it
  const units = Math.max(1, any ? lastOx + GLYPH_W : 1);
  return (
    <svg
      className="block-text"
      width={units * cell}
      height={GLYPH_H * cell}
      viewBox={`0 0 ${units} ${GLYPH_H}`}
      aria-hidden
    >
      {rects.map((r, i) => (
        <rect key={i} x={r.x + 0.08} y={r.y + 0.08} width={0.84} height={0.84} rx={0.18} />
      ))}
    </svg>
  );
}
