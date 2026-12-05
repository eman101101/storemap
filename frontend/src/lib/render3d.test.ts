/** Tests for the lightweight 3D renderer — projection, mesh building, colors. */
import { describe, it, expect } from 'vitest';
import type { Floor, MapElement } from '../types';
import { shelfAnchor } from './geometry';
import { shelfLocalToWorld } from './shelfLayout';
// the renderer's parts are tested directly — the barrel (./render3d) is the
// surface the components see, not the whole of it
import {
  type Camera3D, project, fitCamera, toCamera, clipPolygonNear, NEAR,
  screenToWorldFloor, DIST_MIN, DIST_MAX, distMaxFor,
} from './camera3d';
import { buildSceneFaces, elementHeight, shelfDetailForDist, SHELF_LOD } from './sceneBuild';
import {
  type Face, type StockItem, boxFaces, shelfFaces, routeFaces, stockFaces, subdivideFaces, affineFor, quadSkew, ROUTE,
} from './faces';
import { buildSceneBSP, traverseFaceBSP } from './bsp';
import { pickFixture } from './pickFixture';
import { drawOverlay } from './overlay';
import { type LabelSpot, floorLine, labelSpan, aisleNumber, spotOf, spotClears } from './labels';
import { scaleColor, MODERN_THEME, DARK_THEME } from './mapColors';
import { makeElement } from '../types';

const floor: Floor = {
  id: 'f1', store_id: 's1', name: 'Main', level: 0, width_m: 20, height_m: 14, background_url: '',
};

let seq = 0;
const el = (type: MapElement['type'], shape: MapElement['shape'], geom: unknown): MapElement =>
  makeElement(
    { id: `e${++seq}`, floor_id: 'f1', type, label: '', color: '', meta: '', z_index: 1 },
    shape,
    geom,
  );

const W = 800;
const H = 600;

/** The axis-aligned box round a label as it lies, and whether two such boxes
 *  write over each other (a hair of 2 px apart is enough) — the test names
 *  were put through before they were tested as they lie (see spotClears). */
const boxRound = (s: LabelSpot) => {
  const c = Math.abs(Math.cos(s.rot));
  const n = Math.abs(Math.sin(s.rot));
  const hw = s.hw * c + s.hh * n;
  const hh = s.hw * n + s.hh * c;
  return { x0: s.x - hw, y0: s.y - hh, x1: s.x + hw, y1: s.y + hh };
};
const boxesOverlap = (a: LabelSpot, b: LabelSpot, pad = 2) => {
  const p = boxRound(a);
  const q = boxRound(b);
  return p.x0 < q.x1 + pad && p.x1 > q.x0 - pad && p.y0 < q.y1 + pad && p.y1 > q.y0 - pad;
};

describe('projection', () => {
  const cam = { yaw: 0, pitch: Math.PI / 2, dist: 30, tx: 10, ty: 7, tz: 0 };

  it('looking straight down maps the floor plane like the 2D map (y down)', () => {
    const left = project(cam, W, H, { x: 5, y: 7, z: 0 })!;
    const right = project(cam, W, H, { x: 15, y: 7, z: 0 })!;
    const top = project(cam, W, H, { x: 10, y: 3, z: 0 })!;
    const bottom = project(cam, W, H, { x: 10, y: 11, z: 0 })!;
    expect(left.x).toBeLessThan(right.x);
    // world +y must point down the screen, matching the 2D viewer
    expect(top.y).toBeLessThan(bottom.y);
    expect(left.x).toBeLessThan(W / 2);
    expect(right.x).toBeGreaterThan(W / 2);
  });

  it('depth decreases as points get closer to the eye', () => {
    const cam2 = { yaw: 0, pitch: 0.5, dist: 30, tx: 10, ty: 7, tz: 0 };
    const near = project(cam2, W, H, { x: 10, y: 9, z: 0 })!; // camera sits on +y side
    const far = project(cam2, W, H, { x: 10, y: 5, z: 0 })!;
    expect(near.depth).toBeLessThan(far.depth);
  });

  it('nearer points project farther from the image center', () => {
    const cam2 = { yaw: 0, pitch: 0.5, dist: 30, tx: 10, ty: 7, tz: 0 };
    const near = project(cam2, W, H, { x: 8, y: 9, z: 0 })!;
    const far = project(cam2, W, H, { x: 8, y: 5, z: 0 })!;
    expect(Math.abs(near.x - W / 2)).toBeGreaterThan(Math.abs(far.x - W / 2));
  });

  it('elevated points rise on screen when tilted', () => {
    const cam2 = { yaw: 0, pitch: 0.9, dist: 25, tx: 10, ty: 7, tz: 0 };
    const base = project(cam2, W, H, { x: 10, y: 7, z: 0 })!;
    const raised = project(cam2, W, H, { x: 10, y: 7, z: 2 })!;
    expect(raised.y).toBeLessThan(base.y);
  });

  it('returns null behind the camera', () => {
    const closeCam = { yaw: 0, pitch: 0.2, dist: 1, tx: 0, ty: 0, tz: 0 };
    expect(project(closeCam, W, H, { x: 0, y: 5, z: 0 })).toBeNull();
  });
});

describe('box faces', () => {
  it('builds a top face plus one quad per side, with shading variety', () => {
    const base = [
      { x: 4, y: 4 }, { x: 8, y: 4 }, { x: 8, y: 7 }, { x: 4, y: 7 },
    ];
    const faces = boxFaces(base, 1.5, '#e7d5a8');
    expect(faces).toHaveLength(5); // top + 4 sides
    expect(faces[0].pts.every((p) => p.z === 1.5)).toBe(true);
    const side = faces[1];
    expect(side.pts.some((p) => p.z === 0)).toBe(true);
    expect(side.pts.some((p) => p.z > 1.49)).toBe(true); // walls reach (almost) the cap
    // distinct normals produce at least 3 distinct shades (top + 2 side levels)
    expect(new Set(faces.map((f) => f.fill)).size).toBeGreaterThanOrEqual(3);
  });

  it('is a no-op for degenerate input', () => {
    expect(boxFaces([{ x: 0, y: 0 }], 1.5, '#fff')).toEqual([]);
    expect(boxFaces([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }], 0, '#fff')).toEqual([]);
  });
});

describe('route ribbon', () => {
  it('hugs the floor at ribbon height with the ribbon width', () => {
    const faces = routeFaces([{ x: 2, y: 2 }, { x: 8, y: 2 }]);
    expect(faces).toHaveLength(1);
    const f = faces[0];
    expect(f.pts.every((p) => p.z === ROUTE.z)).toBe(true);
    expect(f.layer).toBe(1);
    // perpendicular offset = width/2 on both sides
    const ys = f.pts.map((p) => p.y);
    expect(Math.min(...ys)).toBeCloseTo(2 - ROUTE.width / 2, 5);
    expect(Math.max(...ys)).toBeCloseTo(2 + ROUTE.width / 2, 5);
  });
});

describe('scene construction', () => {
  it('emits the floor slab, a 1 m grid, and extruded elements at their heights', () => {
    const els = [
      el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 }),
      el('wall', 'polyline', [[2, 2], [6, 2]]),
    ];
    const faces = buildSceneFaces(floor, els);
    // slab + 19 vertical + 13 horizontal grid lines
    const gridLines = faces.filter((f) => f.line);
    expect(gridLines).toHaveLength(32);
    const slab = faces.find((f) => !f.line && f.pts.length === 4 && f.pts.every((p) => p.z === 0))!;
    expect(slab).toBeTruthy();
    // shelf reaches 1.5 m, wall line 3.2 m
    const shelfZ = Math.max(...faces.filter((f) => f.pts.some((p) => p.z > 1.4 && p.z < 1.6)).flatMap((f) => f.pts.map((p) => p.z)));
    expect(shelfZ).toBeCloseTo(1.5, 5);
    expect(Math.max(...faces.filter((f) => f.pts.some((p) => p.z > 3)).flatMap((f) => f.pts.map((p) => p.z)))).toBeCloseTo(3.2, 5);
  });

  it('point markers are billboards — no extruded geometry', () => {
    const faces = buildSceneFaces(floor, [el('entrance', 'point', { x: 1, y: 13 })]);
    // only the floor slab remains, tiled 5×4 for the 20×14 m test floor
    expect(faces.filter((f) => !f.line)).toHaveLength(20);
  });

  describe('face BSP — exact depth ordering', () => {
  // a wall at x=5 and a shelf top behind it (x 6..7); eye sides decide order
  const wall = {
    pts: [{ x: 5, y: 0, z: 0 }, { x: 5, y: 4, z: 0 }, { x: 5, y: 4, z: 3 }, { x: 5, y: 0, z: 3 }],
    fill: '#0f0',
    layer: 2,
  };
  const shelf = {
    pts: [{ x: 6, y: 0, z: 1.5 }, { x: 7, y: 0, z: 1.5 }, { x: 7, y: 2, z: 1.5 }, { x: 6, y: 2, z: 1.5 }],
    fill: '#f0f',
    layer: 2,
  };

  it('draws the far face first and the near face last, from either side', () => {
    const bsp = buildSceneBSP([shelf, wall]);
    const draw = (eye: { x: number; y: number; z: number }) => {
      const out: Face[] = [];
      for (const { node } of bsp) traverseFaceBSP(node, eye, out);
      return out;
    };
    const fromWest = draw({ x: 0, y: 2, z: 5 });
    expect(fromWest).toHaveLength(2);
    // the wall plane (x=5) sits between the west eye and the shelf:
    // shelf (far) draws first, wall (near) last
    expect(fromWest[0]!.fill).toBe('#f0f');
    expect(fromWest[1]!.fill).toBe('#0f0');

    const fromEast = draw({ x: 8, y: 2, z: 5 });
    expect(fromEast).toHaveLength(2);
    // mirrored: the shelf is now between the eye and the wall
    expect(fromEast[0]!.fill).toBe('#0f0');
    expect(fromEast[1]!.fill).toBe('#f0f');
  });

  it('emits every face exactly once — nothing disappears at any angle', () => {
    const bsp = buildSceneBSP([shelf, wall]);
    const draw = (eye: { x: number; y: number; z: number }) => {
      const out: Face[] = [];
      for (const { node } of bsp) traverseFaceBSP(node, eye, out);
      return out;
    };
    for (const eye of [{ x: 0, y: 2, z: 5 }, { x: 8, y: 2, z: 5 }, { x: 6, y: -5, z: 1 }]) {
      const out = draw(eye);
      const sig = out.map((f) => JSON.stringify(f.pts));
      expect(new Set(sig).size).toBe(sig.length); // no duplicate faces
      expect(out.filter((f) => f.fill === '#0f0')).toHaveLength(1);
      expect(out.filter((f) => f.fill === '#f0f')).toHaveLength(1);
    }
  });

  it('never cuts a rotated shelf to sort it — each of its faces splits on its own plane', () => {
    // A rotated face has no axis it is flat against. Split on its thinnest
    // bounding-box axis instead, as this used to, and the plane cuts every
    // face that crosses it — a handful of angled fixtures shredded the scene.
    const faces = buildSceneFaces(floor, [el('shelf', 'rect', { x: 1, y: 2, w: 8, h: 1.3, rot: 38 })], MODERN_THEME, { shelfDetail: 'full' });
    const solids = faces.filter((f) => (f.layer ?? 2) >= 2);
    expect(solids.length).toBeGreaterThan(20); // top, sides, end caps and painted board strips
    const out: Face[] = [];
    for (const { node } of buildSceneBSP(solids)) traverseFaceBSP(node, { x: 6, y: 9, z: 7 }, out);
    expect(out).toHaveLength(solids.length);
  });

  it('keeps a scene of angled and square fixtures intact', () => {
    const angled = (x: number, y: number, rot: number) => el('shelf', 'rect', { x, y, w: 5, h: 1.3, rot });
    const shelves = [
      angled(1, 1, 45), angled(9, 1.5, 315), angled(2, 7, 30), angled(10, 8, 60), angled(6, 10, 120), angled(13, 5, 200),
      el('shelf', 'rect', { x: 1, y: 4, w: 14, h: 1.3, rot: 0 }),
      el('shelf', 'rect', { x: 5, y: 9, w: 1.3, h: 8, rot: 90 }),
      el('wall', 'polyline', [[0, 0], [16, 0], [16, 12], [11, 12]]),
    ];
    const faces = buildSceneFaces(floor, shelves, MODERN_THEME, { shelfDetail: 'full' });
    const out: Face[] = [];
    for (const { node } of buildSceneBSP(faces)) traverseFaceBSP(node, { x: 8, y: 6, z: 24 }, out);
    expect(out.length).toBeGreaterThanOrEqual(faces.length); // every face is still drawn
    expect(out.length).toBeLessThan(faces.length * 4);
  });

  it('orders stock on a rotated face exactly, from either side', () => {
    const shelfEl = el('shelf', 'rect', { x: 2, y: 2, w: 8, h: 1.3, rot: 30 });
    const scene = buildSceneFaces(floor, [shelfEl], MODERN_THEME);
    // a point just off the shelf's lower long face anchors there: that is where an item stands
    const local = { x: 4, y: 1.3 + 0.2 };
    const r = shelfEl.geom as { x: number; y: number; w: number; h: number; rot: number };
    const at = shelfLocalToWorld(r, local.x, local.y);
    const anchor = shelfAnchor(at, [shelfEl])!;
    expect(anchor.el).toBe(shelfEl);
    const stock = stockFaces([{ x: anchor.x, y: anchor.y, nx: anchor.nx, ny: anchor.ny, color: '#cc0000', zs: [0.5], h: 0.24, w: 0.3 }]);
    // the side face the item stands against: the scene face lying in the anchor's plane
    const planeOf = (f: Face) => f.pts.every((p) => Math.abs((p.x - anchor.x) * anchor.nx + (p.y - anchor.y) * anchor.ny) < 1e-6);
    const side = scene.filter((f) => (f.layer ?? 2) >= 2 && !f.line && planeOf(f));
    expect(side.length).toBeGreaterThan(0);
    const bsp = buildSceneBSP([...scene.filter((f) => (f.layer ?? 2) >= 2), ...stock]);
    const order = (side: 'front' | 'back') => {
      const out: Face[] = [];
      const k = side === 'front' ? 3 : -3;
      for (const { node } of bsp) traverseFaceBSP(node, { x: anchor.x + anchor.nx * k, y: anchor.y + anchor.ny * k, z: 0.8 }, out);
      return out;
    };
    const lastOf = (out: Face[], test: (f: Face) => boolean) => out.reduce((acc, f, i) => (test(f) ? i : acc), -1);
    const isStock = (f: Face) => f.fill === scaleColor('#cc0000', 0.92);
    const front = order('front');
    expect(lastOf(front, (f) => side.includes(f))).toBeLessThan(front.findIndex(isStock)); // the face first, the item over it
    const back = order('back');
    expect(lastOf(back, (f) => side.includes(f))).toBeGreaterThan(back.findIndex(isStock)); // the item first, hidden by the face
  });
});
    it('splits the floor slab and long walls into ≤4 m tiles', () => {
      const faces = buildSceneFaces(floor, [el('wall', 'rect', { x: 0, y: 0, w: 20, h: 0.4, rot: 0 })]);
      const floorTiles = faces.filter(
        (f) => !f.line && f.pts.length === 4 && f.pts.every((p) => p.z === 0) && f.fill === '#f5f3ec'
      );
      expect(floorTiles).toHaveLength(20); // 20×14 m → 5×4 tiles
      // wall box: top 20×0.4 → 5 tiles, two 20 m sides → 5 each, two ends → 1 each
      const wallFaces = faces.filter((f) => !f.line && f.pts.some((p) => p.z > 2));
      expect(wallFaces).toHaveLength(17);
    });

    it('leaves small vertical faces untouched', () => {
      const small = [{ pts: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 0, z: 2 }, { x: 0, y: 0, z: 2 }], fill: '#fff' }];
      const out = subdivideFaces(small);
      expect(out).toHaveLength(1);
      expect(out[0]).toBe(small[0]);
    });

    it('gives small horizontal solid faces a fine depth split (smooth over-wall sliver)', () => {
      const top = [{ pts: [{ x: 0, y: 0, z: 1.5 }, { x: 4, y: 0, z: 1.5 }, { x: 4, y: 1.1, z: 1.5 }, { x: 0, y: 1.1, z: 1.5 }], fill: '#fff' }];
      const out = subdivideFaces(top);
      expect(out).toHaveLength(2); // 4 m along x → 1, 1.1 m depth → ceil(1.1/0.6) = 2
      const ys = out.flatMap((f) => f.pts.map((p) => p.y));
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(1.1, 5);
    });

    it('tiles span the original quad exactly', () => {
      const quad = [
        { x: 0, y: 0, z: 0 }, { x: 12, y: 0, z: 0 }, { x: 12, y: 6, z: 0 }, { x: 0, y: 6, z: 0 },
      ];
      const out = subdivideFaces([{ pts: quad, fill: '#fff' }]);
      expect(out).toHaveLength(30); // 12 m → 3 along x; 6 m horizontal solid → 10 along depth
      const xs = out.flatMap((f) => f.pts.map((p) => p.x));
      const ys = out.flatMap((f) => f.pts.map((p) => p.y));
      expect(Math.min(...xs)).toBe(0);
      expect(Math.max(...xs)).toBe(12);
      expect(Math.min(...ys)).toBe(0);
      expect(Math.max(...ys)).toBe(6);
    });
});

describe('colors', () => {
  it('multiplies hex channels', () => {
    expect(scaleColor('#ff0000', 0.5)).toBe('#800000');
    expect(scaleColor('#3366cc', 1)).toBe('#3366cc');
  });
});

describe('map themes (light default + dark)', () => {
  it('light stays the classic look: single-quad route, 5-face box', () => {
    expect(routeFaces([{ x: 2, y: 2 }, { x: 8, y: 2 }])).toHaveLength(1);
    const base = [{ x: 4, y: 4 }, { x: 8, y: 4 }, { x: 8, y: 7 }, { x: 4, y: 7 }];
    expect(boxFaces(base, 1.5, '#e7d5a8')).toHaveLength(5);
    // the default scene fill is unchanged (pinned by the tiling tests too)
    const faces = buildSceneFaces(floor, []);
    expect(faces[0]!.fill).toBe('#f5f3ec');
  });

  it('top faces read clearly brighter than every side — caps stay visible', () => {
    const lum = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      return ((n >> 16) & 255) + ((n >> 8) & 255) + (n & 255);
    };
    for (const [name, color, theme] of [
      ['light shelf', '#e7d5a8', MODERN_THEME],
      ['light wall', '#4b5147', MODERN_THEME],
      ['dark shelf', '#e7d5a8', DARK_THEME],
      ['dark wall', '#4b5147', DARK_THEME],
    ] as const) {
      const faces = boxFaces([{ x: 4, y: 4 }, { x: 8, y: 4 }, { x: 8, y: 7 }, { x: 4, y: 7 }], 1.5, color, 1, theme);
      const topL = lum(faces[0]!.fill!);
      const maxSide = Math.max(...faces.slice(1).map((f) => lum(f.fill!)));
      // the cap must out-bright the brightest side by a clear margin — at
      // overview zoom the top band is only a few px tall and needs the
      // contrast to read as a surface at all
      expect(topL - maxSide, `${name}: top ${topL} vs side ${maxSide}`).toBeGreaterThan(40);
    }
  });

  it('dark theme dims fixtures and repaints the backdrop', () => {
    const faces = buildSceneFaces(floor, [el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 })], DARK_THEME);
    expect(faces[0]!.fill).toBe(DARK_THEME.floorFill);
    const lum = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      return ((n >> 16) & 255) + ((n >> 8) & 255) + (n & 255);
    };
    const shelfFill = faces.find((f) => !f.line && f.pts.some((p) => p.z === 1.5))!.fill!;
    const lightShelf = boxFaces([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], 1.5, '#e7d5a8')[0]!.fill!;
    expect(lum(shelfFill)).toBeLessThan(lum(lightShelf)); // fixtureShade dims the palette
  });

  it('dark theme keeps the light scene face counts (structure is theme-independent)', () => {
    const els = [el('wall', 'rect', { x: 0, y: 0, w: 20, h: 0.4, rot: 0 })];
    const light = buildSceneFaces(floor, els);
    const dark = buildSceneFaces(floor, els, DARK_THEME);
    expect(dark.filter((f) => f.line === true)).toHaveLength(light.filter((f) => f.line === true).length);
    expect(dark.filter((f) => !f.line && f.layer === 0)).toHaveLength(light.filter((f) => !f.line && f.layer === 0).length);
  });

  it('walls stop just below the full-size cap so the BSP can strictly separate them', () => {
    // A cap that merely touches the walls' top edges has no separating plane —
    // the BSP can order a wall after it and paint over the cap. Walls a hair
    // SHORTER make cap-vs-walls strictly separable in z with zero visible gap.
    const faces = boxFaces([{ x: 0, y: 0 }, { x: 24, y: 0 }, { x: 24, y: 0.7 }, { x: 0, y: 0.7 }], 1.5, '#e7d5a8');
    const cap = faces[0]!;
    const ys = cap.pts.map((p) => p.y);
    const xs = cap.pts.map((p) => p.x);
    expect(Math.min(...ys)).toBeCloseTo(0, 5);
    expect(Math.max(...ys)).toBeCloseTo(0.7, 5);
    expect(Math.min(...xs)).toBeCloseTo(0, 5);
    expect(Math.max(...xs)).toBeCloseTo(24, 5);
    expect(cap.pts.every((p) => p.z === 1.5)).toBe(true);
    for (const f of faces.slice(1)) {
      expect(Math.max(...f.pts.map((p) => p.z))).toBeLessThan(1.5);
      expect(Math.max(...f.pts.map((p) => p.z))).toBeGreaterThan(1.49);
    }
  });

  it('depth-capped leaves fall back to back-to-front centroid order', () => {
    const leaf = {
      n: { x: 1, y: 0, z: 0 },
      d: 0,
      below: null,
      above: null,
      faces: [
        { pts: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }], fill: '#near' },
        { pts: [{ x: 9, y: 9, z: 0 }, { x: 10, y: 9, z: 0 }, { x: 10, y: 10, z: 0 }, { x: 9, y: 10, z: 0 }], fill: '#far' },
        { pts: [{ x: 4, y: 4, z: 0 }, { x: 5, y: 4, z: 0 }, { x: 5, y: 5, z: 0 }, { x: 4, y: 5, z: 0 }], fill: '#mid' },
      ],
    };
    const out: Face[] = [];
    traverseFaceBSP(leaf, { x: -10, y: -10, z: 10 }, out);
    expect(out.map((f) => f.fill)).toEqual(['#far', '#mid', '#near']);
  });
});

describe('fitCamera', () => {
  it('centers on the floor and frames its larger span', () => {
    const cam = fitCamera(floor);
    expect(cam.tx).toBeCloseTo(10);
    expect(cam.ty).toBeCloseTo(7 + 20 * 0.05); // nudged up a little
    expect(cam.dist).toBeCloseTo(20 * 1.25);
    expect(cam.pitch).toBeGreaterThan(0);
    expect(cam.pitch).toBeLessThan(Math.PI / 2);
  });

  /** Whether every corner of the floor lands inside a `w × h` canvas. */
  const floorFits = (cam: ReturnType<typeof fitCamera>, fl: typeof floor, w: number, h: number) => {
    for (const x of [0, fl.width_m]) {
      for (const y of [0, fl.height_m]) {
        const p = project(cam, w, h, { x, y, z: 0 });
        if (!p || p.x < 0 || p.x > w || p.y < 0 || p.y > h) return false;
      }
    }
    return true;
  };

  it('leaves a wide canvas exactly where it was', () => {
    expect(fitCamera(floor, 16 / 9)).toEqual(fitCamera(floor));
    expect(fitCamera(floor, 2.5)).toEqual(fitCamera(floor));
  });

  it('backs the eye up until the whole floor fits a narrow canvas', () => {
    // the big-box example floor on a portrait phone, a portrait tablet, and
    // the homepage hero's box on a phone
    const big = { ...floor, width_m: 96, height_m: 62 };
    for (const [w, h] of [[390, 844], [320, 568], [768, 1024], [342, 444]]) {
      expect(floorFits(fitCamera(big), big, w, h), `${w}×${h}: the shape-blind camera`).toBe(false);
      const cam = fitCamera(big, w / h);
      expect(floorFits(cam, big, w, h), `${w}×${h}`).toBe(true);
      expect(cam.dist, `${w}×${h}: farther than the default`).toBeGreaterThan(fitCamera(big).dist);
    }
  });

  /** Whether every corner of the floor lands between the canvas's left and right edges. */
  const floorFitsWidth = (cam: ReturnType<typeof fitCamera>, fl: typeof floor, w: number, h: number) =>
    [0, fl.width_m].every((x) => [0, fl.height_m].every((y) => {
      const p = project(cam, w, h, { x, y, z: 0 });
      return !!p && p.x >= 0 && p.x <= w;
    }));

  it('frames closer on request — but a closer view never crops the floor\'s sides', () => {
    const big = { ...floor, width_m: 96, height_m: 62 };
    for (const [w, h] of [[1280, 374], [390, 460], [342, 300], [768, 460]]) {
      const closer = fitCamera(big, w / h, 0.7);
      expect(closer.dist, `${w}×${h}`).toBeLessThanOrEqual(fitCamera(big, w / h).dist);
      expect(floorFitsWidth(closer, big, w, h), `${w}×${h}`).toBe(true);
    }
    // on a wide box the closer view is simply 30% nearer than the full fit
    expect(fitCamera(big, 2.5, 0.7).dist).toBeCloseTo(fitCamera(big, 2.5).dist * 0.7);
  });

  it('only backs up — the narrower the canvas, the farther the eye, never the reverse', () => {
    const base = fitCamera(floor).dist;
    let prev = base;
    for (const aspect of [3, 2.5, 2, 1.5, 1, 0.75, 0.5]) {
      const d = fitCamera(floor, aspect).dist;
      expect(d, `aspect ${aspect}`).toBeGreaterThanOrEqual(base - 1e-9);
      expect(d, `aspect ${aspect}`).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = d;
    }
  });

  it('always leaves the camera inside the range its own zoom clamps to', () => {
    // a portrait phone, a tablet, a desktop window — and floors from a corner
    // shop to something far larger than any real store
    for (const [w, h] of [[320, 568], [390, 844], [768, 1024], [1280, 860]]) {
      for (const [fw, fh] of [[12, 12], [40, 30], [96, 62], [200, 140], [400, 280]]) {
        const fl = { ...floor, width_m: fw, height_m: fh };
        const dist = fitCamera(fl, w / h).dist;
        const max = distMaxFor(fl, w / h);
        expect(max, `${w}×${h}, ${fw}×${fh} m`).toBeGreaterThanOrEqual(dist);
        // and the ＋/− glide from a fitted view is exactly one zoom step, not a snap
        expect(Math.min(max, Math.max(DIST_MIN, dist / 1.3)), `${w}×${h}, ${fw}×${fh} m`).toBeCloseTo(dist / 1.3);
      }
    }
  });

  it('keeps the usual zoom-out ceiling wherever the fit never reaches it', () => {
    // a small floor fits inside 160 m on any canvas; the big-box floor only
    // outgrows it once the canvas is portrait
    const big = { ...floor, width_m: 96, height_m: 62 };
    expect(distMaxFor(floor)).toBe(DIST_MAX);
    expect(distMaxFor(floor, 0.5)).toBe(DIST_MAX);
    expect(distMaxFor(big, 16 / 9)).toBe(DIST_MAX);
    expect(distMaxFor(big, 390 / 844)).toBeCloseTo(fitCamera(big, 390 / 844).dist);
    expect(distMaxFor(big, 390 / 844)).toBeGreaterThan(DIST_MAX);
  });
});

describe('contact shadows', () => {
  it('are no longer generated — fixtures render clean on the floor', () => {
    const faces = buildSceneFaces(floor, [el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 })]);
    expect(faces.every((f) => (f.alpha ?? 1) === 1 || f.fill === '#7fa986' || f.layer === 0)).toBe(true);
    expect(faces.some((f) => f.pts.every((p) => p.z === 0.02))).toBe(false);
  });
});

describe('near-plane clipping', () => {  const cam = { yaw: 0, pitch: 0.5, dist: 3, tx: 10, ty: 7, tz: 0 };

  it('keeps the visible part of a face straddling the camera', () => {
    // wall running away from the camera: near end in front, far end behind
    const quad = [
      { x: 10.2, y: 9.5, z: 0 },  // depth ≈ 0.80 — in front of the near plane
      { x: 10.2, y: 10.5, z: 0 }, // depth ≈ −0.07 — behind
      { x: 10.8, y: 10.5, z: 2.5 },
      { x: 10.8, y: 9.5, z: 2.5 },
    ];
    const cams = quad.map((p) => toCamera(cam, p));
    expect(cams[0].depth).toBeGreaterThan(NEAR);
    expect(cams[1].depth).toBeLessThan(NEAR);
    const clipped = clipPolygonNear(cams);
    expect(clipped.length).toBeGreaterThanOrEqual(3);
    expect(clipped.every((c) => c.depth >= NEAR - 1e-9)).toBe(true);
    // the crossing point sits exactly on the near plane
    expect(clipped.some((c) => Math.abs(c.depth - NEAR) < 1e-9)).toBe(true);
  });

  it('drops faces entirely behind the camera', () => {
    const cams = [
      { x1: -1, up: 0, depth: -2 },
      { x1: 1, up: 0, depth: -1 },
      { x1: 1, up: 2, depth: -1 },
    ];
    expect(clipPolygonNear(cams)).toHaveLength(0);
  });

  it('a pinned product is four item squares stacked up the shelf face', () => {
    const faces = stockFaces([{ x: 6, y: 6, nx: 0, ny: 1, color: '#3b6fd4' }]);
    expect(faces).toHaveLength(4); // one per shelf level
    for (const f of faces) {
      expect(f.pts.every((p) => p.y > 6)).toBe(true); // offset outward along +y
      expect(Math.max(...f.pts.map((p) => p.z)) - Math.min(...f.pts.map((p) => p.z))).toBeCloseTo(0.24); // item height
    }
    const bottoms = faces.map((f) => Math.min(...f.pts.map((p) => p.z))).sort((a, b) => a - b);
    expect(bottoms[0]).toBeCloseTo(0.28); // lowest level
    expect(bottoms[3]).toBeCloseTo(1.18); // highest level
  });

  it('stock-heavy scenes keep exact ordering — far shelf draws before near shelf from any side', () => {
    // two facing gondola shelves, each with 30 pinned products (4 squares each)
    const shelfA = { x: 10, y: 10, w: 20, h: 0.7, rot: 0 };
    const shelfB = { x: 10, y: 14, w: 20, h: 0.7, rot: 0 };
    const els = [
      { ...el('shelf', 'rect', shelfA), id: 'a' },
      { ...el('shelf', 'rect', shelfB), id: 'b' },
    ];
    const floor = { id: 'f', store_id: 's', name: '', level: 0, width_m: 40, height_m: 30, background_url: '' };
    const scene = buildSceneFaces(floor, els);
    const stock: StockItem[] = [];
    for (let i = 0; i < 30; i++) {
      stock.push({ x: 11 + i * 0.6, y: 10.7, nx: 0, ny: 1, color: '#3b6fd4' }); // A's south face
      stock.push({ x: 11 + i * 0.6, y: 14, nx: 0, ny: -1, color: '#2f9e44' }); // B's north face
    }
    const bsp = buildSceneBSP([...scene, ...stockFaces(stock)]);
    const ordered: Face[] = [];
    for (const { node } of bsp) traverseFaceBSP(node, { x: 20, y: 5, z: 30 }, ordered); // eye south of both
    // every face belonging to shelf B (farther) must be drawn before any face of shelf A,
    // and no stock face may come after shelf A's south wall (it would bleed through)
    // draw order is farthest-first: every shelf-B face (far) must precede
    // every shelf-A face (near), or A's wall would fail to hide B's stock
    // shelf geometry only — grid lines and floor tiles sit at z=0 and never occlude
    const shelfFace = (f: Face) => f.pts.some((p) => p.z > 0.5);
    const firstA = Math.min(
      ...ordered.map((f, i) => (shelfFace(f) && f.pts.every((p) => p.y <= 10.75) ? i : Infinity))
    );
    const lastB = Math.max(
      ...ordered.map((f, i) => (shelfFace(f) && f.pts.every((p) => p.y >= 13.95) ? i : -1))
    );
    expect(firstA).toBeGreaterThan(lastB);
  });

  it('items on both faces of a shelf coexist — the BSP hides whichever is behind', () => {
    const faces = stockFaces([
      { x: 6, y: 6, nx: 0, ny: 1, color: '#3b6fd4' },
      { x: 6, y: 6, nx: 0, ny: -1, color: '#2f9e44' },
    ]);
    expect(faces).toHaveLength(8); // four squares per item, two items
    expect(faces.slice(0, 4).every((f) => f.pts.every((p) => p.y > 6))).toBe(true);
    expect(faces.slice(4).every((f) => f.pts.every((p) => p.y < 6))).toBe(true);
  });
});

describe('screenToWorldFloor (3D edit-drag unprojection)', () => {
  const W = 1280;
  const H = 720;
  const cams: [string, Camera3D][] = [
    ['default', fitCamera(floor)],
    ['yaw 0', { ...fitCamera(floor), yaw: 0 }],
    ['from west', { ...fitCamera(floor), yaw: Math.PI / 2 }],
    ['low pitch 0.3', { ...fitCamera(floor), pitch: 0.3 }],
    ['close-in', { yaw: -0.3, pitch: 0.7, dist: 12, tx: 15, ty: 20, tz: 0 }],
  ];

  for (const [name, cam] of cams) {
    it(`round-trips world → screen → world (${name})`, () => {
      for (const p of [{ x: 5, y: 5 }, { x: 24, y: 23 }, { x: 20, y: 12 }, { x: 12, y: 30 }]) {
        const s = project(cam, W, H, { x: p.x, y: p.y, z: 0 });
        if (!s) continue; // behind camera at this angle — unprojection is moot
        const back = screenToWorldFloor(cam, W, H, s.x, s.y)!;
        expect(back.x, `${name} @${p.x},${p.y}`).toBeCloseTo(p.x, 3);
        expect(back.y, `${name} @${p.x},${p.y}`).toBeCloseTo(p.y, 3);
      }
    });
  }

  it('returns null for pixels above the horizon (ray never meets the floor)', () => {
    // horizon lands on-screen only when pitch + fov/2 < 90°
    const cam = { ...fitCamera(floor), pitch: 0.4 }; // top-edge ray: -25°+25° ≈ horizon
    expect(screenToWorldFloor(cam, W, H, W / 2, 2)).toBeNull();
    // and a ground pixel still resolves at the same pitch
    expect(screenToWorldFloor(cam, W, H, W / 2, H - 4)).not.toBeNull();
  });
});

describe('pickFixture (ray picking — nearest hit wins)', () => {
  const W = 1280;
  const H = 720;
  let elementsOf: MapElement[] = [];
  const at = (cam: Camera3D, p: { x: number; y: number; z: number }) => {
    const s = project(cam, W, H, p)!;
    return pickFixture(cam, W, H, s.x, s.y, elementsOf);
  };

  // regression: the hull/mean-depth picker let the building-spanning outer
  // wall swallow every click — ray picking must prefer what the ray hits first
  it('picks the shelf through its front face, not the wall behind it', () => {
    elementsOf = [
      el('wall', 'polyline', [[9, 9], [21, 9]]),
      el('shelf', 'rect', { x: 10, y: 10, w: 12, h: 0.7, rot: 0 }),
    ];
    const picked = at(fitCamera(floor), { x: 16, y: 10.7, z: 0.4 });
    expect(picked!.elementId).toBe(elementsOf[1]!.id);
  });

  it('picks the wall itself when clicked away from other fixtures', () => {
    elementsOf = [
      el('wall', 'polyline', [[9, 9], [21, 9]]),
      el('shelf', 'rect', { x: 10, y: 10, w: 12, h: 0.7, rot: 0 }),
    ];
    const cam = fitCamera(floor);
    const s = project(cam, W, H, { x: 15, y: 9, z: 2.0 })!; // upper wall body
    const picked = pickFixture(cam, W, H, s.x, s.y, elementsOf);
    expect(picked!.elementId).toBe(elementsOf[0]!.id);
  });

  it('occlusion: a nearer shelf wins over a shelf behind it at low camera', () => {
    elementsOf = [
      el('shelf', 'rect', { x: 4, y: 20, w: 18, h: 0.7, rot: 0 }),   // far row (A)
      el('shelf', 'rect', { x: 11, y: 25, w: 3, h: 0.7, rot: 0 }),   // near row (B)
    ];
    const cam = { yaw: -0.62, pitch: 0.18, dist: 8, tx: 16, ty: 20, tz: 0 };
    // ray through the FAR row's face where the NEAR row blocks it
    const blocked = at(cam, { x: 13, y: 20.7, z: 0.75 });
    expect(blocked!.elementId).toBe(elementsOf[1]!.id);
    // ray through the far row where the near row doesn't cover it
    const clear = at(cam, { x: 5, y: 20.7, z: 0.75 });
    expect(clear!.elementId).toBe(elementsOf[0]!.id);
  });

  it('a point marker between the camera and a fixture wins the pick (units: t vs depth)', () => {
    // the marker's head (z=2) sits between the eye and the wall behind it:
    // the wall's prism hit must be converted from ray parameter (unnormalized
    // dir, length ≈ focal length in px) to meters before comparing depths —
    // raw parameters (~0.03) always beat the marker's depth (~18 m).
    // (yaw ≠ 0 keeps the ray from running parallel to the wall's end planes)
    elementsOf = [
      el('wall', 'polyline', [[4, 5], [16, 5]]),
      el('entrance', 'point', { x: 10, y: 8 }),
    ];
    const cam: Camera3D = { yaw: 0.3, pitch: 0.6, dist: 20, tx: 10, ty: 7, tz: 0 };
    const s = project(cam, W, H, { x: 10, y: 8, z: 2.0 })!;
    const picked = pickFixture(cam, W, H, s.x, s.y, elementsOf);
    expect(picked!.elementId).toBe(elementsOf[1]!.id);
  });

  it('point elements pick around their marker head', () => {
    elementsOf = [el('entrance', 'point', { x: 20, y: 19 })];
    const cam = fitCamera(floor);
    const s = project(cam, W, H, { x: 20, y: 19, z: 2.0 })!;
    const picked = pickFixture(cam, W, H, s.x + 5, s.y, elementsOf);
    expect(picked!.elementId).toBe(elementsOf[0]!.id);
  });

  it('returns null when the ray misses everything or points at the sky', () => {
    elementsOf = [el('shelf', 'rect', { x: 10, y: 10, w: 12, h: 0.7, rot: 0 })];
    const cam = fitCamera(floor);
    const far = pickFixture(cam, W, H, 10, 10, elementsOf);
    expect(far).toBeNull();
    const sky = pickFixture({ ...fitCamera(floor), pitch: 0.4 }, W, H, W / 2, 2, elementsOf);
    expect(sky).toBeNull();
  });
});

describe('elementHeight (meta.height override)', () => {
  it('defaults per type', () => {
    expect(elementHeight(el('shelf', 'rect', { x: 0, y: 0, w: 2, h: 1, rot: 0 }))).toBeCloseTo(1.5);
    expect(elementHeight(el('wall', 'rect', { x: 0, y: 0, w: 2, h: 0.2, rot: 0 }))).toBeCloseTo(3.2);
    expect(elementHeight(el('zone', 'rect', { x: 0, y: 0, w: 2, h: 1, rot: 0 }))).toBeCloseTo(0.06);
  });
  it('meta.height overrides, clamped to 0.3–3 m', () => {
    const base = el('shelf', 'rect', { x: 0, y: 0, w: 2, h: 1, rot: 0 });
    expect(elementHeight({ ...base, meta: '{"height":2.4}' })).toBeCloseTo(2.4);
    expect(elementHeight({ ...base, meta: '{"height":9}' })).toBeCloseTo(3);
    expect(elementHeight({ ...base, meta: '{"height":0.05}' })).toBeCloseTo(0.3);
  });
});

describe('shelfFaces — painted rows', () => {
  const corners = [
    { x: 0, y: 0 },
    { x: 3, y: 0 },
    { x: 3, y: 1 },
    { x: 0, y: 1 },
  ];
  const thinBands = (faces: Face[]) =>
    faces.filter((f) => {
      if (f.pts.length !== 4) return false;
      const zs = f.pts.map((p) => p.z);
      const extent = Math.max(...zs) - Math.min(...zs);
      return extent > 0 && extent <= 0.15;
    });

  it('adds a plinth band + one shadow strip per row on each of the four sides', () => {
    expect(shelfFaces(corners, 1.5, '#c8b89a', 4)).toHaveLength(5 + 4 * (1 + 4));
    expect(shelfFaces(corners, 1.5, '#c8b89a', 1)).toHaveLength(5 + 4 * (1 + 1));
    expect(shelfFaces(corners, 1.5, '#c8b89a', 8)).toHaveLength(5 + 4 * (1 + 8));
    expect(thinBands(shelfFaces(corners, 1.5, '#c8b89a', 4))).toHaveLength(4 * (1 + 4));
  });
  it('below the minimum fixture height it stays a plain box', () => {
    expect(shelfFaces(corners, 0.2, '#c8b89a', 4)).toHaveLength(5);
  });
  it('the bands go right round the shelf — both long faces and both ends', () => {
    const faces = shelfFaces(corners, 1.5, '#c8b89a', 2);
    // bands hug all four edges, each standing 3 mm off its own side: along the two 3 m
    // edges (every point at y≈0 or y≈1) and across the two 1 m ends (every point at x≈0 or x≈3)
    const bands = thinBands(faces);
    expect(bands).toHaveLength(4 * (1 + 2));
    // a band along a long face lies flat in y; one across an end lies flat in x
    const flat = (f: Face, axis: 'x' | 'y') => Math.max(...f.pts.map((p) => p[axis])) - Math.min(...f.pts.map((p) => p[axis])) < 0.01;
    expect(bands.filter((f) => flat(f, 'y'))).toHaveLength(2 * (1 + 2));
    expect(bands.filter((f) => flat(f, 'x'))).toHaveLength(2 * (1 + 2));
    // and each end's bands stand off outward, past the shelf's own end, like the long faces' do
    for (const f of bands.filter((b) => flat(b, 'x'))) {
      const xs = f.pts.map((p) => p.x);
      expect(Math.min(...xs) < 0 || Math.max(...xs) > 3).toBe(true);
    }
  });
  it('buildSceneFaces paints rows from shelf meta', () => {
    const s = { ...el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 }), meta: '{"levels":2,"height":2}' };
    const faces = buildSceneFaces(floor, [s]);
    expect(thinBands(faces)).toHaveLength(4 * (1 + 2)); // all the way round: both long faces and both ends
    expect(Math.max(...faces.flatMap((f) => f.pts.map((p) => p.z)))).toBeCloseTo(2);
  });
});

describe('shelf-detail LOD (camera distance + hysteresis)', () => {
  it('flips to solid past the far threshold and back below the near one', () => {
    expect(shelfDetailForDist(SHELF_LOD.solidBeyond + 1, 'full')).toBe('solid');
    expect(shelfDetailForDist(SHELF_LOD.fullBelow - 1, 'solid')).toBe('full');
  });
  it('holds the current level anywhere in the band — no flapping', () => {
    const mid = (SHELF_LOD.solidBeyond + SHELF_LOD.fullBelow) / 2;
    expect(shelfDetailForDist(mid, 'full')).toBe('full');
    expect(shelfDetailForDist(mid, 'solid')).toBe('solid');
    // drifting back up near the far threshold, an already-solid camera stays solid
    expect(shelfDetailForDist(SHELF_LOD.solidBeyond - 1, 'solid')).toBe('solid');
    // and a full camera near the near threshold stays full
    expect(shelfDetailForDist(SHELF_LOD.fullBelow + 1, 'full')).toBe('full');
  });
  it('buildSceneFaces with shelfDetail "solid" drops the bands; non-shelves are unchanged', () => {
    const shelf = el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 });
    const thinBands = (faces: Face[]) =>
      faces.filter((f) => {
        if (f.pts.length !== 4) return false;
        const zs = f.pts.map((p) => p.z);
        const extent = Math.max(...zs) - Math.min(...zs);
        return extent > 0 && extent <= 0.15;
      });
    const full = buildSceneFaces(floor, [shelf]);
    const solid = buildSceneFaces(floor, [shelf], MODERN_THEME, { shelfDetail: 'solid' });
    expect(solid.length).toBeLessThan(full.length);
    // default 4 rows: plinth + one shadow strip per row, on all four sides
    expect(thinBands(full)).toHaveLength(4 * (1 + 4));
    expect(thinBands(solid)).toHaveLength(0);
    const wall = el('wall', 'polyline', [[2, 2], [6, 2]]);
    expect(buildSceneFaces(floor, [wall], MODERN_THEME, { shelfDetail: 'solid' }))
      .toEqual(buildSceneFaces(floor, [wall]));
  });
});

describe('stockFaces — per-shelf boards and item size', () => {
  it('stands one facing per board at the given size', () => {
    const faces = stockFaces([{ x: 6, y: 6, nx: 0, ny: 1, color: '#3b6fd4', zs: [0.4, 0.9], h: 0.3, w: 0.4 }]);
    expect(faces).toHaveLength(2);
    const first = faces[0]!.pts.map((p) => p.z);
    expect(Math.min(...first)).toBeCloseTo(0.4);
    expect(Math.max(...first)).toBeCloseTo(0.7);
    // length 0.4 m along the shelf: x spans 5.8..6.2 at nx=0, ny=1
    const xs = faces[0]!.pts.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(5.8);
    expect(Math.max(...xs)).toBeCloseTo(6.2);
  });
  it('without shelf data it falls back to the classic 4-level ladder', () => {
    expect(stockFaces([{ x: 6, y: 6, nx: 0, ny: 1, color: '#3b6fd4' }])).toHaveLength(4);
  });
  it('stands a rectangle on any face — the two sides of a vertical gondola too', () => {
    for (const [nx, ny] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.6, 0.8]]) {
      const [f] = stockFaces([{ x: 6, y: 6, nx, ny, color: '#3b6fd4', zs: [0.4], h: 0.3, w: 0.4 }]);
      // each corner: 45 mm proud of the face, 0.2 m either way along it, on the board or at the top
      for (const p of f!.pts) {
        expect((p.x - 6) * nx + (p.y - 6) * ny).toBeCloseTo(0.045, 6);
        expect(Math.abs((p.x - 6) * -ny + (p.y - 6) * nx)).toBeCloseTo(0.2, 6);
        expect(p.z === 0.4 || p.z === 0.7).toBe(true);
      }
      expect(new Set(f!.pts.map((p) => `${p.x},${p.y},${p.z}`)).size).toBe(4); // four distinct corners
    }
  });
});

describe('aisle names on the 3D floor', () => {
  const along = (label: string, points: [number, number][]): MapElement => ({ ...el('aisle', 'polyline', points), label });
  const place = (label: string, x: number, y: number): MapElement => ({ ...el('poi', 'point', { x, y }), label });
  // the eye `dist` m from the middle of the 20×14 m test floor, at the viewer's usual tilt
  const cam = (dist: number, yaw = 0): Camera3D => ({ yaw, pitch: 0.95, dist, tx: 10, ty: 7, tz: 0 });

  /** A canvas that only records: every text drawn or measured, in the font it is in at the time. */
  function recordingCanvas() {
    const texts: { op: 'fill' | 'measure'; text: string; x: number; y: number; size: number; bold: boolean; weight: string }[] = [];
    let font = '10px sans-serif';
    let x = 0;
    let y = 0;
    const stack: [number, number][] = [];
    const px = () => Number(/([\d.]+)px/.exec(font)?.[1]);
    const ctx = {
      get font() { return font; },
      set font(v: string) { font = v; },
      save: () => stack.push([x, y]),
      restore: () => { [x, y] = stack.pop()!; },
      translate: (dx: number, dy: number) => { x += dx; y += dy; },
      rotate: () => {},
      measureText(text: string) {
        texts.push({ op: 'measure', text, x, y, size: px(), bold: font.startsWith('700 '), weight: font.split(' ')[0]! });
        return { width: text.length * px() * 0.6 };
      },
      fillText(text: string, tx: number, ty: number) {
        texts.push({ op: 'fill', text, x: x + tx, y: y + ty, size: px(), bold: font.startsWith('700 '), weight: font.split(' ')[0]! });
      },
    };
    for (const op of ['beginPath', 'closePath', 'fill', 'stroke', 'moveTo', 'lineTo', 'arc', 'ellipse', 'clip', 'strokeText', 'setLineDash']) {
      (ctx as unknown as Record<string, unknown>)[op] = () => {};
    }
    const drawn = () => texts.filter((t) => t.op === 'fill');
    return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, drawn };
  }
  /** The overlay over `elements`: every text it wrote (`written`) and where. */
  const overlay = (elements: MapElement[], camera: Camera3D) => {
    const c = recordingCanvas();
    drawOverlay(c.ctx, W, H, camera, elements, {}, MODERN_THEME);
    // names written on the floor: not a marker's or a disc's glyph (weight 800),
    // not the label above an aisle's disc (11.5 px, bold)
    const onFloor = c.drawn().filter((t) => t.weight !== '800' && !(t.size === 11.5 && t.bold)).map((t) => t.text);
    return { ...c, written: c.drawn().map((t) => t.text), onFloor };
  };

  it('a name is the aisle\'s number when its name is one — and nothing when it is not', () => {
    expect(aisleNumber('Aisle 34')).toBe('34');
    expect(aisleNumber('Aisle 12B')).toBe('12B');
    expect(aisleNumber('Row 7')).toBe('7');
    expect(aisleNumber('34')).toBe('34');
    expect(aisleNumber('Main Street')).toBeNull();
    expect(aisleNumber('Aisle 3 & 4')).toBeNull();
  });

  it('a line of the floor reads left to right from the camera, whichever way it runs', () => {
    const east = floorLine(cam(30), W, H, { x: 4, y: 7 }, { x: 16, y: 7 })!;
    expect(east.rot).toBeCloseTo(0, 6);
    expect(east.runPx).toBeCloseTo(12 * (300 / Math.tan((25 * Math.PI) / 180)) / 30, 0);
    const west = floorLine(cam(30), W, H, { x: 16, y: 7 }, { x: 4, y: 7 })!;
    expect(west.rot).toBeCloseTo(0, 6); // flipped, never upside-down
    expect(west.runPx).toBeCloseTo(east.runPx, 6);
    // away from the camera: a line running "up" the screen
    expect(floorLine(cam(30), W, H, { x: 10, y: 10 }, { x: 10, y: 4 })!.rot).toBeCloseTo(-Math.PI / 2, 2);
    expect(floorLine(cam(30), W, H, { x: 4, y: 7 }, { x: 4, y: 7 })!.runPx).toBe(0);
  });

  it('a strip\'s name lies on the segment that holds its middle, at that middle', () => {
    // 10 of 20 m along an L: its corner, on the leg that leads into it
    expect(labelSpan([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).toEqual({ from: { x: 0, y: 0 }, to: { x: 10, y: 0 }, at: { x: 10, y: 0 } });
    // 50 % of 14 m is 7 m along: all 5 m of the first leg, 2 m down the second
    const bent = labelSpan([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 9 }])!;
    expect(bent.at.x).toBe(5);
    expect(bent.at.y).toBeCloseTo(2, 6);
    expect(bent.from).toEqual({ x: 5, y: 0 });
    expect(bent.to).toEqual({ x: 5, y: 9 });
    expect(labelSpan([{ x: 3, y: 4 }])).toEqual({ from: { x: 3, y: 4 }, to: { x: 3, y: 4 }, at: { x: 3, y: 4 } });
    expect(labelSpan([])).toBeNull();
  });

  it('names as they lie are tested as they lie — a diagonal name does not crowd out its neighbours', () => {
    // two names along parallel diagonal strips, 16 px apart: their axis-aligned
    // boxes overlap, the names themselves do not
    const a = spotOf(100, 100, 48, 8, 0.5);
    const beside = spotOf(100 - 16 * Math.sin(0.5), 100 + 16 * Math.cos(0.5), 48, 8, 0.5);
    expect(boxesOverlap(a, beside)).toBe(true);
    expect(spotClears(a, beside)).toBe(true);
    const flat = spotOf(100, 100, 48, 8);
    expect(spotClears(flat, spotOf(100, 109.5, 48, 8))).toBe(false); // centres 9.5 px apart: 1.5 px of floor between
    expect(spotClears(flat, spotOf(100, 110.1, 48, 8))).toBe(true); // a hair apart is enough
    expect(spotClears(spotOf(100, 100, 20, 20), spotOf(130, 100, 20, 20))).toBe(true); // two marker heads
    expect(spotClears(spotOf(100, 100, 20, 20), spotOf(119, 100, 20, 20))).toBe(false);
  });

  it('an aisle is named in capitals along its strip, in bold, never smaller than 10 px', () => {
    const { written, drawn } = overlay([along('Aisle 3', [[4, 7], [16, 7]])], cam(30));
    const name = drawn().find((t) => t.text === 'AISLE 3')!;
    expect(name.bold).toBe(true);
    expect(name.size).toBe(10);
    const at = project(cam(30), W, H, { x: 10, y: 7, z: 0.05 })!; // the strip's middle
    expect(name.x).toBeCloseTo(at.x, 0);
    expect(name.y).toBeCloseTo(at.y, 0);
    expect(written).not.toContain('3'); // the whole name fits: no number stands in
    expect(written).not.toContain('Aisle 3'); // and nothing floats above the disc
  });

  it('the far half of a big store keeps its names — a name is not dropped for distance', () => {
    // 280 m of aisle, 260 m from the eye: past the 200 m cull every other label has
    const far = along('Aisle 34', [[60, 150], [340, 150]]);
    const camera: Camera3D = { yaw: 0, pitch: 0.95, dist: 260, tx: 200, ty: 150, tz: 0 };
    expect(project(camera, W, H, { x: 200, y: 150, z: 0.05 })!.depth).toBeGreaterThan(200);
    expect(overlay([far], camera).written).toContain('AISLE 34');
  });

  it('a strip too short on screen for the whole name carries the aisle\'s number alone', () => {
    // 0.8 m of strip is 17 px at this distance: "AISLE 12" is 48 px, "12" is 12
    const { written, drawn } = overlay([along('Aisle 12', [[9.6, 7], [10.4, 7]])], cam(30));
    expect(written).toContain('12');
    expect(written).not.toContain('AISLE 12');
    expect(drawn().find((t) => t.text === '12')!.bold).toBe(true);
  });

  it('an aisle with no number to fall back on keeps its name above its disc, close up', () => {
    const { drawn } = overlay([along('Main Street', [[9.6, 7], [10.4, 7]])], cam(30));
    const floating = drawn().find((t) => t.text === 'MAIN STREET')!;
    expect(floating.size).toBe(11.5);
    expect(floating.y).toBeLessThan(project(cam(30), W, H, { x: 10, y: 7, z: 0.1 })!.y); // above the disc
  });

  it('a name is measured in its own font — not in the one the last label left on the canvas', () => {
    // a marker's label (12 px, bold) is drawn first; "AISLE 3" measured in it
    // would be 50 px, and the strip (2.15 m = 46 px here) would seem too short
    const strip = along('Aisle 3', [[8.925, 7], [11.075, 7]]);
    const runPx = floorLine(cam(30), W, H, { x: 8.925, y: 7 }, { x: 11.075, y: 7 })!.runPx;
    expect(runPx).toBeGreaterThan(7 * 10 * 0.6);
    expect(runPx).toBeLessThan(7 * 12 * 0.6);
    const { texts, written } = overlay([place('Photo Center', 2, 12), strip], cam(30));
    expect(written).toContain('Photo Center');
    expect(texts.find((t) => t.op === 'measure' && t.text === 'AISLE 3')).toMatchObject({ size: 10, bold: true });
    expect(written).toContain('AISLE 3');
  });

  it('two neighbouring aisles both keep their names when their strips are diagonal on screen', () => {
    const camera = cam(60, 0.7); // far enough that the aisles' discs are not up
    const { written, drawn } = overlay([along('Aisle 12', [[2, 5.5], [18, 5.5]]), along('Aisle 13', [[2, 7.5], [18, 7.5]])], camera);
    expect(written).toEqual(expect.arrayContaining(['AISLE 12', 'AISLE 13']));
    // …though the box each name takes on screen does write over the other's
    const [first, second] = ['AISLE 12', 'AISLE 13'].map((t) => drawn().find((d) => d.text === t)!);
    const rot = floorLine(camera, W, H, { x: 2, y: 5.5 }, { x: 18, y: 5.5 })!.rot;
    const taken = (d: { x: number; y: number }) => spotOf(d.x, d.y, 8 * 10 * 0.6, 10 * 0.78, rot);
    expect(boxesOverlap(taken(first), taken(second))).toBe(true);
  });

  it('a name does not print over a marker or its label', () => {
    // a marker stands on the strip's middle; from 240 m its pole is 3 px long
    // and its label lies right where the name would
    const strip = along('Aisle 7', [[60, 150], [340, 150]]);
    const camera: Camera3D = { yaw: 0, pitch: 0.95, dist: 240, tx: 200, ty: 150, tz: 0 };
    expect(overlay([strip], camera).written).toContain('AISLE 7');
    const { written } = overlay([place('Photo Center', 200, 150), strip], camera);
    expect(written).toContain('Photo Center');
    expect(written).not.toContain('AISLE 7');
    expect(written).not.toContain('7');
  });

  it('areas are named first, aisles next, shelf titles last', () => {
    const strip = along('Aisle 2', [[4, 7], [16, 7]]);
    // a shelf 0.4 m along the floor from the strip: its title lands 10 px from the name
    const shelf: MapElement = { ...el('shelf', 'rect', { x: 4, y: 7.1, w: 12, h: 0.6, rot: 0 }), label: 'Shelf A' };
    expect(overlay([shelf, strip], cam(20)).onFloor).toEqual(['AISLE 2']);
    // …and an area's name right on that spot comes before the aisle's: the
    // aisle's name gives up the floor (it keeps the label above its disc)
    const deli: MapElement = { ...el('zone', 'rect', { x: 4, y: 6.7, w: 12, h: 0.6, rot: 0 }), label: 'Deli' };
    const { written, onFloor } = overlay([shelf, deli, strip], cam(20));
    expect(onFloor).toEqual(['Deli']);
    expect(written).toContain('AISLE 2');
  });
});

describe('photos on the 3D facings', () => {
  it('maps the unit square onto a quad by its first three corners', () => {
    const [a, b, c, d, e, f] = affineFor({ x: 10, y: 10 }, { x: 50, y: 12 }, { x: 12, y: 40 });
    expect([a, b]).toEqual([40, 2]);
    expect([c, d]).toEqual([2, 30]);
    expect([e, f]).toEqual([10, 10]);
  });

  it('calls a parallelogram unskewed and a perspective quad skewed', () => {
    const para = [{ x: 0, y: 0 }, { x: 40, y: 2 }, { x: 42, y: 32 }, { x: 2, y: 30 }];
    expect(quadSkew(para)).toBeCloseTo(0, 6);
    const trapezoid = [{ x: 0, y: 0 }, { x: 40, y: 2 }, { x: 30, y: 30 }, { x: 2, y: 30 }];
    expect(quadSkew(trapezoid)).toBeGreaterThan(0.05);
    expect(quadSkew([{ x: 0, y: 0 }])).toBe(Infinity);
  });

  it('a stocked item with a photo carries it on every facing quad', () => {
    const faces = stockFaces([
      { x: 5, y: 6, nx: 0, ny: -1, color: '#cc0000', photo: '/media/cola.jpg', w: 0.3, h: 0.24 },
    ]);
    expect(faces.length).toBe(4); // the four board levels
    expect(faces.every((f) => f.photo === '/media/cola.jpg')).toBe(true);
    const bare = stockFaces([{ x: 5, y: 6, nx: 0, ny: -1, color: '#cc0000' }]);
    expect(bare.every((f) => f.photo === undefined)).toBe(true);
  });
});
