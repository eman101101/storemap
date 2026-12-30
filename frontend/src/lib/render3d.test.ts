import { describe, it, expect } from 'vitest';
import type { Floor, MapElement } from '../types';
// the renderer's parts are tested directly — the barrel (./render3d) is the
// surface the components see, not the whole of it
/** Tests for the 3D renderer's parts — projection, the faces a floor is built
 *  from, picking and the overlay. The raster itself (threeScene.ts) has its
 *  own tests and the browser journeys in e2e/. */
import {
  type Camera3D, project, fitCamera, aimAbove, cameraStep,
  screenToWorldFloor, DIST_MIN, DIST_MAX, distMaxFor,
} from './camera3d';
import { groundFaces, fixtureParts, elementHeight } from './sceneBuild';
import {
  type Face, boxFaces, shelfFaces, routeFaces, stockFaces, ROUTE,
} from './faces';
import { pickFixture } from './pickFixture';
import { drawOverlay, sightCovered, standersOf } from './overlay';
import { type LabelSpot, floorLine, labelSpan, spotOf, spotClears } from './labels';
import { MARKER_SIZE } from './markerIcons';
import { aisleNumber, type AisleSign } from './aisleInfo';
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
    // perpendicular offset = width/2 on both sides
    const ys = f.pts.map((p) => p.y);
    expect(Math.min(...ys)).toBeCloseTo(2 - ROUTE.width / 2, 5);
    expect(Math.max(...ys)).toBeCloseTo(2 + ROUTE.width / 2, 5);
  });
});

/** Every face of a floor: the ground's, then each element's. */
const sceneFaces = (of: Floor, els: MapElement[], theme = MODERN_THEME): Face[] => [
  ...groundFaces(of, theme),
  ...els.flatMap((e) => fixtureParts(e, theme).flatMap(([, faces]) => faces)),
];

describe('the ground', () => {
  it('is the floor slab and a 1 m grid — one face and one line to the metre, never tiled', () => {
    const faces = groundFaces(floor);
    expect(faces.filter((f) => f.line)).toHaveLength(32); // 19 vertical + 13 horizontal
    const slab = faces.find((f) => !f.line)!;
    expect(slab.pts.length).toBe(4);
    expect(slab.pts.every((p) => p.z === 0)).toBe(true);
    expect(Math.max(...slab.pts.map((p) => p.x))).toBe(20);
    expect(Math.max(...slab.pts.map((p) => p.y))).toBe(14);
  });
});

describe('scene construction', () => {
  it('extrudes each element to its height, over the floor slab and its grid', () => {
    const els = [
      el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 }),
      el('wall', 'polyline', [[2, 2], [6, 2]]),
    ];
    const faces = sceneFaces(floor, els);
    expect(faces.filter((f) => f.line)).toHaveLength(32);
    expect(faces.filter((f) => !f.line && f.pts.every((p) => p.z === 0))).toHaveLength(1); // the slab, whole
    // shelf reaches 1.5 m, wall line 3.2 m
    const shelfZ = Math.max(...faces.filter((f) => f.pts.some((p) => p.z > 1.4 && p.z < 1.6)).flatMap((f) => f.pts.map((p) => p.z)));
    expect(shelfZ).toBeCloseTo(1.5, 5);
    expect(Math.max(...faces.filter((f) => f.pts.some((p) => p.z > 3)).flatMap((f) => f.pts.map((p) => p.z)))).toBeCloseTo(3.2, 5);
  });

  it('point markers are billboards — no geometry of their own', () => {
    expect(fixtureParts(el('entrance', 'point', { x: 1, y: 13 }))).toEqual([]);
    // and an element with no size to it
    expect(fixtureParts(el('shelf', 'rect', { x: 1, y: 1, w: 0, h: 0, rot: 0 }))).toEqual([]);
  });

  it('gives each element a list of faces of its own, by its id — a line of wall or aisle one a segment', () => {
    const shelf = el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 });
    const zone = el('zone', 'rect', { x: 1, y: 8, w: 5, h: 3, rot: 0 });
    const wall = el('wall', 'polyline', [[0, 0], [6, 0], [6, 5]]);
    const aisle = el('aisle', 'polyline', [[2, 10], [9, 10], [9, 13]]);
    expect(fixtureParts(shelf).map(([key]) => key)).toEqual([shelf.id]);
    expect(fixtureParts(zone).map(([key]) => key)).toEqual([zone.id]);
    expect(fixtureParts(wall).map(([key]) => key)).toEqual([`${wall.id}#1`, `${wall.id}#2`]);
    expect(fixtureParts(aisle).map(([key]) => key)).toEqual([`${aisle.id}#1`, `${aisle.id}#2`]);
    // a segment that goes nowhere is not a part
    expect(fixtureParts(el('wall', 'polyline', [[3, 3], [3, 3], [5, 3]]))).toHaveLength(1);
    // a wall's segments are boxes: top and four sides each
    for (const [, faces] of fixtureParts(wall)) expect(faces).toHaveLength(5);
  });

  it('a marking flat on the floor is see-through; what stands is not', () => {
    const [, zone] = fixtureParts(el('zone', 'rect', { x: 1, y: 8, w: 5, h: 3, rot: 0 }))[0]!;
    expect(zone).toHaveLength(1);
    expect(zone[0]!.alpha).toBe(0.35);
    expect(zone[0]!.pts.every((p) => p.z === 0.06)).toBe(true);
    const [, department] = fixtureParts(el('zone', 'polygon', [[1, 1], [6, 1], [6, 6]]))[0]!;
    expect(department).toHaveLength(1);
    expect(department[0]!.alpha).toBe(0.35);
    for (const [, faces] of fixtureParts(el('aisle', 'polyline', [[2, 10], [9, 10]]))) {
      expect(faces).toHaveLength(1);
      expect(faces[0]!.alpha).toBe(0.6);
    }
    for (const [, faces] of fixtureParts(el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 }))) {
      expect(faces.every((f) => (f.alpha ?? 1) === 1)).toBe(true);
    }
  });

  it('a rotated shelf is left whole — no face is cut to sort it', () => {
    const [, faces] = fixtureParts(el('shelf', 'rect', { x: 1, y: 2, w: 8, h: 1.3, rot: 38 }))[0]!;
    expect(faces.length).toBeGreaterThan(20); // top, sides, end caps and painted board strips
    // the cap still covers the shelf: its four corners are 8 m and 1.3 m apart
    const cap = faces[0]!.pts;
    const edge = (a: (typeof cap)[number], b: (typeof cap)[number]) => Math.hypot(a.x - b.x, a.y - b.y);
    expect(Math.max(...cap.map((p, i) => edge(p, cap[(i + 1) % 4]!)))).toBeCloseTo(8, 5);
    expect(Math.min(...cap.map((p, i) => edge(p, cap[(i + 1) % 4]!)))).toBeCloseTo(1.3, 5);
  });
});

describe('colors', () => {
  it('multiplies hex channels', () => {
    expect(scaleColor('#ff0000', 0.5)).toBe('#800000');
    expect(scaleColor('#3366cc', 1)).toBe('#3366cc');
  });
});

describe('map themes (light default + dark)', () => {
  it('light keeps a single-quad route and a 5-face box', () => {
    expect(routeFaces([{ x: 2, y: 2 }, { x: 8, y: 2 }])).toHaveLength(1);
    const base = [{ x: 4, y: 4 }, { x: 8, y: 4 }, { x: 8, y: 7 }, { x: 4, y: 7 }];
    expect(boxFaces(base, 1.5, '#e7d5a8')).toHaveLength(5);
    // the default floor fill is unchanged
    expect(groundFaces(floor)[0]!.fill).toBe('#f5f3ec');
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
    const faces = sceneFaces(floor, [el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 })], DARK_THEME);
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
    const light = sceneFaces(floor, els);
    const dark = sceneFaces(floor, els, DARK_THEME);
    expect(dark).toHaveLength(light.length);
    expect(dark.filter((f) => f.line === true)).toHaveLength(light.filter((f) => f.line === true).length);
  });

  it('walls stop just below the full-size cap, so the two never share a depth', () => {
    // A cap that merely touched the walls' top edges would share a plane with
    // them, and the depth buffer would let the two flicker for it. Walls a
    // hair SHORTER keep them apart with no visible gap.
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

describe('aimAbove', () => {
  it('keeps the angle, the tilt and the distance, and stands the point the share asked for above the centre', () => {
    const cam = fitCamera(floor, 800 / 600);
    const point = { x: 6, y: 9 };
    const moved = aimAbove(cam, point, 0.6);
    expect(moved.yaw).toBe(cam.yaw);
    expect(moved.pitch).toBe(cam.pitch);
    expect(moved.dist).toBe(cam.dist);
    const at = project(moved, 800, 600, { x: point.x, y: point.y, z: 0 })!;
    expect(at.x).toBeCloseTo(400, 0);
    // 0.6 of the half-height (300 px) over the centre
    expect(at.y).toBeCloseTo(300 - 180, 0);
  });

  it('above 0 is the centre: the camera looks at the point itself', () => {
    const moved = aimAbove(fitCamera(floor, 800 / 600), { x: 6, y: 9 }, 0);
    expect(moved.tx).toBeCloseTo(6);
    expect(moved.ty).toBeCloseTo(9);
  });

  it('slides the target toward the eye, so the point lies beyond it — as far, on screen, as was asked', () => {
    const cam = fitCamera(floor, 800 / 600);
    const point = { x: 6, y: 9 };
    const far = project(aimAbove(cam, point, 1.2), 800, 600, { x: point.x, y: point.y, z: 0 })!;
    expect(far.depth).toBeGreaterThan(cam.dist);
    expect(far.y).toBeCloseTo(300 - 1.2 * 300, 0);
  });
});

describe('contact shadows', () => {
  it('are no longer generated — fixtures render clean on the floor', () => {
    const faces = sceneFaces(floor, [el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 })]);
    expect(faces.every((f) => (f.alpha ?? 1) === 1 || f.fill === '#7fa986')).toBe(true);
    expect(faces.some((f) => f.pts.every((p) => p.z === 0.02))).toBe(false);
  });
});

describe('stocking facings', () => {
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

  it('items on the two faces of a shelf each stand on their own side of it', () => {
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
  it('a null, a blank or a true is no override: the type keeps its default height, not the minimum', () => {
    const base = el('shelf', 'rect', { x: 0, y: 0, w: 2, h: 1, rot: 0 });
    for (const meta of ['{"height":null}', '{"height":""}', '{"height":"tall"}', '{"height":true}']) {
      expect(elementHeight({ ...base, meta }), meta).toBeCloseTo(1.5);
    }
    // a zero is an override like any other: clamped to the minimum
    expect(elementHeight({ ...base, meta: '{"height":0}' })).toBeCloseTo(0.3);
    // and a number kept as text reads as one
    expect(elementHeight({ ...base, meta: '{"height":"2.2"}' })).toBeCloseTo(2.2);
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
  it('fixtureParts paints rows from shelf meta', () => {
    const s = { ...el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 }), meta: '{"levels":2,"height":2}' };
    const [, faces] = fixtureParts(s)[0]!;
    expect(thinBands(faces)).toHaveLength(4 * (1 + 2)); // all the way round: both long faces and both ends
    expect(Math.max(...faces.flatMap((f) => f.pts.map((p) => p.z)))).toBeCloseTo(2);
  });
});

describe('the boards painted on a shelf', () => {
  it('are on every shelf, with no far-out level that drops them — a store seen from a distance keeps its shelf lines', () => {
    const shelf = el('shelf', 'rect', { x: 4, y: 4, w: 3, h: 1, rot: 0 });
    const thinBands = (faces: Face[]) =>
      faces.filter((f) => {
        if (f.pts.length !== 4) return false;
        const zs = f.pts.map((p) => p.z);
        const extent = Math.max(...zs) - Math.min(...zs);
        return extent > 0 && extent <= 0.15;
      });
    // the one scene there is — the map no longer rebuilds it plainer for a far camera:
    // default 4 rows, plinth + one shadow strip per row, on all four sides
    expect(thinBands(fixtureParts(shelf)[0]![1])).toHaveLength(4 * (1 + 4));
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
  it('without shelf data it stands on the default 4-level ladder', () => {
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
  /** The overlay over `elements`: every text it wrote (`written`) and where.
   *  `signs` is what the aisles' signs say (A13). */
  const overlay = (elements: MapElement[], camera: Camera3D, signs?: Map<string, AisleSign>) => {
    const c = recordingCanvas();
    drawOverlay(c.ctx, W, H, camera, elements, { aisleSigns: signs }, MODERN_THEME);
    // names written on the floor: not a marker's or a disc's glyph (weight 800),
    // not an aisle's text hung over its middle (11.5 px)
    const onFloor = c.drawn().filter((t) => t.weight !== '800' && t.size !== 11.5).map((t) => t.text);
    return { ...c, written: c.drawn().map((t) => t.text), onFloor };
  };
  /** One aisle's sign: its head and what it holds. */
  const signOf = (id: string, head: string, ...categories: string[]) => new Map<string, AisleSign>([[id, { head, categories }]]);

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
    // 280 m of aisle, 205 m from the eye: past the 200 m cull every other label
    // has, and still three pixels to a metre of floor on this canvas
    const far = along('Aisle 34', [[60, 150], [340, 150]]);
    const camera: Camera3D = { yaw: 0, pitch: 0.95, dist: 205, tx: 200, ty: 150, tz: 0 };
    expect(project(camera, W, H, { x: 200, y: 150, z: 0.05 })!.depth).toBeGreaterThan(200);
    expect(overlay([far], camera).written).toContain('AISLE 34');
  });

  it('A16: under three pixels to a metre where an aisle lies, even its name waits — and nothing hangs over it', () => {
    // the same aisle from 260 m: 2.5 px to a metre on this canvas, where a floor of
    // aisles wrote them all over one another
    const far = along('Aisle 34', [[60, 150], [340, 150]]);
    const camera: Camera3D = { yaw: 0, pitch: 0.95, dist: 260, tx: 200, ty: 150, tz: 0 };
    const { written, drawn } = overlay([far, along('Aisle 35', [[200, 140], [200, 160]])], camera);
    expect(written).toEqual([]); // the long one on the floor, the stub hung: both wait
    expect(drawn()).toHaveLength(0);
    // a step in, to three and over, both are back
    const near = overlay([far, along('Aisle 35', [[200, 140], [200, 160]])], { ...camera, dist: 200 });
    expect(near.written).toContain('AISLE 34');
    expect(near.written).toContain('AISLE 35');
  });

  it('A13: a strip too short on screen for the whole name is not written shorter — the name hangs whole over the aisle', () => {
    // 0.8 m of strip is 17 px at this distance: "AISLE 12" is 48 px. It used to
    // give its number alone, so a turn of the camera rewrote every label
    const { written, drawn } = overlay([along('Aisle 12', [[9.6, 7], [10.4, 7]])], cam(30));
    expect(written).not.toContain('12');
    const hung = drawn().find((t) => t.text === 'AISLE 12')!;
    expect(hung.size).toBe(11.5);
    expect(hung.y).toBeLessThan(project(cam(30), W, H, { x: 10, y: 7, z: 0.1 })!.y); // over the aisle, not on its floor
  });

  it('a name that is no number hangs the same way', () => {
    const { drawn } = overlay([along('Main Street', [[9.6, 7], [10.4, 7]])], cam(30));
    const floating = drawn().find((t) => t.text === 'MAIN STREET')!;
    expect(floating.size).toBe(11.5);
    expect(floating.y).toBeLessThan(project(cam(30), W, H, { x: 10, y: 7, z: 0.1 })!.y); // above the disc
  });

  it('A13: close enough to read what an aisle holds, it is signed with it — the number in bold, what it holds after it', () => {
    const strip = along('Aisle 3', [[4, 7], [16, 7]]);
    const { written, drawn, onFloor } = overlay([strip], cam(30), signOf(strip.id, '3', 'Dairy', 'Cheese'));
    expect(onFloor).toEqual(['3', ' · Dairy · Cheese']);
    expect(written).not.toContain('AISLE 3');
    const head = drawn().find((t) => t.text === '3')!;
    const tail = drawn().find((t) => t.text === ' · Dairy · Cheese')!;
    expect(head).toMatchObject({ bold: true, size: 10 });
    expect(tail).toMatchObject({ bold: false, size: 10 });
    // the two are one line, centred where the name would have stood: the
    // number's right end meets the rest's left end (1 and 17 characters, 6 px each)
    const at = project(cam(30), W, H, { x: 10, y: 7, z: 0.05 })!;
    expect(head.x + 3).toBeCloseTo(tail.x - 51, 5);
    expect((head.x - 3 + tail.x + 51) / 2).toBeCloseTo(at.x, 5);
    expect(head.y).toBeCloseTo(at.y, 0);
    expect(tail.y).toBeCloseTo(at.y, 0);
  });

  it('A13: farther off than a sign can be read, the name alone — and never the number by itself', () => {
    // 280 m of aisle, 205 m from the eye: three pixels to a metre of floor, under the seven a sign needs
    const far = along('Aisle 34', [[60, 150], [340, 150]]);
    const camera: Camera3D = { yaw: 0, pitch: 0.95, dist: 205, tx: 200, ty: 150, tz: 0 };
    expect(overlay([far], camera, signOf(far.id, '34', 'Frozen', 'Ice Cream')).written).toEqual(['AISLE 34']);
    // too short on screen for even the name: it hangs whole, as at any distance
    const stub = along('Aisle 34', [[200, 140], [200, 160]]);
    const { written } = overlay([stub], { ...camera, yaw: Math.PI / 2 }, signOf(stub.id, '34', 'Frozen'));
    expect(written).toContain('AISLE 34');
    expect(written).not.toContain('34');
  });

  it('A13: an aisle nothing lines keeps its name — a number alone is no sign', () => {
    const strip = along('Aisle 3', [[4, 7], [16, 7]]);
    const { written } = overlay([strip], cam(30), signOf(strip.id, '3'));
    expect(written).toContain('AISLE 3');
    expect(written).not.toContain('3');
  });

  it('A16: a shelf’s title waits for fourteen pixels to a metre at the shelf — not for a distance', () => {
    // this canvas (800 × 600) has fourteen pixels to a metre 46 m from the eye. The rule
    // used to be a distance, a name within about 36 m; on a taller canvas that let the
    // same shelf go unnamed from farther off than a 2D map wrote it
    const shelf: MapElement = { ...el('shelf', 'rect', { x: 4, y: 6.4, w: 12, h: 1.2, rot: 0 }), label: 'Milk & Cream' };
    const from = (dist: number): Camera3D => ({ ...cam(dist), tx: 10, ty: 7 });
    const zoomAtShelf = (dist: number) => {
      const { depth } = project(from(dist), W, H, { x: 10, y: 7, z: 0.05 })!;
      return H / 2 / Math.tan((50 * Math.PI) / 360) / depth; // the canvas's own pixels to a metre that far off
    };
    expect(zoomAtShelf(47)).toBeLessThan(14);
    expect(zoomAtShelf(47)).toBeGreaterThan(13);
    expect(zoomAtShelf(44)).toBeGreaterThan(14);
    expect(overlay([shelf], from(47)).written).not.toContain('Milk & Cream');
    expect(overlay([shelf], from(44)).written).toContain('Milk & Cream');
    // the same shelf at the same distance on a canvas half as high: the floor is half as
    // many pixels to a metre there, and the title waits
    const c = recordingCanvas();
    drawOverlay(c.ctx, W, 300, from(44), [shelf], {}, MODERN_THEME);
    expect(c.drawn().map((t) => t.text)).not.toContain('Milk & Cream');
  });

  it('A16: the full view of a Home Depot names its aisles and signs none of them — not forty-three signs over one another', () => {
    const depot: Floor = { ...floor, width_m: 155, height_m: 73.4 };
    const aisles = Array.from({ length: 43 }, (_, i) => along(`Aisle ${i + 1}`, [[6 + i * 3.5, 10], [6 + i * 3.5, 60]]));
    const signs = new Map<string, AisleSign>(aisles.map((a, i) => [a.id, { head: String(i + 1), categories: ['Paint', 'Plumbing', 'Electrical'] }]));
    const draw = (camera: Camera3D) => {
      const c = recordingCanvas();
      drawOverlay(c.ctx, 1440, 900, camera, aisles, { aisleSigns: signs }, MODERN_THEME);
      return c.drawn().map((t) => t.text);
    };
    const names = (texts: string[]) => texts.filter((t) => /^AISLE \d+$/.test(t));
    const signed = (texts: string[]) => texts.filter((t) => t.startsWith(' · '));
    // its full view is five pixels to a metre: names, and no sign
    const full = draw(fitCamera(depot, 1440 / 900));
    expect(names(full).length).toBeGreaterThan(10);
    expect(signed(full)).toHaveLength(0);
    // nearer than seven pixels to a metre where an aisle lies, its sign
    const near = draw({ ...fitCamera(depot, 1440 / 900), dist: 100 });
    expect(signed(near).length).toBeGreaterThan(5);
    expect(names(near).length).toBe(0);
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

  it('A13: the text is the same however the map is turned — a sign with room on its strip lies along it from every side, whole', () => {
    const strip = along('Aisle 3', [[10, 4], [10, 10]]);
    const signs = signOf(strip.id, '3', 'Dairy', 'Cheese');
    // 6 m of strip, seen broadside, is 118 px at this zoom, and the sign 108: it lies on the floor
    const across = overlay([strip], cam(30, Math.PI / 2), signs);
    expect(across.onFloor).toEqual(['3', ' · Dairy · Cheese']);
    // the strip running away from the eye: the same text, in the same place —
    // it used to hang here and lie there, so a turn of the camera moved every sign
    const endOn = overlay([strip], cam(30), signs);
    expect(endOn.onFloor).toEqual(['3', ' · Dairy · Cheese']);
    expect(endOn.drawn().find((t) => t.text === '3')).toMatchObject({ bold: true, size: 10 });
    // too short for the sign at this zoom at all: it hangs, from every side alike
    const stub = along('Aisle 3', [[10, 6.6], [10, 7.4]]);
    for (const yaw of [0, Math.PI / 2]) {
      const { written, onFloor } = overlay([stub], cam(30, yaw), signOf(stub.id, '3', 'Dairy', 'Cheese'));
      expect(onFloor).toEqual([]);
      expect(written.filter((t) => t !== '≡')).toEqual(['3', ' · Dairy · Cheese']); // the aisle’s disc aside
    }
  });

  it('A17: a marker moves no label — the aisle keeps its name on the floor; A20: the marker’s own name gives way where it would lie over it', () => {
    // a marker stands on the strip's middle; from 205 m its pole is 3 px long
    // and its name would lie right where the aisle's does, to either side of its head
    const strip = along('Aisle 7', [[60, 150], [340, 150]]);
    const camera: Camera3D = { yaw: 0, pitch: 0.95, dist: 205, tx: 200, ty: 150, tz: 0 };
    expect(overlay([strip], camera).onFloor).toEqual(['AISLE 7']);
    const over = overlay([place('Photo Center', 200, 150), strip], camera);
    expect(over.onFloor).toEqual(['AISLE 7']); // the name where it was: the marker moved nothing
    expect(over.written).not.toContain('Photo Center'); // …and the marker's own name gives way to it
    // clear of the strip, the place is named — from the head's edge, over none of its own head
    const aside = overlay([place('Photo Center', 200, 168), strip], camera);
    const name = aside.drawn().find((t) => t.text === 'Photo Center')!;
    const head = project(camera, W, H, { x: 200, y: 168, z: 2 })!;
    expect(name.x - ('Photo Center'.length * 12 * 0.6) / 2).toBeGreaterThanOrEqual(head.x + MARKER_SIZE.place.r + 5 - 1e-6);
  });

  it('A20: a place’s name gives way where it would cross another’s — going to the other side of its head where it may — and a hung sign steps past a marker’s head', () => {
    // two places a metre apart, neither with a symbol to stand in for its name: at this zoom the first's name would lie over the second's head
    const two = overlay([place('Photo Center', 9.5, 12), place('Vision Center', 10.5, 12)], cam(30)).drawn();
    const first = two.find((t) => t.text === 'Photo Center')!;
    const second = two.find((t) => t.text === 'Vision Center')!;
    // the first is named on the left of its head, the second on the right: both are written, neither over the other
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    const headOf = (x: number) => project(cam(30), W, H, { x, y: 12, z: 2 })!.x;
    expect(first.x + ('Photo Center'.length * 12 * 0.6) / 2).toBeLessThan(headOf(9.5) - MARKER_SIZE.place.r - 5 + 1e-6);
    expect(second.x - ('Vision Center'.length * 12 * 0.6) / 2).toBeGreaterThanOrEqual(headOf(10.5) + MARKER_SIZE.place.r + 5 - 1e-6);
    // the labels off: no place is named
    const off = (elements: MapElement[]) => {
      const c = recordingCanvas();
      drawOverlay(c.ctx, W, H, cam(30), elements, { labels: false }, MODERN_THEME);
      return c.drawn().map((t) => t.text);
    };
    expect(off([place('Photo Center', 9.5, 12)])).not.toContain('Photo Center');
    // a sign hung over a stub of an aisle, and a marker on the stub's middle: the sign steps one row up, past the head
    const stub = along('Aisle 3', [[10, 6.6], [10, 7.4]]);
    const far = cam(60); // far enough that the aisle's disc is not up
    const signAt = (elements: MapElement[]) => overlay(elements, far, signOf(stub.id, '3', 'Dairy', 'Cheese')).drawn().find((t) => t.text === '3')!.y;
    const alone = signAt([stub]);
    expect(signAt([stub, place('Photo Center', 10, 7)])).toBeCloseTo(alone - 19, 6); // one row of the hung
    // …and past a name written on the floor where it would hang — an area's, named at the stub's middle
    const deli = { ...el('zone', 'rect', { x: 8, y: 6, w: 4, h: 2, rot: 0 }), label: 'Deli' };
    const past = overlay([stub, deli], far, signOf(stub.id, '3', 'Dairy', 'Cheese'));
    expect(past.drawn().find((t) => t.text === '3')!.y).toBeCloseTo(alone - 19, 6);
    expect(past.written).toContain('Deli'); // the area keeps its name: the sign is what moves
  });

  it('areas are named first, aisles next, shelf titles last — as they stand on the floor, not as they land on the screen', () => {
    const strip = along('Aisle 2', [[4, 7], [16, 7]]);
    // a shelf standing across the aisle where its name is written: the title
    // would cross the name (the name stands clear of the shelf itself)
    const across: MapElement = { ...el('shelf', 'rect', { x: 10.05, y: 5.5, w: 0.6, h: 3, rot: 0 }), label: 'Shelf A' };
    expect(overlay([across, strip], cam(20)).onFloor).toEqual(['AISLE 2']);
    // (on its own it keeps it)
    expect(overlay([across], cam(20)).onFloor).toEqual(['Shelf A']);
    // a shelf beside the aisle keeps its title, beside the name — a title used
    // to go unstated whenever it landed near a name on the screen (A17)
    const beside: MapElement = { ...el('shelf', 'rect', { x: 4, y: 8.2, w: 12, h: 0.6, rot: 0 }), label: 'Shelf B' };
    expect(overlay([beside, strip], cam(20)).onFloor.sort()).toEqual(['AISLE 2', 'Shelf B']);
    // …and an area’s name right where the aisle’s would stand comes before
    // it: the aisle gives up the floor and keeps its name hung over its middle
    const deli: MapElement = { ...el('zone', 'rect', { x: 4, y: 6.7, w: 12, h: 0.6, rot: 0 }), label: 'Deli' };
    // (the shelf’s title lies within the area’s name as well: it gives way
    // too, and comes back on zooming, as the name covers fewer metres)
    const { written, onFloor } = overlay([beside, deli, strip], cam(20));
    expect(onFloor).toEqual(['Deli', 'Shelf B']);
    expect(written).toContain('AISLE 2');
    expect(written.filter((t) => t === 'AISLE 2')).toHaveLength(1);
    // the same from the far side of the floor
    expect(overlay([beside, deli, strip], cam(20, Math.PI)).onFloor).toEqual(onFloor);
  });

  it('A15: a stop’s item is named once — searched for as well, it does not write its name a second time over its number’s', () => {
    const camera: Camera3D = { yaw: 0, pitch: 0.95, dist: 30, tx: 10, ty: 7, tz: 0 };
    const pin = { productId: 'cola', x: 16, y: 7, color: '#c0392b', label: 'Cola', focused: true };
    const stop = { productId: 'cola', name: 'Cola', point: { x: 16, y: 7 } };
    const c1 = recordingCanvas();
    drawOverlay(c1.ctx, W, H, camera, [along('Aisle 1', [[0, 2], [20, 2]])], { pins: [pin] }, MODERN_THEME);
    expect(c1.drawn().filter((t) => t.text === 'Cola')).toHaveLength(1); // the searched item's own label, 13 px
    const c2 = recordingCanvas();
    drawOverlay(c2.ctx, W, H, camera, [along('Aisle 1', [[0, 2], [20, 2]])], { pins: [pin], tripStops: [stop] }, MODERN_THEME);
    expect(c2.drawn().filter((t) => t.text === 'Cola')).toHaveLength(1);
    expect(c2.drawn().find((t) => t.text === 'Cola')!).toMatchObject({ size: 11, bold: false }); // the stop's, beside its number
  });

  it('A15: a stop’s name that would run off the edge of a narrow screen is placed where it is whole', () => {
    const c = recordingCanvas();
    // a canvas 300 px wide: the stop stands 21 px from its right edge
    drawOverlay(c.ctx, 300, H, cam(30), [], { tripStops: [{ productId: 'cola', name: 'Cola', point: { x: 16, y: 7 } }] }, MODERN_THEME);
    const name = c.drawn().find((t) => t.text === 'Cola')!;
    const at = project(cam(30), 300, H, { x: 16, y: 7, z: 0.1 })!;
    // beside its number there is no room (279 + 14 + 20): it goes where its whole pill — the text and 7 px either side — is on the screen…
    expect(name.x - (4 * 11 * 0.6) / 2 - 7).toBeGreaterThanOrEqual(2);
    expect(name.x + (4 * 11 * 0.6) / 2 + 7).toBeLessThanOrEqual(298);
    // …and clear of the number: above it, or to its left
    expect(Math.abs(name.x - at.x) >= 34 || Math.abs(name.y - at.y) >= 21).toBe(true);
  });

  describe('A17: the labels are the floor’s, not the camera’s', () => {
    const shelf = (label: string, x: number, y: number, w: number, h: number): MapElement => ({ ...el('shelf', 'rect', { x, y, w, h, rot: 0 }), label });
    const zone = (label: string, x: number, y: number, w: number, h: number): MapElement => ({ ...el('zone', 'rect', { x, y, w, h, rot: 0 }), label });

    it('the same labels are on whichever way the camera is turned', () => {
      const floor = [
        shelf('Cereal', 3, 4.2, 12, 0.6),
        shelf('Dairy', 14.2, 8, 0.6, 4),
        along('Aisle 1', [[3, 6.5], [12, 6.5]]),
        zone('Deli', 4, 9, 4, 3),
      ];
      const seen = (yaw: number) => overlay(floor, cam(24, yaw)).onFloor.sort();
      expect(seen(0)).toEqual(['AISLE 1', 'Cereal', 'Dairy', 'Deli']);
      // from the far side, and from either end: the same names — none gone, none new.
      // A shelf seen end-on used to lose its title (no room along it on the
      // screen), and found it again on a turn
      expect(seen(Math.PI)).toEqual(seen(0));
      expect(seen(Math.PI / 2)).toEqual(seen(0));
      expect(seen(-Math.PI / 2)).toEqual(seen(0));
    });

    it('the zoom that lets a label in is the view’s, where the camera looks — not the label’s own depth', () => {
      const toward = shelf('Milk', 4, 12.2, 12, 1.2); // toward the eye
      const away = shelf('Bread', 4, 1.8, 12, 1.2); // away from it
      // fourteen pixels to a metre and over, where the camera looks (643 / 44)
      expect(overlay([toward, away], cam(44)).written).toEqual(expect.arrayContaining(['Milk', 'Bread']));
      // a step back the view is under fourteen (13.4) and the near shelf goes
      // without its title too — though at its own depth it has fourteen and a
      // half. Read there, as it used to be, near shelves were titled and far
      // ones not, and a turn of the camera swapped them
      const at = project(cam(48), W, H, { x: 10, y: 12.8, z: 0.05 })!;
      expect(H / 2 / Math.tan((50 * Math.PI) / 360) / at.depth).toBeGreaterThan(14);
      expect(H / 2 / Math.tan((50 * Math.PI) / 360) / 48).toBeLessThan(14);
      expect(overlay([toward, away], cam(48)).written).toEqual([]);
    });

    it('a fixture between the eye and a name covers it; the name’s own shelf, a marking on the floor and a sight line over the top cover nothing', () => {
      const tall = shelf('Chips', 8, 8, 4, 0.6); // shelves stand 1.5 m
      const marking = { ...zone('', 8, 8, 4, 0.6), label: 'Aisle' };
      const standing = standersOf([tall, marking]);
      expect(standing).toHaveLength(1); // a zone is paint on the floor: it covers nothing
      const behind = { x: 10, y: 7.4, z: 0.05 }; // on the floor a little behind the shelf
      // from the south, the sight line crosses the shelf at 0.9 m: under its top
      expect(sightCovered({ x: 10, y: 16, z: 6 }, behind, null, standing)).toBe(true);
      // from straight over it the sight line clears the shelf
      expect(sightCovered({ x: 10, y: 7.4, z: 12 }, behind, null, standing)).toBe(false);
      // the shelf a name stands on covers nothing of its own
      expect(sightCovered({ x: 10, y: 16, z: 6 }, { x: 10, y: 8.3, z: 0.05 }, tall.id, standing)).toBe(false);
      // …though it covers another’s name that lies under it
      expect(sightCovered({ x: 10, y: 16, z: 6 }, { x: 10, y: 8.3, z: 0.05 }, 'someone-else', standing)).toBe(true);
      // a name beside the shelf’s line of sight
      expect(sightCovered({ x: 10, y: 16, z: 6 }, { x: 14, y: 7.4, z: 0.05 }, null, standing)).toBe(false);
    });

    it('the name on the far side of a gondola is covered by it — the one name a turn of the camera changes', () => {
      const front = shelf('Chips', 3, 6.4, 12, 0.6);
      const back = shelf('Pretzels', 3, 7, 12, 0.6);
      // from the south the near face is Pretzels’: the sight to the floor under Chips crosses its shelf
      expect(overlay([front, back], cam(20)).onFloor).toEqual(['Pretzels']);
      // turned round, it is the other one
      expect(overlay([front, back], cam(20, Math.PI)).onFloor).toEqual(['Chips']);
      // from straight above neither covers the other
      expect(overlay([front, back], { ...cam(20), pitch: Math.PI / 2 }).onFloor).toEqual(['Chips', 'Pretzels']);
    });

    it('an aisle’s name and an area’s are written whatever stands before them — only a shelf’s title is covered', () => {
      // a gondola right between the eye and the strip, and a wall before the area
      const gondola = shelf('Freezers', 6, 10.2, 8, 0.8);
      const wall: MapElement = { ...el('wall', 'polyline', [[2, 10], [18, 10]]), meta: '' };
      // a wall is no coverer (see standersOf)
      expect(standersOf([gondola, wall])).toHaveLength(1);
      const strip = along('Aisle 13', [[4, 7], [16, 7]]);
      const deli = zone('Deli', 8.6, 7.9, 2.8, 1.2); // its floor a step behind the wall, where the wall hides it
      const seen = (yaw: number) => overlay([gondola, wall, strip, deli], cam(20, yaw)).onFloor.sort();
      expect(seen(0)).toEqual(['AISLE 13', 'Deli', 'Freezers']); // the gondola’s own title stands on its own floor
      // turned round, the wall stands before the gondola too: nothing of it is held to anything
      expect(seen(Math.PI)).toEqual(['AISLE 13', 'Deli', 'Freezers']);
      // a shelf’s own title is held to a shelf before it: the far face of a gondola
      expect(overlay([shelf('Chips', 4, 10.3, 12, 0.6), shelf('Pretzels', 4, 10.9, 12, 0.6)], cam(20)).onFloor).toEqual(['Pretzels']);
      // …and a run of tall coolers end to end, each behind the next from the eye, each keeps its own
      const run = [shelf('Cola', 2, 3, 0.8, 2), shelf('Water', 2, 5, 0.8, 2), shelf('Beer', 2, 7, 0.8, 2)];
      const coolers = run.map((s) => ({ ...s, meta: JSON.stringify({ height: 2 }) }));
      expect(overlay(coolers, cam(16)).onFloor.sort()).toEqual(['Beer', 'Cola', 'Water']);
    });

    it('a title shrinks to lie along its shelf, to eight and a half px and no smaller', () => {
      // three metres of shelf are 69 px seen broadside at this zoom; "Milk & Cream" at its size is 73
      const small = shelf('Milk & Cream', 8.5, 6.4, 3, 1.2);
      const shrunk = overlay([small], cam(25.7)).drawn().find((t) => t.text === 'Milk & Cream')!;
      expect(shrunk.size).toBeGreaterThan(8.5);
      expect(shrunk.size).toBeLessThan(9);
      // a step back there is no longer room for it at any size it may be written
      expect(overlay([small], cam(30)).written).toEqual([]);
      // an aisle’s text never shrinks (A13): too long for its strip, it hangs
      const stub = along('Aisle 3', [[10, 6.6], [10, 7.4]]);
      expect(overlay([stub], cam(30)).onFloor).toEqual([]);
      expect(overlay([stub], cam(30)).written).toContain('AISLE 3');
    });

    it('with the labels off the map writes none of its own — and still the item searched for, and a list’s stops', () => {
      const words: MapElement = { ...place('Welcome', 12, 10), meta: JSON.stringify({ textOnly: true }) };
      const c = recordingCanvas();
      drawOverlay(
        c.ctx, W, H, cam(30),
        [place('Photo Center', 2, 12), along('Aisle 1', [[4, 7], [16, 7]]), shelf('Cereal', 4, 4, 12, 0.6), zone('Deli', 4, 9, 4, 3), words],
        {
          labels: false,
          pins: [{ productId: 'cola', x: 10, y: 7, color: '#c0392b', label: 'Cola', focused: true }],
          tripStops: [{ productId: 'milk', name: 'Milk', point: { x: 6, y: 11 } }],
        },
        MODERN_THEME
      );
      // the aisle's disc (≡, weight 800) is wayfinding, not a label
      // the stop’s number is its own; the pill after it is the name
      expect(c.drawn().filter((t) => t.weight !== '800' && t.text !== '1').map((t) => t.text)).toEqual(['Milk', 'Cola']);
    });

    it('the searched item’s name is written on a ground of its own, over every other label, and whole on a narrow screen', () => {
      const c = recordingCanvas();
      drawOverlay(
        c.ctx, 300, H, cam(30),
        [zone('Deli', 9.7, 6.7, 0.6, 0.6)],
        { pins: [{ productId: 'cola', x: 16, y: 7, color: '#c0392b', label: 'Cola, Root Beer & Soda', focused: true }] },
        MODERN_THEME
      );
      const name = c.drawn().find((t) => t.text === 'Cola, Root Beer & Soda')!;
      expect(name).toMatchObject({ size: 13, bold: true });
      // the pill — the text and 7 px either side — slides in from the right edge
      expect(name.x + (22 * 13 * 0.6) / 2 + 7).toBeLessThanOrEqual(294);
      expect(name.x - (22 * 13 * 0.6) / 2 - 7).toBeGreaterThanOrEqual(6);
      // the area’s name is still written, and before it
      const order = c.drawn().map((t) => t.text);
      expect(order.indexOf('Deli')).toBeGreaterThanOrEqual(0);
      expect(order.indexOf('Deli')).toBeLessThan(order.indexOf('Cola, Root Beer & Soda'));
    });
  });

  describe('A24: the floating icons — every one, or the ways in alone', () => {
    // every circle the overlay draws, by its radius: an aisle's disc is 11, a place's head 11.5 and the way in's
    // 13.5 (lib/markerIcons); an icon's own arcs inside a head are a unit or three
    const circles = (c: ReturnType<typeof recordingCanvas>) => {
      const radii: number[] = [];
      c.ctx.arc = ((_x: number, _y: number, r: number) => { radii.push(r); }) as CanvasRenderingContext2D['arc'];
      return radii;
    };
    // a head is filled under its shadow and then ringed in white — two circles of its radius — while an aisle's
    // disc is one
    const discs = (radii: number[]) => radii.filter((x) => x === 11).length;
    const heads = (radii: number[], r: number) => radii.filter((x) => x === r).length / 2;
    const aisle = along('Aisle 3', [[4, 7], [16, 7]]);
    const tills = { ...el('poi', 'point', { x: 17, y: 12 }), label: 'Checkout' };
    const wayOut = { ...el('exit', 'point', { x: 14, y: 13.5 }), label: 'Exit' };
    const wayIn = { ...el('entrance', 'point', { x: 10, y: 13.5 }), label: 'Entrance' };
    // a marker of another kind, named for the way it is: drawn as an entrance, and so one to the eye
    const sideDoor = { ...el('poi', 'point', { x: 6, y: 13.5 }), label: 'Side Entrance' };
    const floor = [aisle, tills, wayOut, wayIn, sideDoor];

    it('every one, by default and as asked: the aisle’s disc on its pole, a head over the tills, the ways out and in', () => {
      for (const input of [{}, { floatingIcons: 'all' as const }]) {
        const c = recordingCanvas();
        const radii = circles(c);
        const hits = drawOverlay(c.ctx, W, H, cam(30), floor, input, MODERN_THEME);
        expect(discs(radii)).toBe(1);
        expect(heads(radii, 11.5)).toBe(3); // the tills, the way out, the side door
        expect(heads(radii, 13.5)).toBe(1); // the way in — a step larger than the rest
        expect(c.drawn().some((t) => t.text === '≡')).toBe(true);
        // the disc is what is hovered to peek inside the aisle
        expect(hits.aisles.map((h) => h.elementId)).toEqual([aisle.id]);
      }
    });

    it('the ways in alone, as a shopper’s map has them — and nothing else of the floor changes', () => {
      const c = recordingCanvas();
      const radii = circles(c);
      const hits = drawOverlay(c.ctx, W, H, cam(30), floor, { floatingIcons: 'entrances' }, MODERN_THEME);
      expect(discs(radii)).toBe(0); // no disc over any aisle, however near
      expect(heads(radii, 11.5)).toBe(1); // of all the places' heads, only the side door — drawn as an entrance
      expect(heads(radii, 13.5)).toBe(1); // the way in
      expect(c.drawn().some((t) => t.text === '≡')).toBe(false);
      // the aisle is still named along its strip, as it was — and nothing hangs over it to hover
      expect(c.drawn().map((t) => t.text)).toContain('AISLE 3');
      expect(hits.aisles).toEqual([]);
    });
  });
});

describe('photos on the 3D facings', () => {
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

describe('cameraStep — one press of the camera pad', () => {
  const cam = (over: Partial<Camera3D> = {}): Camera3D => ({ yaw: 0, pitch: 0.9, dist: 20, tx: 5, ty: -3, ...over } as Camera3D);
  // where the target is, to a micron
  const at = (c: Camera3D) => [c.tx, c.ty].map((v) => Math.round(v * 1e6) / 1e6);

  it('changes nothing when nothing is pressed', () => {
    expect(cameraStep(cam(), 0, 0, 0, 0.5)).toEqual(cam());
  });

  it('moves the target across the ground by a step that follows the distance — the same part of the screen however far back the camera is', () => {
    const near = cameraStep(cam({ dist: 10 }), 1, 0, 0, 1);
    const far = cameraStep(cam({ dist: 20 }), 1, 0, 0, 1);
    // at yaw 0, screen-right on the ground is +x
    expect(at(near)).toEqual([5 + 10 * 0.18, -3]);
    expect(at(far)).toEqual([5 + 20 * 0.18, -3]);
  });

  it('turns with the camera: what is right on the screen is right on the ground from where the camera stands', () => {
    // a quarter turn: screen-right on the ground is now -y
    const turned = cameraStep(cam({ yaw: Math.PI / 2 }), 1, 0, 0, 1);
    expect(at(turned)).toEqual([5, -3 - 20 * 0.18]);
    // and up on the screen is screen-right from before the turn
    const up = cameraStep(cam({ yaw: Math.PI / 2 }), 0, 1, 0, 1);
    expect(up.tx).toBeCloseTo(5 - 20 * 0.18);
    expect(up.ty).toBe(-3);
  });

  it('zooms in for a positive step and out for a negative one, and never past the clamps', () => {
    expect(cameraStep(cam(), 0, 0, 1, 2).dist).toBeCloseTo(20 * Math.exp(-0.5));
    expect(cameraStep(cam(), 0, 0, -1, 2).dist).toBeCloseTo(20 * Math.exp(0.5));
    expect(cameraStep(cam({ dist: 3 }), 0, 0, 5, 10).dist).toBe(DIST_MIN);
    expect(cameraStep(cam({ dist: 150 }), 0, 0, -5, 10).dist).toBe(DIST_MAX);
    // a zoom moves the target by the zoomed distance: the step is taken after it
    const both = cameraStep(cam(), 1, 0, 4, 1);
    expect(both.dist).toBeCloseTo(20 * Math.exp(-1));
    expect(both.tx).toBeCloseTo(5 + 20 * Math.exp(-1) * 0.18);
  });

  it('keeps the rest of the camera as it was', () => {
    expect(cameraStep(cam(), 1, 1, 0, 1)).toMatchObject({ yaw: 0, pitch: 0.9 });
  });
});
